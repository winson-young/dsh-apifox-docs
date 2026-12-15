import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { resolveStoragePaths } from './config.js';
import { resolveProjectRoot } from './project-files.js';

const MAX_RECORD = 4096;
const LEGACY_REVISION = '00000000-0000-0000-0000-000000000000';
export const isRevision = (value) => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const CATALOG_TTL = 300_000;
const RETRY_DELAY = 15_000;
const targetFields = ['targetEndpointFolderId', 'targetSchemaFolderId', 'branchId', 'moduleId'];
const catalogErrors = new Set(['AUTH_FAILED', 'CLI_UNAVAILABLE', 'NETWORK', 'RATE_LIMITED', 'SERVICE_ERROR', 'INVALID_RESPONSE', 'TIMEOUT', 'TOKEN_MISSING']);

export function isSessionId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value);
}

export function isProjectId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function missing(error) {
  if (error.code !== 'ENOENT') throw error;
  return null;
}

function bindingFile(sessionId) {
  return createHash('sha256').update(sessionId).digest('hex') + '.json';
}

function validRoots(workspaceRoot, localRoot) {
  if (typeof workspaceRoot !== 'string' || !isAbsolute(workspaceRoot) || workspaceRoot.includes('\0')) return false;
  if (localRoot === undefined || localRoot === '.') return true;
  return typeof localRoot === 'string' && !/[\\:\0]/.test(localRoot)
    && localRoot.split('/').every((part) => part && part !== '.' && part !== '..');
}

function projectRecord(record) {
  if (!isSessionId(record?.sessionId) || !isProjectId(record.id)
    || typeof record.name !== 'string' || !record.name || record.name.length > 512
    || (record.version !== 1 && !(record.version === 2 && validRoots(record.workspaceRoot, record.localRoot)))) {
    throw new Error('Invalid session project record');
  }
  const project = { id: record.id, name: record.name };
  if (record.paused !== undefined || record.revision !== undefined) {
    if (typeof record.paused !== 'boolean' || !isRevision(record.revision)) throw new Error('Invalid session project record');
    project.paused = record.paused;
    project.revision = record.revision;
  }
  if (record.version === 2) {
    project.workspaceRoot = record.workspaceRoot;
    if (record.localRoot !== undefined) project.localRoot = record.localRoot;
  }
  return project;
}

export function createSessionProjectStore(home) {
  const { baselineDir } = resolveStoragePaths(home);
  const directory = join(baselineDir, 'session-projects');

  async function resolveDirectory(create = false) {
    const directoryPath = create ? await mkdir(directory, { recursive: true, mode: 0o700 }).then(() => realpath(directory))
      : await realpath(directory).catch(missing);
    if (directoryPath === null) return null;
    if (relative(directoryPath, join(await realpath(join(baselineDir, '..', '..')), '.dsh', 'apifox-docs', 'session-projects'))) {
      throw new Error('Unexpected session project store path');
    }
    return directoryPath;
  }

  async function resolveFile(sessionId, create = false) {
    if (!isSessionId(sessionId)) throw new TypeError('Invalid session ID');
    const dir = await resolveDirectory(create);
    return dir && join(dir, bindingFile(sessionId));
  }

  async function readRecord(file) {
    const info = await lstat(file).catch(missing);
    if (!info) return null;
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_RECORD) throw new Error('Invalid session project record');
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const current = await handle.stat();
      if (current.dev !== info.dev || current.ino !== info.ino || current.size > MAX_RECORD) throw new Error('Invalid session project record');
      const bytes = Buffer.alloc(MAX_RECORD + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset > MAX_RECORD) throw new Error('Invalid session project record');
      const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)));
      return { sessionId: record?.sessionId, project: projectRecord(record) };
    } finally {
      await handle.close();
    }
  }

  async function read(sessionId) {
    const file = await resolveFile(sessionId);
    const record = file && await readRecord(file);
    if (!record) return null;
    if (record.sessionId !== sessionId) throw new Error('Invalid session project record');
    return record.project;
  }

  async function listSessionIds() {
    const dir = await resolveDirectory();
    if (!dir) return [];
    const ids = [];
    for await (const entry of await opendir(dir)) {
      if (!entry.isFile() || !/^[0-9a-f]{64}\.json$/.test(entry.name)) continue;
      // A corrupt or concurrently removed binding must not prevent recovery of other sessions.
      const record = await readRecord(join(dir, entry.name)).catch(() => null);
      if (record && bindingFile(record.sessionId) === entry.name) ids.push(record.sessionId);
    }
    return ids.sort();
  }

  async function write(sessionId, project) {
    const file = await resolveFile(sessionId, project !== null);
    if (!file) return;
    if (project === null) {
      await unlink(file).catch(missing);
      return;
    }
    const version = project.workspaceRoot === undefined && project.localRoot === undefined ? 1 : 2;
    const record = projectRecord({ ...project, version, sessionId });
    const data = JSON.stringify({ version, sessionId, ...record });
    if (Buffer.byteLength(data) > MAX_RECORD) throw new Error('Invalid session project record');
    const temp = file + '.' + randomUUID() + '.tmp';
    const handle = await open(temp, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, file);
    } finally {
      await unlink(temp).catch(missing);
    }
  }

  return { read, write, listSessionIds };
}

export function createSessionProjects({ readToken, listProjects, store = createSessionProjectStore(), now = Date.now }) {
  const lifetime = new AbortController();
  const bindings = new Map();
  const writes = new Map();
  let catalog;

  function tokenCatalog(token) {
    if (catalog?.token !== token) catalog = token ? { token } : undefined;
    return catalog;
  }

  function recorded(sessionId, project) {
    // Legacy records have no revision until their first write. Reads stay side-effect free.
    if (project && project.revision === undefined) project = { ...project, paused: false, revision: LEGACY_REVISION };
    bindings.set(sessionId, project);
    return project;
  }

  async function loadBinding(sessionId) {
    if (!sessionId) return null;
    if (bindings.has(sessionId)) return bindings.get(sessionId);
    const project = await store.read(sessionId);
    return bindings.has(sessionId) ? bindings.get(sessionId) : recorded(sessionId, project);
  }

  async function loadCatalog(token, force) {
    const data = tokenCatalog(token);
    if (!data) return;
    if (data.pending) return data.pending;
    if (!force && data.attemptedAt !== undefined && now() - data.attemptedAt < (data.code ? RETRY_DELAY : CATALOG_TTL)) return;
    data.pending = Promise.resolve().then(async () => {
      try {
        const { projects } = await listProjects(token, { signal: lifetime.signal });
        data.projects = new Map(projects.map((project) => [project.id, project]));
        data.updatedAt = new Date(now()).toISOString();
        delete data.code;
      } catch (error) {
        data.code = catalogErrors.has(error?.code) ? error.code : 'INVALID_RESPONSE';
        if (data.code === 'AUTH_FAILED') {
          delete data.projects;
          delete data.updatedAt;
        }
      } finally {
        data.attemptedAt = now();
        delete data.pending;
      }
    });
    return data.pending;
  }

  function available(project, token) {
    if (!project || !token) return undefined;
    return tokenCatalog(token)?.projects?.get(project.id);
  }

  function view(sessionId, error) {
    const { token, tokenSource } = readToken();
    const data = tokenCatalog(token);
    const project = bindings.get(sessionId);
    const selected = available(project, token);
    const code = error ?? data?.code ?? (!token ? 'TOKEN_MISSING' : !data?.projects ? 'NETWORK' : undefined);
    return {
      ok: !code,
      connected: Boolean(data?.projects),
      ...(tokenSource ? { tokenSource } : {}),
      projects: [...(data?.projects?.values() ?? [])],
      ...(code ? { code } : {}),
      ...(data?.updatedAt ? { updatedAt: data.updatedAt, cached: Boolean(data.code) } : {}),
      ...(sessionId ? { binding: project ? {
        id: project.id, name: selected?.name ?? project.name, available: !!selected,
        paused: project.paused, revision: project.revision,
      } : null } : {}),
    };
  }

  async function overview(sessionId, force = false) {
    try {
      await loadBinding(sessionId);
    } catch {
      return view(sessionId, 'STORAGE_ERROR');
    }
    await loadCatalog(readToken().token, force);
    return view(sessionId);
  }

  async function serialize(sessionId, task) {
    const priorWrite = writes.get(sessionId) ?? Promise.resolve();
    const operation = priorWrite.catch(() => {}).then(task);
    writes.set(sessionId, operation);
    try {
      return await operation;
    } finally {
      if (writes.get(sessionId) === operation) writes.delete(sessionId);
    }
  }

  async function bind(sessionId, projectId, previousProjectId, workspaceRoot) {
    return serialize(sessionId, async () => {
      try {
        const previous = recorded(sessionId, await store.read(sessionId));
        if ((previous?.id ?? null) !== previousProjectId) return view(sessionId, 'BINDING_CHANGED');
        if (projectId === null) {
          await store.write(sessionId, null);
          recorded(sessionId, null);
          return { ...view(sessionId), bindingSaved: true };
        }
        await loadCatalog(readToken().token, false);
        const token = readToken().token;
        if (!token) return view(sessionId, 'TOKEN_MISSING');
        const data = tokenCatalog(token);
        if (!data?.projects) return view(sessionId);
        const project = available({ id: projectId }, token);
        if (!project) return view(sessionId, 'PROJECT_NOT_AVAILABLE');
        const binding = { id: project.id, name: project.name, paused: previous?.paused ?? false, revision: randomUUID() };
        if (workspaceRoot !== undefined) {
          binding.workspaceRoot = workspaceRoot;
          if (previous?.workspaceRoot === workspaceRoot && previous.localRoot) binding.localRoot = previous.localRoot;
        }
        await store.write(sessionId, binding);
        recorded(sessionId, binding);
        return { ...view(sessionId), bindingSaved: true };
      } catch {
        return view(sessionId, 'STORAGE_ERROR');
      }
    });
  }

  async function getBinding(sessionId) {
    const project = await loadBinding(sessionId);
    return project ? { ...project } : null;
  }

  async function saveRoot(sessionId, projectId, workspaceRoot, localRoot) {
    if (!isProjectId(projectId) || !validRoots(workspaceRoot, localRoot)) return false;
    return serialize(sessionId, async () => {
      if (localRoot !== undefined) await resolveProjectRoot(workspaceRoot, localRoot);
      // Recovery may have started with a binding cached before a separate instance changed it.
      const previous = recorded(sessionId, await store.read(sessionId));
      if (previous?.id !== projectId || (previous.workspaceRoot && relative(previous.workspaceRoot, workspaceRoot))) return false;
      if (previous.workspaceRoot === workspaceRoot && previous.localRoot === localRoot) return true;
      const binding = { id: previous.id, name: previous.name, workspaceRoot, paused: previous.paused, revision: randomUUID() };
      if (localRoot !== undefined) binding.localRoot = localRoot;
      await store.write(sessionId, binding);
      recorded(sessionId, binding);
      return true;
    });
  }

  async function setPaused(sessionId, projectId, revision, paused) {
    if (!isSessionId(sessionId) || !isProjectId(projectId) || !isRevision(revision) || typeof paused !== 'boolean') return false;
    return serialize(sessionId, async () => {
      const previous = recorded(sessionId, await store.read(sessionId));
      if (previous?.id !== projectId || previous.revision !== revision) return false;
      const binding = { ...previous, paused, revision: randomUUID() };
      await store.write(sessionId, binding);
      recorded(sessionId, binding);
      return true;
    });
  }

  async function prepare(sessionId, { verify = false } = {}) {
    let project;
    try {
      project = await loadBinding(sessionId);
    } catch {
      return;
    }
    if (project && verify) await loadCatalog(readToken().token, false);
  }

  function routeConfig(config, sessionId, { verify = false } = {}) {
    const binding = bindings.get(sessionId);
    const project = verify ? available(binding, readToken().token) : binding;
    const { projectId: legacyId, ...scoped } = config;
    if (legacyId !== project?.id || !project) for (const field of targetFields) delete scoped[field];
    return {
      ...scoped,
      projectId: project?.id,
      ...(binding ? { projectName: project?.name ?? binding.name, projectBindingUnavailable: !project } : {}),
    };
  }

  return { overview, bind, prepare, routeConfig, getBinding, saveRoot, setPaused, listSessionIds: () => store.listSessionIds(),
    dispose: () => lifetime.abort() };
}

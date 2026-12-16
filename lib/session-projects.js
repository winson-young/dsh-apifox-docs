import { createProjectBindingStore } from './project-bindings.js';
import { createMatchHistory } from './project-match/history.js';
import { matchProjects } from './project-match/index.js';
import { createSessionPreferences } from './session-preferences.js';
import { createSessionProjectContext } from './session-project-context.js';
import { TARGET_FIELDS } from './project-identity.js';
export { isSessionId, isRevision } from './session-preferences.js';

const CATALOG_TTL = 300_000;
const RETRY_DELAY = 15_000;
const catalogErrors = new Set(['AUTH_FAILED', 'NETWORK', 'RATE_LIMITED', 'SERVICE_ERROR', 'INVALID_RESPONSE', 'TIMEOUT', 'TOKEN_MISSING']);

export function isProjectId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

const bindingErrors = new Set(['BINDING_CHANGED', 'BINDING_CORRUPT', 'ROOT_REQUIRED', 'PROJECT_ROOT_INVALID',
  'DISCOVERY_LIMIT', 'INVALID_TARGET', 'SESSION_UNAVAILABLE']);
const codeOf = (error) => bindingErrors.has(error?.code) ? error.code : 'STORAGE_ERROR';

export function createSessionProjects({ readToken, listProjects, storageHome, now = Date.now,
  store = createProjectBindingStore(storageHome), preferences = createSessionPreferences(storageHome),
  invalidate = () => {}, activate = () => {}, notify = () => {} }) {
  const lifetime = new AbortController();
  const matchHistory = createMatchHistory(storageHome);
  const context = createSessionProjectContext({ store, preferences, invalidate, activate, notify, signal: lifetime.signal });
  let catalog;

  function tokenCatalog(token) {
    if (catalog?.token !== token) catalog = token ? { token } : undefined;
    return catalog;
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

  // Polling reads only local bindings and the last catalog result for this token.
  // A cold cache means unverified, not disconnected.
  function panelContext(id) {
    const row = context.get(id);
    const binding = row?.binding;
    const { token } = readToken();
    const data = tokenCatalog(token);
    const selected = binding && data?.projects?.get(binding.id);
    let code = token ? data?.code : 'TOKEN_MISSING';
    if (!code && binding && data?.projects && !selected) code = 'PROJECT_NOT_AVAILABLE';
    if (!code && row && !row.choice) code = row.candidates.length ? 'ROOT_REQUIRED' : 'NO_PROJECT';
    return {
      project: binding ? { id: binding.id, name: selected?.name ?? binding.name,
        localRoot: binding.localRoot, source: binding.source } : null,
      connected: !token || data?.code ? false : data?.projects ? true : undefined,
      code,
      root: row?.choice?.root,
      bindingRevision: binding?.revision ?? null,
      directoryRevision: row?.directory?.revision ?? null,
    };
  }

  function view(sessionId, error) {
    const { token, tokenSource } = readToken();
    const data = tokenCatalog(token);
    const row = context.get(sessionId);
    const project = row?.binding;
    const selected = available(project, token);
    const code = error ?? data?.code ?? (!token ? 'TOKEN_MISSING' : !data?.projects ? 'NETWORK' : undefined);
    return {
      ok: !code,
      connected: Boolean(data?.projects),
      ...(tokenSource ? { tokenSource } : {}),
      projects: [...(data?.projects?.values() ?? [])],
      ...(code ? { code } : {}),
      ...(data?.updatedAt ? { updatedAt: data.updatedAt, cached: Boolean(data.code) } : {}),
      ...(sessionId && {
        candidates: row?.candidates ?? [], candidateId: row?.choice?.id ?? null,
        directoryBinding: row?.directory ? { id: row.directory.projectId, name: row.directory.projectName, revision: row.directory.revision } : null,
        binding: project ? { id: project.id, name: selected?.name ?? project.name, available: !!selected,
          source: project.source, localRoot: project.localRoot, paused: project.paused, revision: project.revision } : null,
      }),
    };
  }

  async function overview(id, force = false, workspace, candidateId) {
    let code;
    if (id) {
      try { await context.resolve(id, workspace, { discover: true, candidateId }); }
      catch (error) { code = codeOf(error); }
    }
    await loadCatalog(readToken().token, force);
    return view(id, code);
  }

  // Reads an already selected root and its loaded catalog without changing either.
  async function recommend(id, workspace, candidateId, signal) {
    const empty = { ok: true, candidateId, candidates: [], ambiguity: false };
    const data = tokenCatalog(readToken().token);
    const projects = data?.projects;
    const row = context.get(id);
    function current() {
      return row?.choice && context.get(id) === row && row.workspaceRoot === workspace && row.choice.id === candidateId
        && projects?.size && tokenCatalog(readToken().token) === data && data.projects === projects
        && !data.pending && !data.code && now() - data.attemptedAt < CATALOG_TTL;
    }
    if (!current()) return empty;
    const result = await matchProjects(row, projects.values(), matchHistory, signal);
    return current() ? { ok: true, candidateId, ...result } : empty;
  }

  async function bind(id, projectId, previousId, workspace, options) {
    try {
      if (!options || !['directory', 'session-override', 'restore'].includes(options.mode)
        || options.revision === undefined || (options.target != null && (options.mode !== 'directory' || projectId === null))) {
        return view(id, 'INVALID_TARGET');
      }
      let project = null;
      if (projectId !== null) {
        const token = readToken().token;
        if (!token) return view(id, 'TOKEN_MISSING');
        await loadCatalog(token, false);
        const data = tokenCatalog(readToken().token);
        if (!data?.projects || data.code || data.token !== token) return view(id, data?.code ?? 'PROJECT_NOT_AVAILABLE');
        const selected = data.projects.get(projectId);
        if (!selected) return view(id, 'PROJECT_NOT_AVAILABLE');
        project = { projectId, projectName: selected.name, target: options.target ?? null };
      }
      const row = await context.bind(id, workspace, project, previousId, options);
      if (options.mode === 'directory' && project && row.directory) await matchHistory.remember(row.directory);
      return { ...view(id), bindingSaved: true };
    } catch (error) { return view(id, codeOf(error)); }
  }

  async function getBinding(id) {
    const binding = context.get(id)?.binding;
    return binding ? { ...binding } : null;
  }

  async function prepare(id, { verify = false, workspace } = {}) {
    if (!id) return;
    const cwd = workspace ?? context.get(id)?.workspaceRoot;
    if (cwd) await context.resolve(id, cwd);
    if (verify && context.get(id)?.binding) await loadCatalog(readToken().token, false);
  }

  function routeConfig(config, sessionId, { verify = false, binding = context.get(sessionId)?.binding } = {}) {
    const project = verify ? available(binding, readToken().token) : binding;
    // Destination fields belong exclusively to the active binding for this directory or session.
    const settings = Object.keys(config).filter((key) => !TARGET_FIELDS.includes(key));
    return {
      ...Object.fromEntries(settings.map((key) => [key, config[key]])),
      ...(project && binding.target),
      projectId: project?.id,
      ...(binding ? { projectName: project?.name ?? binding.name, projectBindingUnavailable: !project } : {}),
    };
  }

  async function toolConfig(config, id, workspace, root, verify) {
    if (!id || !workspace) return routeConfig(config);
    const { binding, bindingSignal } = await context.toolContext(id, workspace, root);
    if (binding && verify) await loadCatalog(readToken().token, false);
    bindingSignal.throwIfAborted();
    return { ...routeConfig(config, id, { verify, binding: binding ?? null }), bindingSignal };
  }

  return { overview, recommend, panelContext, bind, prepare, routeConfig, getBinding, toolConfig, setPaused: context.setPaused,
    selectedRoot: (id) => context.get(id)?.choice?.root,
    directoryRevision: (id) => context.get(id)?.directory?.revision ?? null,
    release: context.release,
    dispose() { lifetime.abort(); context.dispose(); },
  };
}

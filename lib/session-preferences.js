import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { resolveStoragePaths } from './config.js';

const MAX_RECORD = 16384;
export const isRevision = (value) => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

export function isSessionId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value);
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

// Session preferences contain only local selection and pause state. No remote target is persisted here.
function preferences(record) {
  if (record?.version !== 1 || !isSessionId(record.sessionId) || !validRoots(record.workspaceRoot, record.localRoot)
    || typeof record.localRoot !== 'string' || typeof record.paused !== 'boolean' || !isRevision(record.revision)) {
    throw new Error('Invalid session preferences');
  }
  const { workspaceRoot, localRoot, paused, revision } = record;
  return { workspaceRoot, localRoot, paused, revision };
}

export function createSessionPreferences(home) {
  const { baselineDir } = resolveStoragePaths(home);
  const directory = join(baselineDir, 'session-preferences');

  async function resolveDirectory(create = false) {
    const directoryPath = create ? await mkdir(directory, { recursive: true, mode: 0o700 }).then(() => realpath(directory))
      : await realpath(directory).catch(missing);
    if (directoryPath === null) return null;
    if (relative(directoryPath, join(await realpath(join(baselineDir, '..', '..')), '.dsh', 'apifox-docs', 'session-preferences'))) {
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
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_RECORD) throw new Error('Invalid session preferences');
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const current = await handle.stat();
      if (current.dev !== info.dev || current.ino !== info.ino || current.size > MAX_RECORD) throw new Error('Invalid session preferences');
      const bytes = Buffer.alloc(MAX_RECORD + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset > MAX_RECORD) throw new Error('Invalid session preferences');
      const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)));
      return { sessionId: record?.sessionId, project: preferences(record) };
    } finally {
      await handle.close();
    }
  }

  async function read(sessionId) {
    const file = await resolveFile(sessionId);
    const record = file && await readRecord(file);
    if (!record) return null;
    if (record.sessionId !== sessionId) throw new Error('Invalid session preferences');
    return record.project;
  }

  async function write(sessionId, project) {
    const file = await resolveFile(sessionId, project !== null);
    if (!file) return;
    if (project === null) {
      await unlink(file).catch(missing);
      return;
    }
    const record = preferences({ ...project, version: 1, sessionId });
    const data = JSON.stringify({ version: 1, sessionId, ...record });
    if (Buffer.byteLength(data) > MAX_RECORD) throw new Error('Invalid session preferences');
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

  return { read, write };
}

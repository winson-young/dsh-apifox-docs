import { isAbsolute } from 'node:path';
import { withStore } from './sqlite.js';

const TABLE = 'session_projects';
const MAX_RECORD = 16384;
export const isRevision = (value) => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

export function isSessionId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value);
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

function readRecord(store, sessionId) {
  const row = store.get(TABLE, sessionId, MAX_RECORD);
  if (!row) return null;
  if (typeof row.value !== 'string') throw new Error('Invalid session preferences');
  let record;
  try { record = JSON.parse(row.value); }
  catch { throw new Error('Invalid session preferences'); }
  if (record?.sessionId !== sessionId || Object.keys(record).length !== 6) throw new Error('Invalid session preferences');
  return preferences(record);
}

export function createSessionPreferences(home) {
  async function read(sessionId) {
    if (!isSessionId(sessionId)) throw new TypeError('Invalid session ID');
    return withStore(home, false, store => readRecord(store, sessionId));
  }

  async function write(sessionId, project) {
    if (!isSessionId(sessionId)) throw new TypeError('Invalid session ID');
    withStore(home, true, store => {
      readRecord(store, sessionId);
      if (project === null) {
        store.remove(TABLE, sessionId);
        return;
      }
      const record = preferences({ ...project, version: 1, sessionId });
      const data = JSON.stringify({ version: 1, sessionId, ...record });
      if (Buffer.byteLength(data) > MAX_RECORD) throw new Error('Invalid session preferences');
      store.put(TABLE, sessionId, data);
    });
  }

  return { read, write };
}

import { withStore } from '../sqlite.js';
import { operationLive } from './ownership.js';

const PHASES = new Set(['running', 'completed', 'partial', 'cancelled', 'interrupted', 'failed']);
const LIMIT = 4 * 1024 * 1024;
const PENDING_LIMIT = 10 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const validCode = (value) => typeof value === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(value);

function invalid() {
  throw Object.assign(new Error('同步任务记录无效，请核对远端结果。'), { code: 'JOURNAL_INVALID' });
}

function transact(home, write, action) {
  try { return withStore(home, write, action); } catch (error) {
    if (error.code === 'JOURNAL_INVALID') throw error;
    if (error.code === 'STORAGE_UNSAFE' || error.code === 'STORAGE_LIMIT') invalid();
    throw Object.assign(new Error('无法读写同步任务记录，请核对远端结果。'), { code: 'JOURNAL_IO' });
  }
}

function checkKey(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{24}$/.test(key)) invalid();
}

// Only process counters and endpoint diagnostics may leave the publish service.
function snapshot(job) {
  const { jobId, phase, total, succeeded, failed, code, failures } = job ?? {};
  if (typeof jobId !== 'string' || !UUID.test(jobId) || !PHASES.has(phase)
    || ![total, succeeded, failed].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 5000)
    || succeeded + failed > total || (phase === 'completed' && succeeded !== total)
    || (code !== undefined && !validCode(code)) || !Array.isArray(failures) || failures.length > 5000) invalid();
  const items = [];
  let bytes = 0;
  for (const item of failures) {
    const { id, code: reason } = item ?? {};
    if (typeof id !== 'string' || !id.trim() || /[\x00-\x1f\x7f]/.test(id) || !validCode(reason)) invalid();
    bytes += Buffer.byteLength(id);
    if (bytes > LIMIT) invalid();
    items.push({ id, code: reason });
  }
  let folderCheck;
  if (job.folderCheck !== undefined) {
    const { matched, mismatch, pending, checkedAt } = job.folderCheck ?? {};
    if (![matched, mismatch, pending].every(n => Number.isSafeInteger(n) && n >= 0)
      || matched + mismatch + pending !== succeeded || typeof checkedAt !== 'string'
      || !Number.isFinite(Date.parse(checkedAt)) || new Date(checkedAt).toISOString() !== checkedAt) invalid();
    folderCheck = { matched, mismatch, pending, checkedAt };
  }
  return { jobId, phase, total, succeeded, failed, ...(code && { code }), failures: items,
    ...(folderCheck && { folderCheck }),
    ...(job.mappingWarning === true && { mappingWarning: true }) };
}

function encode(value) {
  const data = JSON.stringify(value);
  if (Buffer.byteLength(data) > LIMIT) invalid();
  return data;
}

function load(store, table, key) {
  const row = store.get(table, key, LIMIT);
  if (!row) return null;
  if (typeof row.value !== 'string') invalid();
  let record;
  try { record = JSON.parse(row.value); } catch { invalid(); }
  if (!record || typeof record !== 'object') invalid();
  return record;
}

function pendingKey(key, id) {
  checkKey(key);
  if (typeof id !== 'string' || !UUID.test(id)) invalid();
  return `${key}:${id}`;
}

export function createJournal({ storageHome } = {}) {
  async function read(key) {
    checkKey(key);
    return transact(storageHome, false, store => {
      const record = load(store, 'publish', key);
      if (record === null) return null;
      if (record.scopeKey !== key) invalid();
      const job = snapshot(record.job);
      return job.phase === 'running' && !operationLive(store, key, job.jobId)
        ? { ...job, phase: 'interrupted', code: 'INTERRUPTED' } : job;
    });
  }

  async function write(key, job) {
    checkKey(key);
    const data = encode({ scopeKey: key, job: snapshot(job) });
    transact(storageHome, true, store => store.put('publish', key, data));
  }

  // Pending audit snapshots outlive the latest UI job until replay succeeds.
  async function pendingIds(key, { recoverableOnly = false } = {}) {
    checkKey(key);
    return transact(storageHome, false, store => store.list('publish_pending', key + ':')
      .map(row => row.key.slice(key.length + 1))
      .filter(id => UUID.test(id) && (!recoverableOnly || !operationLive(store, key, id))));
  }

  async function readPending(key, id) {
    const name = pendingKey(key, id);
    const operation = transact(storageHome, false, store => load(store, 'publish_pending', name));
    if (operation?.version !== 1 || operation.scopeKey !== key || operation.operationId !== id) invalid();
    return operation;
  }

  async function writePending(operation) {
    if (operation?.version !== 1) invalid();
    const { scopeKey: key, operationId } = operation;
    const name = pendingKey(key, operationId);
    const data = encode(operation);
    transact(storageHome, true, store => {
      // Reserve space for a new operation to grow through all its checkpoints.
      const rows = store.list('publish_pending', key + ':');
      const reserved = rows.some(row => row.key === name) ? Buffer.byteLength(data) : LIMIT;
      const used = rows.reduce((sum, row) => sum + (row.key === name ? 0 : row.size), 0);
      if (used + reserved > PENDING_LIMIT) invalid();
      store.put('publish_pending', name, data);
    });
  }

  async function removePending(key, id) {
    const name = pendingKey(key, id);
    transact(storageHome, true, store => store.remove('publish_pending', name));
  }
  return { read, write, pendingIds, readPending, writePending, removePending };
}

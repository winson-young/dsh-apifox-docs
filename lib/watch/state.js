import { withStore } from '../sqlite.js';

export const WATCH_STATE_VERSION = 2;
const MAX_BYTES = 64 * 1024;
export const WATCH_ID_LIMIT = 50;
const TABLE = 'watch_state';
const KEY = /^[a-f0-9]{24}$/i;
const SIGNATURE = /^[a-f0-9]{64}$/;
const TIMES = ['lastEventAt', 'lastScanAt', 'cooldownUntil'];
const STATE_FIELDS = ['version', 'projectRoot', 'projectKey', ...TIMES, 'lastError', 'pending', 'notifiedSignature'];
export const WATCH_GROUPS = Object.freeze(['added', 'modified', 'removed', 'failed']);
const COUNTS = [...WATCH_GROUPS, 'changed'];
const PENDING_FIELDS = ['signature', ...WATCH_GROUPS, 'summary', 'detectedAt'];
const INVALID_IDENTITY = '监听项目身份无效。';
const INVALID_STATE = '监听状态结构或项目身份无效。';
const UNSUPPORTED_VERSION = '监听状态版本不受支持。';
const TOO_LARGE = '监听状态超过 64 KiB 的大小上限。';
const READ_FAILED = '无法读取监听状态，将使用内存状态。';
const WRITE_FAILED = '无法保存监听状态，将继续使用内存状态。';

function record(value) {
  return value !== null && typeof value === 'object'
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function hasOnly(value, fields) {
  return record(value) && Reflect.ownKeys(value).every((key) => fields.includes(key));
}

function text(value) {
  return typeof value === 'string' && value.length <= MAX_BYTES && !value.includes('\0');
}

function timestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function signature(value) {
  return typeof value === 'string' && value.length === 64 && SIGNATURE.test(value);
}

function normalizeIdentity(identity) {
  if (!record(identity)) return null;
  const { key, projectRoot } = identity;
  if (typeof key !== 'string' || key.length !== 24 || !KEY.test(key) || !text(projectRoot) || !projectRoot.trim()) return null;
  return { key, projectRoot };
}

function snapshotPending(value) {
  if (value === null) return null;
  if (!hasOnly(value, PENDING_FIELDS)) return undefined;
  const { signature: digest, detectedAt, summary } = value;
  if (!signature(digest) || !timestamp(detectedAt) || !hasOnly(summary, COUNTS)) return undefined;
  const pending = { signature: digest, detectedAt, summary: {} };
  let length = 0;
  let changed = 0;
  for (const group of WATCH_GROUPS) {
    const ids = value[group];
    const count = summary[group];
    if (!Array.isArray(ids) || ids.length > WATCH_ID_LIMIT - length) return undefined;
    // 通知只列出部分 ID，摘要保留各分组的完整数量。
    if (!Number.isSafeInteger(count) || count < ids.length) return undefined;
    pending.summary[group] = count;
    changed += count;
    length += ids.length;
    pending[group] = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (!Object.hasOwn(ids, i) || !text(id) || !id.trim()) return undefined;
      pending[group].push(id);
    }
  }
  if (!Number.isSafeInteger(changed) || !changed || summary.changed !== changed) return undefined;
  pending.summary.changed = changed;
  return pending;
}

function snapshotState(value, identity) {
  if (!record(value)) return { state: null, warning: INVALID_STATE };
  if (value.version !== WATCH_STATE_VERSION) return { state: null, warning: UNSUPPORTED_VERSION };
  if (!hasOnly(value, STATE_FIELDS) || value.projectKey !== identity.key || value.projectRoot !== identity.projectRoot) {
    return { state: null, warning: INVALID_STATE };
  }
  const state = { version: WATCH_STATE_VERSION, projectRoot: identity.projectRoot, projectKey: identity.key };
  for (const name of TIMES) {
    const time = value[name];
    if (time === undefined) continue;
    if (!timestamp(time)) return { state: null, warning: INVALID_STATE };
    state[name] = time;
  }
  const { lastError, notifiedSignature, pending } = value;
  if (lastError !== undefined) {
    if (!text(lastError)) return { state: null, warning: INVALID_STATE };
    state.lastError = lastError;
  }
  if (notifiedSignature !== undefined) {
    if (!signature(notifiedSignature)) return { state: null, warning: INVALID_STATE };
    state.notifiedSignature = notifiedSignature;
  }
  if (pending !== undefined) {
    state.pending = snapshotPending(pending);
    if (state.pending === undefined) return { state: null, warning: INVALID_STATE };
  }
  return { state };
}

export async function readWatchState(identity, { storageHome, signal } = {}) {
  try {
    signal?.throwIfAborted();
    const project = normalizeIdentity(identity);
    if (!project) return { state: null, warning: INVALID_IDENTITY };
    if (signal) await Promise.resolve();
    signal?.throwIfAborted();
    const row = withStore(storageHome, false, (store) => store.get(TABLE, project.key, MAX_BYTES));
    if (!row) return { state: null };
    try {
      if (typeof row.value === 'string') return snapshotState(JSON.parse(row.value), project);
    } catch { /* Do not expose stored content in diagnostics. */ }
    return { state: null, warning: '监听状态内容已损坏。' };
  } catch (error) {
    signal?.throwIfAborted();
    return { state: null, warning: error?.code === 'STORAGE_LIMIT' ? TOO_LARGE : READ_FAILED };
  }
}

export async function writeWatchState(identity, value, { storageHome, signal } = {}) {
  try {
    signal?.throwIfAborted();
    const project = normalizeIdentity(identity);
    if (!project) return { warning: INVALID_IDENTITY };
    const { state, warning } = snapshotState(value, project);
    if (warning) return { warning };
    // 序列化前先限制输入字符串总量，再检查转义后实际写入的 UTF-8 字节数。
    let length = state.projectRoot.length + (state.lastError?.length ?? 0);
    for (const group of WATCH_GROUPS) {
      for (const id of state.pending?.[group] ?? []) length += id.length;
    }
    if (length > MAX_BYTES) return { warning: TOO_LARGE };
    const data = JSON.stringify(state);
    if (Buffer.byteLength(data) > MAX_BYTES) return { warning: TOO_LARGE };
    // Yield before the synchronous transaction so a caller can cancel an in-flight save.
    if (signal) await Promise.resolve();
    signal?.throwIfAborted();
    withStore(storageHome, true, (store) => {
      store.put(TABLE, project.key, data);
      signal?.throwIfAborted();
    });
    return {};
  } catch {
    signal?.throwIfAborted();
    return { warning: WRITE_FAILED };
  }
}

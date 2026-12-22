import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { contractFingerprint } from './fingerprint.js';
import { claimLock, withStore } from './sqlite.js';
import { TARGET_FIELDS } from './project-identity.js';

const VERSION = 2;
const MAX_MIB = 16;
const MAX_BYTES = MAX_MIB * 1024 * 1024;
const MAX_ENDPOINTS = 10000;
const SIZE_LIMIT = `基线超过 ${MAX_MIB} MiB 的大小上限。`;
const COUNT_LIMIT = `基线超过 ${MAX_ENDPOINTS} 个接口的上限。`;
// 指纹索引的每层属性包含数组及名称/类型元组。
const MAX_CONTRACT_DEPTH = 256;
const LOCK_TIMEOUT_MS = 3000;
const IDENTITY_FIELDS = ['key', 'projectRoot', 'mode', 'branch', ...TARGET_FIELDS];
const PRIVATE_FIELDS = /^(?:raw(?:path|body|request|response)?|xdshraw|token|accesstoken|authtoken|bearertoken|refreshtoken|authorization|password|secret|apikey|body|request|response|examples|requestexample|responseexample|requestpayload|responsepayload)$/i;
const VALUE_DIGEST = /^[a-f0-9]{32}$/;
const SCAN_SCOPE = /^[a-f0-9]{64}$/;
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

function object(value) {
  return value != null && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function hasOnly(value, keys) {
  return object(value) && Reflect.ownKeys(value).every((key) => keys.includes(key));
}

function text(value) {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0');
}

function timestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function id(value) {
  return (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
    || (typeof value === 'string' && /^[1-9]\d*$/.test(value));
}

function normalizeIdentity(identity) {
  if (!object(identity) || typeof identity.key !== 'string' || !KEY_PATTERN.test(identity.key)
    || DEVICE_NAME.test(identity.key) || !text(identity.projectRoot) || !['git', 'path'].includes(identity.mode)
    || (identity.branch != null && !text(identity.branch))
    || TARGET_FIELDS.some((field) => identity[field] != null && !id(identity[field]))) {
    throw new TypeError('基线身份无效。');
  }
  return Object.fromEntries(IDENTITY_FIELDS.filter((key) => identity[key] != null).map((key) => [key, identity[key]]));
}

export function createBaseline(identity, { adapter, framework } = {}) {
  const project = normalizeIdentity(identity);
  const now = new Date().toISOString();
  return {
    version: VERSION,
    ...project,
    createdAt: now,
    updatedAt: now,
    endpoints: {},
    confirmations: {},
    ignores: {},
    attempts: {},
    meta: { initialized: true, ...(adapter != null ? { adapter } : {}), ...(framework != null ? { framework } : {}) },
  };
}

function optional(value, predicate) {
  return value === undefined || predicate(value);
}

function validContract(value, depth = 0) {
  if (depth > MAX_CONTRACT_DEPTH) return false;
  if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return true;
  if (Array.isArray(value)) return value.every((child) => validContract(child, depth + 1));
  if (!object(value)) return false;
  return Reflect.ownKeys(value).every((key) => {
    if (typeof key !== 'string') return false;
    const name = key.replace(/[-_]/g, '').toLowerCase();
    if (key.startsWith('x-dsh-') || PRIVATE_FIELDS.test(name) || ['__proto__', 'prototype', 'constructor'].includes(key)) return false;
    if (['example', 'default'].includes(name)) {
      return key === name && typeof value[key] === 'string' && VALUE_DIGEST.test(value[key]);
    }
    return validContract(value[key], depth + 1);
  });
}

function validSource(source) {
  return hasOnly(source, ['file', 'line', 'framework']) && text(source.file)
    && Number.isSafeInteger(source.line) && source.line > 0 && optional(source.framework, text);
}

function validSnapshot(entry) {
  return text(entry.fingerprint) && object(entry.contract) && validContract(entry.contract);
}

const operationId = (value) => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

function validEvidence(entry) {
  if (entry.completeness === undefined && entry.remoteVerified === undefined && entry.remoteSections === undefined) return true;
  // Evidence is metadata about this exact contract, not part of its fingerprint.
  if (entry.fingerprint !== contractFingerprint(entry.contract)) return false;
  if (entry.completeness !== undefined) {
    const keys = ['params', 'requestBody', 'responses'];
    return !entry.observedRemote && Boolean(entry.reviewDigest) && hasOnly(entry.completeness, keys)
      && keys.every(key => ['complete', 'partial', 'unknown'].includes(entry.completeness[key]))
      && keys.some(key => entry.completeness[key] !== 'complete')
      && entry.remoteVerified === undefined && entry.remoteSections === undefined;
  }
  if (!entry.observedRemote || entry.remoteMissing || entry.remoteIdKey) return false;
  if (entry.remoteVerified !== undefined) return entry.remoteVerified === true && entry.remoteSections === undefined;
  const sections = entry.remoteSections;
  return Array.isArray(sections) && sections.length > 0 && sections.length <= 3 && sections.length === new Set(sections).size
    && sections.every(key => ['params', 'requestBody', 'responses'].includes(key));
}

const partitions = {
  endpoints: (entry) => hasOnly(entry, ['fingerprint', 'contract', 'source', 'confidence'])
    && validSnapshot(entry) && optional(entry.source, validSource)
    && optional(entry.confidence, (value) => ['certain', 'uncertain'].includes(value)),
  confirmations: (entry) => hasOnly(entry, ['fingerprint', 'contract', 'confirmedAt', 'reviewDigest', 'operationId', 'remoteMissing', 'folderPath',
    'observedRemote', 'remoteIdKey', 'remoteVerified', 'remoteSections', 'completeness'])
    && validSnapshot(entry) && validEvidence(entry)
    && optional(entry.observedRemote, (value) => value === true)
    && optional(entry.remoteIdKey, (value) => text(value) && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE) \//.test(value)
      && value.slice(value.indexOf(' ') + 1) === entry.contract?.path)
    && optional(entry.operationId, operationId)
    && optional(entry.remoteMissing, (value) => value === true)
    && optional(entry.folderPath, (value) => text(value) && value.trim().length > 0 && value.length <= 512)
    && optional(entry.reviewDigest, (value) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value))
    && timestamp(entry.confirmedAt),
  ignores: (entry) => hasOnly(entry, ['fingerprint', 'ignoredAt', 'reason'])
    && text(entry.fingerprint) && timestamp(entry.ignoredAt)
    && optional(entry.reason, (value) => text(value) && value.trim().length > 0 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value)),
  attempts: (entry) => hasOnly(entry, ['fingerprint', 'at', 'code', 'operationId']) && optional(entry.operationId, operationId)
    && text(entry.fingerprint) && timestamp(entry.at) && text(entry.code) && /^[A-Z][A-Z0-9_]{0,63}$/.test(entry.code),
};

function limitError(message) {
  return Object.assign(new Error(message), { code: 'BASELINE_LIMIT' });
}

function validate(baseline, identity) {
  if (!object(baseline)) return '基线内容已损坏。';
  if (baseline.version !== VERSION) return '基线版本不受支持。';
  if (Array.isArray(baseline.meta?.initialIds) && baseline.meta.initialIds.length > MAX_ENDPOINTS) return COUNT_LIMIT;
  if (!hasOnly(baseline, [...IDENTITY_FIELDS, 'version', 'createdAt', 'updatedAt', ...Object.keys(partitions), 'meta'])
    || baseline.key !== identity.key || baseline.mode !== identity.mode || baseline.branch !== identity.branch
    || TARGET_FIELDS.some((field) => !optional(baseline[field], id) || String(baseline[field]) !== String(identity[field]))
    || !text(baseline.projectRoot) || (identity.mode === 'path' && baseline.projectRoot !== identity.projectRoot)
    || !timestamp(baseline.createdAt) || !timestamp(baseline.updatedAt)
    || !hasOnly(baseline.meta, ['initialized', 'adapter', 'framework', 'lastFullScanAt', 'scanScope', 'initialIds', 'hasPublished'])
    || !optional(baseline.meta.hasPublished, (value) => typeof value === 'boolean')
    || !optional(baseline.meta.initialIds, (ids) => Array.isArray(ids)
      && ids.every(text) && new Set(ids).size === ids.length)
    || typeof baseline.meta.initialized !== 'boolean'
    || !optional(baseline.meta.scanScope, (scope) => typeof scope === 'string' && SCAN_SCOPE.test(scope))
    || !optional(baseline.meta.adapter, text) || !optional(baseline.meta.framework, text)
    || !optional(baseline.meta.lastFullScanAt, timestamp)) return '基线结构或项目身份无效。';

  for (const [field, valid] of Object.entries(partitions)) {
    const records = baseline[field];
    if (!object(records)) return '基线记录分区无效。';
    const keys = Reflect.ownKeys(records);
    if (keys.length > MAX_ENDPOINTS) return COUNT_LIMIT;
    if (!keys.every((key) => text(key) && !['__proto__', 'constructor', 'prototype'].includes(key)
      && valid(records[key]))) return '基线接口记录无效。';
  }
}

function readSnapshot(storageHome, identity) {
  const row = withStore(storageHome, false, store => {
    const info = store.stat('baselines', identity.key);
    if (!info || info.size > MAX_BYTES) return info;
    return store.get('baselines', identity.key);
  });
  if (!row) return { baseline: null };
  const { revision, value } = row;
  if (row.size > MAX_BYTES) return { baseline: null, warning: SIZE_LIMIT, revision };
  let baseline;
  try {
    baseline = JSON.parse(typeof value === 'string' ? value : new TextDecoder('utf-8', { fatal: true }).decode(value));
  } catch {
    return { baseline: null, warning: '基线内容已损坏。', revision };
  }
  const warning = validate(baseline, identity);
  return warning ? { baseline: null, warning, revision } : { baseline, revision };
}

export async function readBaseline(identity, { storageHome, signal } = {}) {
  signal?.throwIfAborted();
  identity = normalizeIdentity(identity);
  const { baseline, warning } = readSnapshot(storageHome, identity);
  signal?.throwIfAborted();
  return warning ? { baseline, warning } : { baseline };
}

async function withCleanup(task, cleanup) {
  let result;
  const errors = [];
  try { result = await task(); } catch (error) { errors.push(error); }
  try { await cleanup(); } catch (error) { errors.push(error); }
  if (errors.length === 2) throw new AggregateError(errors, '基线操作及资源清理均失败。');
  if (errors.length) throw errors[0];
  return result;
}

async function acquireLock(storageHome, key, signal) {
  const deadline = performance.now() + LOCK_TIMEOUT_MS;
  while (true) {
    signal?.throwIfAborted();
    const owner = withStore(storageHome, true, store => claimLock(store, 'baseline_locks', key));
    if (owner) return owner;
    if (performance.now() >= deadline) throw new Error('等待基线写锁超时。请确认是否有其他进程仍在写入基线。');
    try {
      await sleep(25, undefined, { signal });
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    }
  }
}

function serialize(baseline, identity) {
  const warning = validate(baseline, identity);
  if (warning === COUNT_LIMIT) throw limitError(warning);
  if (warning) throw new TypeError(warning);
  const data = JSON.stringify(baseline);
  if (Buffer.byteLength(data) > MAX_BYTES) throw limitError(SIZE_LIMIT);
  // 验证真正落盘的 JSON，避免对象序列化时改写结构。
  const serializedWarning = validate(JSON.parse(data), identity);
  if (serializedWarning) throw new TypeError(serializedWarning);
  return data;
}

export async function withBaseline(identity, { storageHome, signal } = {}, task) {
  signal?.throwIfAborted();
  if (typeof task !== 'function') throw new TypeError('基线事务需要回调。');
  identity = normalizeIdentity(identity);
  const { key } = identity;
  // Only the per-project lock row survives an await, never the SQLite transaction.
  const owner = await acquireLock(storageHome, key, signal);
  function assertOwned(store) {
    if (store.stat('baseline_locks', key)?.revision !== owner) throw new Error('基线写锁在操作期间发生变化。');
  }
  return await withCleanup(async () => {
    signal?.throwIfAborted();
    const snapshot = readSnapshot(storageHome, identity);
    let revision = snapshot.revision;
    let active = true;
    let committed = false;
    let pending;
    async function mutate(operation) {
      if (!active) throw new Error('基线事务已结束。');
      if (pending) throw new Error('请先等待前一次基线写入完成。');
      pending = Promise.resolve().then(operation);
      try { return await pending; } finally { pending = undefined; }
    }
    function commit(data) {
      signal?.throwIfAborted();
      revision = withStore(storageHome, true, store => {
        assertOwned(store);
        if (store.stat('baselines', key)?.revision !== revision) {
          throw Object.assign(new Error('基线在操作期间发生变化。'), { code: 'BASELINE_CHANGED' });
        }
        if (data !== undefined) return store.put('baselines', key, data);
        store.remove('baselines', key);
      });
      committed = true;
    }
    return await withCleanup(async () => {
      signal?.throwIfAborted();
      const result = await task({
        baseline: snapshot.baseline,
        warning: snapshot.warning,
        save: (next, beforeCommit) => mutate(async () => {
          signal?.throwIfAborted();
          const data = serialize(next, identity);
          if (beforeCommit) await beforeCommit();
          commit(data);
        }),
        clear: () => mutate(async () => commit()),
      });
      if (!committed) signal?.throwIfAborted();
      return result;
    }, async () => {
      active = false;
      if (pending) await pending;
    });
  }, () => withStore(storageHome, true, store => {
    assertOwned(store);
    store.remove('baseline_locks', key);
  }));
}

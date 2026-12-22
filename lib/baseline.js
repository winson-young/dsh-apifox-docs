import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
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
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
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
    if (PRIVATE_FIELDS.test(name) || ['__proto__', 'prototype', 'constructor'].includes(key)) return false;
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

// v2 readers reject unknown confirmation keys. Only on disk, wrap observation
// evidence in the extensible index and bind it to that version. Never hash it as API data.
const evidenceKey = 'x-dsh-remote-check';
function encodeEvidence(baseline) {
  const confirmations = { ...baseline.confirmations };
  for (const [id, entry] of Object.entries(confirmations)) {
    const { remoteVerified, remoteSections, completeness, ...record } = entry;
    if (!remoteVerified && !remoteSections && !completeness) continue;
    const evidence = { fingerprint: entry.fingerprint, remoteVerified, remoteSections, completeness };
    confirmations[id] = { ...record, contract: { ...entry.contract, [evidenceKey]: evidence } };
  }
  return { ...baseline, confirmations };
}

function decodeEvidence(baseline) {
  if (!object(baseline?.confirmations)) return baseline;
  for (const entry of Object.values(baseline.confirmations)) {
    if (!object(entry?.contract) || !Object.hasOwn(entry.contract, evidenceKey)) continue;
    const evidence = entry.contract[evidenceKey];
    delete entry.contract[evidenceKey];
    if (evidence?.fingerprint !== entry.fingerprint) continue;
    if (entry.reviewDigest && !entry.observedRemote && hasOnly(evidence, ['fingerprint', 'completeness'])) {
      entry.completeness = evidence.completeness;
      continue;
    }
    if (!entry.observedRemote || entry.remoteMissing || entry.remoteIdKey) continue;
    if (!hasOnly(evidence, ['fingerprint', 'remoteVerified', 'remoteSections'])) continue;
    if (evidence.remoteVerified !== undefined) entry.remoteVerified = evidence.remoteVerified;
    if (evidence.remoteSections !== undefined) entry.remoteSections = evidence.remoteSections;
  }
  return baseline;
}

function validEvidence(entry) {
  if (entry.completeness !== undefined) {
    const keys = ['params', 'requestBody', 'responses'];
    return !entry.observedRemote && Boolean(entry.reviewDigest) && hasOnly(entry.completeness, keys)
      && keys.every(key => ['complete', 'partial', 'unknown'].includes(entry.completeness[key]))
      && keys.some(key => entry.completeness[key] !== 'complete')
      && entry.remoteVerified === undefined && entry.remoteSections === undefined;
  }
  if (entry.remoteVerified === undefined && entry.remoteSections === undefined) return true;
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
    && validEvidence(entry)
    && optional(entry.observedRemote, (value) => value === true)
    && optional(entry.remoteIdKey, (value) => text(value) && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE) \//.test(value)
      && value.slice(value.indexOf(' ') + 1) === entry.contract?.path)
    && optional(entry.operationId, operationId)
    && optional(entry.remoteMissing, (value) => value === true)
    && optional(entry.folderPath, (value) => text(value) && value.trim().length > 0 && value.length <= 512)
    && optional(entry.reviewDigest, (value) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value))
    && validSnapshot(entry) && !Object.hasOwn(entry.contract, evidenceKey) && timestamp(entry.confirmedAt),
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

function missing(error) {
  if (error.code !== 'ENOENT') throw error;
  return null;
}

function sameFile(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino;
}

function sameRevision(a, b) {
  return a === null && b === null || sameFile(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

async function directoryInfo(path) {
  const info = await lstat(path).catch(missing);
  if (info && (!info.isDirectory() || info.isSymbolicLink() || relative(path, await realpath(path)))) {
    throw new Error('基线目录包含链接或不是目录。');
  }
  return info;
}

async function storageDirectory(storageHome, create, signal) {
  signal?.throwIfAborted();
  const home = resolve(storageHome);
  const homeInfo = await lstat(home).catch(missing);
  if (!homeInfo && !create) return null;
  if (!homeInfo?.isDirectory() || homeInfo.isSymbolicLink()) throw new Error('基线存储的用户主目录无效。');
  let path = await realpath(home);
  let info = homeInfo;
  for (const segment of ['.dsh', 'apifox-docs', 'baselines']) {
    signal?.throwIfAborted();
    if (!sameFile(info, await directoryInfo(path))) throw new Error('基线目录在操作期间发生变化。');
    path = join(path, segment);
    if (create) {
      await mkdir(path, { mode: 0o700 }).catch((error) => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
    info = await directoryInfo(path);
    if (!info) return null;
  }
  return { path, info };
}

async function verifyDirectory(directory) {
  if (!sameFile(directory.info, await directoryInfo(directory.path))) throw new Error('基线目录在操作期间发生变化。');
}

async function fileInfo(path) {
  const info = await lstat(path).catch(missing);
  if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || relative(path, await realpath(path)))) {
    throw new Error('基线文件包含链接或不是普通文件。');
  }
  return info;
}

function changedFile() {
  return Object.assign(new Error('基线文件在操作期间发生变化。'), { code: 'BASELINE_CHANGED' });
}

async function checkFile(file, expected) {
  if (!sameRevision(expected, await fileInfo(file))) throw changedFile();
}

async function openExpected(file, initial) {
  const handle = await open(file, READ_FLAGS).catch(missing);
  if (!handle) throw changedFile();
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || !sameRevision(initial, info)) throw changedFile();
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readSnapshot(directory, file, identity, signal) {
  signal?.throwIfAborted();
  await verifyDirectory(directory);
  const info = await fileInfo(file);
  if (!info) return { baseline: null, info };
  if (info.size > MAX_BYTES) return { baseline: null, warning: SIZE_LIMIT, info };

  const handle = await openExpected(file, info);
  let bytes;
  try {
    await verifyDirectory(directory);
    bytes = Buffer.allocUnsafe(info.size + 1);
    let count = 0;
    while (count < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, count, bytes.length - count, count);
      if (bytesRead === 0) break;
      count += bytesRead;
    }
    const after = await handle.stat();
    // 原子替换可使打开的旧文件失去路径，仍能读到一致的旧内容。
    if (count !== info.size || after.mtimeMs !== info.mtimeMs || after.size !== info.size) throw changedFile();
    bytes = bytes.subarray(0, count);
  } finally {
    await handle.close();
  }
  signal?.throwIfAborted();
  let baseline;
  try {
    baseline = decodeEvidence(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch {
    return { baseline: null, warning: '基线内容已损坏。', info };
  }
  const warning = validate(baseline, identity);
  return warning ? { baseline: null, warning, info } : { baseline, info };
}

export async function readBaseline(identity, { storageHome = homedir(), signal } = {}) {
  signal?.throwIfAborted();
  identity = normalizeIdentity(identity);
  const directory = await storageDirectory(storageHome, false, signal);
  signal?.throwIfAborted();
  if (!directory) return { baseline: null };
  const file = join(directory.path, identity.key + '.json');
  for (let attempt = 0; ; attempt++) {
    try {
      const { baseline, warning } = await readSnapshot(directory, file, identity, signal);
      signal?.throwIfAborted();
      return warning ? { baseline, warning } : { baseline };
    } catch (error) {
      signal?.throwIfAborted();
      // 并发保存可能在 lstat 与 open 之间替换文件。
      if (attempt === 4 || !['BASELINE_CHANGED', 'ENOENT'].includes(error.code)) throw error;
    }
  }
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

async function acquireLock(directory, lock, signal) {
  const deadline = performance.now() + LOCK_TIMEOUT_MS;
  while (true) {
    signal?.throwIfAborted();
    await verifyDirectory(directory);
    try {
      return await open(lock, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    await fileInfo(lock).catch(missing);
    if (performance.now() >= deadline) throw new Error('等待基线写锁超时。请确认是否有其他进程仍在写入基线。');
    try {
      await sleep(25, undefined, { signal });
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    }
  }
}

async function releaseLock(directory, lock, handle) {
  const owned = await withCleanup(() => handle.stat(), () => handle.close());
  await verifyDirectory(directory);
  if (!sameFile(owned, await fileInfo(lock))) throw new Error('基线写锁在操作期间发生变化。');
  await unlink(lock);
}

async function writePrivate(file, contents, signal, markCreated) {
  signal?.throwIfAborted();
  const handle = await open(file, 'wx', 0o600);
  markCreated();
  await withCleanup(async () => {
    await handle.writeFile(contents, { signal });
    await handle.sync();
  }, () => handle.close());
}

async function promote(directory, file, snapshot, temporary, signal, beforeCommit) {
  if (beforeCommit) await beforeCommit();
  await verifyDirectory(directory);
  await checkFile(file, snapshot.info);
  signal?.throwIfAborted();
  if (temporary) await rename(temporary, file);
  else if (snapshot.info) await unlink(file);
}

async function saveSnapshot(directory, file, snapshot, baseline, identity, signal, beforeCommit) {
  signal?.throwIfAborted();
  const warning = validate(baseline, identity);
  if (warning === COUNT_LIMIT) throw limitError(warning);
  if (warning) throw new TypeError(warning);
  const data = JSON.stringify(encodeEvidence(baseline)) + '\n';
  if (Buffer.byteLength(data) > MAX_BYTES) throw limitError(SIZE_LIMIT);
  // 验证真正落盘的 JSON，避免对象序列化时改写结构。
  const serializedWarning = validate(decodeEvidence(JSON.parse(data)), identity);
  if (serializedWarning) throw new TypeError(serializedWarning);
  const temporary = file + '.' + randomUUID() + '.tmp';
  await verifyDirectory(directory);
  let created = false;
  await withCleanup(async () => {
    await writePrivate(temporary, data, signal, () => { created = true; });
    await promote(directory, file, snapshot, temporary, signal, beforeCommit);
    created = false;
  }, async () => {
    if (!created) return;
    await verifyDirectory(directory);
    await unlink(temporary).catch(missing);
  });
  return { baseline, info: await fileInfo(file) };
}

export async function withBaseline(identity, { storageHome = homedir(), signal } = {}, task) {
  signal?.throwIfAborted();
  if (typeof task !== 'function') throw new TypeError('基线事务需要回调。');
  identity = normalizeIdentity(identity);
  const directory = await storageDirectory(storageHome, true, signal);
  if (!directory) throw new Error('无法建立基线目录。');
  const file = join(directory.path, identity.key + '.json');
  const lock = file + '.lock';
  const handle = await acquireLock(directory, lock, signal);
  return await withCleanup(async () => {
    await handle.writeFile(String(process.pid) + '\n');
    let snapshot = await readSnapshot(directory, file, identity, signal);
    let active = true;
    let committed = false;
    let pending;
    async function mutate(operation) {
      if (!active) throw new Error('基线事务已结束。');
      if (pending) throw new Error('请先等待前一次基线写入完成。');
      pending = operation();
      try { return await pending; } finally { pending = undefined; }
    }
    return await withCleanup(async () => {
      signal?.throwIfAborted();
      const result = await task({
        baseline: snapshot.baseline,
        warning: snapshot.warning,
        save: (next, beforeCommit) => mutate(async () => {
          snapshot = await saveSnapshot(directory, file, snapshot, next, identity, signal, beforeCommit);
          committed = true;
        }),
        clear: () => mutate(async () => {
          await promote(directory, file, snapshot, null, signal);
          snapshot = { baseline: null, info: null };
          committed = true;
        }),
      });
      if (!committed) signal?.throwIfAborted();
      return result;
    }, async () => {
      active = false;
      if (pending) await pending;
    });
  }, () => releaseLock(directory, lock, handle));
}

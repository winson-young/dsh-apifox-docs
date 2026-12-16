import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const VERSION = 1;
const MAX_BYTES = 64 * 1024;
const MAX_IDS = 50;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const KEY = /^[a-f0-9]{24}$/i;
const SIGNATURE = /^[a-f0-9]{64}$/;
const TIMES = ['lastEventAt', 'lastScanAt', 'cooldownUntil'];
const STATE_FIELDS = ['version', 'projectRoot', 'projectKey', ...TIMES, 'lastError', 'pending', 'notifiedSignature'];
const LEGACY_GROUPS = ['added', 'modified', 'removed'];
const GROUPS = [...LEGACY_GROUPS, 'failed'];
const COUNTS = [...GROUPS, 'changed'];
const LEGACY_COUNTS = [...LEGACY_GROUPS, 'uncertain', 'total'];
const PENDING_FIELDS = ['signature', ...GROUPS, 'summary', 'detectedAt'];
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
  // Keep v1 notification receipts and cooldowns readable across the metrics migration.
  const legacy = !Object.hasOwn(value, 'failed');
  const fields = legacy ? LEGACY_COUNTS : COUNTS;
  if (!signature(digest) || !timestamp(detectedAt) || !hasOnly(summary, fields)) return undefined;
  const pending = { signature: digest, detectedAt, summary: {} };
  let length = 0;
  for (const group of legacy ? LEGACY_GROUPS : GROUPS) {
    const ids = value[group];
    if (!Array.isArray(ids) || ids.length > MAX_IDS - length) return undefined;
    length += ids.length;
    pending[group] = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (!Object.hasOwn(ids, i) || !text(id) || !id.trim()) return undefined;
      pending[group].push(id);
    }
  }
  for (const field of fields) {
    const count = summary[field];
    if (!Number.isSafeInteger(count) || count < 0) return undefined;
    pending.summary[field] = count;
  }
  return pending;
}

function snapshotState(value, identity) {
  if (!record(value)) return { state: null, warning: INVALID_STATE };
  if (value.version !== VERSION) return { state: null, warning: UNSUPPORTED_VERSION };
  if (!hasOnly(value, STATE_FIELDS) || value.projectKey !== identity.key || value.projectRoot !== identity.projectRoot) {
    return { state: null, warning: INVALID_STATE };
  }
  const state = { version: VERSION, projectRoot: identity.projectRoot, projectKey: identity.key };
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

function missing(error) {
  if (error.code !== 'ENOENT') throw error;
  return null;
}

function sameFile(first, second) {
  return first && second && first.dev === second.dev && first.ino === second.ino;
}

function changedFile() {
  return Object.assign(new Error('监听状态文件在操作期间发生变化。'), { code: 'WATCH_STATE_CHANGED' });
}

async function checkedEntry(path, directory) {
  const info = await lstat(path).catch(missing);
  if (!info) return null;
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
    || relative(path, await realpath(path))) throw new Error('监听存储路径无效。');
  return info;
}

async function verifyDirectory({ path, info }) {
  if (!sameFile(info, await checkedEntry(path, true))) throw new Error('监听状态目录在操作期间发生变化。');
}

async function storageDirectory(storageHome, create, signal) {
  signal?.throwIfAborted();
  const home = resolve(storageHome);
  const info = await lstat(home).catch(missing);
  if (!info && !create) return null;
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error('监听存储的用户主目录无效。');
  let directory = { path: await realpath(home), info };
  for (const segment of ['.dsh', 'apifox-docs', 'watch']) {
    signal?.throwIfAborted();
    await verifyDirectory(directory);
    const path = join(directory.path, segment);
    if (create) {
      await mkdir(path, { mode: 0o700 }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
    }
    const next = await checkedEntry(path, true);
    if (!next) return null;
    directory = { path, info: next };
  }
  return directory;
}

async function readSnapshot(directory, file, identity, signal) {
  await verifyDirectory(directory);
  const info = await checkedEntry(file, false);
  if (!info) return { state: null };
  if (info.size > MAX_BYTES) return { state: null, warning: TOO_LARGE };
  signal?.throwIfAborted();
  const handle = await open(file, READ_FLAGS);
  let data;
  try {
    await verifyDirectory(directory);
    const opened = await handle.stat();
    if (!sameFile(info, opened) || !opened.isFile() || opened.nlink !== 1 || opened.size !== info.size
      || opened.mtimeMs !== info.mtimeMs || opened.ctimeMs !== info.ctimeMs) throw changedFile();
    // 多读一个字节，检测 lstat 之后增长的文件，并限制实际读取量。
    const bytes = Buffer.allocUnsafe(info.size + 1);
    let count = 0;
    while (count < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, count, bytes.length - count, count);
      if (bytesRead === 0) break;
      count += bytesRead;
    }
    const after = await handle.stat();
    if (count !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw changedFile();
    data = bytes.subarray(0, count);
  } finally {
    await handle.close();
  }
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    return { state: null, warning: '监听状态内容已损坏。' };
  }
  return snapshotState(parsed, identity);
}

export async function readWatchState(identity, { storageHome = homedir(), signal } = {}) {
  try {
    signal?.throwIfAborted();
    const project = normalizeIdentity(identity);
    if (!project) return { state: null, warning: INVALID_IDENTITY };
    const directory = await storageDirectory(storageHome, false, signal);
    signal?.throwIfAborted();
    if (!directory) return { state: null };
    const file = join(directory.path, project.key + '.json');
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await readSnapshot(directory, file, project, signal);
        signal?.throwIfAborted();
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        if (attempt === 4 || !['WATCH_STATE_CHANGED', 'ENOENT'].includes(error.code)) throw error;
      }
    }
  } catch {
    signal?.throwIfAborted();
    return { state: null, warning: READ_FAILED };
  }
}

async function saveSnapshot(directory, file, data, signal) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  let owned;
  await verifyDirectory(directory);
  await checkedEntry(file, false);
  signal?.throwIfAborted();
  const handle = await open(temporary, 'wx', 0o600);
  let replaced = false;
  try {
    try {
      owned = await handle.stat();
      await verifyDirectory(directory);
      if (!sameFile(owned, await checkedEntry(temporary, false))) throw changedFile();
      if (process.platform !== 'win32') await handle.chmod(0o600);
      await handle.writeFile(data, { signal });
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 0; ; attempt++) {
      await verifyDirectory(directory);
      if (!sameFile(owned, await checkedEntry(temporary, false))) throw changedFile();
      await checkedEntry(file, false);
      signal?.throwIfAborted();
      try {
        await rename(temporary, file);
        replaced = true;
        break;
      } catch (error) {
        // Windows 可能暂时拒绝替换仍在读取的目标文件。
        if (process.platform !== 'win32' || attempt === 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
        await sleep(15, undefined, { signal });
      }
    }
  } finally {
    if (!replaced && owned) {
      await verifyDirectory(directory);
      if (sameFile(owned, await checkedEntry(temporary, false))) await unlink(temporary).catch(missing);
    }
  }
}

export async function writeWatchState(identity, value, { storageHome = homedir(), signal } = {}) {
  try {
    signal?.throwIfAborted();
    const project = normalizeIdentity(identity);
    if (!project) return { warning: INVALID_IDENTITY };
    const { state, warning } = snapshotState(value, project);
    if (warning) return { warning };
    // 序列化前先限制输入字符串总量，再检查转义后实际写入的 UTF-8 字节数。
    let length = state.projectRoot.length + (state.lastError?.length ?? 0);
    for (const group of GROUPS) {
      for (const id of state.pending?.[group] ?? []) length += id.length;
    }
    if (length > MAX_BYTES) return { warning: TOO_LARGE };
    const data = JSON.stringify(state) + '\n';
    if (Buffer.byteLength(data) > MAX_BYTES) return { warning: TOO_LARGE };
    const directory = await storageDirectory(storageHome, true, signal);
    if (!directory) return { warning: WRITE_FAILED };
    const file = join(directory.path, project.key + '.json');
    await saveSnapshot(directory, file, data, signal);
    return {};
  } catch {
    signal?.throwIfAborted();
    return { warning: WRITE_FAILED };
  }
}

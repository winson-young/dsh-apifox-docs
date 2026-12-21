import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const MAX_RECORDS = 200;
const MAX_BYTES = 1024 * 1024;
const MAX_TOKENS = 10_000;
const READ_FLAGS = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const queues = new Map();
const isHash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isAlias = (value) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;

// Construct fresh objects for both directions. Never serialize extra fields or caller-supplied toJSON methods.
function snapshot(record) {
  const { version, sessionKey, scopeKey, lastSignature, lastSummary, lastNotifiedAt, cooldownUntil, tokens, unread } = record ?? {};
  const { added, modified, removed, failed } = lastSummary ?? {};
  if (version !== 1 || !isHash(sessionKey) || !isHash(scopeKey) || (lastSignature !== null && !isHash(lastSignature))
    || ![added, modified, removed, failed, lastNotifiedAt, cooldownUntil].every(isCount)
    || typeof unread !== 'boolean' || !Array.isArray(tokens) || tokens.length > MAX_TOKENS) return null;
  const summary = { added, modified, removed, failed };
  for (const kind of ['localAdded', 'localModified', 'localRemoved', 'reviewRequired']) {
    if (!Object.hasOwn(lastSummary, kind)) continue; // Absent in old receipts means zero.
    if (!isCount(lastSummary[kind])) return null;
    summary[kind] = lastSummary[kind];
  }
  const result = { version, sessionKey, scopeKey, lastSignature, lastSummary: summary, lastNotifiedAt, cooldownUntil, unread };
  for (const field of ['tokens', 'covered']) {
    if (field === 'covered' && !Object.hasOwn(record, field)) continue;
    const values = record[field];
    if (!Array.isArray(values) || values.length > tokens.length) return null;
    const hashes = [];
    const valid = field === 'tokens' ? isHash : isAlias;
    for (let i = 0; i < values.length; i++) {
      if (!valid(values[i])) return null;
      hashes.push(values[i]);
    }
    result[field] = hashes;
  }
  return result;
}

function missing(error) {
  if (error.code !== 'ENOENT') throw error;
  return null;
}

async function entry(path, directory = false) {
  const info = await lstat(path).catch(missing);
  if (!info) return null;
  if ((directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) || relative(path, await realpath(path))) {
    throw new Error('通知存储路径无效。');
  }
  return info;
}

async function directory(home, create) {
  let path = await realpath(home);
  for (const segment of ['.dsh', 'apifox-docs', 'notification-state']) {
    path = join(path, segment);
    if (create) await mkdir(path, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!await entry(path, true)) return null;
  }
  return path;
}

async function load(home, key) {
  const dir = await directory(home, false);
  if (!dir) return null;
  const file = join(dir, key + '.json');
  const info = await entry(file);
  if (!info || info.size > MAX_BYTES) return null;
  // Windows needs write access for futimes. A read-only record still carries valid deduplication state.
  const handle = await open(file, READ_FLAGS | constants.O_RDWR).catch((error) => {
    if (!['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error;
    return open(file, READ_FLAGS | constants.O_RDONLY);
  });
  try {
    const actual = await handle.stat();
    if (!same(info, actual) || actual.nlink !== 1 || actual.size !== info.size) return null;
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) return null;
    const value = snapshot(JSON.parse(bytes.toString('utf8', 0, offset)));
    // Use the open file's mtime for LRU without rewriting the notification or changing its cooldown.
    if (value) {
      const now = new Date();
      await handle.utimes(now, now).catch(() => {});
    }
    return value;
  } finally {
    await handle.close();
  }
}

async function prune(dir, keep, folder) {
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter((item) => item.isFile() && /^[0-9a-f]{64}\.json$/.test(item.name))
    .map((item) => join(dir, item.name));
  if (files.length <= MAX_RECORDS) return;
  const candidates = [];
  for (const file of files) {
    if (file === keep) continue;
    const info = await lstat(file).catch(missing);
    if (info?.isFile() && info.nlink === 1) candidates.push({ file, info });
  }
  candidates.sort((a, b) => a.info.mtimeMs - b.info.mtimeMs);
  const excess = Math.max(0, candidates.length + 1 - MAX_RECORDS);
  for (const { file, info } of candidates.slice(0, excess)) {
    if (!same(folder, await entry(dir, true))) throw new Error('通知存储目录已变更。');
    const current = await entry(file);
    if (same(info, current) && info.mtimeMs === current.mtimeMs) await unlink(file).catch(missing);
  }
}

async function save(home, key, data) {
  const dir = await directory(home, true);
  const folder = await entry(dir, true);
  const file = join(dir, key + '.json');
  await entry(file);
  const temp = file + '.' + randomUUID() + '.tmp';
  const handle = await open(temp, 'wx', 0o600);
  let owned;
  let committed = false;
  async function verify() {
    if (!same(folder, await entry(dir, true)) || !same(owned, await entry(temp))) throw new Error('通知存储已变更。');
  }
  try {
    try {
      owned = await handle.stat();
      await verify();
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 0; ; attempt++) {
      await verify();
      await entry(file);
      try {
        await rename(temp, file);
        committed = true;
        break;
      } catch (error) {
        if (process.platform !== 'win32' || attempt === 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
        await delay(15);
      }
    }
  } finally {
    if (!committed && owned) {
      await verify();
      await unlink(temp).catch(missing);
    }
  }
  await prune(dir, file, folder);
}

// All keys in one store share the eviction budget, including across coordinator instances.
export function createNoticeStore(storageHome = homedir()) {
  const home = resolve(storageHome);
  async function enqueue(action) {
    const task = (queues.get(home) ?? Promise.resolve()).catch(() => {}).then(action);
    queues.set(home, task);
    try { return await task; } finally {
      if (queues.get(home) === task) queues.delete(home);
    }
  }
  async function read(key) {
    if (!isHash(key)) throw new TypeError('通知存储键无效。');
    return enqueue(() => load(home, key)).catch(() => null);
  }
  async function write(key, record) {
    if (!isHash(key)) throw new TypeError('通知存储键无效。');
    const value = snapshot(record);
    if (!value) throw new TypeError('通知记录无效。');
    const data = JSON.stringify(value) + '\n';
    if (Buffer.byteLength(data) > MAX_BYTES) throw new TypeError('通知记录过大。');
    await enqueue(() => save(home, key, data)).catch(() => { throw new Error('无法保存通知状态。'); });
  }
  return { read, write };
}

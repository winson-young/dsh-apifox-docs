import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const DAY = 86_400_000;
const SCOPE_BYTES = 10 * 1024 * 1024;
const GLOBAL_BYTES = 10 * SCOPE_BYTES;
const READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const digest = value => createHash('sha256').update(value).digest('hex');
const missing = error => { if (error.code !== 'ENOENT') throw error; };
const invalid = () => new Error('同步历史文件或目录无效。');
const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;

// One writer per home, including across plugin instances. Global eviction and
// session clears must be ordered with updates in every scope in that home.
const queues = new Map();
async function serialize(home, action) {
  const key = process.platform === 'win32' ? home.toLowerCase() : home;
  const task = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(action);
  queues.set(key, task);
  try { return await task; } finally { if (queues.get(key) === task) queues.delete(key); }
}

async function directory(home, create) {
  let path = await realpath(home);
  for (const part of ['.dsh', 'apifox-docs', 'history']) {
    path = join(path, part);
    if (create) await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const stat = await lstat(path).catch(missing);
    if (!stat && !create) return;
    if (!stat?.isDirectory() || relative(path, await realpath(path))) throw invalid();
  }
  return path;
}

async function fileInfo(path) {
  const stat = await lstat(path).catch(missing);
  if (stat && (!stat.isFile() || stat.nlink !== 1 || relative(path, await realpath(path)))) throw invalid();
  return stat;
}

async function contents(file) {
  const stat = await fileInfo(file);
  if (!stat) return null;
  if (stat.size > SCOPE_BYTES) throw invalid();
  const handle = await open(file, READ);
  try {
    const actual = await handle.stat();
    if (!same(stat, actual) || actual.nlink !== 1 || actual.size !== stat.size) throw invalid();
    const data = await handle.readFile();
    if (data.length !== stat.size) throw invalid();
    return data.toString('utf8');
  } finally { await handle.close(); }
}

async function commit(dir, file, data) {
  const parent = await lstat(dir);
  if (!parent.isDirectory() || relative(dir, await realpath(dir))) throw invalid();
  await fileInfo(file);
  const temp = join(dir, randomUUID() + '.tmp');
  const handle = await open(temp, 'wx', 0o600);
  let owned;
  try {
    try {
      owned = await handle.stat();
      await handle.writeFile(data);
      await handle.sync();
    } finally { await handle.close(); }
    if (!same(parent, await lstat(dir)) || !same(owned, await fileInfo(temp))) throw invalid();
    await fileInfo(file);
    await rename(temp, file);
  } catch (error) {
    if (same(parent, await lstat(dir)) && same(owned, await fileInfo(temp))) await unlink(temp);
    throw error;
  }
}

function scopeFile(scopeKey) {
  if (typeof scopeKey !== 'string' || !scopeKey) throw invalid();
  return digest(scopeKey) + '.jsonl';
}

// A bounded JSONL shard doubles as its own index. Each row is independently
// checksummed. Rebuild the operationId index on load and compact on replacement.
function row(operation, name) {
  const { operationId, scopeKey, startedAt } = operation;
  const time = Date.parse(startedAt);
  if (typeof operationId !== 'string' || !operationId || scopeFile(scopeKey) !== name
    || typeof startedAt !== 'string' || !Number.isFinite(time)) throw invalid();
  const json = JSON.stringify(operation);
  const line = `["${digest(json)}",${json}]\n`;
  return { operation, operationId, time, line, bytes: Buffer.byteLength(line) };
}

function compare(a, b) {
  return b.time - a.time || (a.operationId < b.operationId ? 1 : a.operationId > b.operationId ? -1 : 0);
}

function header(shard) {
  return JSON.stringify({ version: 1, truncated: +shard.truncatedRange, corrupt: +shard.corrupt }) + '\n';
}

async function load(dir, name) {
  const file = join(dir, name);
  const text = await contents(file);
  const shard = { file, rows: new Map(), truncatedRange: false, corrupt: false, dirty: false };
  if (text !== null) {
    const lines = text.split('\n');
    try {
      const meta = JSON.parse(lines[0]);
      if (meta.version !== 1 || ![0, 1].includes(meta.truncated) || ![0, 1].includes(meta.corrupt)) throw invalid();
      shard.truncatedRange = !!meta.truncated;
      shard.corrupt = !!meta.corrupt;
      lines.shift();
    } catch { shard.corrupt = true; }
    for (const line of lines) {
      if (!line) continue;
      try {
        const [, operation] = JSON.parse(line);
        const item = row(operation, name);
        if (item.line !== line + '\n') throw invalid();
        shard.rows.set(item.operationId, item);
      } catch { shard.corrupt = true; }
    }
  }
  shard.bytes = Buffer.byteLength(header(shard));
  for (const item of shard.rows.values()) shard.bytes += item.bytes;
  shard.diskBytes = text === null ? 0 : Buffer.byteLength(text);
  return shard;
}

async function save(dir, shard) {
  if (!shard.dirty) return;
  const text = header(shard) + Array.from(shard.rows.values(), item => item.line).join('');
  await commit(dir, shard.file, text);
}

function evict(shard, item) {
  shard.rows.delete(item.operationId);
  shard.bytes -= item.bytes;
  shard.truncatedRange = true;
  shard.dirty = true;
}

function prune(shard, { cutoff, maxOperations, maxScopeBytes }) {
  const rows = Array.from(shard.rows.values()).sort(compare);
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].time >= cutoff && i < maxOperations && shard.bytes <= maxScopeBytes) break;
    evict(shard, rows[i]);
  }
}

// In the common case stat the other shards only. Decode them for oldest-first
// eviction only if the prospective write crosses the global cap.
async function enforceGlobal(dir, current, limits) {
  let bytes = current.bytes;
  const others = [];
  for (const name of await readdir(dir)) {
    if (!/^[0-9a-f]{64}\.jsonl$/.test(name) || join(dir, name) === current.file) continue;
    const info = await fileInfo(join(dir, name));
    if (info) { bytes += info.size; others.push(name); }
  }
  if (bytes <= limits.maxGlobalBytes) return;
  const shards = [current];
  for (const name of others) {
    const shard = await load(dir, name);
    prune(shard, limits);
    if (shard.bytes !== shard.diskBytes) shard.dirty = true;
    shards.push(shard);
  }
  bytes = shards.reduce((sum, shard) => sum + shard.bytes, 0);
  const candidates = shards.flatMap(shard => Array.from(shard.rows.values(), item => ({ item, shard })));
  // The current write may be the oldest (e.g. delayed journal recovery).
  candidates.sort((a, b) => compare(b.item, a.item));
  for (const { item, shard } of candidates) {
    if (bytes <= limits.maxGlobalBytes) break;
    evict(shard, item);
    bytes -= item.bytes;
  }
  if (bytes > limits.maxGlobalBytes) throw invalid();
  for (const shard of shards.slice(1)) await save(dir, shard);
}

function limit(value, ceiling) {
  if (value === undefined) return ceiling;
  if (!Number.isSafeInteger(value) || value <= 0) throw invalid();
  return Math.min(value, ceiling);
}

export function createHistoryStore({ storageHome = homedir(), now = Date.now,
  maxDays, maxOperations, maxScopeBytes, maxGlobalBytes } = {}) {
  const home = resolve(storageHome);
  const limits = () => ({
    cutoff: Number(now()) - limit(maxDays, 90) * DAY,
    maxOperations: limit(maxOperations, 1000),
    maxScopeBytes: limit(maxScopeBytes, SCOPE_BYTES),
    maxGlobalBytes: limit(maxGlobalBytes, GLOBAL_BYTES),
  });

  async function put(operation) {
    const name = scopeFile(operation.scopeKey);
    let item = row(structuredClone(operation), name);
    return serialize(home, async () => {
      const dir = await directory(home, true);
      const shard = await load(dir, name);
      const previous = shard.rows.get(item.operationId);
      if (previous && previous.operation.sessionIdHash !== item.operation.sessionIdHash) throw invalid();
      const original = previous?.operation;
      if (original && original.status !== 'running') {
        if (item.operation.status === 'running') return;
        // Journal replay cannot rewrite the original outcome or erase evidence.
        if (original.version === 1 && original.summary) {
          const { status, verification } = item.operation;
          if (status !== original.status || !['still-unknown', 'confirmed', 'failed'].includes(verification?.status)) return;
          if (original.verification && (original.verification.status !== 'still-unknown'
            || verification.checkedAt < original.verification.checkedAt)) return;
          item = row({ ...original, verification }, name);
        }
      }
      const cap = limits();
      if (item.bytes + Buffer.byteLength(header(shard)) > Math.min(cap.maxScopeBytes, cap.maxGlobalBytes)) {
        throw new RangeError('单条同步历史超过存储上限。');
      }
      shard.rows.set(item.operationId, item);
      shard.bytes += item.bytes - (previous?.bytes ?? 0);
      shard.dirty = previous?.line !== item.line;
      prune(shard, cap);
      if (shard.bytes !== shard.diskBytes) shard.dirty = true;
      await enforceGlobal(dir, shard, cap);
      await save(dir, shard);
    });
  }

  async function read(scopeKey) {
    const name = scopeFile(scopeKey);
    return serialize(home, async () => {
      const dir = await directory(home, false);
      if (!dir) return { operations: [], truncatedRange: false, corrupt: false };
      const shard = await load(dir, name);
      prune(shard, limits());
      await save(dir, shard);
      const operations = Array.from(shard.rows.values()).sort(compare).map(item => item.operation);
      return { operations, truncatedRange: shard.truncatedRange, corrupt: shard.corrupt };
    });
  }

  async function clear(scopeKey, sessionIdHash) {
    const name = scopeFile(scopeKey);
    return serialize(home, async () => {
      const dir = await directory(home, false);
      if (!dir) return;
      const file = join(dir, name);
      if (sessionIdHash === undefined) {
        if (await fileInfo(file)) await unlink(file);
        return;
      }
      if (typeof sessionIdHash !== 'string' || !sessionIdHash) throw invalid();
      const shard = await load(dir, name);
      for (const [id, item] of shard.rows) {
        if (item.operation.sessionIdHash !== sessionIdHash) continue;
        shard.rows.delete(id);
        shard.dirty = true;
      }
      await save(dir, shard);
    });
  }
  return { put, read, clear };
}

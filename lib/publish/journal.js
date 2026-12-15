import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const PHASES = new Set(['running', 'completed', 'partial', 'cancelled', 'interrupted', 'failed']);
const LIMIT = 4 * 1024 * 1024;
const READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const validCode = (value) => typeof value === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(value);
const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;

function invalid() {
  throw Object.assign(new Error('同步任务记录无效，请核对远端结果。'), { code: 'JOURNAL_INVALID' });
}

function ioError(error) {
  if (error?.code === 'JOURNAL_INVALID') throw error;
  throw Object.assign(new Error('无法读写同步任务记录，请核对远端结果。'), { code: 'JOURNAL_IO' });
}

function checkKey(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{24}$/.test(key)) invalid();
}

// Only process counters and endpoint diagnostics may leave the publish service.
function snapshot(job) {
  const { jobId, phase, total, succeeded, failed, code, failures = [] } = job ?? {};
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
  return { jobId, phase, total, succeeded, failed, ...(code && { code }), failures: items };
}

async function entry(path, directory = false) {
  const info = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!info) return null;
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
    || relative(path, await realpath(path))) invalid();
  return info;
}

async function directory(home, create) {
  let path = await realpath(resolve(home));
  for (const segment of ['.dsh', 'apifox-docs', 'publish']) {
    path = join(path, segment);
    if (create) await mkdir(path, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!await entry(path, true)) {
      if (create) invalid();
      return null;
    }
  }
  return path;
}

async function load(home, key) {
  const dir = await directory(home, false);
  if (!dir) return null;
  const file = join(dir, key + '.json');
  const info = await entry(file);
  if (!info) return null;
  if (info.size > LIMIT) invalid();
  const handle = await open(file, READ);
  let data;
  try {
    const actual = await handle.stat();
    if (!same(info, actual) || actual.nlink !== 1 || actual.size !== info.size) invalid();
    data = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) invalid();
  } finally {
    await handle.close();
  }
  let record;
  try {
    record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, info.size)));
  } catch { invalid(); }
  if (record?.key !== key || record.version !== 1) invalid();
  const job = snapshot(record.job);
  // A live task is held in memory. A disk-only task needs manual review after restart.
  return job.phase === 'running' ? { ...job, phase: 'interrupted', code: 'INTERRUPTED' } : job;
}

async function commit(home, key, data) {
  const dir = await directory(home, true);
  const folder = await entry(dir, true);
  const file = join(dir, key + '.json');
  await entry(file);
  const temp = file + '.' + randomUUID() + '.tmp';
  const handle = await open(temp, 'wx', 0o600);
  let owned;
  let committed = false;
  try {
    try {
      owned = await handle.stat();
      if (!same(folder, await entry(dir, true)) || !same(owned, await entry(temp))) invalid();
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 0; ; attempt++) {
      if (!same(folder, await entry(dir, true)) || !same(owned, await entry(temp))) invalid();
      await entry(file);
      try {
        await rename(temp, file);
        committed = true;
        break;
      } catch (error) {
        if (process.platform !== 'win32' || attempt === 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
        await delay(15);
      }
    }
  } finally {
    if (!committed && same(folder, await entry(dir, true)) && same(owned, await entry(temp))) await unlink(temp);
  }
}

export function createJournal({ storageHome = homedir() } = {}) {
  const writes = new Map();
  async function read(key) {
    checkKey(key);
    await writes.get(key)?.catch(() => {});
    return load(storageHome, key).catch(ioError);
  }
  async function write(key, job) {
    checkKey(key);
    const data = JSON.stringify({ version: 1, key, job: snapshot(job) }) + '\n';
    if (Buffer.byteLength(data) > LIMIT) invalid();
    const previous = writes.get(key) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(() => commit(storageHome, key, data)).catch(ioError);
    writes.set(key, task);
    try { await task; } finally {
      if (writes.get(key) === task) writes.delete(key);
    }
  }
  return { read, write };
}

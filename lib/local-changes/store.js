import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const MAX_BYTES = 32 * 1024 * 1024;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const fields = ['version', 'scopeKey', 'parserVersion', 'startedAt', 'epoch', 'state', 'legacy'];
const plain = (v) => v != null && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;
const unchanged = (a, b) => a === b || same(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

function check(ok) {
  if (!ok) throw new Error('本地观测记录或存储路径无效。');
}

function checkSize(size) {
  if (size > MAX_BYTES) throw Object.assign(new Error('本地观测记录超过 32 MiB。'), { code: 'LOCAL_LIMIT' });
}

function validate(key, record) {
  check(plain(record) && Object.keys(record).every((k) => fields.includes(k)));
  const { version, scopeKey, parserVersion, startedAt, epoch, state, legacy } = record;
  check(version === 1 && scopeKey === key && positive(parserVersion) && positive(epoch)
    && typeof startedAt === 'string' && Number.isFinite(Date.parse(startedAt)) && new Date(startedAt).toISOString() === startedAt
    && plain(state) && Object.keys(state).every((k) => k === 'observations' || k === 'pending')
    && plain(state.observations) && plain(state.pending) && plain(legacy));
  return record;
}

function missing(error) {
  if (error.code !== 'ENOENT') throw error;
  return null;
}

async function entry(path, directory = false) {
  const info = await lstat(path).catch(missing);
  if (!info) return null;
  check(directory ? info.isDirectory() : info.isFile() && info.nlink === 1);
  check(!relative(path, await realpath(path)));
  return info;
}

async function directory(home, create) {
  const root = resolve(home);
  let info = await lstat(root).catch(missing);
  if (!info && !create) return null;
  check(info?.isDirectory());
  let path = await realpath(root);
  for (const segment of ['.dsh', 'apifox-docs', 'local-observations']) {
    check(same(info, await entry(path, true)));
    path = join(path, segment);
    if (create) await mkdir(path, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    info = await entry(path, true);
    if (!info && !create) return null;
    check(info);
  }
  return { path, info };
}

async function snapshot(file, key) {
  const info = await entry(file);
  if (!info) return { record: null, info };
  checkSize(info.size);
  const handle = await open(file, READ_FLAGS);
  let bytes;
  try {
    const actual = await handle.stat();
    check(actual.isFile() && actual.nlink === 1 && unchanged(info, actual));
    bytes = Buffer.allocUnsafe(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      check(bytesRead);
      offset += bytesRead;
    }
    check(unchanged(info, await handle.stat()));
  } finally {
    await handle.close();
  }
  const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  return { record: validate(key, record), info };
}

async function replace(dir, file, previous, data, isCurrent) {
  const temp = file + '.' + randomUUID() + '.tmp';
  const verifyDir = async () => check(same(dir.info, await entry(dir.path, true)));
  await verifyDir();
  const handle = await open(temp, 'wx', 0o600);
  let owned;
  let committed = false;
  try {
    try {
      owned = await handle.stat();
      await verifyDir();
      check(same(owned, await entry(temp)));
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 0; ; attempt++) {
      // 检查目标可能涉及异步操作，之后仍须确认目录及新旧文件未被替换。
      if (!await isCurrent()) return false;
      await verifyDir();
      const ready = await entry(temp);
      check(same(owned, ready) && ready.size === Buffer.byteLength(data));
      check(unchanged(previous, await entry(file)));
      try {
        await rename(temp, file);
        committed = true;
        return true;
      } catch (error) {
        if (process.platform !== 'win32' || attempt === 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
        await delay(15);
      }
    }
  } finally {
    if (!committed && owned) {
      await verifyDir();
      if (same(owned, await entry(temp))) await unlink(temp);
    }
  }
}

async function access(key, action) {
  try {
    check(typeof key === 'string' && /^[0-9a-f]{64}$/.test(key));
    return await action();
  } catch (error) {
    if (error?.code === 'LOCAL_LIMIT') throw error;
    throw Object.assign(new Error('本地观测记录损坏或无法读写，已停止更新。'), { code: 'LOCAL_STORAGE' });
  }
}

export function createLocalStore({ storageHome = homedir() } = {}) {
  async function read(key) {
    return access(key, async () => {
      const dir = await directory(storageHome, false);
      if (!dir) return null;
      return (await snapshot(join(dir.path, key + '.json'), key)).record;
    });
  }

  async function write(key, record, isCurrent = () => true) {
    return access(key, async () => {
      const current = isCurrent();
      if (!(typeof current === 'boolean' ? current : await current)) return false;
      const data = JSON.stringify(validate(key, record)) + '\n';
      checkSize(Buffer.byteLength(data));
      validate(key, JSON.parse(data));
      const dir = await directory(storageHome, true);
      const file = join(dir.path, key + '.json');
      // 旧记录可能含有未处理项：损坏或超限必须降级，不能当成首次建档。
      const { info } = await snapshot(file, key);
      return replace(dir, file, info, data, isCurrent);
    });
  }

  return { read, write };
}

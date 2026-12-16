import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const MAX_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRIES = 5000;
export const digest = data => createHash('sha256').update(data).digest();
const missing = error => { if (error.code !== 'ENOENT') throw error; };
const writers = new Map();
const parts = ['.dsh', 'apifox-docs', 'cache'];

// A clear or a newer scan fences off every unfinished writer for this root.
// The queued critical section also orders a rename already in flight before clear.
export function generation(storageHome = homedir(), root) {
  const home = resolve(storageHome);
  const name = digest(root).toString('hex') + '.bin';
  const key = join(home, ...parts, name);
  const token = { tail: writers.get(key)?.tail ?? Promise.resolve() };
  writers.set(key, token);
  const current = () => writers.get(key) === token;
  return {
    async write(operation) {
      if (!current()) return;
      const previous = token.tail;
      let release;
      token.tail = new Promise(done => { release = done; });
      try {
        await previous;
        if (current()) return await operation(current);
      } finally { release(); }
    },
    close() { if (current()) writers.delete(key); },
    async file(create) {
      const base = await realpath(home);
      if (!(await lstat(home)).isDirectory()) throw new Error('无效的缓存主目录。');
      const sub = relative(root, join(base, ...parts));
      if (sub !== '..' && !sub.startsWith('..' + sep) && !isAbsolute(sub)) throw new Error('不能在扫描目录内存放缓存。');
      let path = base;
      for (const part of parts) {
        path = join(path, part);
        if (create) await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
        if (!(await lstat(path)).isDirectory() || relative(path, await realpath(path))) throw new Error('无效的扫描缓存目录。');
      }
      return join(path, name);
    },
  };
}

async function revision(file) {
  const stat = await lstat(file, { bigint: true }).catch(missing);
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1n || relative(file, await realpath(file))) throw new Error('无效的扫描缓存文件。');
  return stat;
}

function same(a, b) {
  return a === b || (a && b && a.dev === b.dev && a.ino === b.ino && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs);
}

// Snapshot layout: SHA-256 of the payload, profile hash, then length-framed fragments.
// A single atomic replacement keeps the manifest and all its entries together.
export async function readSnapshot(file, profile, signal) {
  const before = await revision(file);
  const empty = { before, entries: new Map() };
  if (!before || before.size < 64n || before.size > MAX_BYTES) return empty;
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!same(before, await handle.stat({ bigint: true }))) return empty;
    const bytes = Buffer.allocUnsafe(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) return empty;
      offset += bytesRead;
    }
    if (!bytes.subarray(32, 64).equals(profile) || !bytes.subarray(0, 32).equals(digest(bytes.subarray(32)))) return empty;
    const entries = new Map();
    for (let pos = 64; pos < bytes.length;) {
      if (entries.size >= MAX_ENTRIES || pos + 36 > bytes.length) return empty;
      const length = bytes.readUInt32BE(pos);
      if (length < 64 || length > bytes.length - pos) return empty;
      const id = bytes.toString('hex', pos + 4, pos + 36);
      if (entries.has(id)) return empty;
      entries.set(id, bytes.subarray(pos, pos + length));
      pos += length;
    }
    return { before, entries };
  } finally { await handle.close(); }
}

export async function replaceSnapshot(file, before, profile, fragments, valid) {
  const hash = createHash('sha256').update(profile);
  for (const entry of fragments) hash.update(entry);
  // Exclusive temp file serializes independent processes without blocking a scan.
  const temp = file + '.tmp';
  const stale = await revision(temp);
  if (stale && Date.now() - Number(stale.mtimeMs) > 3600_000) await unlink(temp);
  const handle = await open(temp, 'wx', 0o600);
  let published = false;
  try {
    try {
      if (!same(before, await revision(file)) || !valid()) return;
      await handle.writeFile(Buffer.concat([hash.digest(), profile, ...fragments]));
    } finally { await handle.close(); }
    if (same(before, await revision(file)) && valid()) {
      await rename(temp, file);
      published = true;
    }
  } finally { if (!published) await unlink(temp).catch(missing); }
}

export async function clearScanCache(storageHome, projectRoot) {
  const writer = generation(storageHome, await realpath(projectRoot));
  try {
    return await writer.write(async () => {
      const file = await writer.file(false).catch(missing);
      if (!file || !await revision(file)) return false;
      await unlink(file);
      return true;
    });
  } finally { writer.close(); }
}

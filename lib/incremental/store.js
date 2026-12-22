import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { databasePath, withStore } from '../sqlite.js';

export const MAX_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRIES = 5000;
export const digest = data => createHash('sha256').update(data).digest();
const table = 'scan_cache';
const writers = new Map();

// A clear or a newer scan fences off every unfinished writer for this root.
// Across processes, publication also checks the row revision under the SQLite write lock.
export function generation(storageHome = homedir(), root) {
  const home = resolve(storageHome);
  const key = digest(root).toString('hex');
  const id = databasePath(home) + '\0' + key;
  const token = Symbol();
  let location;
  writers.set(id, token);
  const current = () => writers.get(id) === token;
  return {
    key, current,
    close() { if (current()) writers.delete(id); },
    get home() {
      if (!lstatSync(home).isDirectory()) throw new Error('无效的缓存主目录。');
      const base = realpathSync(home);
      if (location && location !== base) throw new Error('扫描缓存位置已变化。');
      location = base;
      const sub = relative(root, databasePath(base));
      if (sub !== '..' && !sub.startsWith('..' + sep) && !isAbsolute(sub)) throw new Error('不能在扫描目录内存放缓存。');
      return base;
    },
  };
}

// One BLOB per root: SHA-256 of the payload, profile hash, then length-framed fragments.
export function readSnapshot({ home, key }, profile, signal) {
  signal?.throwIfAborted();
  const { before, bytes } = withStore(home, false, store => {
    const row = store.stat(table, key);
    const bytes = row && row.size >= 64 && row.size <= MAX_BYTES ? store.get(table, key).value : undefined;
    return { before: row?.revision, bytes };
  });
  const empty = { before, entries: new Map() };
  if (!Buffer.isBuffer(bytes) || !bytes.subarray(32, 64).equals(profile)
    || !bytes.subarray(0, 32).equals(digest(bytes.subarray(32)))) return empty;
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
}

export function replaceSnapshot(writer, before, profile, fragments, valid) {
  if (!writer.current() || !valid() || (!fragments && !before)) return;
  const bytes = fragments && Buffer.concat([Buffer.alloc(32), profile, ...fragments]);
  if (bytes) digest(bytes.subarray(32)).copy(bytes);
  withStore(writer.home, true, store => {
    if (store.stat(table, writer.key)?.revision !== before) return;
    if (bytes) store.put(table, writer.key, bytes);
    else store.remove(table, writer.key);
  });
}

export async function clearScanCache(storageHome, projectRoot) {
  const writer = generation(storageHome, await realpath(projectRoot));
  try {
    const { home, key } = writer;
    if (!withStore(home, false, store => store.stat(table, key))) return false;
    return withStore(home, true, store => store.remove(table, key));
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  } finally { writer.close(); }
}

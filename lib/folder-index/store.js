import { withStore } from '../sqlite.js';

const table = 'folder_index';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_TARGETS = 128;
const positive = value => Number.isSafeInteger(value) && value > 0;

export function targetKey({ projectId, branchId, moduleId }) {
  if (!positive(projectId) || (branchId !== undefined && !positive(branchId))
    || (moduleId !== undefined && !positive(moduleId))) {
    throw new TypeError('无效的目录索引目标。');
  }
  return `${projectId}:${branchId ?? 0}:${moduleId ?? 0}`;
}

function checkSize(bytes) {
  if (bytes > MAX_BYTES) throw Object.assign(new RangeError('目录索引超过 8 MiB。'), { code: 'STORAGE_LIMIT' });
}

function checkMetadata({ revision, updatedAt }) {
  if (!positive(updatedAt) || typeof revision !== 'string'
    || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(revision)) {
    throw new Error('目录索引元数据无效。');
  }
}

export function readFolderIndex(storageHome, target) {
  const key = targetKey(target);
  const row = withStore(storageHome, false, store => store.get(table, key, MAX_BYTES));
  if (!row) return;
  checkMetadata(row);
  if (typeof row.value !== 'string') throw new Error('目录索引不是文本。');
  return { value: row.value, revision: row.revision, updatedAt: row.updatedAt };
}

export function saveFolderIndex(storageHome, target, value, expectedRevision) {
  const key = targetKey(target);
  if (typeof value !== 'string' || !value.isWellFormed()) throw new TypeError('目录索引必须为 UTF-8 文本。');
  const bytes = Buffer.byteLength(value);
  checkSize(bytes);
  return withStore(storageHome, true, store => {
    const current = store.stat(table, key);
    if (current?.revision !== expectedRevision) return false;
    if (current) {
      checkMetadata(current);
      checkSize(current.size);
    }
    // Reserve the new value first; the other targets are sorted newest first, without loading their bodies.
    let count = 1, total = bytes;
    for (const row of store.list(table)) {
      if (row.key === key) continue;
      total += row.size;
      if (++count > MAX_TARGETS || total > MAX_TOTAL_BYTES) store.remove(table, row.key);
    }
    store.put(table, key, value);
    return true;
  });
}

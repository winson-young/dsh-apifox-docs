import { withStore } from '../sqlite.js';
import { normalizeName } from './score.js';

const TABLE = 'match_history';
const MAX_BYTES = 1024 * 1024;
const validKey = key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key);

function readRecord(store, key) {
  const row = store.get(TABLE, key, MAX_BYTES);
  if (!row) return;
  const record = typeof row.value === 'string' && JSON.parse(row.value);
  if (record?.source !== 'directory' || !Number.isSafeInteger(record.projectId) || record.projectId <= 0
    || typeof record.name !== 'string' || !Number.isFinite(Date.parse(record.confirmedAt))) {
    throw new Error('无效的项目推荐历史。');
  }
  return { projectId: record.projectId };
}

export function createMatchHistory(home) {
  async function read(key, signal) {
    signal?.throwIfAborted();
    if (!validKey(key)) return;
    try {
      return withStore(home, false, store => readRecord(store, key));
    } catch {
      signal?.throwIfAborted();
    }
  }

  // A preference is optional. Storage failure must never invalidate a committed binding.
  async function remember({ rootKey, projectId, projectName, updatedAt }) {
    if (!validKey(rootKey) || !Number.isSafeInteger(projectId) || projectId <= 0) return;
    try {
      const record = { projectId, name: normalizeName(projectName), confirmedAt: updatedAt, source: 'directory' };
      const data = JSON.stringify(record);
      const at = Date.parse(updatedAt);
      if (Buffer.byteLength(data) > MAX_BYTES || !Number.isFinite(at)) return;
      withStore(home, true, store => {
        readRecord(store, rootKey);
        store.put(TABLE, rootKey, data, at);
      });
    } catch {}
  }

  return { read, remember };
}

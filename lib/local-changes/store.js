import { withStore } from '../sqlite.js';

const table = 'local_observations';
const MAX_BYTES = 32 * 1024 * 1024;
const fields = ['version', 'scopeKey', 'parserVersion', 'startedAt', 'epoch', 'state'];
const plain = (v) => v != null && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const positive = (v) => Number.isSafeInteger(v) && v > 0;

function check(ok) {
  if (!ok) throw new Error('本地观测记录无效。');
}

function validate(key, record) {
  check(plain(record) && Object.keys(record).every((k) => fields.includes(k)));
  const { version, scopeKey, parserVersion, startedAt, epoch, state } = record;
  check(version === 1 && scopeKey === key && positive(parserVersion) && positive(epoch)
    && typeof startedAt === 'string' && Number.isFinite(Date.parse(startedAt)) && new Date(startedAt).toISOString() === startedAt
    && plain(state) && Object.keys(state).every((k) => k === 'observations' || k === 'pending')
    && plain(state.observations) && plain(state.pending));
  return record;
}

async function access(key, action) {
  try {
    check(typeof key === 'string' && /^[0-9a-f]{64}$/.test(key));
    return await action();
  } catch (error) {
    if (error?.code === 'STORAGE_LIMIT') {
      throw Object.assign(new Error('本地观测记录超过 32 MiB。'), { code: 'LOCAL_LIMIT' });
    }
    throw Object.assign(new Error('本地观测记录损坏或无法读写，已停止更新。'), { code: 'LOCAL_STORAGE' });
  }
}

export function createLocalStore({ storageHome } = {}) {
  // Track the exact snapshot used for a scan or dismissal, without persisting its revision.
  const revisions = new WeakMap();

  function snapshot(key) {
    const row = withStore(storageHome, false, store => store.get(table, key, MAX_BYTES));
    if (!row) return null;
    check(typeof row.value === 'string');
    const record = validate(key, JSON.parse(row.value));
    revisions.set(record, row.revision);
    return record;
  }

  function read(key) {
    return access(key, () => snapshot(key));
  }

  function write(key, record, isCurrent = () => true, previous) {
    return access(key, async () => {
      const current = isCurrent();
      if (!(typeof current === 'boolean' ? current : await current)) return false;
      const data = JSON.stringify(validate(key, record));
      if (Buffer.byteLength(data) > MAX_BYTES) throw Object.assign(new Error(), { code: 'STORAGE_LIMIT' });
      validate(key, JSON.parse(data));
      if (previous === undefined) previous = snapshot(key);
      check(previous === null || revisions.has(previous));
      const expected = revisions.get(previous);
      if (!await isCurrent()) return false;
      return withStore(storageHome, true, store => {
        check(store.stat(table, key)?.revision === expected);
        store.put(table, key, data);
        return true;
      });
    });
  }

  return { read, write };
}

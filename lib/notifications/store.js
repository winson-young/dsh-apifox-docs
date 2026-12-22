import { withStore } from '../sqlite.js';

const MAX_RECORDS = 200;
const MAX_BYTES = 1024 * 1024;
const MAX_TOKENS = 10_000;
const TABLE = 'notifications';
const isHash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isAlias = (value) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

// Construct fresh objects for both directions. Never serialize extra fields or caller-supplied toJSON methods.
function snapshot(record) {
  const { version, sessionKey, scopeKey, lastSummary, lastNotifiedAt, cooldownUntil, tokens, covered, queued, unread } = record ?? {};
  const { added, modified, removed, failed } = lastSummary ?? {};
  if (version !== 1 || !isHash(sessionKey) || !isHash(scopeKey)
    || ![added, modified, removed, failed, lastNotifiedAt, cooldownUntil].every(isCount)
    || typeof unread !== 'boolean' || typeof queued !== 'string'
    || !Array.isArray(tokens) || tokens.length > MAX_TOKENS
    || !Array.isArray(covered) || covered.length > tokens.length) return null;
  // Empty when nothing awaits delivery; otherwise one flag per token and covered alias.
  if (queued && (!unread || queued.length !== tokens.length + covered.length
    || /[^01]/.test(queued) || !queued.includes('1'))) return null;
  const summary = { added, modified, removed, failed };
  for (const kind of ['localAdded', 'localModified', 'localRemoved', 'reviewRequired']) {
    if (!Object.hasOwn(lastSummary, kind)) continue;
    if (!isCount(lastSummary[kind])) return null;
    summary[kind] = lastSummary[kind];
  }
  const result = { version, sessionKey, scopeKey, lastSummary: summary, lastNotifiedAt, cooldownUntil, unread, queued };
  for (const [field, values, valid] of [['tokens', tokens, isHash], ['covered', covered, isAlias]]) {
    const hashes = [];
    for (let i = 0; i < values.length; i++) {
      if (!valid(values[i])) return null;
      hashes.push(values[i]);
    }
    result[field] = hashes;
  }
  return result;
}

// Keep LRU order deterministic even when several transactions share one millisecond.
function nextTime(rows) {
  return Math.max(Date.now(), (rows[0]?.updatedAt ?? 0) + 1);
}

export function createNoticeStore(storageHome) {
  async function read(key) {
    if (!isHash(key)) throw new TypeError('通知存储键无效。');
    let row, value;
    try {
      row = withStore(storageHome, false, (store) => store.get(TABLE, key, MAX_BYTES));
      if (typeof row?.value !== 'string') return null;
      value = snapshot(JSON.parse(row.value));
    } catch { return null; }
    if (!value) return null;
    // A read-only database still carries valid cooldown state. Never touch a newer receipt.
    try {
      withStore(storageHome, true, (store) => {
        const rows = store.list(TABLE);
        if (rows[0]?.key !== key && rows.some((r) => r.key === key && r.revision === row.revision)) {
          store.touch(TABLE, key, nextTime(rows));
        }
      });
    } catch { /* LRU is best effort. */ }
    return value;
  }

  async function write(key, record) {
    if (!isHash(key)) throw new TypeError('通知存储键无效。');
    const value = snapshot(record);
    if (!value) throw new TypeError('通知记录无效。');
    const data = JSON.stringify(value);
    if (Buffer.byteLength(data) > MAX_BYTES) throw new TypeError('通知记录过大。');
    try {
      withStore(storageHome, true, (store) => {
        const rows = store.list(TABLE);
        store.put(TABLE, key, data, nextTime(rows));
        for (const row of rows.filter((entry) => entry.key !== key).slice(MAX_RECORDS - 1)) {
          store.remove(TABLE, row.key);
        }
      });
    } catch { throw new Error('无法保存通知状态。'); }
  }
  return { read, write };
}

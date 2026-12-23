import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { withStore } from '../sqlite.js';
import { operationLive, trackOperation } from '../publish/ownership.js';
import { checkDestinations, withFolderChecks } from './operation.js';

const DAY = 86_400_000;
const SCOPE_BYTES = 10 * 1024 * 1024;
const GLOBAL_BYTES = 10 * SCOPE_BYTES;
const digest = value => createHash('sha256').update(value).digest('hex');
const invalid = () => new Error('同步历史记录无效。');

// Each scope has one independently checksummed row per operation. The prefix
// itself is reserved for a persistent marker, even when the last row expires.
function prefix(scopeKey) {
  if (typeof scopeKey !== 'string' || !scopeKey) throw invalid();
  return digest(scopeKey) + ':';
}

function encode(operation) {
  const { version, summary, operationId, scopeKey, startedAt } = operation;
  const updatedAt = Date.parse(startedAt);
  if (version !== 1 || !summary || typeof summary !== 'object' || Array.isArray(summary)
    || typeof operationId !== 'string' || !operationId
    || typeof startedAt !== 'string' || !Number.isFinite(updatedAt)) throw invalid();
  checkDestinations(operation);
  const value = JSON.stringify({ checksum: digest(JSON.stringify(operation)), operation });
  return { key: prefix(scopeKey) + operationId, updatedAt, value };
}

function decode(row) {
  if (typeof row.value !== 'string') throw invalid();
  const { operation } = JSON.parse(row.value);
  const expected = encode(operation);
  if (expected.key !== row.key || expected.updatedAt !== row.updatedAt || expected.value !== row.value) throw invalid();
  return operation;
}

const marker = 'truncated';
const prefixLength = 65; // SHA-256 hex + colon
function newest(a, b) {
  const left = a.key.slice(prefixLength), right = b.key.slice(prefixLength);
  return b.updatedAt - a.updatedAt || (left < right ? 1 : left > right ? -1 : 0);
}
const size = rows => rows.reduce((sum, row) => sum + row.size, 0);

function prune(store, rows, cap, global = false) {
  let bytes = size(rows);
  const limit = global ? cap.maxGlobalBytes : cap.maxScopeBytes;
  const markers = new Set(rows.filter(row => row.key.length === prefixLength).map(row => row.key));
  const operations = rows.filter(row => row.key.length > prefixLength).sort(newest);
  for (let i = operations.length - 1; i >= 0; i--) {
    const row = operations[i];
    if (bytes <= limit && (global || (row.updatedAt >= cap.cutoff && i < cap.maxOperations))) break;
    if (row.size > SCOPE_BYTES) throw invalid();
    const scope = row.key.slice(0, prefixLength);
    store.remove('history', row.key);
    bytes -= row.size;
    if (!markers.has(scope)) {
      store.put('history', scope, marker);
      markers.add(scope);
      bytes += marker.length;
    }
  }
  if (bytes > limit) throw invalid();
}

function enforceLimits(store, scope, cap) {
  const rows = store.list('history');
  if (size(rows) <= cap.maxGlobalBytes) {
    prune(store, rows.filter(row => row.key.startsWith(scope)), cap);
    return;
  }
  // Apply all per-scope limits before choosing the oldest global victims.
  const scopes = Map.groupBy(rows, row => row.key.slice(0, prefixLength));
  for (const group of scopes.values()) prune(store, group, cap);
  const remaining = store.list('history');
  if (size(remaining) > cap.maxGlobalBytes) prune(store, remaining, cap, true);
}

function limit(value, ceiling) {
  if (value === undefined) return ceiling;
  if (!Number.isSafeInteger(value) || value <= 0) throw invalid();
  return Math.min(value, ceiling);
}

export function createHistoryStore({ storageHome, now = Date.now,
  maxDays, maxOperations, maxScopeBytes, maxGlobalBytes } = {}) {
  const limits = () => ({
    cutoff: Number(now()) - limit(maxDays, 90) * DAY,
    maxOperations: limit(maxOperations, 1000),
    maxScopeBytes: limit(maxScopeBytes, SCOPE_BYTES),
    maxGlobalBytes: limit(maxGlobalBytes, GLOBAL_BYTES),
  });

  function save(store, item, scope, cap) {
    if (Buffer.byteLength(item.value) + marker.length > Math.min(cap.maxScopeBytes, cap.maxGlobalBytes)) {
      throw new RangeError('单条同步历史超过存储上限。');
    }
    store.put('history', item.key, item.value, item.updatedAt);
    enforceLimits(store, scope, cap);
  }

  async function put(operation) {
    const scope = prefix(operation.scopeKey);
    const cap = limits();
    let item = encode(operation);
    withStore(storageHome, true, store => {
      const previous = store.get('history', item.key, SCOPE_BYTES);
      const original = previous && decode(previous);
      if (original && original.sessionIdHash !== operation.sessionIdHash) throw invalid();
      if (original && original.status !== 'running') {
        // Journal replay cannot rewrite the original outcome or erase evidence.
        const { status, verification } = operation;
        if (status !== original.status || !['still-unknown', 'confirmed', 'failed'].includes(verification?.status)) return;
        if (original.verification && (original.verification.status !== 'still-unknown'
          || verification.checkedAt < original.verification.checkedAt)) return;
        item = encode({ ...original, verification });
      }
      save(store, item, scope, cap);
    });
  }

  // Never revive a cleared row or overwrite another observation. Concurrent verification is independent.
  async function saveFolderChecks(expected, checks) {
    const scope = prefix(expected.scopeKey);
    return withStore(storageHome, true, store => {
      const row = store.get('history', scope + expected.operationId, SCOPE_BYTES);
      if (!row) return null;
      const current = decode(row);
      if (current.status === 'running' || !isDeepStrictEqual({ ...current, verification: undefined },
        { ...expected, verification: undefined })) return null;
      const updated = withFolderChecks(current, checks);
      save(store, encode(updated), scope, limits());
      if (!store.get('history', row.key, SCOPE_BYTES)) throw invalid();
      return updated;
    });
  }

  async function read(scopeKey) {
    const scope = prefix(scopeKey);
    const cap = limits();
    function snapshot(store, write) {
      let rows = store.list('history', scope);
      const operations = rows.filter(row => row.key !== scope);
      if (operations.length > cap.maxOperations || operations.some(row => row.updatedAt < cap.cutoff)
        || size(rows) > cap.maxScopeBytes) {
        if (!write) return null;
        prune(store, rows, cap);
        rows = store.list('history', scope);
      }
      const result = { operations: [], truncatedRange: false, corrupt: false };
      for (const { key } of rows.sort(newest)) {
        const row = store.get('history', key);
        if (key === scope) {
          result.truncatedRange = row.value === marker;
          result.corrupt ||= !result.truncatedRange;
        } else {
          let operation;
          try { operation = decode(row); } catch { result.corrupt = true; continue; }
          result.operations.push(operation);
          if (operation.status === 'running' && operationLive(store, scopeKey, operation.operationId)) {
            (result.live ??= new Set()).add(operation.operationId);
          }
        }
      }
      return result;
    }
    // Re-read under the writer lock only if expiry or tighter limits require pruning.
    return withStore(storageHome, false, store => snapshot(store, false))
      ?? withStore(storageHome, true, store => snapshot(store, true));
  }

  async function clear(scopeKey, sessionIdHash) {
    if (typeof sessionIdHash !== 'string' || !sessionIdHash) throw invalid();
    const scope = prefix(scopeKey);
    withStore(storageHome, true, store => {
      for (const { key } of store.list('history', scope)) {
        if (key === scope) continue;
        const row = store.get('history', key, SCOPE_BYTES);
        let operation;
        try { operation = decode(row); } catch { continue; }
        if (operation.sessionIdHash !== sessionIdHash) continue;
        if (operation.status === 'running' && operationLive(store, scopeKey, operation.operationId)) {
          throw Object.assign(new Error('同步仍在运行。'), { code: 'SYNC_BUSY' });
        }
        store.remove('history', key);
      }
    });
  }
  const track = (scopeKey, id) => trackOperation(storageHome, scopeKey, id);
  return { put, read, clear, track, saveFolderChecks };
}

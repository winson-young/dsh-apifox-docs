import { readBaseline } from '../baseline.js';
import { isRevision } from '../session-preferences.js';
import { createHistoryStore } from './store.js';
import { checkEvidence, kinds, makeOperation, sessionHash, statuses, updateOperation, withFolderChecks } from './operation.js';

const invalid = { ok: false, code: 'INVALID_TARGET' };
const failed = { ok: false, code: 'STORAGE_ERROR' };
const stamp = (row) => `${row.startedAt}|${row.operationId}`;
const validFilter = (values, allowed) => Array.isArray(values) && values.length <= allowed.length && values.every((v) => allowed.includes(v));

function summarize(matches) {
  const totals = { operations: matches.length, succeededItems: 0, failedItems: 0, uncertainItems: 0 };
  for (const { summary } of matches) {
    totals.succeededItems += summary.succeeded;
    totals.failedItems += summary.failed;
    totals.uncertainItems += summary.uncertain;
  }
  return totals;
}

function page(method, args, operations) {
  const { kind = [], status = [], limit = 20, cursor, offset, from, to } = args;
  if (!validFilter(kind, kinds) || !validFilter(status, statuses) || !Number.isInteger(limit) || limit < 1 || limit > 100
    || (offset !== undefined && (method !== 'historyList' || cursor != null || !Number.isSafeInteger(offset) || offset < 0))
    || [from, to].some((v) => v != null && (typeof v !== 'string' || !Number.isFinite(Date.parse(v))))
    || Date.parse(from) > Date.parse(to)
    || (cursor != null && (typeof cursor !== 'string' || cursor.length !== 61 || cursor[24] !== '|'
      || !Number.isFinite(Date.parse(cursor.slice(0, 24))) || !isRevision(cursor.slice(25))))) return invalid;
  const matches = operations.filter((row) => (!kind.length || kind.includes(row.kind)) && (!status.length || status.includes(row.status))
    && (from == null || Date.parse(row.startedAt) >= Date.parse(from)) && (to == null || Date.parse(row.startedAt) <= Date.parse(to)));
  if (method === 'historySummarize') return { ok: true, ...summarize(matches) };
  const remaining = cursor ? matches.filter((row) => stamp(row) < cursor) : matches;
  const start = offset ?? 0;
  const rows = remaining.slice(start, start + limit).map(({ items, verification, ...row }) => ({ ...row,
    ...(verification && { verification: { status: verification.status, checkedAt: verification.checkedAt } }) }));
  // Numbered pages include the summary from this same read. Keep cursor-based tool responses compact.
  return { ok: true, rows, total: matches.length, nextCursor: remaining.length > start + limit ? stamp(rows.at(-1)) : null,
    ...(offset !== undefined && { totals: summarize(matches) }) };
}

export function createHistory({ storageHome, now = Date.now, store = createHistoryStore({ storageHome, now }) } = {}) {
  const active = new Map();
  const pending = new Map();
  const time = () => new Date(now()).toISOString();

  // A missing audit snapshot must never change the outcome of an upload.
  async function persist(row) {
    try {
      await store.put(row);
      pending.delete(row.operationId);
      return true;
    } catch {
      pending.set(row.operationId, row);
      if (pending.size > 20) pending.delete(pending.keys().next().value);
      return false;
    }
  }

  async function begin(input, { publisherOwned = false } = {}) {
    let row;
    try { row = updateOperation(makeOperation(input, time()), {}); }
    catch { return { progress: async () => false, finish: async () => false }; }
    const { operationId } = row;
    const ids = new Map(input.items.map(({ endpointId }, index) => [endpointId, row.items[index]?.endpointId]));
    const normalized = item => ({ ...item, endpointId: ids.get(item?.endpointId) ?? item?.endpointId });
    function changes(patch) {
      const { folderChecks } = patch;
      return { ...patch, items: patch.items?.map(normalized), token: input.token,
        ...(Array.isArray(folderChecks?.items) && { folderChecks: { ...folderChecks, items: folderChecks.items.map(normalized) } }) };
    }
    // Publisher jobs already hold their lease, and replay must not revive a dead job.
    let release;
    if (!publisherOwned) {
      try { release = store.track?.(row.scopeKey, operationId); }
      catch { /* An unavailable audit store must not prevent the operation. */ }
    }
    active.set(operationId, row);
    await persist(row);
    let done = false;
    return {
      operationId,
      async progress(patch) {
        if (done) return false;
        row = updateOperation(row, changes(patch));
        return persist(row);
      },
      async finish(patch = {}) {
        if (done) return false;
        done = true;
        try {
          row = updateOperation(row, { ...changes(patch), interrupted: patch.finishedAt === null },
            patch.finishedAt === undefined ? time() : patch.finishedAt);
          return await persist(row);
        } finally {
          active.delete(operationId);
          try { release?.(); } catch { /* Preserve the actual upload outcome. */ }
        }
      },
    };
  }

  async function query(method, args, identity, signal, observe) {
    const key = identity.key;
    const owner = sessionHash(args.sessionId);
    const belongs = (row) => row.scopeKey === key && row.sessionIdHash === owner && row.target.projectId === identity.projectId;
    try {
      signal?.throwIfAborted();
      if (method === 'historyClear') {
        if (args.confirm !== true) return invalid;
        if ([...active.values()].some(belongs)) return { ok: false, code: 'SYNC_BUSY' };
        await store.clear(key, owner);
        for (const row of pending.values()) if (belongs(row)) pending.delete(row.operationId);
        return { ok: true };
      }
      let warning;
      for (const row of [...pending.values()]) {
        if (belongs(row) && !active.has(row.operationId) && !await persist(row)) warning = 'HISTORY_WRITE_FAILED';
      }
      const { operations, truncatedRange, corrupt, live } = await store.read(key);
      const rows = operations.filter(belongs).map((row) => {
        if (row.status !== 'running' || active.has(row.operationId) || live?.has(row.operationId)) return row;
        return updateOperation(row, { interrupted: true, code: 'INTERRUPTED' });
      });
      if (method === 'historyList' || method === 'historySummarize') {
        return { ...page(method, args, rows), truncatedRange, corrupt, ...(warning && { warning }) };
      }
      let operation = rows.find((row) => row.operationId === args.operationId);
      if (!operation) return { ok: false, code: 'HISTORY_NOT_FOUND' };
      if (method === 'historyCheckFolders') {
        if (!observe || operation.status === 'running' || !operation.items.some(item => item.result === 'success' && item.destination)
          || operation.target.branchId !== identity.branchId || operation.target.moduleId !== identity.moduleId) return invalid;
        const result = await observe(operation.items);
        signal?.throwIfAborted();
        if (!result.ok) return result;
        let saved;
        try { saved = await store.saveFolderChecks(operation, result.checks); }
        catch { /* The observation is still useful even if the receipt cannot be updated. */ }
        warning = saved ? undefined : 'HISTORY_WRITE_FAILED';
        operation = saved ?? withFolderChecks(operation, result.checks);
      }
      if (method === 'historyDetail' || method === 'historyCheckFolders') {
        // Overlay the last observation only in the response. Preserve the original event on disk.
        const { baseline } = await readBaseline(identity, { storageHome, signal }).catch(() => {
          signal?.throwIfAborted();
          return {}; // Recovered journals may have no local project or readable baseline.
        });
        const items = operation.items.map(item => baseline?.confirmations[item.endpointId]?.remoteMissing
          ? { ...item, remoteMissing: true } : item);
        return { ok: true, operation: { ...operation, items }, ...(method === 'historyCheckFolders' && warning && { warning }) };
      }
      if (method !== 'historyVerify' || operation.status !== 'uncertain') return invalid;
      if (operation.verification && operation.verification.status !== 'still-unknown') {
        return { ok: true, operation, verification: operation.verification };
      }
      const state = await readBaseline(identity, { storageHome, signal });
      if (state.warning) return failed;
      const verification = checkEvidence(operation, state.baseline, time());
      signal?.throwIfAborted();
      const updated = { ...operation, verification };
      await store.put(updated);
      return { ok: true, operation: updated, verification };
    } catch (error) {
      signal?.throwIfAborted();
      return error?.code === 'SYNC_BUSY' ? { ok: false, code: 'SYNC_BUSY' } : failed;
    }
  }
  return { begin, query };
}

import { isDeepStrictEqual } from 'node:util';
import { scanScope } from '../auto/initialize.js';
import { readBaseline, withBaseline } from '../baseline.js';
import { onePerPath, pathFromId } from '../endpoint-state/methods.js';
import { activeConfirmations } from '../endpoint-state/projector.js';
import { fingerprintEndpoint } from '../fingerprint.js';
import { digest, identify, requireState } from '../publish/plan.js';
import { isSyncBusy } from '../sync.js';
import { cleanText } from './contract.js';
import { exportedOperation, recommendFolders } from './inventory.js';
import { uploadDifference, reconcileContract } from './remote-contract.js';

// Only a complete export may change presence. A path match does not authorize deletion.
export function reconcile(baseline, inventory, scan, unverified = new Set()) {
  const next = structuredClone(baseline.confirmations);
  const remote = Map.groupBy(inventory.keys(), pathFromId);
  const local = Map.groupBy(scan.endpoints, row => row.path);
  const blocked = new Set(Object.keys(baseline.attempts).map(pathFromId));
  const pending = new Set(blocked);
  for (const [id, entry] of Object.entries(next)) {
    const path = pathFromId(id);
    const match = inventory.has(id) ? id : remote.get(path)?.[0];
    delete entry.remoteIdKey;
    delete entry.remoteVerified;
    delete entry.remoteSections;
    if (!match) {
      entry.remoteMissing = true;
      continue;
    }
    delete entry.remoteMissing;
    if (id !== match) entry.remoteIdKey = match;
    const folder = inventory.get(match);
    if (folder) entry.folderPath = folder;
    else delete entry.folderPath;
    if (id === match || !local.get(path)?.some(row => inventory.has(row.id))) blocked.add(path);
  }
  // Record the first local contract once. Future scans must still report edits.
  const confirmedAt = new Date().toISOString();
  for (const [path, group] of local) {
    if (!remote.has(path) || blocked.has(path) || !scan.sourceComplete) continue;
    const matched = group.filter(row => inventory.has(row.id));
    const [endpoint] = onePerPath(matched.length ? matched : group);
    const { id } = endpoint;
    if (group.filter(row => row.id === id).length !== 1) continue;
    const match = inventory.has(id) ? id : remote.get(path)[0];
    const folder = inventory.get(match);
    next[id] = { ...fingerprintEndpoint(endpoint), observedRemote: true, confirmedAt,
      ...(match !== id && { remoteIdKey: match }), ...(folder && { folderPath: folder }) };
  }
  const active = activeConfirmations(next, new Set(scan.endpoints.map(row => row.id)));
  for (const [id, entry] of Object.entries(next)) {
    if (entry.remoteMissing || pending.has(pathFromId(id))) continue;
    const matches = local.get(pathFromId(id))?.filter(row => row.id === id);
    const endpoint = scan.sourceComplete && !entry.remoteIdKey && matches?.length === 1 && matches[0];
    const operation = endpoint && exportedOperation(inventory, endpoint);
    const sections = [];
    const checked = operation && reconcileContract(entry, endpoint, operation, sections);
    if (entry.observedRemote) {
      // Coverage of all currently known sections is not evidence about the omitted ones.
      if (checked && endpoint.confidence === 'certain') entry.remoteVerified = true;
      else if (sections.length) entry.remoteSections = sections;
    }
    if (!checked) {
      // A retired sibling or a vanished local route has no current row to check.
      const path = pathFromId(id);
      if (local.has(path) && active.get(path) === id) unverified.add(id);
    }
  }
  return next;
}

// An import may have succeeded despite an inconclusive batch response. Only settle the
// exact attempted version, never a sibling method, a deletion, or a newer local edit.
function recoverUploads(baseline, inventory, scan, next, issues) {
  const recovered = [];
  if (!scan.sourceComplete || !Object.keys(baseline.attempts).length) return recovered;
  const attempts = Map.groupBy(Object.keys(baseline.attempts), pathFromId);
  const candidates = Map.groupBy(scan.endpoints.filter(e => baseline.attempts[e.id]), e => e.id);
  for (const [id, attempt] of Object.entries(baseline.attempts)) {
    if (!['UNCONFIRMED_BATCH', 'LEDGER_WRITE_FAILED'].includes(attempt.code) || attempt.fingerprint?.startsWith('removed:')) continue;
    const rows = candidates.get(id);
    if (!rows) {
      issues.set(id, { operationId: attempt.operationId, attempted: attempt.fingerprint, issue: 'checkLocal' });
      continue;
    }
    const [endpoint] = rows;
    const snapshot = fingerprintEndpoint(endpoint);
    const issue = rows.length !== 1 || endpoint.confidence !== 'certain' || attempts.get(endpoint.path)?.length !== 1
      || !attempt.operationId ? 'checkIncomplete'
      : snapshot.fingerprint !== attempt.fingerprint ? 'checkLocal'
      : !inventory.has(id) ? 'checkAbsent'
      : uploadDifference(endpoint, exportedOperation(inventory, endpoint));
    if (issue) {
      issues.set(id, { operationId: attempt.operationId, attempted: attempt.fingerprint, fingerprint: snapshot.fingerprint, issue });
      continue;
    }
    const folderPath = inventory.get(id);
    next[id] = { ...snapshot, confirmedAt: new Date().toISOString(), operationId: attempt.operationId,
      ...(folderPath && { folderPath }),
      // A matching export proves the contents, not who created this remote resource.
      ...((!next[id] || next[id].observedRemote) && { observedRemote: true, remoteVerified: true }) };
    recovered.push(id);
  }
  return recovered;
}

function foldersFor(inventory, scan, baseline, config) {
  if (config.targetEndpointFolderId) return new Map();
  const folders = recommendFolders(inventory, scan.endpoints);
  const previous = new Map();
  for (const [id, entry] of Object.entries(baseline.confirmations)) {
    if (entry.folderPath) previous.set(pathFromId(id), entry.folderPath);
  }
  for (const { id } of scan.endpoints) {
    const path = baseline.confirmations[id]?.folderPath ?? previous.get(pathFromId(id));
    if (path && !inventory.has(id) && cleanText(path, config.accessToken) === path) {
      folders.set(id, { path, source: 'previous' });
    }
  }
  return folders;
}

const exportErrors = new Set(['checkConfig', 'checkNetwork', 'checkAccess', 'checkLimit', 'checkService', 'checkExport', 'checkTimeout']);

function failureReason(error, received) {
  if (error?.code === 'CONFIG_MISSING') return 'checkConfig';
  if (error?.code === 'PLAN_CHANGED') return 'checkChanged';
  if (error?.code === 'NOT_READY') return 'checkNotReady';
  if (received) return 'checkSave';
  return exportErrors.has(error?.reason) ? error.reason : 'checkUnavailable';
}

export function createInventoryChecks({ readInventory, storageHome, readConfig }) {
  const snapshots = new WeakMap();
  const confirmedOperations = new WeakMap();
  function observe(scope, confirmations) {
    const operations = new Map();
    for (const [id, entry] of Object.entries(confirmations)) {
      if (entry.operationId) operations.set(id, entry.operationId);
    }
    confirmedOperations.set(scope, operations);
  }
  const unavailable = { remoteCheck: 'unavailable' };

  // The full project export never crosses the RPC boundary or goes to disk.
  async function fetchRows(config, signal) {
    const rows = await readInventory(config, signal);
    signal.throwIfAborted();
    requireState(rows instanceof Map, 'INVALID_RESPONSE');
    for (const [id, path] of rows) {
      if (path && (!path.trim() || cleanText(path, config.accessToken) !== path)) rows.set(id, null);
    }
    return rows;
  }

  async function check(id, scope, workspace, scan, signal, planning = false, progress = () => {}) {
    let snapshot = unavailable;
    let received = false;
    try {
      const config = readConfig(id);
      const guard = () => {
        signal.throwIfAborted();
        requireState(!scope.signal.aborted && isDeepStrictEqual(config, readConfig(id)), 'PLAN_CHANGED');
      };
      requireState(config.enabled && config.accessToken && config.projectId === scope.projectId, 'CONFIG_MISSING');
      const ctx = { config, workspace, root: scope.root, signal };
      const identity = await identify(ctx);
      requireState(identity.key === scope.key && scan.projectRoot === identity.projectRoot && (planning || scan.branch === identity.branch), 'PLAN_CHANGED');
      const { baseline, warning } = await readBaseline(identity, { storageHome, signal });
      requireState(!warning && baseline?.meta.initialized && !isSyncBusy(identity), 'NOT_READY');
      progress('exporting');
      const inventory = await fetchRows(config, signal);
      received = true;
      guard();
      requireState((await identify(ctx)).key === identity.key, 'PLAN_CHANGED');
      progress('comparing');
      const unverified = new Set();
      const next = reconcile(baseline, inventory, scan, unverified);
      const issues = new Map();
      const blocked = !scan.sourceComplete ? 'checkSource' : scanScope(scan, config) !== baseline.meta.scanScope ? 'checkScope' : null;
      const recovered = planning || blocked ? [] : recoverUploads(baseline, inventory, scan, next, issues);
      progress('applying');
      if (recovered.length || !isDeepStrictEqual(next, baseline.confirmations)) {
        // Never hold the baseline lock during network I/O or supersede a concurrent upload.
        await withBaseline(identity, { storageHome, signal }, async ({ baseline: live, save }) => {
          guard();
          requireState(!isSyncBusy(identity) && live?.meta.initialized && live.meta.scanScope === baseline.meta.scanScope && baseline.createdAt === live.createdAt
            && isDeepStrictEqual(baseline.confirmations, live.confirmations) && isDeepStrictEqual(baseline.attempts, live.attempts), 'PLAN_CHANGED');
          live.confirmations = next;
          for (const endpointId of recovered) delete live.attempts[endpointId];
          if (recovered.length) live.meta.hasPublished = true;
          live.updatedAt = new Date().toISOString();
          await save(live, guard);
        });
      }
      guard();
      observe(scope, next);
      const folders = foldersFor(inventory, scan, { confirmations: next }, config);
      const reasons = {};
      for (const { issue } of issues.values()) reasons[issue] = (reasons[issue] ?? 0) + 1;
      const report = { checkedAt: new Date().toISOString(), recovered: recovered.length, pending: issues.size, reasons,
        ...(unverified.size && { unverified: new Set([...unverified].map(pathFromId)).size }),
        ...(blocked && { error: blocked }) };
      snapshot = { remoteCheck: 'checked', folders, unverified, issues, report,
        version: digest([[...folders], [...unverified], [...issues]]) };
      if (planning) return { ...snapshot, inventory, existing: new Set(Array.from(inventory.keys(), pathFromId)) };
    } catch (error) {
      signal.throwIfAborted();
      // A known remote match must not be treated as absent if persistence or verification fails.
      snapshot = { ...unavailable, report: { checkedAt: new Date().toISOString(), error: failureReason(error, received) } };
      if (planning && received) throw error;
    }
    snapshots.set(scope, snapshot);
    return snapshot;
  }

  // Reconcile before projecting the initial publication. Each preview and confirmation gets a fresh export.
  async function forPlan({ id, scope, workspace, signal }, scan) {
    const result = await check(id, scope, workspace, scan, signal, true);
    return { preview: (_ctx, _data, ids) => ({ remoteCheck: result.remoteCheck, existing: result.existing, inventory: result.inventory,
      folders: new Map(ids.filter(id => result.folders?.has(id)).map(id => [id, result.folders.get(id)])) }) };
  }

  async function preview({ config, signal }, { scan, baseline }, ids) {
    let inventory;
    try { inventory = await fetchRows(config, signal); }
    catch { signal.throwIfAborted(); return unavailable; }
    const existing = new Set(Array.from(inventory.keys(), pathFromId));
    const folders = foldersFor(inventory, scan, baseline, config);
    const selected = new Map();
    const byId = new Map(scan.endpoints.map(endpoint => [endpoint.id, endpoint]));
    const contracts = [];
    for (const id of ids) {
      // New and restored paths require a fresh selection. Never add a second verb during an update.
      const entry = baseline.confirmations[id];
      if (existing.has(pathFromId(id))) {
        requireState(inventory.has(id) && ((entry && !entry.remoteMissing) || baseline.attempts[id]), 'PLAN_CHANGED');
      }
      const endpoint = byId.get(id);
      const remote = endpoint && exportedOperation(inventory, endpoint);
      if (remote) {
        const sample = fingerprintEndpoint(endpoint);
        const verified = reconcileContract(sample, endpoint, remote);
        contracts.push([id, verified, sample.contract]);
      }
      if (folders.has(id)) selected.set(id, folders.get(id));
    }
    return { remoteCheck: 'checked', folders: selected, inventory, contractDigest: digest(contracts) };
  }
  return { check, forPlan, preview, snapshot: scope => snapshots.get(scope),
    observe, confirmedOperations: scope => confirmedOperations.get(scope) };
}

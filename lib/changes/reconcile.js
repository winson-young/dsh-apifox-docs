import { isDeepStrictEqual } from 'node:util';
import { readBaseline, withBaseline } from '../baseline.js';
import { onePerPath, pathFromId } from '../endpoint-state/methods.js';
import { fingerprintEndpoint } from '../fingerprint.js';
import { digest, identify, requireState } from '../publish/plan.js';
import { isSyncBusy } from '../sync.js';
import { cleanText } from './contract.js';
import { exportedOperation, recommendFolders } from './inventory.js';
import { reconcileContract } from './remote-contract.js';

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
  if (scan.sourceComplete) {
    for (const [id, entry] of Object.entries(next)) {
      if (!inventory.has(id) || pending.has(pathFromId(id))) continue;
      const matches = local.get(pathFromId(id))?.filter(row => row.id === id);
      if (matches?.length !== 1 || matches[0].confidence !== 'certain') continue;
      const remote = exportedOperation(inventory, matches[0]);
      if (remote && !reconcileContract(entry, matches[0], remote)) unverified.add(id);
    }
  }
  return next;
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

export function createInventoryChecks({ readInventory, storageHome, readConfig }) {
  const snapshots = new WeakMap();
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

  async function check(id, scope, workspace, scan, signal, planning = false) {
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
      const inventory = await fetchRows(config, signal);
      received = true;
      guard();
      requireState((await identify(ctx)).key === identity.key, 'PLAN_CHANGED');
      const unverified = new Set();
      const next = reconcile(baseline, inventory, scan, unverified);
      if (!isDeepStrictEqual(next, baseline.confirmations)) {
        // Never hold the baseline lock during network I/O or supersede a concurrent upload.
        await withBaseline(identity, { storageHome, signal }, async ({ baseline: live, save }) => {
          guard();
          requireState(!isSyncBusy(identity) && live?.meta.initialized && baseline.createdAt === live.createdAt
            && isDeepStrictEqual(baseline.confirmations, live.confirmations) && isDeepStrictEqual(baseline.attempts, live.attempts), 'PLAN_CHANGED');
          live.confirmations = next;
          live.updatedAt = new Date().toISOString();
          await save(live, guard);
        });
      }
      guard();
      const folders = foldersFor(inventory, scan, { confirmations: next }, config);
      snapshot = { remoteCheck: 'checked', folders, unverified, version: digest([[...folders], [...unverified]]) };
      if (planning) return { ...snapshot, existing: new Set(Array.from(inventory.keys(), pathFromId)) };
    } catch (error) {
      signal.throwIfAborted();
      // A known remote match must not be treated as absent if persistence or verification fails.
      if (planning && received) throw error;
    }
    snapshots.set(scope, snapshot);
    return snapshot;
  }

  // Reconcile before projecting the initial publication. Each preview and confirmation gets a fresh export.
  async function forPlan({ id, scope, workspace, signal }, scan) {
    const result = await check(id, scope, workspace, scan, signal, true);
    return { preview: (_ctx, _data, ids) => ({ remoteCheck: result.remoteCheck, existing: result.existing,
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
    return { remoteCheck: 'checked', folders: selected, contractDigest: digest(contracts) };
  }
  return { check, forPlan, preview, snapshot: scope => snapshots.get(scope) };
}

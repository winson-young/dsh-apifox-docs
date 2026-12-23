import { partialSections } from '../partial-contract.js';
import { createHash } from 'node:crypto';
import { readBaseline } from '../baseline.js';
import { exportedOperation } from '../changes/inventory.js';
import { planContract } from '../changes/remote-contract.js';
import { onePerPath } from '../endpoint-state/methods.js';
import { isUnknownAttempt, project, states } from '../endpoint-state/projector.js';
import { describeDestinations, resolveDestinations } from '../folder-policy.js';
import { scanScope } from '../auto/initialize.js';
import { resolveProjectRoot } from '../project-files.js';
import { resolveBaselineIdentity } from '../project-identity.js';
import { scanProject } from '../scan.js';

export function requireState(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}

export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Bind the preview to the selected remote methods, not reconciliation's local baseline or a match flag.
export function remotePlanDigest(inventory, selected) {
  if (!inventory) return;
  const refs = new Map();
  const contracts = selected.map(endpoint => {
    const remote = exportedOperation(inventory, endpoint);
    return [endpoint.id, remote ? digest(planContract(remote, endpoint, refs)) : inventory.has(endpoint.id)];
  });
  return digest([contracts, [...refs]]);
}

export async function identify({ workspace, root, config, signal }) {
  const path = await resolveProjectRoot(workspace, root, signal);
  return resolveBaselineIdentity(path, { ...config, signal });
}

function selectMethods(candidates, requested) {
  const groups = Map.groupBy(candidates, endpoint => endpoint.path);
  const overrides = new Set(requested);
  requireState(overrides.size === requested.length, 'PLAN_CHANGED');
  const choices = [];
  // Adding fallback support must not silently replace a previously eligible method.
  const selected = onePerPath(candidates, row => partialSections(row).length).map(endpoint => {
    const { path } = endpoint;
    const group = groups.get(path);
    if (group.length === 1) return endpoint;
    const choice = group.find(item => overrides.has(item.id)) ?? endpoint;
    overrides.delete(choice.id);
    choices.push({ path, selected: choice.id, options: group.map(item => item.id) });
    return choice;
  });
  // A stale or conflicting choice must never silently revert to the default.
  requireState(!overrides.size, 'PLAN_CHANGED');
  return { selected, choices };
}

// Hash the complete selected input, including descriptions omitted from contract fingerprints.
export async function buildPlan(context, retry, storageHome, inventory, requested = [], folderChoices) {
  const { workspace, root, config, signal } = context;
  const identity = await identify(context);
  requireState(identity.key === context.key, 'PLAN_CHANGED');
  const scan = await scanProject({ workspace, root, adapter: config.adapter, include: config.include,
    exclude: config.exclude, signal, withBaselineCoverage: true, withProjectTitle: true });
  requireState(scan.sourceComplete && scan.adapter, 'SOURCE_INCOMPLETE');
  requireState((await identify(context)).key === identity.key && scan.projectRoot === identity.projectRoot, 'PLAN_CHANGED');
  if (inventory?.forPlan) inventory = await inventory.forPlan(context, scan);
  const { baseline, warning } = await readBaseline(identity, { storageHome, signal });
  requireState(!warning && baseline?.meta.initialized, 'NOT_READY');
  requireState(scanScope(scan, config) === baseline.meta.scanScope, 'PLAN_CHANGED');
  const { items, counts } = project({ baseline, currentScan: scan.endpoints, completeness: scan.complete });
  const excluded = Object.fromEntries(states.map((state) => [state, counts[state]]));
  const candidates = [];
  const wanted = retry ? 'failed' : 'unpublished';
  for (const { state, endpoint } of items) {
    if (state !== wanted || !endpoint || isUnknownAttempt(baseline.attempts[endpoint.id])) continue;
    candidates.push(endpoint);
  }
  const result = candidates.length && inventory
    ? await inventory.preview(context, { scan, baseline }, candidates.map(item => item.id)) : {};
  const skipped = new Set();
  const eligible = candidates.filter(endpoint => {
    const { id, path } = endpoint;
    if (!result.inventory && partialSections(endpoint).length) {
      skipped.add(path);
      return false;
    }
    const confirmed = baseline.confirmations[id];
    return !result.existing?.has(path) || (retry && confirmed && !confirmed.remoteMissing && !confirmed.remoteIdKey);
  });
  const { selected, choices } = selectMethods(eligible, requested);
  excluded[wanted] -= selected.length;
  const { projectId, projectName, branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior } = config;
  const plan = { projectId, projectName, root, branch: identity.branch, branchId, moduleId,
    targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior, total: selected.length,
    counts, excluded, retry, choices };
  const partialCount = selected.filter(endpoint => partialSections(endpoint).length).length;
  if (partialCount) plan.partialCount = partialCount;
  for (const endpoint of selected) skipped.delete(endpoint.path);
  if (skipped.size) plan.partialExcluded = skipped.size;
  requireState(selected.length || !skipped.size, 'REMOTE_PRESERVE_FAILED');
  const endpointIds = selected.map((item) => item.id);
  plan.remoteCheck = result.remoteCheck ?? 'unavailable';
  const resolved = resolveDestinations(endpointIds, { folders: result.folders, conflicts: result.conflicts, inventory: result.inventory,
    targetEndpointFolderId, overwriteBehavior, index: result.index, config, folderChoices });
  describeDestinations(plan, resolved);
  const { folders, destinations } = resolved;
  if (folders.size) {
    plan.folders = Array.from(Map.groupBy(folders, ([, folder]) => folder.path), ([path, group]) => ({
      path, methods: group.map(([id, { source }]) => ({ id, source })),
    }));
  }
  // Bind rule writes and selected destinations, not the unrelated directory picker options.
  const signature = digest([plan, [...destinations], identity, scan.projectTitle, selected, config.include, config.exclude,
    digest(config.accessToken), remotePlanDigest(result.inventory, selected), resolved.mappingUpdate?.revision, folderChoices]);
  if (resolved.folderEditor) plan.folderEditor = resolved.folderEditor;
  return { signature, plan, identity, scan, baseline, endpointIds, destinations, folders, inventory: result.inventory,
    mappingUpdate: resolved.mappingUpdate };
}

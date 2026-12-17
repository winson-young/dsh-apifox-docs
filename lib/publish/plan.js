import { createHash } from 'node:crypto';
import { readBaseline } from '../baseline.js';
import { isUnknownAttempt, project, states } from '../endpoint-state/projector.js';
import { scanScope } from '../auto/initialize.js';
import { resolveProjectRoot } from '../project-files.js';
import { resolveBaselineIdentity } from '../project-identity.js';
import { scanProject } from '../scan.js';

export function requireState(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}

export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function identify({ workspace, root, config, signal }) {
  const path = await resolveProjectRoot(workspace, root, signal);
  return resolveBaselineIdentity(path, { ...config, signal });
}

// Hash the complete selected input, including descriptions omitted from contract fingerprints.
export async function buildPlan(context, retry, storageHome) {
  const { workspace, root, config, signal } = context;
  const identity = await identify(context);
  requireState(identity.key === context.key, 'PLAN_CHANGED');
  const scan = await scanProject({ workspace, root, adapter: config.adapter, include: config.include,
    exclude: config.exclude, signal, withBaselineCoverage: true, withProjectTitle: true });
  requireState(scan.sourceComplete && scan.adapter, 'SOURCE_INCOMPLETE');
  requireState((await identify(context)).key === identity.key && scan.projectRoot === identity.projectRoot, 'PLAN_CHANGED');
  const { baseline, warning } = await readBaseline(identity, { storageHome, signal });
  requireState(!warning && baseline?.meta.initialized, 'NOT_READY');
  requireState(scanScope(scan, config) === baseline.meta.scanScope, 'PLAN_CHANGED');
  const { items, counts, operationCounts } = project({ baseline, currentScan: scan.endpoints, completeness: scan.complete });
  const excluded = Object.fromEntries(states.map((state) => [state, operationCounts[state]]));
  const selected = [];
  const wanted = retry ? 'failed' : 'unpublished';
  for (const { state, endpoint } of items) {
    if (state !== wanted || !endpoint || isUnknownAttempt(baseline.attempts[endpoint.id])) continue;
    selected.push(endpoint);
    excluded[state]--;
  }
  const { projectId, projectName, branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior } = config;
  const plan = { projectId, projectName, root, branch: identity.branch, branchId, moduleId,
    targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior, total: selected.length,
    pathTotal: new Set(selected.map((item) => item.path)).size, counts, excluded, retry };
  const signature = digest([plan, identity, scan.projectTitle, selected, config.include, config.exclude, digest(config.accessToken)]);
  return { signature, plan, identity, scan, baseline, endpointIds: selected.map((item) => item.id) };
}

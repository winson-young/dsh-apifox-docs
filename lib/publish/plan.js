import { createHash } from 'node:crypto';
import { readBaseline } from '../baseline.js';
import { fingerprintEndpoint } from '../fingerprint.js';
import { statusOf } from '../ledger.js';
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
  const excluded = { uncertain: 0, ignored: 0, synced: 0, changed: 0, failed: 0, observed: 0 };
  const selected = [];
  for (const item of scan.endpoints) {
    if (item.confidence !== 'certain') { excluded.uncertain++; continue; }
    const { fingerprint } = fingerprintEndpoint(item);
    const state = statusOf(baseline, item.id, fingerprint);
    if (state === 'ignored' || state === 'synced') excluded[state]++;
    else if (state === 'failed') {
      if (retry) selected.push(item); else excluded.failed++;
    } else if (baseline.confirmations[item.id]) excluded.changed++;
    else if (retry) excluded.observed++;
    else selected.push(item);
  }
  const { projectId, projectName, branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior } = config;
  const plan = { projectId, projectName, root, branch: identity.branch, branchId, moduleId,
    targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior, total: selected.length, excluded, retry };
  const signature = digest([plan, identity, scan.projectTitle, selected, config.include, config.exclude, digest(config.accessToken)]);
  return { signature, plan, identity, scan, baseline, endpointIds: selected.map((item) => item.id) };
}

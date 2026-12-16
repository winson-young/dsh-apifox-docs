import { scanScope } from '../auto/initialize.js';
import { diffEndpoints } from '../diff.js';
import { isUnknownAttempt } from '../endpoint-state/projector.js';
import { noticeFacts } from '../notifications/coordinator.js';
import { digest } from '../publish/plan.js';
import { filterOptions, selectSafe } from './catalog.js';
import { cleanText, currentContract, sourceRef } from './contract.js';
import { fieldChanges } from './details.js';

export { listKinds, listView } from './catalog.js';

const readOnly = { canSync: false, canIgnore: false, canUnignore: false, canDelete: false, canRetryVerified: false };

export function buildView({ scan, baseline, identity, config }) {
  const scope = scanScope(scan, config);
  const covered = scan.sourceComplete === true && baseline.meta.scanScope === scope;
  const complete = covered && scan.complete === true;
  const { changes, expiredIgnores, counts, projection } = diffEndpoints(scan.endpoints, baseline, {
    includeUncertain: true, complete, canExpireIgnores: covered,
  });
  const expired = new Set(expiredIgnores);
  const messages = new Map(changes.map(({ id, reasons }) => [id, reasons]));
  const { projectId, branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior, accessToken } = config;
  const context = digest([identity, scope, baseline.createdAt, scan.projectTitle, projectId, branchId,
    moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior]);
  const text = (value) => cleanText(value, accessToken).slice(0, 512);
  const byId = new Map();
  const items = [];
  const catalog = [];
  for (const { id, state: kind, underlyingKind, endpoint, previous } of projection.items) {
    const observed = baseline.endpoints[id];
    const confirmed = baseline.confirmations[id];
    const ignore = baseline.ignores[id];
    const attempt = baseline.attempts[id];
    const source = sourceRef(endpoint?.source, accessToken);
    const removed = underlyingKind === 'removed';
    const reasons = kind === 'ignored' ? [removed ? '已忽略删除' : '已忽略', ignore.reason].filter(Boolean)
      : [...(messages.get(id) ?? [])];
    if (expired.has(id)) reasons.unshift('接口已变化，原忽略已过期');
    const uncertainResult = kind === 'failed' && isUnknownAttempt(attempt);
    const canRetryVerified = uncertainResult && covered && Boolean(endpoint);
    const canSync = covered && Boolean(endpoint) && !uncertainResult && ['added', 'modified', 'unpublished', 'failed'].includes(kind);
    const canDelete = complete && Boolean(confirmed) && !endpoint && removed && !uncertainResult && (kind === 'removed' || kind === 'failed');
    const canIgnore = (canSync && kind !== 'unpublished') || canDelete;
    const canUnignore = kind === 'ignored';
    // Ordinary failed uploads may keep their explicit selection. A first publication and an unknown result require a new decision.
    const version = digest([context, id, endpoint, observed, confirmed, ignore, underlyingKind, canSync, canDelete, canUnignore,
      uncertainResult ? attempt : null]);
    const method = (endpoint?.method ?? previous?.contract?.method ?? id.split(' ')[0]).toUpperCase();
    const path = endpoint?.path ?? previous?.contract?.path ?? id.slice(method.length + 1);
    const controller = text(endpoint?.controller ?? (endpoint?.name && source?.file.split('/').at(-1).replace(/\.php$/i, '')));
    const tags = Array.isArray(endpoint?.tags) ? [...new Set(endpoint.tags.map(text).filter(Boolean))] : [];
    const updatedAt = [endpoint?.updatedAt, attempt?.at, confirmed?.confirmedAt, ignore?.ignoredAt].filter(Boolean).sort().at(-1) ?? null;
    const row = { id, method, path, controller, name: text(endpoint?.name), tags, version, kind, underlyingKind, updatedAt,
      summary: text(endpoint?.summary), ...(source && { source }), reasons: reasons.map(text),
      canSync, canIgnore, canUnignore, canDelete, uncertainResult, canRetryVerified };
    byId.set(id, row);
    if (kind === 'ignored' || messages.has(id)) items.push(row);
    catalog.push({ ...row, ...readOnly });
  }
  // Materialize one contract only after the caller has checked the row version and scope.
  const details = { get(id) {
    const row = byId.get(id);
    if (!row) return;
    const { endpoint, contract } = projection.byId.get(id);
    const confirmed = baseline.confirmations[id];
    const attempt = baseline.attempts[id];
    return { ...row, currentContract: currentContract(endpoint, accessToken), confirmedAt: confirmed?.confirmedAt ?? null,
      confirmedContractDigest: confirmed?.fingerprint ?? null,
      lastFailure: attempt ? { code: attempt.code, at: attempt.at ?? null, uncertain: isUnknownAttempt(attempt) } : null,
      details: !endpoint && row.underlyingKind !== 'removed' ? []
        : fieldChanges(confirmed?.contract, contract, { sourceRef: row.source, token: accessToken }) };
  } };
  const rows = [...byId.values()];
  return { scopeKey: identity.key, version: digest([context, counts, rows, baseline.attempts]), counts, catalog, byId,
    filterOptions: filterOptions(rows), safeSelection: selectSafe(rows), canRetryUpload: projection.canRetryUpload,
    facts: noticeFacts({ changes, counts }), allCount: changes.length, items, details };
}

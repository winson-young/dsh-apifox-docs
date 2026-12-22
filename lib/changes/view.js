import { partialSections } from '../partial-contract.js';
import { scanScope } from '../auto/initialize.js';
import { diffEndpoints } from '../diff.js';
import { comparableContracts } from '../contract-coverage.js';
import { isRemoteUnverified, isUnknownAttempt, parseIssue } from '../endpoint-state/projector.js';
import { noticeFacts } from '../notifications/coordinator.js';
import { digest } from '../publish/plan.js';
import { filterOptions, selectSafe } from './catalog.js';
import { cleanText, currentContract, sourceRef } from './contract.js';
import { fieldChanges } from './details.js';

// Only a verified difference is evidence of a mismatch. Stale or incomplete exports
// cannot settle an upload, and a failed deletion preflight never sent a DELETE.
const differences = new Set(['checkParams', 'checkFormat', 'checkRequired', 'checkFields', 'checkBody',
  'checkResponseText', 'checkResponse', 'checkTags', 'checkText']);
function issueFor({ state, reasonCode: reason, endpoint }, uncertainResult, uploadIssue) {
  if (state === 'uncertain') {
    if (reason === 'REMOTE_MISMATCH') return 'remoteMismatch';
    if (reason === 'REMOTE_UNVERIFIED') return 'remoteUnverified';
    if (reason === 'PATH_UNCONFIRMED') return 'uploadUnknown';
    return reason === 'UNCERTAIN_ROUTE' ? parseIssue(endpoint) : 'parseUnknown';
  }
  if (state !== 'failed') return;
  if (reason === 'DELETE_UNAVAILABLE' || reason === 'DELETE_UNCONFIRMED') return 'remoteUnverified';
  if (reason === 'DELETE_FAILED' || !endpoint) return 'deleteFailed';
  if (differences.has(uploadIssue)) return 'remoteMismatch';
  return uncertainResult ? 'uploadUnknown' : 'uploadFailed';
}

export function buildView({ scan, baseline, identity, config, folders, issues, unverified, unavailable }) {
  const scope = scanScope(scan, config);
  const covered = scan.sourceComplete === true && baseline.meta.scanScope === scope;
  const complete = covered && scan.complete === true;
  const { changes, summary, expiredIgnores, counts, projection } = diffEndpoints(scan.endpoints, baseline, {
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
  for (const item of projection.items) {
    const { id, state: kind, underlyingKind, endpoint, previous, reviewable, reasonCode } = item;
    const partial = reviewable ? partialSections(endpoint) : [];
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
    const check = uncertainResult && issues?.get(id);
    const uploadIssue = check && check.operationId === attempt.operationId && check.fingerprint === item.fingerprint
      ? check.issue : undefined;
    const issue = issueFor(item, uncertainResult, uploadIssue);
    if (previous?.remoteIdKey && reasonCode !== 'REMOTE_UNVERIFIED') reasons.unshift('Apifox 已有同路径的其他请求方法，已阻止重复上传。');
    const canRetryVerified = uncertainResult && !previous?.remoteIdKey && covered && Boolean(endpoint);
    const manual = kind === 'uncertain' && reviewable;
    const canSync = covered && !previous?.remoteIdKey && Boolean(endpoint) && !uncertainResult && (manual || ['added', 'modified', 'unpublished', 'failed'].includes(kind));
    const canDelete = complete && Boolean(confirmed) && !confirmed.observedRemote && !previous?.remoteIdKey && !endpoint && removed && !uncertainResult && (kind === 'removed' || kind === 'failed');
    const canIgnore = (canSync && !manual && kind !== 'unpublished') || canDelete;
    const canUnignore = kind === 'ignored';
    // Ordinary failed uploads may keep their explicit selection. A first publication and an unknown result require a new decision.
    const remoteUnverified = Boolean(unavailable || unverified?.has(id) || isRemoteUnverified(previous, endpoint));
    const version = digest([context, id, endpoint, observed, previous?.remoteMissing, confirmed, ignore, underlyingKind, canSync, canDelete, canUnignore, remoteUnverified,
      uncertainResult ? attempt : null]);
    const method = (endpoint?.method ?? previous?.contract?.method ?? id.split(' ')[0]).toUpperCase();
    const path = endpoint?.path ?? previous?.contract?.path ?? id.slice(method.length + 1);
    const controller = text(endpoint?.controller ?? (endpoint?.name && source?.file.split('/').at(-1).replace(/\.php$/i, '')));
    const tags = Array.isArray(endpoint?.tags) ? [...new Set(endpoint.tags.map(text).filter(Boolean))] : [];
    const updatedAt = [endpoint?.updatedAt, attempt?.at, confirmed?.confirmedAt, ignore?.ignoredAt].filter(Boolean).sort().at(-1) ?? null;
    const row = { id, method, path, controller, name: text(endpoint?.name), tags, version, kind, underlyingKind, updatedAt,
      summary: text(endpoint?.summary), ...(source && { source }), reasons: reasons.map(text),
      ...(partial.length && { partialSections: partial }),
      ...(remoteUnverified && { remoteUnverified: true }),
      ...(reasonCode === 'REMOTE_UNVERIFIED' && { remoteOnly: true }),
      ...(issue && { issue }),
      ...(uploadIssue && { uploadIssue }),
      ...(previous?.remoteMissing && { remoteMissing: true }), ...(folders?.has(id) && { folder: folders.get(id) }),
      canSync, canIgnore, canUnignore, canDelete, uncertainResult, canRetryVerified };
    byId.set(id, row);
    if (kind === 'ignored' || messages.has(id)) items.push(row);
  }
  // Materialize one contract only after the caller has checked the row version and scope.
  const details = { get(id) {
    const row = byId.get(id);
    if (!row) return;
    const { endpoint, contract, previous, reasonCode } = projection.byId.get(id);
    const recorded = baseline.confirmations[id] && previous;
    const confirmed = isRemoteUnverified(recorded) ? undefined : recorded;
    const attempt = baseline.attempts[id];
    const canCompare = row.kind === 'uncertain' ? reasonCode === 'UNCERTAIN_ROUTE' && recorded && endpoint
      : endpoint || row.underlyingKind === 'removed';
    const [before, after] = canCompare ? comparableContracts(recorded, endpoint, contract) : [];
    return { ...row, currentContract: currentContract(endpoint, accessToken), confirmedAt: confirmed?.confirmedAt ?? null,
      confirmedContractDigest: confirmed?.fingerprint ?? null,
      lastFailure: attempt && !['REVIEW_REQUIRED', 'DELETE_UNAVAILABLE', 'REMOTE_MISMATCH'].includes(attempt.code)
        ? { code: attempt.code, at: attempt.at ?? null, uncertain: isUnknownAttempt(attempt) } : null,
      details: fieldChanges(before, after, { sourceRef: row.source, token: accessToken }) };
  } };
  const rows = [...byId.values()];
  return { scopeKey: identity.key, version: digest([context, counts, rows, baseline.attempts]), counts, byId,
    filterOptions: filterOptions(rows), safeSelection: selectSafe(rows), canRetryUpload: projection.canRetryUpload,
    facts: noticeFacts({ changes, counts, projection }), operationCounts: projection.operationCounts, allCount: summary.total, items, details };
}

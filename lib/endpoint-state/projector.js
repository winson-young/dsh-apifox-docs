import { contractChanged, isRemoteUnverified } from '../contract-coverage.js';
import { comparisonSnapshot, fingerprintEndpoint, reviewDigest } from '../fingerprint.js';
import { partialSections } from '../partial-contract.js';
import { onePerPath, pathFromId } from './methods.js';

export { isRemoteUnverified };

export const states = ['unpublished', 'synced', 'added', 'modified', 'removed', 'failed', 'ignored', 'uncertain'];
export const syncStates = ['added', 'modified', 'removed'];
export const issueStates = ['uncertain', 'failed'];

// Both live scans and stored local observations carry codes, not necessarily the original notes.
export function parseIssue(endpoint) {
  const codes = Array.isArray(endpoint?.diagnosticCodes) ? endpoint.diagnosticCodes : [];
  if (codes.some(code => ['duplicate_route', 'route_unknown', 'handler_unknown', 'handler_incomplete'].includes(code))) return 'parseUnknown';
  if (codes.some(code => ['request_unknown', 'parameter_unknown', 'body_unknown'].includes(code)
    || (typeof code === 'string' && code.startsWith('validation_rules_')))) return 'paramsUnknown';
  if (codes.some(code => ['response_schema_unknown', 'response_format_unknown', 'download_type_unknown'].includes(code))) return 'responseUnknown';

  const { params, requestBody, responses } = endpoint?.completeness ?? {};
  if ([params, requestBody, responses].every(value => value === 'unknown')) return 'parseUnknown';
  const incomplete = value => value === 'partial' || value === 'unknown';
  if (incomplete(params) || incomplete(requestBody)) return 'paramsUnknown';
  return incomplete(responses) ? 'responseUnknown' : 'parseUnknown';
}

// The first successful upload freezes the initial set, even if it only covers one batch.
export function hasPublished(baseline) {
  return baseline?.meta?.hasPublished === true || Object.values(baseline?.confirmations ?? {}).some((entry) => !entry.observedRemote);
}

export function isUnknownAttempt(attempt) {
  return attempt?.code === 'UNCONFIRMED_BATCH' || attempt?.code === 'LEDGER_WRITE_FAILED' || attempt?.code === 'DELETE_UNCONFIRMED';
}

function classify({ endpoint, snapshot, uncertain, fingerprint }, { confirmation, ignore, attempt, initial }) {
  const present = Boolean(snapshot);
  const result = (state, underlyingKind, reasonCode) => ({ state, underlyingKind, reasonCode, fingerprint });
  if (uncertain) return result('uncertain', 'none', uncertain);
  if (attempt?.code === 'REMOTE_MISMATCH' && attempt.fingerprint === fingerprint) {
    return result('uncertain', 'none', attempt.code);
  }
  const kind = !present ? 'removed' : !confirmation || confirmation.remoteMissing ? 'added'
    : contractChanged(confirmation, endpoint, snapshot) ? 'modified' : 'none';
  // A local edit cannot establish whether an earlier request reached the remote project.
  if (present && isUnknownAttempt(attempt)) return result('failed', kind, attempt.code);
  if (ignore && ignore.fingerprint === fingerprint) return result('ignored', kind, 'IGNORED');
  if (attempt && attempt.fingerprint === fingerprint && attempt.code !== 'REVIEW_REQUIRED') {
    return result('failed', kind, attempt.code);
  }
  if (!present) return result('removed', kind, 'MISSING_LOCAL');
  if (confirmation?.remoteMissing) return result('added', kind, 'REMOTE_MISSING');
  if (kind === 'none' && isRemoteUnverified(confirmation, endpoint)) return result('uncertain', kind, 'REMOTE_UNVERIFIED');
  if (kind === 'none') return result('synced', kind, 'CONFIRMED');
  if (kind === 'modified') return result('modified', kind, 'CONTRACT_CHANGED');
  return initial ? result('unpublished', 'none', 'FIRST_PUBLISH') : result('added', kind, 'NEW_ENDPOINT');
}

// A path may occur in several state filters, but only once in their union.
const pathOf = ({ id, path }) => path ?? pathFromId(id);
export const pathCount = (rows) => new Set(rows.map(pathOf)).size;

// A remote method change can leave both a previous upload and an exact observation for one path.
export function activeConfirmations(confirmations, presentIds) {
  const active = new Map();
  function preferred(id, prior) {
    const entry = confirmations[id];
    const previous = confirmations[prior];
    if (Boolean(entry.remoteIdKey) !== Boolean(previous.remoteIdKey)) return !entry.remoteIdKey;
    if (presentIds.has(id) !== presentIds.has(prior)) return presentIds.has(id);
    if (entry.confirmedAt !== previous.confirmedAt) return entry.confirmedAt > previous.confirmedAt;
    return id < prior;
  }
  for (const [id, entry] of Object.entries(confirmations)) {
    if (entry.remoteMissing) continue;
    const path = pathFromId(id);
    const prior = active.get(path);
    if (!prior || preferred(id, prior)) active.set(path, id);
  }
  return active;
}

const isUpload = (state) => state === 'added' || state === 'modified';
const isSafe = (item) => isUpload(item.state) && !item.previous?.remoteMissing && !isRemoteUnverified(item.previous, item.endpoint);

function pathCounts(items) {
  const keys = [...states, 'safe', 'changed', 'pending', 'sync', 'issues', 'catalog'];
  const groups = Object.fromEntries(keys.map((key) => [key, new Set()]));
  for (const item of items) {
    const path = pathOf(item);
    const { state } = item;
    groups[state].add(path);
    const sync = syncStates.includes(state);
    const changed = sync || state === 'failed';
    if (sync) groups.sync.add(path);
    if (issueStates.includes(state)) groups.issues.add(path);
    if (state !== 'removed') groups.catalog.add(path);
    if (isSafe(item)) groups.safe.add(path);
    if (changed) groups.changed.add(path);
    if (changed || state === 'unpublished') groups.pending.add(path);
  }
  const counts = Object.fromEntries(Object.entries(groups).map(([key, paths]) => [key, paths.size]));
  return { ...counts, total: pathCount(items), actionable: counts.pending };
}

// With no current scan, endpoint snapshots are observations, never proof of a deletion.
export function project({ baseline, currentScan, completeness = true }) {
  const { endpoints: observed = {}, confirmations = {}, ignores = {}, attempts = {} } = baseline ?? {};
  const first = !hasPublished(baseline);
  const initialPaths = new Set(baseline?.meta?.initialIds?.map(pathFromId));
  const current = new Map();
  const ambiguous = new Set();
  for (const endpoint of currentScan ?? []) {
    if (current.has(endpoint.id)) ambiguous.add(endpoint.id);
    else current.set(endpoint.id, endpoint);
  }
  const ids = new Set([...current.keys(), ...Object.keys(observed), ...Object.keys(confirmations), ...Object.keys(ignores)]);
  const presentIds = currentScan == null ? new Set(Object.keys(observed)) : current;
  const presentPaths = new Set(Array.from(presentIds.keys(), pathFromId));
  const active = activeConfirmations(confirmations, presentIds);
  const replacements = new Map(onePerPath([...current.values()]).map(endpoint => [endpoint.path, endpoint]));
  const missing = new Set(Object.keys(confirmations).map(pathFromId).filter((path) => !active.has(path)));
  const unknown = Map.groupBy(Object.keys(attempts).filter((id) => isUnknownAttempt(attempts[id])).sort(), pathFromId);
  for (const [path, [id]] of unknown) if (presentPaths.has(path)) ids.add(id);
  const counts = Object.fromEntries(states.map((state) => [state, 0]));
  const byId = new Map();
  const failures = new Map();
  const ignored = new Map();
  for (const id of [...ids].sort()) {
    const path = pathFromId(id);
    const unresolved = unknown.get(path);
    const chosen = active.get(path) ?? unresolved?.[0];
    if (chosen && chosen !== id) continue;
    const endpoint = current.get(id);
    const observation = comparisonSnapshot(observed[id]);
    const snapshot = endpoint ? fingerprintEndpoint(endpoint) : currentScan == null ? observation : undefined;
    // Share the missing flag across candidate methods, never another method’s contract or review.
    const confirmation = comparisonSnapshot(confirmations[id], snapshot?.contract)
      ?? (missing.has(path) ? { remoteMissing: true } : undefined);
    const previous = confirmation ? { ...observation, ...confirmation } : observation;
    // The original source location remains useful, but its confidence cannot downgrade a later receipt.
    if (confirmation?.contract && observation?.confidence === 'uncertain' && !confirmation.confidence) delete previous.confidence;
    const ignore = ignores[id];
    const attempt = attempts[id];
    const present = Boolean(snapshot);
    const replaced = !present && presentPaths.has(path);
    const blocked = unresolved && (unresolved.length > 1 || unresolved[0] !== id || replaced);
    if (blocked) {
      byId.set(id, { id, endpoint, previous, reviewable: false, contract: snapshot?.contract, state: 'uncertain',
        underlyingKind: 'none', reasonCode: 'PATH_UNCONFIRMED', fingerprint: snapshot?.fingerprint });
      continue;
    }
    if (replaced && active.has(path) && completeness) {
      // A method-only change leaves the path published. There is no local contract to compare.
      const replacement = replacements.get(path);
      if (replacement && isRemoteUnverified(confirmation)) {
        // Show the current source, not a ghost route or a contract from a sibling verb.
        byId.set(replacement.id, { id: replacement.id, endpoint: replacement, ...fingerprintEndpoint(replacement),
          previous: { remoteIdKey: confirmation.remoteIdKey ?? id }, reviewable: false, state: 'uncertain',
          underlyingKind: 'none', reasonCode: 'REMOTE_UNVERIFIED' });
      } else {
        byId.set(id, { id, previous, reviewable: false, state: 'synced', underlyingKind: 'none',
          reasonCode: 'CONFIRMED', fingerprint: confirmation.fingerprint });
      }
      continue;
    }
    // A remote observation alone never grants deletion rights.
    if (!present && completeness && (confirmation?.remoteMissing || confirmation?.observedRemote
      || confirmation?.remoteIdKey || (!confirmation && !ignore))) continue;
    const fallback = partialSections(endpoint).length > 0;
    const reviewable = endpoint?.reviewable === true && endpoint.confidence === 'uncertain' && !ambiguous.has(id)
      && (!endpoint.diagnosticCodes?.length || fallback) && attempt?.code !== 'REMOTE_MISMATCH';
    // Partial uploads retain a digest for history, not manual approval of future route risks.
    const reviewed = reviewable && !confirmation?.completeness && !confirmation?.remoteMissing && !confirmation?.remoteIdKey
      && confirmation?.reviewDigest && confirmation.reviewDigest === reviewDigest(endpoint, snapshot.contract);
    // Initial snapshots are admitted only after checking route identity. Reopening without a
    // scan may reuse their publication status, but can never authorize an upload.
    const partial = currentScan == null ? Boolean(observation && initialPaths.has(path)) : fallback;
    const uncertain = ambiguous.has(id) ? 'DUPLICATE_ROUTE'
      : !present && (!completeness || currentScan == null) ? 'INCOMPLETE_SCAN'
      : (endpoint ?? snapshot)?.confidence === 'uncertain' && !partial && !reviewed && !(reviewable && isUnknownAttempt(attempt))
        ? 'UNCERTAIN_ROUTE' : undefined;
    const fingerprint = present ? snapshot.fingerprint : confirmations[id] ? `removed:${confirmations[id].fingerprint}` : ignore?.fingerprint;
    const classification = classify({ endpoint, snapshot, uncertain, fingerprint }, {
      confirmation, ignore, attempt, initial: first || initialPaths.has(path),
    });
    if (attempt && attempt.fingerprint === fingerprint && attempt.code !== 'REVIEW_REQUIRED') {
      const prior = failures.get(path);
      if (!prior || attempt.at > attempts[prior].at) failures.set(path, id);
    }
    if (classification.state === 'ignored') {
      const prior = ignored.get(path);
      if (!prior || ignore.ignoredAt > ignores[prior].ignoredAt) ignored.set(path, id);
    }
    const manual = classification.reasonCode === 'REMOTE_UNVERIFIED' && endpoint?.confidence === 'certain' && !confirmation.remoteIdKey;
    byId.set(id, { id, endpoint, previous, reviewable: (reviewable && !confirmation?.remoteIdKey) || manual,
      contract: snapshot?.contract, ...classification });
  }
  // A failure or ignore binds the path to one method until its fingerprint expires.
  for (const [id, item] of byId) {
    const path = pathFromId(id);
    const selected = failures.get(path) ?? ignored.get(path);
    if (selected && selected !== id) byId.delete(id);
    else counts[item.state]++;
  }
  counts.total = byId.size;
  const items = [...byId.values()];
  counts.safe = items.filter(isSafe).length;
  counts.changed = counts.added + counts.modified + counts.removed + counts.failed;
  counts.pending = counts.unpublished + counts.changed;
  counts.actionable = counts.pending;
  const canRetryUpload = items.some((item) => item.state === 'failed' && item.endpoint
    && !item.previous?.remoteIdKey && !isUnknownAttempt(attempts[item.id]));
  return { items, counts: pathCounts(items), operationCounts: counts, byId, canRetryUpload };
}

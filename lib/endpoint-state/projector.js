import { fingerprintEndpoint, reviewDigest } from '../fingerprint.js';

export const states = ['unpublished', 'synced', 'added', 'modified', 'removed', 'failed', 'ignored', 'uncertain'];

// The first successful upload freezes the initial set, even if it only covers one batch.
export function hasPublished(baseline) {
  return baseline?.meta?.hasPublished === true || Object.keys(baseline?.confirmations ?? {}).length > 0;
}

export function isUnknownAttempt(attempt) {
  return attempt?.code === 'UNCONFIRMED_BATCH' || attempt?.code === 'LEDGER_WRITE_FAILED' || attempt?.code === 'DELETE_UNCONFIRMED';
}

export function classify({ present, uncertain, fingerprint }, { confirmation, ignore, attempt, initial }) {
  const result = (state, underlyingKind, reasonCode) => ({ state, underlyingKind, reasonCode, fingerprint });
  if (uncertain) return result('uncertain', 'none', uncertain);
  if (attempt?.code === 'REMOTE_MISMATCH' && attempt.fingerprint === fingerprint) {
    return result('uncertain', 'none', attempt.code);
  }
  const kind = !present ? 'removed' : !confirmation ? 'added'
    : confirmation.fingerprint === fingerprint ? 'none' : 'modified';
  if (ignore && ignore.fingerprint === fingerprint) return result('ignored', kind, 'IGNORED');
  // A local edit cannot establish whether an earlier request reached the remote project.
  if (present && isUnknownAttempt(attempt)) return result('failed', kind, attempt.code);
  if (attempt && attempt.fingerprint === fingerprint && attempt.code !== 'REVIEW_REQUIRED') {
    return result('failed', kind, attempt.code);
  }
  if (!present) return result('removed', kind, 'MISSING_LOCAL');
  if (kind === 'none') return result('synced', kind, 'CONFIRMED');
  if (kind === 'modified') return result('modified', kind, 'CONTRACT_CHANGED');
  return initial ? result('unpublished', 'none', 'FIRST_PUBLISH') : result('added', kind, 'NEW_ENDPOINT');
}

// A path may occur in several state filters, but only once in their union.
export const pathOf = ({ id, path }) => path ?? id.slice(id.indexOf(' ') + 1);
export const pathCount = (rows) => new Set(rows.map(pathOf)).size;

function pathCounts(items) {
  const groups = Object.fromEntries([...states, 'safe', 'changed', 'pending'].map((key) => [key, new Set()]));
  for (const item of items) {
    const path = pathOf(item);
    const { state } = item;
    groups[state].add(path);
    const safe = state === 'added' || state === 'modified';
    const changed = safe || state === 'failed' || state === 'removed';
    if (safe) groups.safe.add(path);
    if (changed) groups.changed.add(path);
    if (changed || state === 'unpublished') groups.pending.add(path);
  }
  const counts = Object.fromEntries(Object.entries(groups).map(([key, paths]) => [key, paths.size]));
  return { ...counts, total: pathCount(items), actionable: counts.pending };
}

// With no current scan, endpoint snapshots are observations, never proof of a deletion.
export function project({ baseline, currentScan, completeness = true, confirms, ignores, attempts }) {
  const observed = baseline?.endpoints ?? {};
  const confirmations = confirms ?? baseline?.confirmations ?? {};
  ignores ??= baseline?.ignores ?? {};
  attempts ??= baseline?.attempts ?? {};
  const first = !hasPublished({ meta: baseline?.meta, confirmations });
  const initialIds = new Set(baseline?.meta?.initialIds ?? Object.keys(observed));
  const current = new Map();
  const ambiguous = new Set();
  for (const endpoint of currentScan ?? []) {
    if (current.has(endpoint.id)) ambiguous.add(endpoint.id);
    else current.set(endpoint.id, endpoint);
  }
  const ids = new Set([...current.keys(), ...Object.keys(observed), ...Object.keys(confirmations), ...Object.keys(ignores)]);
  const counts = Object.fromEntries(states.map((state) => [state, 0]));
  const byId = new Map();
  for (const id of [...ids].sort()) {
    const endpoint = current.get(id);
    const confirmation = confirmations[id];
    const previous = confirmation ? { ...observed[id], ...confirmation } : observed[id];
    const ignore = ignores[id];
    const attempt = attempts[id];
    const snapshot = endpoint ? fingerprintEndpoint(endpoint) : currentScan == null ? observed[id] : undefined;
    const present = Boolean(snapshot);
    // An unpublished route that disappeared has no remote resource to act on.
    if (!present && !confirmation && !ignore && completeness) continue;
    const reviewable = endpoint?.reviewable === true && endpoint.confidence === 'uncertain' && !ambiguous.has(id)
      && attempt?.code !== 'REMOTE_MISMATCH';
    const reviewed = reviewable && confirmation?.reviewDigest && confirmation.reviewDigest === reviewDigest(endpoint, snapshot.contract);
    const uncertain = ambiguous.has(id) ? 'DUPLICATE_ROUTE'
      : !present && (!completeness || currentScan == null) ? 'INCOMPLETE_SCAN'
      : (endpoint ?? snapshot)?.confidence === 'uncertain' && !reviewed && !(reviewable && isUnknownAttempt(attempt))
        ? 'UNCERTAIN_ROUTE' : undefined;
    const fingerprint = present ? snapshot.fingerprint : confirmation ? `removed:${confirmation.fingerprint}` : ignore?.fingerprint;
    const classification = classify({ present, uncertain, fingerprint }, {
      confirmation, ignore, attempt, initial: first || initialIds.has(id),
    });
    counts[classification.state]++;
    byId.set(id, { id, endpoint, previous, reviewable, contract: snapshot?.contract, ...classification });
  }
  counts.total = byId.size;
  counts.safe = counts.added + counts.modified;
  counts.changed = counts.safe + counts.removed + counts.failed;
  counts.pending = counts.unpublished + counts.changed;
  counts.actionable = counts.pending;
  const items = [...byId.values()];
  const canRetryUpload = items.some((item) => item.state === 'failed' && item.endpoint && !isUnknownAttempt(attempts[item.id]));
  return { items, counts: pathCounts(items), operationCounts: counts, byId, canRetryUpload };
}

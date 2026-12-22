import { contractFingerprint } from './fingerprint.js';
import { partialSections } from './partial-contract.js';

const sections = ['params', 'requestBody', 'responses'];

// Section evidence only covers this particular scan, never a future, more complete one.
export function coversKnownSections(endpoint, verified) {
  const skipped = partialSections(endpoint);
  return skipped.length > 0 && skipped.length < sections.length
    && sections.every(key => skipped.includes(key) || verified?.includes(key));
}

// Without an endpoint, require a fully verified remote observation (e.g. for history).
export function isRemoteUnverified(entry, endpoint) {
  return Boolean(entry && !entry.remoteMissing && (entry.remoteIdKey
    || (entry.observedRemote && !entry.remoteVerified && !coversKnownSections(endpoint, entry.remoteSections))));
}

// A manually reviewed upload may predate per-section coverage. An ordinary successful
// upload doesn't store confidence; its submitted contract is the comparison baseline.
function complete(source, section) {
  if (source?.completeness) return source.completeness[section] === 'complete';
  return source?.confidence !== 'uncertain' && !source?.reviewDigest;
}

// This comparison must never replace the version used by ignores, retries or the ledger.
export function contractChanged(previous, endpoint, snapshot) {
  const partial = partialSections(endpoint).length > 0;
  if (partial && previous.remoteIdKey) return false;
  // A previously omitted section can now be published, even when the raw inference is unchanged.
  if (endpoint && previous.completeness && sections.some(key => !complete(previous, key) && complete(endpoint, key))) return true;
  if (!partial || !previous.contract) return previous.fingerprint !== snapshot.fingerprint;
  // Legacy reviews recorded the submitted snapshot without coverage. Use it to detect a change,
  // not to infer field removals in the detailed diff.
  const base = previous.reviewDigest && !previous.completeness && !previous.observedRemote ? { contract: previous.contract } : previous;
  const [before, after] = comparableContracts(base, endpoint, snapshot.contract);
  // No comparable remote sections is not a match: the caller retains REMOTE_UNVERIFIED.
  return Boolean(before && after && contractFingerprint(before) !== contractFingerprint(after));
}

// Never infer field removal from a section missing on either side of the comparison.
export function comparableContracts(previous, endpoint, current) {
  const before = previous?.contract;
  if (!before || !current) return [before, current];
  if (previous.remoteIdKey) return [undefined, undefined];
  const verified = isRemoteUnverified(previous) ? previous.remoteSections ?? [] : sections;
  if (!verified.length) return [undefined, undefined];
  const skipped = sections.filter(key => !verified.includes(key) || !complete(previous, key) || !complete(endpoint, key));
  if (!skipped.length) return [before, current];
  return [before, current].map(contract => {
    const copy = { ...contract };
    for (const key of skipped) delete copy[key];
    return copy;
  });
}

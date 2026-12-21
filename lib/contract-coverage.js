import { isRemoteUnverified } from './endpoint-state/projector.js';

const sections = ['params', 'requestBody', 'responses'];

// A manually reviewed upload may predate per-section coverage. An ordinary successful
// upload doesn't store confidence; its submitted contract is the comparison baseline.
function complete(source, section) {
  if (source?.completeness) return source.completeness[section] === 'complete';
  return source?.confidence !== 'uncertain' && !source?.reviewDigest;
}

// Keep both sides of an uncertain section out of the diff. The original, partially
// recognized contract is still available on the Request and Response tabs.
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

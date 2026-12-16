import { fingerprintEndpoint } from './fingerprint.js';
import { project } from './endpoint-state/projector.js';

export function snapshot(endpoint) {
  const { source, confidence } = endpoint;
  return { ...fingerprintEndpoint(endpoint), source, confidence };
}

// Deprecated flat tool fields. Never add these aliases to counts.pending.
export function describeCounts(counts) {
  return { ...counts, counts, endpoints: counts.total, observed: counts.unpublished, publishable: counts.unpublished };
}

export function summarize(baseline, currentScan, completeness) {
  return project({ baseline, currentScan, completeness }).counts;
}

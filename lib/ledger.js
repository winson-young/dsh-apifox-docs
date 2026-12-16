import { fingerprintEndpoint } from './fingerprint.js';
import { project } from './endpoint-state/projector.js';

export function snapshot(endpoint) {
  const { source, confidence } = endpoint;
  return { ...fingerprintEndpoint(endpoint), source, confidence };
}


export function summarize(baseline, currentScan, completeness) {
  return project({ baseline, currentScan, completeness }).counts;
}

import { fingerprintEndpoint } from './fingerprint.js';

export function snapshot(endpoint) {
  const { source, confidence } = endpoint;
  return { ...fingerprintEndpoint(endpoint), source, confidence };
}

export function statusOf(baseline, id, fingerprint) {
  if (baseline?.ignores?.[id]?.fingerprint === fingerprint) return 'ignored';
  const confirmation = baseline?.confirmations?.[id];
  if (confirmation?.fingerprint === fingerprint) return 'synced';
  const attempt = baseline?.attempts?.[id];
  if (attempt?.fingerprint === fingerprint) return attempt.code === 'REVIEW_REQUIRED' ? 'pending' : 'failed';
  if (confirmation || baseline?.endpoints?.[id]?.fingerprint !== fingerprint) return 'pending';
  return 'observed';
}

// A fresh scan includes additions without advancing the stored comparison point.
export function summarize(baseline, current) {
  const counts = { endpoints: 0, observed: 0, synced: 0, pending: 0, ignored: 0, failed: 0, publishable: 0 };
  function count(id, fingerprint) {
    const status = statusOf(baseline, id, fingerprint);
    counts.endpoints++;
    counts[status]++;
    if (!baseline?.confirmations?.[id] && status !== 'ignored' && status !== 'failed') counts.publishable++;
  }
  if (current) {
    for (const endpoint of current) {
      if (endpoint.confidence === 'certain') count(endpoint.id, fingerprintEndpoint(endpoint).fingerprint);
    }
  } else {
    for (const [id, entry] of Object.entries(baseline?.endpoints ?? {})) count(id, entry.fingerprint);
  }
  return counts;
}

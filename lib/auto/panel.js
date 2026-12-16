const credentials = new Set(['TOKEN_MISSING', 'AUTH_FAILED', 'CONFIG_MISSING']);
const connection = new Set([...credentials, 'CLI_UNAVAILABLE', 'NETWORK', 'RATE_LIMITED', 'SERVICE_ERROR', 'INVALID_RESPONSE', 'TIMEOUT']);

// Project the scheduler snapshot without changing the counters shared with tools and notices.
export function panelStatus(status = {}, { project = null, connected, code } = {}) {
  const { phase, scan, counts, job } = status;
  // Keep per-endpoint failures on the original job only.
  const activeJob = job?.phase === 'running' ? { jobId: job.jobId, phase: job.phase, total: job.total,
    succeeded: job.succeeded, failed: job.failed } : null;
  const lastScan = status.lastCheckedAt ?? scan?.lastCompletedAt ?? null;
  const view = (statusKey, primaryAction = null, secondaryActions = [], issue) => ({
    ...status, statusKey, project, primaryAction, secondaryActions,
    error: issue ? { code: issue } : null, lastScan, activeJob,
  });

  if (status.code === 'BINDING_CHANGED') return view('error', 'refresh', [], status.code);
  if (activeJob) return view('uploading', 'progress');
  if (phase === 'paused') return view('paused', 'resumeWatch');
  const ready = phase === 'watching' || phase === 'ready';
  const busy = ['dirty', 'scanning', 'scanningDirty', 'queued'].includes(scan?.phase);
  const local = ready && !busy ? ['checkNow', 'review'] : [];
  const issue = code ?? status.code;
  if (connected === false || connection.has(issue)) {
    const error = code ?? (connection.has(status.code) ? status.code : 'TOKEN_MISSING');
    if (credentials.has(error)) return view('disconnected', 'settings', [...local, 'refresh'], error);
    return view('disconnected', 'refresh', local, error);
  }
  if (issue === 'PROJECT_NOT_AVAILABLE') return view('error', 'change', local, issue);
  if (issue === 'ROOT_REQUIRED' || phase === 'select') return view('select', 'selectRoot', ['refresh']);
  if (code) return view('error', 'refresh', local, code);
  if (phase === 'unbound') return project ? view('loading') : view('unbound', 'bind', ['change']);
  if (!phase || phase === 'discovering') return view('loading');
  if (phase === 'initializing') return view('initializing');
  if (phase === 'queued' || phase === 'waiting') return view('queued');
  if (phase === 'error') return view('error', issue === 'DISABLED' ? 'settings' : 'retry', [], issue ?? 'FAILED');
  if (!ready) return view('error', 'refresh', [], 'FAILED');

  if (busy) return view(scan.phase === 'queued' ? 'queued' : 'checking');
  if (issue && !['WATCH_DISABLED', 'STOPPED'].includes(issue)) {
    return view('error', issue === 'CHECK_FAILED' ? 'checkNow' : 'retry', ['review'], issue);
  }
  if (scan?.outdated || (scan?.phase && scan.phase !== 'idle')) {
    return view('error', 'checkNow', ['review'], 'CHECK_FAILED');
  }
  // A reused baseline has no current counts until the first stable watch result.
  if (!counts) return view('checking');
  if (counts.changed > 0) return view('changes', 'review', ['checkNow']);
  if (counts.unpublished > 0) return view('unpublished', 'publishPlan', ['review', 'checkNow']);
  if (counts.total === 0) return view('error', 'checkNow', ['review'], 'NO_ENDPOINTS');
  return view('clean', 'review', ['checkNow']);
}

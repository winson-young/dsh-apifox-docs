import { identify } from '../publish/plan.js';
import { isSyncBusy } from '../sync.js';

const stale = { ok: false, code: 'PLAN_CHANGED' };
const failed = { ok: false, code: 'STORAGE_ERROR' };

// Resolve the target again, including the Git branch. Never trust a key from the client as a storage address.
export function createHistoryRequest({ auto, projects, localConfig, history, publisher, inventory }) {
  const locks = new Map();
  async function request(method, args, workspace, requestSignal) {
    const { sessionId: id, scopeKey, revision, projectId } = args;
    const scope = auto()?.scopeFor(id);
    const current = () => scope && !scope.signal.aborted && scope.key === scopeKey && scope.projectId === projectId
      && auto()?.scopeFor(id) === scope && auto().autoStatus(id).revision === revision;
    if (!current()) return stale;
    const binding = await projects.getBinding(id);
    if (!current() || binding?.revision !== revision || binding.workspaceRoot !== workspace || binding.paused
      || binding.id !== projectId || binding.localRoot !== scope.root) return stale;
    const signal = requestSignal ? AbortSignal.any([requestSignal, scope.signal]) : scope.signal;
    try {
      const identity = await identify({ workspace, root: scope.root, config: localConfig(id), signal });
      if (identity.key !== scopeKey || !current()) return stale;
      const clear = method === 'historyClear';
      if (clear && (publisher.busy(scopeKey) || isSyncBusy(identity))) return { ok: false, code: 'SYNC_BUSY' };
      const recovered = await publisher.recover(scopeKey);
      if (!current()) return stale;
      if (!recovered && clear) return failed;
      const result = await history.query(method, args, identity, signal);
      if (method === 'historyVerify' && result.ok && result.verification?.status === 'still-unknown') {
        const checked = inventory?.snapshot(scope);
        const issues = [];
        for (const item of result.operation.items) {
          const issue = checked?.issues?.get(item.endpointId);
          if (issue && issue.operationId === result.operation.operationId && issue.attempted === item.fingerprintAfter) {
            issues.push([item.endpointId, issue.issue]);
          }
        }
        // Display-only evidence, never rewrite the historical outcome or save exported data.
        if (issues.length) result.checkIssues = issues;
      }
      if (clear && result.ok) publisher.forgetHistory(scopeKey, id);
      if (!current()) return stale;
      return recovered ? result : { ...result, warning: 'HISTORY_WRITE_FAILED' };
    } catch { requestSignal?.throwIfAborted(); return current() ? failed : stale; }
  }

  // Serialize verify and clear with reads that can repair a failed write.
  return async (method, args, workspace, signal) => {
    const key = args.scopeKey;
    const previous = locks.get(key) ?? Promise.resolve();
    const work = previous.then(() => request(method, args, workspace, signal));
    const done = work.catch(() => {});
    locks.set(key, done);
    try { return await work; }
    finally { if (locks.get(key) === done) locks.delete(key); }
  };
}

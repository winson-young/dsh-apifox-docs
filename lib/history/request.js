import { checkFolders } from '../folder-check.js';
import { resolveProjectRoot } from '../project-files.js';
import { resolveIdentityForTarget } from '../project-identity.js';
import { isRevision } from '../session-preferences.js';
import { isSyncBusy } from '../sync.js';

const stale = { ok: false, code: 'PLAN_CHANGED' };
const failed = { ok: false, code: 'STORAGE_ERROR' };
const invalid = { ok: false, code: 'INVALID_TARGET' };

// Host-only marker: preserved by scopedRequest's object spread, unavailable to JSON RPC.
const toolTarget = Symbol('historyTarget');
const fields = { folderId: 'targetEndpointFolderId', schemaFolderId: 'targetSchemaFolderId', branchId: 'branchId', moduleId: 'moduleId' };
const targetFields = [...Object.keys(fields), ...Object.values(fields), 'target', 'key'];

export function historyToolArgs(args) {
  const params = { ...args };
  for (const [name, field] of Object.entries(fields)) {
    if (!Object.hasOwn(params, name)) continue;
    if (!Number.isSafeInteger(params[name]) || params[name] <= 0) return null;
    (params[toolTarget] ??= {})[field] = params[name];
    delete params[name];
  }
  if (params.action === 'checkFolders' && (!isRevision(params.operationId)
    || Object.keys(params).some(name => name !== 'action' && name !== 'operationId'))) return null;
  return params;
}

// Resolve the target again, including the Git branch. Never trust a key from the client as a storage address.
export function createHistoryRequest({ auto, projects, localConfig, readConfig = localConfig, history, publisher, inventory }) {
  const locks = new Map();
  async function request(method, args, workspace, requestSignal) {
    const { sessionId: id, scopeKey, revision, projectId } = args;
    const clear = method === 'historyClear';
    if (method === 'historyCheckFolders' && !isRevision(args.operationId)) return invalid;
    if ((clear && args[toolTarget]) || targetFields.some(name => Object.hasOwn(args, name))) return invalid;
    const scope = auto()?.scopeFor(id);
    const current = () => scope && !scope.signal.aborted && scope.key === scopeKey && scope.projectId === projectId
      && auto()?.scopeFor(id) === scope && auto().autoStatus(id).revision === revision;
    if (!current()) return stale;
    const boundHere = binding => current() && binding?.revision === revision && binding.workspaceRoot === workspace
      && !binding.paused && binding.id === projectId && binding.localRoot === scope.root;
    if (!boundHere(await projects.getBinding(id))) return stale;
    const signal = requestSignal ? AbortSignal.any([requestSignal, scope.signal]) : scope.signal;
    try {
      const config = localConfig(id);
      const root = await resolveProjectRoot(workspace, scope.root, signal);
      const identify = await resolveIdentityForTarget(root, { git: config.git, signal });
      const bound = identify(config);
      if (bound.key !== scopeKey || bound.projectId !== projectId || !current()) return stale;
      const identity = args[toolTarget] ? identify({ ...bound, ...args[toolTarget] }) : bound;
      if (clear && (publisher.busy(scopeKey) || isSyncBusy(identity))) return { ok: false, code: 'SYNC_BUSY' };
      const recovered = await publisher.recover(identity.key);
      if (!current()) return stale;
      if (!recovered && clear) return failed;
      async function observe(items) {
        signal.throwIfAborted();
        const remote = readConfig(id);
        if (!current() || identify(remote).key !== scopeKey) return stale;
        const target = { ...remote, ...args[toolTarget] };
        const checks = await checkFolders(items, target, signal, inventory?.readFolders);
        signal.throwIfAborted();
        // A binding or Git branch can change while the export is in flight.
        if (!boundHere(await projects.getBinding(id))) return stale;
        const again = await resolveIdentityForTarget(root, { git: config.git, signal });
        if (!current() || again(localConfig(id)).key !== scopeKey) return stale;
        return checks ? { ok: true, checks } : invalid;
      }
      const result = await history.query(method, { ...args, scopeKey: identity.key }, identity, signal, observe);
      if (identity.key === scopeKey && method === 'historyVerify' && result.ok && result.verification?.status === 'still-unknown') {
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
      return recovered || method === 'historyCheckFolders' ? result : { ...result, warning: 'HISTORY_WRITE_FAILED' };
    } catch { requestSignal?.throwIfAborted(); return current() ? failed : stale; }
  }

  // Serialize verification, folder checks and clear with reads that can repair a failed write.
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

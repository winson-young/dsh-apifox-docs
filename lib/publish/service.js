import { randomUUID } from 'node:crypto';
import { isUnknownAttempt } from '../endpoint-state/projector.js';
import { fingerprintEndpoint } from '../fingerprint.js';
import { makeOperation, updateOperation } from '../history/operation.js';
import { isSyncBusy, runSync } from '../sync.js';
import { createJournal } from './journal.js';
import { trackOperation } from './ownership.js';
import { buildPlan, digest, identify, requireState } from './plan.js';

const safeCodes = new Set(['PLAN_CHANGED', 'SYNC_BUSY', 'REMOTE_PRESERVE_FAILED', 'NOT_READY', 'SOURCE_INCOMPLETE', 'CONFIG_MISSING',
  'PROJECT_NOT_AVAILABLE', 'NO_ENDPOINTS', 'INVALID_TARGET', 'STORAGE_ERROR', 'AUTH_FAILED', 'INVALID_OPENAPI', 'LEDGER_WRITE_FAILED']);
const failure = (error) => ({ ok: false, code: safeCodes.has(error?.code) ? error.code : 'SYNC_FAILED' });

function publishingRecord(id, job, { plan, scan, baseline, endpointIds, identity, destinations }, token, startedAt) {
  const { projectId, projectName, branchId, moduleId } = plan;
  const retry = plan.retry || plan.verifiedRemote || plan.items?.every((row) => row.kind === 'failed');
  const first = !plan.action || plan.items?.every((row) => row.kind === 'unpublished');
  const kind = retry ? 'retry' : first ? 'first-publish' : 'sync';
  const endpoints = new Map(scan.endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const items = endpointIds.map((endpointId) => {
    const fingerprintBefore = baseline.confirmations[endpointId]?.fingerprint;
    const fingerprintAfter = fingerprintEndpoint(endpoints.get(endpointId)).fingerprint;
    const update = fingerprintBefore && !baseline.confirmations[endpointId]?.remoteMissing;
    const underlyingKind = update ? 'modified' : kind === 'first-publish' ? 'unpublished' : 'added';
    return { endpointId, action: update ? 'update' : 'create',
      underlyingKind, fingerprintBefore, fingerprintAfter, destination: destinations.get(endpointId) };
  });
  return makeOperation({ scopeKey: identity.key, sessionId: id, token, kind, operationId: job.jobId, items,
    target: { projectId, projectName, branchId, moduleId, branchName: identity.branch } }, startedAt);
}

// The journal records the dispatch boundary separately from the counters exposed to clients.
// After a crash only the batch that crossed that boundary can have an unknown result.
function completion(record) {
  const { items, finishedAt = null, error, status } = record;
  return { finishedAt, cancelled: error?.code === 'CANCELLED', code: status === 'running' ? 'INTERRUPTED' : error?.code,
    ...(record.folderCheck && { folderChecks: { summary: record.folderCheck,
      items: items.filter(item => item.folderCheck).map(item => ({ endpointId: item.endpointId, ...item.folderCheck })) } }),
    items: items.map(({ endpointId, result, code }) => ({ endpointId, result: result === 'pending' ? 'skipped' : result, code })) };
}

// Only adjust the live display. The journal and original operation remain an audit of the response.
function applyVerification(job, confirmations) {
  if (job.phase === 'running' || !job.failed) return;
  const unresolved = [];
  let verified = 0;
  for (const item of job.failures) {
    if (isUnknownAttempt(item) && confirmations?.get(item.id) === job.jobId) verified++;
    else unresolved.push(item);
  }
  job.failures = unresolved;
  job.succeeded += verified;
  job.failed -= verified;
  const unconfirmed = unresolved.filter(isUnknownAttempt).length;
  if (unconfirmed) job.unconfirmed = unconfirmed;
  if (job.succeeded === job.total && verified) {
    job.phase = 'completed';
    delete job.code;
  } else if (verified && job.phase === 'failed') job.phase = 'partial';
}

export function createPublisher({ projects, readConfig, scopeFor, refresh, notify, storageHome, syncOptions, history, inventory,
  journal = createJournal({ storageHome }), now = Date.now }) {
  const plans = new Map();
  const running = new Map();
  const latest = new Map();
  const historyOwners = new WeakMap();
  let disposed = false;

  const recovering = new Map();
  const timestamp = () => new Date(now()).toISOString();

  async function replay(key) {
    let complete = true;
    for (const id of await journal.pendingIds(key, { recoverableOnly: true })) {
      try {
        const record = await journal.readPending(key, id);
        const result = completion(record);
        const op = await history.begin(record, { publisherOwned: true });
        if (await op.finish(result)) await journal.removePending(key, id);
        else complete = false;
      } catch { complete = false; }
    }
    return complete;
  }

  async function recover(key) {
    if (!history || !journal.pendingIds) return true;
    if (recovering.has(key)) return recovering.get(key);
    if (running.has(key)) return true;
    const pending = replay(key).catch(() => false);
    recovering.set(key, pending);
    try { return await pending; } finally { recovering.delete(key); }
  }

  async function startHistory(task, ctx, prepared) {
    if (!history) return;
    const { id, job } = task;
    const { key, config } = ctx;
    let record = publishingRecord(id, job, prepared, config.accessToken, timestamp());
    requireState(record.items.length === prepared.endpointIds.length, 'INVALID_TARGET');
    const ids = new Map(prepared.endpointIds.map((id, i) => [id, record.items[i].endpointId]));
    const checkpoint = async () => {
      try { await journal.writePending(record); }
      catch { job.historyWarning = true; }
    };
    await checkpoint();
    let op;
    try { op = await history.begin({ ...record, sessionId: id }, { publisherOwned: true }); }
    catch { job.historyWarning = true; }
    return {
      async dispatch(endpointIds) {
        const items = endpointIds.map((id) => ({ endpointId: ids.get(id), result: 'uncertain', code: 'UNCONFIRMED_BATCH' }));
        record = updateOperation(record, { items });
        await checkpoint();
      },
      async batch(succeeded, failed, code) {
        const result = isUnknownAttempt({ code }) ? 'uncertain' : 'failed';
        const items = [...succeeded.map((id) => ({ endpointId: ids.get(id), result: 'success' })),
          ...failed.map((id) => ({ endpointId: ids.get(id), result, code }))];
        record = updateOperation(record, { items });
        await checkpoint();
        try { await op?.progress({ items }); }
        catch { job.historyWarning = true; }
      },
      async folders({ summary, items }) {
        record = updateOperation(record, { folderChecks: { summary,
          items: items.map(item => ({ ...item, endpointId: ids.get(item.endpointId) })) } });
        await checkpoint();
      },
      async finish() {
        record = updateOperation(record, { cancelled: job.phase === 'cancelled', code: job.code }, timestamp());
        await checkpoint();
        if (await op?.finish(completion(record))) {
          historyOwners.set(job, id);
          await journal.removePending(key, job.jobId);
        }
        else job.historyWarning = true;
      },
    };
  }

  async function context(id, projectId, workspace, signal) {
    const scope = scopeFor(id);
    requireState(!disposed && scope?.key && scope.projectId === projectId, 'NOT_READY');
    const binding = await projects.getBinding(id);
    requireState(binding?.id === projectId && binding.workspaceRoot === workspace && binding.localRoot === scope.root,
      'PLAN_CHANGED');
    await projects.prepare(id, { verify: true });
    const config = readConfig(id);
    requireState(config.enabled && config.accessToken, 'CONFIG_MISSING');
    requireState(config.projectId === projectId, 'PROJECT_NOT_AVAILABLE');
    requireState(scopeFor(id) === scope, 'PLAN_CHANGED');
    return { id, workspace, root: scope.root, key: scope.key, config, scope, signal: AbortSignal.any([scope.signal, signal]) };
  }

  async function preview(id, projectId, workspace, retry, signal, choices, folderChoices) {
    plans.delete(id);
    try {
      const ctx = await context(id, projectId, workspace, signal);
      requireState(!running.has(ctx.key), 'SYNC_BUSY');
      const { plan, signature } = await buildPlan(ctx, retry, storageHome, inventory, choices, folderChoices);
      ctx.signal.throwIfAborted();
      if (!plan.total && inventory) await refresh(ctx.key);
      requireState(plan.total, 'NO_ENDPOINTS');
      const planId = randomUUID();
      const expiresAt = now() + 300000;
      plans.set(id, { planId, signature, retry, choices: plan.choices.map(item => item.selected),
        folderChoices: structuredClone(folderChoices), scope: ctx.scope, expires: expiresAt });
      return { ok: true, plan: { ...plan, planId, expiresAt } };
    } catch (error) { return failure(error); }
  }

  async function persist(key, job) {
    try { await journal.write(key, job); }
    catch { requireState(false, 'STORAGE_ERROR'); }
  }

  async function execute(task, ctx, prepared) {
    const { key, config, scope } = ctx;
    const { id, controller, job } = task;
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    const exec = { signal: controller.signal, agent: { session: { header: { id, cwd: ctx.workspace } } } };
    const current = () => !scope.signal.aborted && scopeFor(id) === scope && scope.projectId === config.projectId;
    const checkBinding = () => requireState(current(), 'PLAN_CHANGED');
    // Batch activity is ephemeral. Keep endpoint IDs out of progress notifications.
    const activity = (stage, batch = task.activity) => {
      task.activity = { ...batch, stage };
      if (!disposed && current()) notify?.(id);
    };
    let audit;
    try { audit = await startHistory(task, ctx, prepared); }
    catch { job.historyWarning = true; }
    try {
      const args = { root: ctx.root, endpointIds: prepared.endpointIds, confirm: true,
        confirmRoot: Boolean(prepared.plan.rootIds?.length) && prepared.confirmRoot === true };
      const result = await runSync(args, config, exec, {
        ...syncOptions, storageHome, scan: prepared.scan, identity: prepared.identity, expectedBaseline: prepared.baseline,
        inventory: prepared.inventory, folders: prepared.folders, mappingUpdate: prepared.mappingUpdate, operationId: job.jobId,
        destinations: prepared.destinations, folderReader: inventory?.readFolders,
        onCheckingFolders: () => activity('checkingFolders'),
        async onFolderChecks(checks) {
          job.folderCheck = checks.summary;
          try { await audit?.folders(checks); }
          catch { job.historyWarning = true; }
        },
        async onDispatch({ endpointIds }) {
          await audit?.dispatch(endpointIds);
          activity('waiting');
        },
        onResponse: () => activity('saving'),
        verifiedRemote: prepared.plan.verifiedRemote === true && prepared.endpointIds.length === 1,
        reviewedIds: new Set(prepared.plan.items?.filter((row) => row.kind === 'uncertain').map((row) => row.id)),
        bindingSignal: scope.signal, checkBinding,
        async beforeBatch({ index, batchCount, endpointIds }) {
          signal.throwIfAborted();
          activity('preparing', { index, batchCount, size: endpointIds.length });
          const identity = await identify({ ...ctx, signal });
          requireState(!disposed && current() && identity.key === key &&
            identity.projectRoot === prepared.identity.projectRoot && digest(readConfig(id)) === digest(config), 'PLAN_CHANGED');
        },
        async onBatch({ succeeded, failed, code }) {
          checkBinding();
          job.succeeded += succeeded.length;
          job.failed += failed.length;
          for (const endpoint of failed) job.failures.push({ id: endpoint, code: code ?? 'SYNC_FAILED' });
          await audit?.batch(succeeded, failed, code);
          await persist(key, job);
        },
      });
      checkBinding();
      if (result.mappingWarning) job.mappingWarning = true;
      if (result.code === 'PLAN_CHANGED' && result.conflicts?.length) {
        const known = new Set(job.failures.map((item) => item.id));
        for (const id of result.conflicts) if (!known.has(id)) job.failures.push({ id, code: 'PLAN_CHANGED' });
      }
      job.phase = job.succeeded === job.total ? 'completed' : job.succeeded ? 'partial' : 'failed';
      if (job.phase !== 'completed') job.code = result.code ?? 'SYNC_FAILED';
    } catch (error) {
      job.phase = signal.aborted ? 'cancelled' : job.succeeded ? 'partial' : 'failed';
      job.code = signal.aborted ? 'CANCELLED' : failure(error).code;
    }
    try { await audit?.finish(); }
    catch { job.historyWarning = true; }
    if (current()) {
      try { await persist(key, job); }
      catch { job.phase = 'interrupted'; job.code = 'STORAGE_ERROR'; }
    }
  }

  function releaseTask(key, task) {
    running.delete(key);
    try { task.release(); }
    catch { task.job.historyWarning = true; }
  }

  async function confirm(id, projectId, workspace, planId, signal, confirmRoot) {
    const saved = plans.get(id);
    if (!saved || saved.planId !== planId) return { ok: false, code: 'PLAN_CHANGED' };
    plans.delete(id);
    try {
      requireState(saved.expires > now() && scopeFor(id) === saved.scope, 'PLAN_CHANGED');
      const ctx = await context(id, projectId, workspace, signal);
      const prepared = await buildPlan(ctx, saved.retry, storageHome, inventory, saved.choices, saved.folderChoices);
      ctx.signal.throwIfAborted();
      requireState(saved.signature === prepared.signature && saved.expires > now(), 'PLAN_CHANGED');
      prepared.confirmRoot = confirmRoot === true;
      return await launch(id, ctx, prepared);
    } catch (error) { return failure(error); }
  }

  async function launch(id, ctx, prepared) {
    ctx.signal.throwIfAborted();
    requireState(!disposed && scopeFor(id) === ctx.scope, 'PLAN_CHANGED');
    if (prepared.plan.rootIds?.length && prepared.confirmRoot !== true) return { ok: false, code: 'ROOT_CONFIRM_REQUIRED' };
    requireState(!running.has(ctx.key) && !isSyncBusy(prepared.identity), 'SYNC_BUSY');
    const job = { jobId: randomUUID(), phase: 'running', total: prepared.plan.total, succeeded: 0, failed: 0, failures: [] };
    const task = { id, job, controller: new AbortController() };
    try { task.release = trackOperation(storageHome, ctx.key, job.jobId, true); }
    catch { requireState(false, 'STORAGE_ERROR'); }
    requireState(task.release, 'SYNC_BUSY');
    const ready = recover(ctx.key);
    running.set(ctx.key, task);
    try {
      if (!await ready) job.historyWarning = true;
      await persist(ctx.key, job);
      requireState(!disposed && !ctx.scope.signal.aborted && scopeFor(id) === ctx.scope, 'PLAN_CHANGED');
    } catch (error) {
      releaseTask(ctx.key, task);
      throw error;
    }
    latest.set(ctx.key, job);
    task.done = execute(task, ctx, prepared).finally(() => releaseTask(ctx.key, task)).then(() => {
      if (!disposed && !ctx.scope.signal.aborted && scopeFor(id) === ctx.scope) return refresh(ctx.key);
    });
    return { ok: true, job: structuredClone(job) };
  }

  return { preview, confirm, context, launch, recover, busy: (key) => running.has(key),
    cancel(id, projectId, jobId) {
      const scope = scopeFor(id);
      const task = running.get(scope?.key);
      if (scope?.projectId !== projectId || task?.id !== id || task.job.jobId !== jobId) {
        return { ok: false, code: 'PLAN_CHANGED' };
      }
      task.controller.abort();
      return { ok: true, job: structuredClone(task.job) };
    },
    forgetHistory(key, id) {
      const job = latest.get(key);
      if (job && historyOwners.get(job) === id) historyOwners.delete(job);
    },
    async status(id, state) {
      const scope = scopeFor(id);
      if (!scope) return state;
      try {
        if (!await recover(scope.key)) state = { ...state, historyWarning: true };
        const saved = running.has(scope.key) ? null : await journal.read(scope.key);
        if (scopeFor(id) !== scope) return { phase: 'discovering', projectId: state.projectId };
        const cached = latest.get(scope.key);
        const job = saved && !running.has(scope.key) && saved.jobId !== cached?.jobId ? saved : cached;
        if (!job) return state;
        const snapshot = structuredClone(job);
        const task = running.get(scope.key);
        if (task?.job === job) {
          snapshot.phase = 'running';
          if (task.activity) snapshot.activity = { ...task.activity };
          snapshot.canCancel = task.id === id;
          if (task.controller.signal.aborted) snapshot.cancelling = true;
        } else if (job.phase === 'running') snapshot.canCancel = false;
        else if (historyOwners.get(job) === id) snapshot.historyAvailable = true;
        applyVerification(snapshot, inventory?.confirmedOperations?.(scope));
        return { ...state, job: snapshot };
      } catch { return { ...state, code: 'STORAGE_ERROR' }; }
    },
    dispose() {
      disposed = true;
      plans.clear();
      for (const task of running.values()) task.controller.abort();
      return Promise.allSettled([...running.values()].map((task) => task.done));
    },
  };
}

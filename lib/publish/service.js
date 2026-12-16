import { randomUUID } from 'node:crypto';
import { isSyncBusy, runSync } from '../sync.js';
import { createJournal } from './journal.js';
import { buildPlan, digest, identify, requireState } from './plan.js';

const safeCodes = new Set(['PLAN_CHANGED', 'SYNC_BUSY', 'NOT_READY', 'SOURCE_INCOMPLETE', 'CONFIG_MISSING',
  'PROJECT_NOT_AVAILABLE', 'NO_ENDPOINTS', 'STORAGE_ERROR', 'AUTH_FAILED', 'INVALID_OPENAPI', 'LEDGER_WRITE_FAILED']);
const failure = (error) => ({ ok: false, code: safeCodes.has(error?.code) ? error.code : 'SYNC_FAILED' });

export function createPublisher({ projects, readConfig, scopeFor, refresh, storageHome, syncOptions,
  journal = createJournal({ storageHome }), now = Date.now }) {
  const plans = new Map();
  const running = new Map();
  const latest = new Map();
  let disposed = false;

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
    return { workspace, root: scope.root, key: scope.key, config, scope, signal: AbortSignal.any([scope.signal, signal]) };
  }

  async function preview(id, projectId, workspace, retry, signal) {
    try {
      const ctx = await context(id, projectId, workspace, signal);
      requireState(!running.has(ctx.key), 'SYNC_BUSY');
      const { plan, signature } = await buildPlan(ctx, retry, storageHome);
      ctx.signal.throwIfAborted();
      requireState(plan.total, 'NO_ENDPOINTS');
      const planId = randomUUID();
      plans.set(id, { planId, signature, retry, scope: ctx.scope, expires: now() + 300000 });
      return { ok: true, plan: { ...plan, planId } };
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
    try {
      const result = await runSync({ root: ctx.root, endpointIds: prepared.endpointIds, confirm: true }, config, exec, {
        ...syncOptions, storageHome, scan: prepared.scan, identity: prepared.identity, expectedBaseline: prepared.baseline,
        verifiedRemote: prepared.plan.verifiedRemote === true && prepared.endpointIds.length === 1,
        bindingSignal: scope.signal, checkBinding,
        async beforeBatch() {
          signal.throwIfAborted();
          const identity = await identify({ ...ctx, signal });
          requireState(!disposed && current() && identity.key === key &&
            identity.projectRoot === prepared.identity.projectRoot && digest(readConfig(id)) === digest(config), 'PLAN_CHANGED');
        },
        async onBatch({ succeeded, failed, code }) {
          checkBinding();
          job.succeeded += succeeded.length;
          job.failed += failed.length;
          for (const endpoint of failed) job.failures.push({ id: endpoint, code: code ?? 'SYNC_FAILED' });
          await persist(key, job);
        },
      });
      checkBinding();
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
    if (current()) {
      try { await persist(key, job); }
      catch { job.phase = 'interrupted'; job.code = 'STORAGE_ERROR'; }
    }
    running.delete(key);
    if (!disposed && current()) await refresh(key);
  }

  async function confirm(id, projectId, workspace, planId, signal) {
    const saved = plans.get(id);
    if (!saved || saved.planId !== planId) return { ok: false, code: 'PLAN_CHANGED' };
    plans.delete(id);
    try {
      requireState(saved.expires > now() && scopeFor(id) === saved.scope, 'PLAN_CHANGED');
      const ctx = await context(id, projectId, workspace, signal);
      const prepared = await buildPlan(ctx, saved.retry, storageHome);
      ctx.signal.throwIfAborted();
      requireState(saved.signature === prepared.signature && saved.expires > now(), 'PLAN_CHANGED');
      return await launch(id, ctx, prepared);
    } catch (error) { return failure(error); }
  }

  async function launch(id, ctx, prepared) {
    ctx.signal.throwIfAborted();
    requireState(!disposed && scopeFor(id) === ctx.scope, 'PLAN_CHANGED');
    requireState(!running.has(ctx.key) && !isSyncBusy(prepared.identity), 'SYNC_BUSY');
    const job = { jobId: randomUUID(), phase: 'running', total: prepared.plan.total, succeeded: 0, failed: 0, failures: [] };
    const task = { id, job, controller: new AbortController() };
    running.set(ctx.key, task);
    try {
      await persist(ctx.key, job);
      requireState(!disposed && !ctx.scope.signal.aborted && scopeFor(id) === ctx.scope, 'PLAN_CHANGED');
    } catch (error) {
      running.delete(ctx.key);
      throw error;
    }
    latest.set(ctx.key, job);
    task.done = execute(task, ctx, prepared);
    return { ok: true, job: structuredClone(job) };
  }

  return { preview, confirm, context, launch, busy: (key) => running.has(key),
    cancel(id, projectId, jobId) {
      const scope = scopeFor(id);
      const task = running.get(scope?.key);
      if (scope?.projectId !== projectId || task?.id !== id || task.job.jobId !== jobId) {
        return { ok: false, code: 'PLAN_CHANGED' };
      }
      task.controller.abort();
      return { ok: true, job: structuredClone(task.job) };
    },
    async status(id, state) {
      const scope = scopeFor(id);
      if (!scope) return state;
      try {
        const saved = latest.has(scope.key) ? null : await journal.read(scope.key);
        if (scopeFor(id) !== scope) return { phase: 'discovering', projectId: state.projectId };
        const job = latest.get(scope.key) ?? saved;
        return job ? { ...state, job: structuredClone(job) } : state;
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

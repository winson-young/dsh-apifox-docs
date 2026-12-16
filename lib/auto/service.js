import { isAbsolute } from 'node:path';
import { inspectWatchDiff } from '../baseline-tools.js';
import { resolveProjectRoot } from '../project-files.js';
import { discoverRoots } from './project-root.js';
import { initialize } from './initialize.js';
import { createScanQueue } from './queue.js';

const unbound = { phase: 'unbound', projectId: null };
const metrics = ({ counts, canRetryUpload }) => counts ? { ...counts, counts, canRetryUpload } : {};
const errors = new Set(['DISABLED', 'NO_PROJECT', 'NO_ENDPOINTS', 'BASELINE_INVALID', 'BASELINE_LIMIT',
  'PROJECT_CHANGED', 'DISCOVERY_LIMIT', 'ROOT_MISSING', 'INCOMPLETE_SOURCE']);
function publicCode(code) {
  if (code === 'NO_FRAMEWORK') return 'NO_PROJECT';
  if (code === 'SOURCE_INCOMPLETE') return 'INCOMPLETE_SOURCE';
  return errors.has(code) ? code : 'FAILED';
}

export function createAutoService({ projects, watcher, workspaceFor, readConfig, storageHome, scanShared,
  discover = discoverRoots, init = initialize, pollMs = 2500, onError = () => {} }) {
  const sessions = new Map();
  const enqueue = createScanQueue(init);
  const lifetime = new AbortController();
  const closedDuringRestore = new Set();
  let restoring = true;
  const status = (id) => sessions.get(id)?.state ?? unbound;

  function close(id) {
    if (restoring) closedDuringRestore.add(id);
    const job = sessions.get(id);
    sessions.delete(id);
    job?.controller.abort();
    job?.bindingLifetime.abort();
    watcher.releaseAuto(id);
  }

  function open(id, { force = false, candidateId, expectedId, reconcile = false, resume = false } = {}) {
    if (!id || lifetime.signal.aborted) return;
    if (sessions.has(id) && !force && status(id).code !== 'ROOT_MISSING') return;
    const previous = resume ? sessions.get(id) : undefined;
    if (previous) previous.controller.abort();
    else if (sessions.has(id)) close(id);
    const controller = new AbortController();
    const job = { controller, state: unbound, bindingLifetime: previous?.bindingLifetime ?? new AbortController(),
      target: previous?.target };
    sessions.set(id, job);
    const { signal } = controller;
    const update = (patch) => {
      if (!signal.aborted) job.state = { ...job.state, ...patch };
    };
    const current = () => !signal.aborted && job.scope === JSON.stringify(readConfig(id));
    async function run() {
      const binding = await projects.getBinding(id);
      signal.throwIfAborted();
      if (!binding) { sessions.delete(id); return; }
      const projectId = binding.id;
      update({ phase: 'discovering', projectId, revision: binding.revision });
      const config = readConfig(id);
      job.scope = JSON.stringify(config);
      if (!config.enabled) return update({ phase: 'error', code: 'DISABLED' });
      if (binding.paused) return update({ phase: 'paused', root: binding.localRoot });
      const workspace = await workspaceFor(id, signal);
      signal.throwIfAborted();
      job.workspace = workspace;
      if (!workspace || !isAbsolute(workspace) || (binding.workspaceRoot && binding.workspaceRoot !== workspace)) {
        return update({ phase: 'error', code: 'ROOT_MISSING' });
      }
      const candidates = await discover(workspace, { signal });
      signal.throwIfAborted();
      update({ candidates });
      if (!candidates.length) return update({ phase: 'error', code: binding.localRoot ? 'ROOT_MISSING' : 'NO_PROJECT' });
      const chosen = candidateId && expectedId === projectId;
      const target = chosen ? candidates.find((item) => item.id === candidateId)
        : binding.localRoot ? candidates.find((item) => item.root === binding.localRoot)
          : candidates.length === 1 ? candidates[0] : undefined;
      if (!target) {
        return update({ phase: 'select', ...(chosen || binding.localRoot ? { code: 'ROOT_MISSING' } : {}) });
      }
      const { root } = target;
      if (binding.localRoot !== root || !binding.workspaceRoot) {
        if (!await projects.saveRoot(id, projectId, workspace, root)) {
          return update({ phase: 'error', code: 'PROJECT_CHANGED' });
        }
        const saved = await projects.getBinding(id);
        update({ revision: saved?.revision });
      }
      signal.throwIfAborted();
      update({ phase: 'queued', root, framework: target.framework });
      const key = JSON.stringify([target.id, projectId, config.branchId, config.moduleId, config.targetEndpointFolderId,
        config.targetSchemaFolderId, config.adapter, config.include, config.exclude]);
      const result = await enqueue(key, { workspace, root, config, storageHome, scanShared }, {
        signal, current, start: () => update({ phase: 'initializing' }),
      });
      if (!current()) return;
      job.scan = result.scan;
      const checkExisting = !result.initialized && (reconcile || !config.watchEnabled);
      if (checkExisting) {
        const path = await resolveProjectRoot(workspace, root, signal);
        const scan = result.scan ?? await scanShared?.({ projectRoot: path, config, signal });
        const fresh = await inspectWatchDiff(path, config, { storageHome, signal, scan });
        if (!current()) return;
        if (!fresh.baselineExists || fresh.identity.key !== result.key) return update({ phase: 'error', code: 'PROJECT_CHANGED' });
        job.scan = fresh.scan;
        update({ ...metrics(fresh), branch: result.branch, lastCheckedAt: new Date().toISOString() });
      }
      if (!job.target || job.target.key !== result.key || job.target.root !== root) {
        job.target = { key: result.key, projectId, root, signal: job.bindingLifetime.signal };
      }
      if (!checkExisting) {
        // When reopening a project, wait for the watch scan instead of displaying stale initial observations.
        update({ ...(result.scan && metrics(result)), branch: result.branch, lastCheckedAt: result.lastFullScanAt });
      }
      update({ phase: 'ready' });
      if (!config.watchEnabled) return update({ code: 'WATCH_DISABLED' });
      function onChange(change, scan) {
        if (!current()) return;
        if (change.scopeChanged || (change.key && change.key !== job.target.key)) {
          job.scan = undefined;
          queueMicrotask(() => { if (!signal.aborted) open(id, { force: true }); });
          return;
        }
        if (change.counts || change.code === 'WATCH_DEGRADED') job.scan = scan;
        const code = change.code === 'WATCH_MANUALLY_STOPPED' ? 'STOPPED' : change.code;
        update({ phase: change.waiting ? 'waiting' : change.watching ? 'watching' : 'ready', code,
          ...metrics(change), lastCheckedAt: change.lastCheckedAt ?? job.state.lastCheckedAt });
      }
      const started = await watcher.startAuto({ sessionId: id, workspace, root, signal, onChange });
      onChange(started);
    }
    job.done = run().catch((error) => {
      if (signal.aborted) return;
      update({ phase: 'error', code: publicCode(error?.code) });
    });
  }

  async function restore() {
    try {
      const pending = new Set();
      for (const id of await projects.listSessionIds()) {
        if (lifetime.signal.aborted) break;
        if (closedDuringRestore.has(id) || sessions.has(id)) continue;
        open(id);
        const done = sessions.get(id)?.done;
        if (done) {
          pending.add(done);
          done.finally(() => pending.delete(done));
          if (pending.size >= 8) await Promise.race(pending);
        }
      }
      await Promise.all(pending);
    } catch {
      if (!lifetime.signal.aborted) onError('Could not restore Apifox session bindings');
    } finally {
      restoring = false;
      closedDuringRestore.clear();
    }
  }

  async function setPaused(id, projectId, revision, paused) {
    const job = sessions.get(id);
    if (!job || job.state.projectId !== projectId || job.state.revision !== revision
      || !await projects.setPaused(id, projectId, revision, paused)) {
      return { ...status(id), code: 'BINDING_CHANGED' };
    }
    if (job !== sessions.get(id)) return status(id);
    if (paused) {
      job.controller.abort();
      job.scan = undefined;
      watcher.releaseAuto(id);
      job.state = { ...job.state, phase: 'paused', code: undefined };
      const saved = await projects.getBinding(id);
      job.state.revision = saved?.revision;
    } else {
      open(id, { force: true, resume: true });
      return { phase: 'discovering', projectId };
    }
    return status(id);
  }

  function afterTool(id, root, action) {
    const job = sessions.get(id);
    if (!job || job.state.root !== root || job.state.phase === 'paused') return;
    if (action === 'reset') {
      job.controller.abort();
      job.scan = undefined;
      job.bindingLifetime.abort();
      job.state = { phase: 'error', projectId: job.state.projectId, root, code: 'RESET', candidates: job.state.candidates };
    } else {
      open(id, { force: true, reconcile: true });
    }
  }

  function checkConfig() {
    for (const [id, job] of [...sessions]) {
      if (!job.scope) continue;
      try {
        if (job.scope !== JSON.stringify(readConfig(id))) open(id, { force: true });
      } catch {
        close(id);
      }
    }
  }
  async function recheck(id) {
    const job = sessions.get(id);
    if (!job || job.checking) return;
    job.checking = true;
    try {
      const workspace = await workspaceFor(id, job.bindingLifetime.signal);
      if (sessions.get(id) !== job) return;
      if (!workspace) close(id);
      else if (job.workspace && job.workspace !== workspace) open(id, { force: true });
    } catch { /* A transient metadata error does not imply deletion. */ }
    finally { job.checking = false; }
  }
  const sweep = setInterval(() => {
    for (const id of sessions.keys()) void recheck(id);
  }, 60000);
  sweep.unref?.();
  const timer = setInterval(checkConfig, pollMs);
  timer.unref?.();
  function restart(id, expectedId, candidateId) {
    const previous = status(id);
    if (previous.projectId !== expectedId || (candidateId && !previous.candidates?.some((item) => item.id === candidateId))) return previous;
    open(id, { force: true, expectedId, candidateId });
    return { phase: 'discovering', projectId: expectedId };
  }
  return {
    open, close, restore, recheck, checkConfig, afterTool, setPaused, autoStatus: status, retry: restart, selectRoot: restart,
    snapshotFor(id) {
      const job = sessions.get(id);
      if (!job?.scan || !job.target || job.controller.signal.aborted || job.state.phase === 'error') return;
      if (job.scope === JSON.stringify(readConfig(id))) return job.scan;
    },
    scopeFor(id) {
      const target = sessions.get(id)?.target;
      return target?.signal.aborted ? undefined : target;
    },
    acceptView(id, target, previous, scan, view) {
      const job = sessions.get(id);
      if (!job || job.target !== target || job.controller.signal.aborted || job.scan !== previous
        || job.scope !== JSON.stringify(readConfig(id)) || target.key !== view.scopeKey) return;
      job.scan = scan;
      job.state = { ...job.state, ...metrics(view), lastCheckedAt: new Date().toISOString() };
    },
    async refresh(key) {
      await Promise.all([...sessions].map(async ([id, job]) => {
        const { signal } = job.controller;
        if (job.target?.key !== key || signal.aborted) return;
        const ticket = job.refreshTicket = Symbol();
        const previous = job.scan;
        try {
          const config = readConfig(id);
          const path = await resolveProjectRoot(job.workspace, job.target.root, signal);
          const scan = await scanShared?.({ projectRoot: path, config, signal });
          const fresh = await inspectWatchDiff(path, config, { storageHome, signal, scan });
          if (signal.aborted || job.refreshTicket !== ticket || job.scan !== previous) return;
          if (fresh.identity.key !== key || !fresh.baselineExists) return open(id, { force: true });
          job.scan = fresh.scan;
          job.state = { ...job.state, ...metrics(fresh), lastCheckedAt: new Date().toISOString() };
        } catch {
          if (!signal.aborted && job.refreshTicket === ticket) job.state = { ...job.state, code: 'WATCH_DEGRADED' };
        }
      }));
    },
    idle: (id) => sessions.get(id)?.done,
    dispose() {
      lifetime.abort();
      clearInterval(sweep);
      clearInterval(timer);
      for (const id of sessions.keys()) close(id);
    },
  };
}

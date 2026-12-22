import { isAbsolute } from 'node:path';
import { inspectWatchDiff } from '../baseline-tools.js';
import { resolveProjectRoot } from '../project-files.js';
import { initialize, InitializationError } from './initialize.js';
import { createScanQueue } from './queue.js';
import { createWatchSchedule } from '../watch/debounce.js';
import { noticeFacts } from '../notifications/coordinator.js';

const unbound = { phase: 'unbound', projectId: null };
const metrics = ({ counts, canRetryUpload }) => counts ? { counts, canRetryUpload } : {};
const errors = new Set(['DISABLED', 'NO_PROJECT', 'NO_ENDPOINTS', 'BASELINE_INVALID', 'BASELINE_LIMIT',
  'PROJECT_CHANGED', 'DISCOVERY_LIMIT', 'ROOT_MISSING', 'INCOMPLETE_SOURCE']);
function publicCode(code) {
  if (code === 'NO_FRAMEWORK') return 'NO_PROJECT';
  if (code === 'SOURCE_INCOMPLETE') return 'INCOMPLETE_SOURCE';
  return errors.has(code) ? code : 'FAILED';
}

export function createAutoService({ projects, watcher, workspaceFor, readConfig, storageHome, scanShared, inventory,
  init = initialize, pollMs = 2500, notify = () => {}, invalidate = () => {}, notices, local }) {
  const sessions = new Map();
  const enqueue = createScanQueue(init);
  const lifetime = new AbortController();
  const status = (id) => sessions.get(id)?.state ?? unbound;
  function observe(id, job, facts) {
    if (!notices || !facts || job.controller.signal.aborted || sessions.get(id) !== job) return;
    void notices.observe(id, job.target, facts, readConfig(id))?.catch(() => {});
  }
  function publish(id, job, changes) {
    if (sessions.get(id) !== job) return;
    job.state = { ...job.state, ...changes };
    notify(id);
  }

  // Unlike a workbench read, only a settled scan may advance local tracking.
  async function track(id, job, daily, requestSignal) {
    const { scan, target: scope, workspace } = job;
    if (!local || !scan || !scope) return observe(id, job, daily);
    const { signal } = job.controller;
    const current = () => !signal.aborted && sessions.get(id) === job && job.target === scope
      && job.scope === JSON.stringify(readConfig(id));
    const stable = () => !job.state.scan || (job.state.scan.phase === 'idle' && !job.state.scan.outdated);
    try {
      const member = { id, scope, workspace, config: readConfig(id), revision: job.state.revision, signal, current, stable, daily,
        publish(localChanges, facts) {
          observe(id, job, facts);
          publish(id, job, { localChanges });
        } };
      await local.accept(member, scan, () => scan === job.scan && !requestSignal?.aborted && stable());
    } catch {
      if (current()) publish(id, job, { localChanges: { ...job.state.localChanges, code: 'LOCAL_STORAGE' } });
    }
  }

  function close(id) {
    const job = sessions.get(id);
    sessions.delete(id);
    notices?.release(id);
    job?.controller.abort();
    job?.bindingLifetime.abort();
    watcher.releaseAuto(id);
    if (job) notify(id);
  }

  function open(id, { force = false, reconcile = false, resume = false } = {}) {
    if (!id || lifetime.signal.aborted) return;
    if (sessions.has(id) && !force && status(id).code !== 'ROOT_MISSING') return;
    const previous = resume ? sessions.get(id) : undefined;
    if (previous) previous.controller.abort();
    else if (sessions.has(id)) close(id);
    const controller = new AbortController();
    const job = { controller, state: unbound, bindingLifetime: previous?.bindingLifetime ?? new AbortController(),
      target: previous?.target, toolToken: Symbol() };
    sessions.set(id, job);
    const { signal } = controller;
    const update = (patch) => {
      if (!signal.aborted) publish(id, job, patch);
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
      const root = binding.localRoot;
      if (!root) return update({ phase: 'error', code: 'ROOT_MISSING' });
      if (binding.canonicalRoot && binding.canonicalRoot !== await resolveProjectRoot(workspace, root, signal)) {
        return update({ phase: 'error', code: 'PROJECT_CHANGED' });
      }
      signal.throwIfAborted();
      update({ phase: 'queued', root });
      const key = JSON.stringify([binding.rootKey ?? [workspace, root], projectId, config.branchId, config.moduleId,
        config.targetEndpointFolderId, config.targetSchemaFolderId, config.adapter, config.include, config.exclude]);
      const result = await enqueue(key, { workspace, root, config, storageHome, scanShared, diagnose: local?.diagnose }, {
        signal, current, start: () => update({ phase: 'initializing' }),
      });
      if (!current()) return;
      job.scan = result.scan;
      update({ framework: result.framework });
      const checkExisting = !result.initialized && (reconcile || !config.watchEnabled);
      let facts;
      if (checkExisting) {
        const path = await resolveProjectRoot(workspace, root, signal);
        const scan = result.scan ?? await scanShared?.({ projectRoot: path, config, signal });
        const fresh = await inspectWatchDiff(path, config, { storageHome, signal, scan });
        if (!current()) return;
        if (!fresh.baselineExists || fresh.identity.key !== result.key) return update({ phase: 'error', code: 'PROJECT_CHANGED' });
        job.scan = fresh.scan;
        facts = noticeFacts(fresh);
        update({ ...metrics(fresh), branch: result.branch, lastCheckedAt: new Date().toISOString() });
      }
      if (!job.target || job.target.key !== result.key || job.target.root !== root) {
        job.target = { key: result.key, rootKey: binding.rootKey, projectId, root, signal: job.bindingLifetime.signal };
      }
      if (!checkExisting) {
        // When reopening a project, wait for the watch scan instead of displaying stale initial observations.
        update({ ...(result.scan && metrics(result)), branch: result.branch, lastCheckedAt: result.lastFullScanAt });
      }
      // A reused baseline isn't a current scan. Wait for the first stable watch result.
      if (result.initialized && result.scan && !result.counts?.changed) {
        facts = noticeFacts({ counts: result.counts, changes: [], projection: result.projection });
      }
      if (job.scan) await track(id, job, facts);
      if (!current()) return;
      update({ phase: 'ready' });
      if (!config.watchEnabled) return update({ code: 'WATCH_DISABLED' });
      function onChange(change, scan) {
        if (!current()) return;
        if (change.scopeChanged || (change.key && change.key !== job.target.key)) {
          job.scan = undefined;
          queueMicrotask(() => { if (!signal.aborted) open(id, { force: true }); });
          return;
        }
        if (change.counts && scan) {
          job.scan = scan;
          job.nextObservation = { scan, daily: change.facts };
        }
        if (change.code === 'WATCH_DEGRADED' && !change.counts || change.code === 'WATCH_START_FAILED') {
          update({ code: change.code, phase: 'ready', scan: { ...job.state.scan, phase: 'failed', outdated: true } });
          return;
        }
        const code = change.code === 'WATCH_MANUALLY_STOPPED' ? 'STOPPED' : change.code;
        update({ phase: change.waiting ? 'waiting' : change.watching ? 'watching' : 'ready', code,
          ...metrics(change), lastCheckedAt: change.lastCheckedAt ?? job.state.lastCheckedAt });
      }
      function onProgress(scan) {
        if (!current()) return;
        const old = job.state.scan;
        if (old?.phase === scan.phase && old.outdated === scan.outdated && old.queueReason === scan.queueReason) {
          job.state = { ...job.state, scan };
        } else update({ scan });
        const next = job.nextObservation;
        if (scan.phase === 'idle' && !scan.outdated && next && next.scan === job.scan) {
          void track(id, job, next.daily);
        }
        if (scan.phase !== 'scanning') job.nextObservation = undefined;
      }
      const onManual = (scan, requestSignal) => checkRemote(id, job, scan, requestSignal);
      const started = await watcher.startAuto({ sessionId: id, workspace, root, signal, onChange, onProgress, onManual });
      if (started.waiting) onProgress({ phase: 'queued', queueReason: 'waiting-directory', outdated: true });
      onChange(started);
    }
    job.done = run().catch((error) => {
      if (signal.aborted) return;
      const diagnostic = error instanceof InitializationError && error.diagnostic;
      update({ phase: 'error', code: publicCode(error?.code), ...(diagnostic && { diagnostic }) });
    });
  }

  // The latest request owns the indicator; a late completion cannot clear a newer check.
  function beginCheck(id, target) {
    const job = sessions.get(id);
    if (!job || job.target !== target) return () => {};
    const ticket = job.checkTicket = Symbol();
    const progress = checkStage => {
      if (ticket !== job.checkTicket || job.controller.signal.aborted) return;
      if (!checkStage) job.checkTicket = null;
      publish(id, job, { checkStage });
    };
    progress('scanning');
    return progress;
  }

  async function checkRemote(id, job, scan, requestSignal) {
    if (!inventory || !scan) return;
    const signal = AbortSignal.any([job.controller.signal, requestSignal]);
    const progress = beginCheck(id, job.target);
    try {
      const { remoteCheck, report } = await inventory.check(id, job.target, job.workspace, scan, signal, false, progress);
      if (!signal.aborted) publish(id, job, { remoteCheck, checkReport: report });
    } finally { progress(null); }
  }

  // Watch-disabled sessions can still check explicitly. Use the same scheduler and scan pool,
  // with no file handles or persistent background work.
  function runManual(id, job) {
    const schedule = job.manual;
    const { signal } = job.controller;
    const current = () => !signal.aborted && sessions.get(id) === job && job.scope === JSON.stringify(readConfig(id));
    const progress = () => publish(id, job, { scan: schedule.snapshot() });
    schedule.request('manual');
    if (job.checkingManually) { progress(); return; }
    job.checkingManually = true;
    async function run() {
      while (current() && schedule.snapshot().pending) {
        const token = schedule.take();
        progress();
        try {
          const config = readConfig(id);
          const path = await resolveProjectRoot(job.workspace, job.target.root, signal);
          invalidate(path);
          const scan = await scanShared?.({ projectRoot: path, config, signal, onQueued(waiting) {
            if (!current()) return;
            schedule.queued(waiting ? 'scan-limit' : null);
            progress();
          } });
          if (current() && schedule.isCurrent(token)) await checkRemote(id, job, scan, signal);
          const fresh = await inspectWatchDiff(path, config, { storageHome, signal, scan });
          if (!current()) return;
          if (!fresh.baselineExists || fresh.identity.key !== job.target.key) return open(id, { force: true });
          const stable = schedule.isCurrent(token);
          schedule.finish(token, stable);
          if (!stable) continue;
          job.scan = fresh.scan;
          const snapshot = schedule.snapshot();
          publish(id, job, { ...metrics(fresh), scan: snapshot, lastCheckedAt: snapshot.lastCompletedAt,
            code: config.watchEnabled ? 'WATCH_DEGRADED' : 'WATCH_DISABLED' });
          await track(id, job, noticeFacts(fresh));
        } catch {
          if (!current()) return;
          schedule.finish(token, false);
          if (schedule.snapshot().pending) continue;
          schedule.fail();
          progress();
        }
      }
    }
    void run().finally(() => { job.checkingManually = false; });
  }

  function checkNow(id, projectId, revision) {
    const job = sessions.get(id);
    if (!job?.target || job.state.projectId !== projectId || job.state.revision !== revision
      || job.controller.signal.aborted || !['watching', 'ready'].includes(job.state.phase)
      || job.scope !== JSON.stringify(readConfig(id))) return { ...status(id), code: 'BINDING_CHANGED' };
    if (!watcher.checkNow?.(id)) {
      job.manual ??= createWatchSchedule();
      runManual(id, job);
    }
    return status(id);
  }

  async function setPaused(id, projectId, revision, paused) {
    const job = sessions.get(id);
    if (!job || job.state.projectId !== projectId || job.state.revision !== revision
      || !await projects.setPaused(id, projectId, revision, paused)) {
      return { ...status(id), code: 'BINDING_CHANGED' };
    }
    if (job !== sessions.get(id)) return status(id);
    if (paused) {
      job.toolToken = Symbol();
      notices?.release(id);
      job.controller.abort();
      job.scan = undefined;
      watcher.releaseAuto(id);
      const saved = await projects.getBinding(id);
      publish(id, job, { phase: 'paused', scan: undefined, code: undefined, revision: saved?.revision });
    } else {
      open(id, { force: true, resume: true });
      return { phase: 'discovering', projectId };
    }
    return status(id);
  }

  // A retry can replace the job without changing the directory, project or binding revision.
  function afterTool(id, root, action, token) {
    const job = sessions.get(id);
    if (!job || job.toolToken !== token || job.state.root !== root || job.state.phase === 'paused') return;
    if (action === 'reset') {
      job.toolToken = Symbol();
      notices?.release(id);
      job.controller.abort();
      job.scan = undefined;
      job.bindingLifetime.abort();
      job.state = { phase: 'error', projectId: job.state.projectId, root, code: 'RESET' };
      notify(id);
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
  function restart(id, expectedId) {
    const previous = status(id);
    if (previous.projectId !== expectedId) return previous;
    open(id, { force: true });
    return { phase: 'discovering', projectId: expectedId };
  }
  return {
    beginCheck,
    open, close, recheck, checkConfig, afterTool, setPaused, checkNow, autoStatus: status, retry: restart,
    toolToken: (id) => sessions.get(id)?.toolToken,
    snapshotFor(id) {
      const job = sessions.get(id);
      if (!job?.scan || !job.target || job.controller.signal.aborted || job.state.phase === 'error') return;
      if (job.scope === JSON.stringify(readConfig(id))) return job.scan;
    },
    scopeFor(id) {
      const target = sessions.get(id)?.target;
      return target?.signal.aborted ? undefined : target;
    },
    acceptView(id, target, previous, scan, view, remoteCheck, checkReport, rescanSignal) {
      const job = sessions.get(id);
      if (!job || job.target !== target || job.controller.signal.aborted || job.scan !== previous
        || job.scope !== JSON.stringify(readConfig(id)) || target.key !== view.scopeKey) return;
      job.scan = scan;
      publish(id, job, { ...metrics(view), remoteCheck, checkReport, lastCheckedAt: new Date().toISOString() });
      // A cached preview is not a fresh observation and must not replace the combined receipt.
      if (rescanSignal) return track(id, job, view.facts, rescanSignal);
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
          publish(id, job, { ...metrics(fresh), lastCheckedAt: new Date().toISOString() });
          await track(id, job, noticeFacts(fresh));
        } catch {
          if (!signal.aborted && job.refreshTicket === ticket) publish(id, job, { code: 'WATCH_DEGRADED',
            scan: { ...job.state.scan, phase: 'failed', outdated: true } });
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

import { createHash } from 'node:crypto';
import { isAbsolute, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inspectWatchDiff, readBaselineStatus } from './baseline-tools.js';
import { resolveProjectRoot } from './project-files.js';
import { resolveScanRoot, scanProject } from './scan.js';
import { createProjectWatcher } from './watch/index.js';
import { WATCH_DEFAULTS } from './watch/debounce.js';
import { noticeFacts } from './notifications/coordinator.js';
import { createWatchNotifier } from './watch/notify.js';
import { readWatchState, WATCH_GROUPS, WATCH_ID_LIMIT, WATCH_STATE_VERSION, writeWatchState } from './watch/state.js';

const PENDING_BYTES = 2400;
const STOPPED = { phase: 'stopped' };
const rootMismatch = () => ({ ok: false, code: 'WATCH_ROOT_MISMATCH', message: '请先在当前会话面板切换本地项目目录。' });

export function watchOwner(agent) {
  const header = agent?.session?.header;
  if (['subagent', 'side'].includes(header?.origin) || header?.delegationDepth > 0) return undefined;
  const id = header?.id ?? agent?.session?.id ?? agent?.id;
  return typeof id === 'string' && id ? id : undefined;
}

function scopeOf(config) {
  return JSON.stringify([config.adapter, config.include, config.exclude, config.projectId, config.branchId,
    config.moduleId, config.targetEndpointFolderId, config.targetSchemaFolderId]);
}

// The bounded ID lists are notification details only. Counts always come from the full projection.
function dailyChanges({ changes, counts }, previous, now) {
  const { added, modified, removed, failed, changed } = counts;
  if (!changed) return null;
  const daily = changes.filter(({ kind }) => WATCH_GROUPS.includes(kind));
  const signature = createHash('sha256').update(JSON.stringify(daily.map((change) => [
    change.kind, change.id, change.previousFingerprint, change.currentFingerprint,
  ]))).digest('hex');
  const pending = {
    signature, added: [], modified: [], removed: [], failed: [],
    summary: { added, modified, removed, failed, changed },
    detectedAt: previous?.signature === signature ? previous.detectedAt : now,
  };
  let listed = 0;
  let bytes = 0;
  for (const { id, kind } of daily) {
    const charge = Buffer.byteLength(JSON.stringify(id)) + 1;
    if (listed >= WATCH_ID_LIMIT || bytes + charge > PENDING_BYTES) continue;
    pending[kind].push(id);
    listed++;
    bytes += charge;
  }
  return pending;
}

const rootKey = (root) => process.platform === 'win32' ? root.toLowerCase() : root;
const profileOf = (config) => JSON.stringify([config.adapter, config.include, config.exclude]);
const stopped = () => ({ watching: false, code: 'WATCH_MANUALLY_STOPPED' });

export function createWatchTools(ctx, readConfig, {
  storageHome, now = Date.now, notifier = createWatchNotifier(ctx), watcherOptions = {}, prepare = async () => {},
  scanShared = ({ projectRoot, config, signal }) => scanProject({ workspace: projectRoot, root: '.',
    adapter: config.adapter, include: config.include, exclude: config.exclude, signal, withBaselineCoverage: true }),
  invalidate = () => {}, pause, isPaused, maxActiveRoots = 8, noticeDiagnostics,
} = {}) {
  const roots = new Map();
  const members = new Map();
  const waiting = new Set();
  const starting = new Map();
  const manuallyStopped = new Set();
  const paused = isPaused ?? ((owner) => manuallyStopped.has(owner));
  const limit = Number.isSafeInteger(maxActiveRoots) && maxActiveRoots > 0 ? maxActiveRoots : 8;
  let active = 0;
  let disposed = false;

  function report(member, state, scan) {
    try {
      Promise.resolve(member.onChange?.(state, scan)).catch(() => {});
    } catch { /* The view may already have unmounted. */ }
  }

  function valid(member) {
    return !disposed && members.get(member.owner) === member && !member.controller.signal.aborted;
  }

  async function publish(member, result, config, { signal: scanSignal, isCurrent: scanCurrent }) {
    const { owner, pool, record: current } = member;
    const signal = AbortSignal.any([scanSignal, member.controller.signal]);
    const isCurrent = () => valid(member) && scanCurrent() && scopeOf(config) === scopeOf(readConfig(owner));
    if (!isCurrent()) return;
    // Cooldown and delivery receipts belong to a single session, even for a shared baseline.
    const storageIdentity = { ...result.identity, key: createHash('sha256')
      .update(JSON.stringify([result.identity.key, owner])).digest('hex').slice(0, 24) };
    const { identity } = result;
    const scope = scopeOf(config);
    const cached = current && current.scope === scope && current.state.projectKey === storageIdentity.key;
    const stored = cached ? { state: current.state, warning: current.storageWarning }
      : await readWatchState(storageIdentity, { storageHome, signal });
    if (!isCurrent()) return;
    const time = now();
    const timestamp = new Date(time).toISOString();
    const pending = result.baselineExists ? dailyChanges(result, stored.state?.pending, timestamp) : null;
    const status = pool.runtime.status(identity.projectRoot, pool.root);
    if (!isCurrent()) return;
    const state = {
      version: WATCH_STATE_VERSION, projectRoot: identity.projectRoot, projectKey: storageIdentity.key,
      ...(status.lastEventAt ? { lastEventAt: status.lastEventAt } : {}), lastScanAt: timestamp,
      pending,
      ...(stored.state?.cooldownUntil ? { cooldownUntil: stored.state.cooldownUntil } : {}),
      ...(pending && stored.state?.notifiedSignature ? { notifiedSignature: stored.state.notifiedSignature } : {}),
    };
    const record = { owner, scope, state, counts: result.counts, warning: result.warning,
      storageWarning: stored.warning, baselineExists: result.baselineExists };
    if (!member.auto && pending && config.askOnChange && config.projectId && notifier.available
      && pending.signature !== state.notifiedSignature && time >= (Date.parse(state.cooldownUntil) || 0)) {
      let delivered = false;
      try {
        delivered = await notifier.notify(owner, {
          projectRoot: identity.projectRoot, summary: pending.summary,
          ids: { added: pending.added, modified: pending.modified, removed: pending.removed, failed: pending.failed },
          strategy: config.overwriteBehavior,
        }, { signal, isCurrent });
      } catch {
        if (isCurrent()) record.warning = '无法向宿主发送接口变更提示，待确认项仍可在工具状态中查看。';
      }
      if (!isCurrent()) return;
      if (delivered) {
        state.notifiedSignature = pending.signature;
        state.cooldownUntil = new Date(now() + config.watchCooldownMs).toISOString();
      }
    }
    if (!isCurrent()) return;
    if (result.baselineExists || stored.state) {
      const written = await writeWatchState(storageIdentity, state, { storageHome, signal });
      if (written.warning) record.storageWarning = written.warning;
    }
    if (!isCurrent()) return;
    member.record = { ...record, key: identity.key };
    report(member, {
      counts: result.counts,
      facts: result.baselineExists ? noticeFacts(result) : undefined,
      canRetryUpload: result.canRetryUpload,
      key: identity.key,
      watching: status.watchedDirectories > 0, pending: result.counts.pending, lastCheckedAt: timestamp,
      ...(status.warning || !status.watchedDirectories ? { code: 'WATCH_DEGRADED' } : {}),
    }, result.scan);

  }

  function physicalSettings(pool) {
    const profiles = new Map();
    let watchDebounceMs = Infinity;
    for (const member of pool.members) {
      const config = readConfig(member.owner);
      if (!config.watchEnabled) continue;
      const { adapter, include, exclude, watchMaxFiles } = config;
      profiles.set(JSON.stringify([adapter, include, exclude, watchMaxFiles]), { adapter, include, exclude, watchMaxFiles });
      watchDebounceMs = Math.min(watchDebounceMs, config.watchDebounceMs ?? WATCH_DEFAULTS.debounceMs);
    }
    return { watchEnabled: !!profiles.size, watchDebounceMs, scanProfiles: [...profiles.values()] };
  }

  async function inspectRoot(pool, { projectRoot, signal, onQueued, source }) {
    const scans = new Map();
    const projections = new Map();
    const rows = [];
    const queued = new Set();
    let checking = 0;
    const queue = () => onQueued(checking > 0 || queued.size === scans.size, checking ? 'remote' : 'scan-limit');
    function waiting(profile, value) {
      if (signal.aborted) return;
      if (value) queued.add(profile);
      else queued.delete(profile);
      queue();
      if (value) {
        for (const row of rows) {
          if (valid(row.member) && profileOf(row.config) === profile && (source !== 'manual' || row.member.manual)) {
            report(row.member, { watching: false, waiting: true });
          }
        }
      }
    }
    for (const member of pool.members) {
      if (source === 'manual' && !member.manual) continue;
      const config = readConfig(member.owner);
      if (!config.watchEnabled) continue;
      const profile = profileOf(config);
      const scope = scopeOf(config);
      if (!scans.has(profile)) scans.set(profile, Promise.resolve().then(() => scanShared({
        projectRoot, config, signal, onQueued: (value) => waiting(profile, value),
      })));
      // A manual request can be merged with a file event. Check the requesting session,
      // even when another subscriber of the same project was visited first.
      const inspect = async (scan) => {
        if (member.manual && member.onManual && valid(member)) {
          // Export has its own deadline. Pause the local scanner budget during the request.
          checking++;
          queue();
          try { await member.onManual(scan, signal); }
          finally { checking--; queue(); }
        }
        return inspectWatchDiff(projectRoot, config, { storageHome, signal, scan });
      };
      const key = member.manual ? member : scope;
      if (!projections.has(key)) projections.set(key, scans.get(profile).then(inspect));
      rows.push({ member, config, projection: projections.get(key) });
    }
    const results = await Promise.allSettled(rows.map(({ projection }) => projection));
    signal.throwIfAborted();
    if (results.length && results.every((r) => r.status === 'rejected')) throw new Error('监听项目扫描失败。');
    const framework = results.find((r) => r.value?.framework === 'laravel')?.value.framework
      ?? results.find((r) => r.value?.framework)?.value.framework;
    return { framework, rows, results };
  }

  function startPool(pool) {
    active++;
    const runtime = createProjectWatcher({
      ...watcherOptions, now, readConfig: () => physicalSettings(pool),
      onDirty: invalidate,
      onProgress(scan) {
        if (pool.runtime !== runtime) return;
        for (const member of pool.members) {
          if (!valid(member) || (scan.source === 'manual' && !member.manual)) continue;
          if (scan.phase === 'failed' || scan.phase === 'idle') member.manual = false;
          if (scan.phase === 'idle' && member.failed) continue;
          member.onProgress?.(scan);
        }
      },
      inspect: (context) => inspectRoot(pool, context),
      async onResult({ rows, results }, context) {
        for (const [index, { member, config }] of rows.entries()) {
          if (!context.isCurrent()) return;
          if (!valid(member)) continue;
          try {
            if (results[index].status === 'rejected') throw results[index].reason;
            await publish(member, results[index].value, config, context);
            member.failed = false;
          } catch {
            if (!valid(member) || !context.isCurrent()) continue;
            member.failed = true;
            report(member, { watching: false, code: 'WATCH_DEGRADED' });
          }
        }
      },
      onStop({ reason }) {
        if (pool.runtime !== runtime) return;
        for (const member of [...pool.members]) {
          member.record = undefined;
          report(member, { watching: false, code: reason === 'disabled' ? 'WATCH_DISABLED' : 'WATCH_START_FAILED' });
          remove(member);
        }
      },
      onInvalidate({ reason }) {
        if (pool.runtime !== runtime) return;
        for (const member of pool.members) {
          member.record = undefined;
          const scope = scopeOf(readConfig(member.owner));
          if (reason === 'branch-changed' || reason === 'config-file-changed' || scope !== member.scope) {
            member.scope = scope;
            report(member, { watching: false, scopeChanged: true });
          }
        }
      },
    });
    pool.runtime = runtime;
    if (!runtime.start({ projectRoot: pool.root, owner: pool.root })) {
      for (const member of [...pool.members]) {
        report(member, { watching: false, code: 'WATCH_START_FAILED' });
        remove(member);
      }
    }
  }

  // Set iteration preserves FIFO across roots. New sessions on an existing root never consume a slot.
  function drain() {
    while (!disposed && active < limit && waiting.size) {
      const pool = waiting.values().next().value;
      waiting.delete(pool);
      startPool(pool);
    }
  }

  function remove(member) {
    if (!member || members.get(member.owner) !== member) return;
    const { pool } = member;
    members.delete(member.owner);
    member.cleanup?.();
    member.controller.abort();
    pool.members.delete(member);
    if (pool.members.size) return;
    roots.delete(rootKey(pool.root));
    waiting.delete(pool);
    if (pool.runtime) {
      pool.runtime.dispose();
      pool.runtime = undefined;
      active--;
    }
    if (!disposed) queueMicrotask(drain);
  }

  function subscribe(owner, projectRoot, auto) {
    const key = rootKey(projectRoot);
    const previous = members.get(owner);
    if (previous && rootKey(previous.pool.root) === key && !auto) return previous;
    if (previous) remove(previous);
    let pool = roots.get(key);
    if (!pool) {
      pool = { root: projectRoot, members: new Set() };
      roots.set(key, pool);
      waiting.add(pool);
    }
    const member = { owner, pool, scope: scopeOf(readConfig(owner)), controller: new AbortController(),
      auto: Boolean(auto), onChange: auto?.onChange, onProgress: auto?.onProgress, onManual: auto?.onManual };
    if (auto?.signal) {
      const abort = () => remove(member);
      auto.signal.addEventListener('abort', abort, { once: true });
      member.cleanup = () => auto.signal.removeEventListener('abort', abort);
    }
    members.set(owner, member);
    pool.members.add(member);
    if (pool.runtime) pool.runtime.rescan();
    else drain();
    return member;
  }

  async function startAuto({ sessionId: owner, workspace, root = '.', signal, onChange, onProgress, onManual }) {
    const failed = (code) => ({ watching: false, code });
    if (typeof owner !== 'string' || !owner) return failed('WATCH_SESSION_REQUIRED');
    if (typeof workspace !== 'string' || !isAbsolute(workspace) || typeof root !== 'string' || isAbsolute(root)) {
      return failed('WATCH_START_FAILED');
    }
    if (disposed || signal?.aborted) return failed('WATCH_CANCELLED');
    const ticket = {};
    starting.set(owner, ticket);
    try {
      const projectRoot = await resolveProjectRoot(workspace, root, signal);
      if (await paused(owner)) return stopped();
      if (disposed || signal?.aborted || starting.get(owner) !== ticket) return failed('WATCH_CANCELLED');
      if (!readConfig(owner).watchEnabled) return failed('WATCH_DISABLED');
      const member = subscribe(owner, projectRoot, { onChange, onProgress, onManual, signal });
      if (!valid(member)) return failed('WATCH_START_FAILED');
      return member.pool.runtime ? { watching: true } : { watching: false, waiting: true };
    } catch {
      return failed(signal?.aborted ? 'WATCH_CANCELLED' : 'WATCH_START_FAILED');
    } finally {
      if (starting.get(owner) === ticket) starting.delete(owner);
    }
  }

  function checkNow(owner) {
    const member = members.get(owner);
    if (!member || !valid(member) || !member.pool.runtime) return false;
    member.manual = true;
    if (member.pool.runtime.checkNow()) return true;
    member.manual = false;
    return false;
  }

  function releaseAuto(owner) {
    starting.delete(owner);
    remove(members.get(owner));
  }

  async function schedule(args, exec, options = {}) {
    const owner = watchOwner(exec?.agent);
    if (!owner) return { ok: false, code: 'WATCH_SESSION_REQUIRED', message: '请在项目的主会话中开启监听。' };
    const ticket = {};
    starting.set(owner, ticket);
    try {
      const binding = await prepare(owner, exec);
      const projectRoot = await resolveScanRoot(args.root, exec);
      if (binding?.canonicalRoot && relative(binding.canonicalRoot, projectRoot)) return rootMismatch();
      if (await paused(owner)) return { ok: false, code: 'WATCH_MANUALLY_STOPPED', message: '请在会话面板继续监听。' };
      if (disposed || exec?.signal?.aborted || starting.get(owner) !== ticket) return { ok: false, code: 'WATCH_CANCELLED' };
      if (!readConfig(owner).watchEnabled) return { ok: false, code: 'WATCH_DISABLED', message: '请在插件设置中开启监听。' };
      const previous = members.get(owner);
      if (previous && (previous.auto || options.automatic) && relative(projectRoot, previous.pool.root)) {
        return rootMismatch();
      }
      const member = subscribe(owner, projectRoot);
      if (!valid(member)) return { ok: false, code: 'WATCH_START_FAILED' };
      return { ok: true, watcher: member.pool.runtime?.status(projectRoot, member.pool.root) ?? { phase: 'waiting' } };
    } catch {
      exec?.signal?.throwIfAborted();
      return { ok: false, code: 'WATCH_START_FAILED', message: '无法监听指定项目目录。' };
    } finally {
      if (starting.get(owner) === ticket) starting.delete(owner);
    }
  }

  async function status(args, exec, baseline) {
    const owner = watchOwner(exec?.agent);
    const member = members.get(owner);
    if (!member) return STOPPED;
    const { pool } = member;
    try {
      const projectRoot = await resolveScanRoot(args.root, exec);
      if (!valid(member) || relative(projectRoot, pool.root)) return STOPPED;
      if (!pool.runtime) return { phase: 'waiting', projectRoot };
      const config = readConfig(owner);
      const identity = baseline?.key ? baseline : await readBaselineStatus(args, config, exec, { storageHome, metadataOnly: true });
      if (!valid(member)) return STOPPED;
      const latest = pool.runtime.status(projectRoot, pool.root);
      if (latest.phase === 'stopped' || !config.watchEnabled) return STOPPED;
      if (scopeOf(config) !== scopeOf(readConfig(owner))) return latest;
      const record = member.record;
      const matches = record?.key === identity.key && record.scope === scopeOf(config);
      const current = matches && record.baselineExists === identity.exists;
      // A status request may have scanned a newer revision while a watch scan is still queued.
      const counts = baseline?.counts ?? (current ? record.counts : undefined);
      const pending = current && identity.exists && isDeepStrictEqual(counts, record.counts) ? record.state.pending : null;
      const delivery = member.auto && noticeDiagnostics?.(owner);
      return {
        ...latest,
        ...(matches ? { lastScanAt: record.state.lastScanAt } : {}),
        notification: delivery ? delivery.capability : !config.askOnChange || !config.projectId ? 'off' : notifier.available ? 'host' : 'status-only',
        ...(delivery && { ...delivery }),
        baselineExists: identity.exists,
        ...(counts ? { counts, pendingCount: counts.pending } : {}),
        ...(pending ? { dailyChanges: pending } : {}),
        ...(matches && record.state.cooldownUntil ? { cooldownUntil: record.state.cooldownUntil } : {}),
        ...(matches && record.warning ? { comparisonWarning: record.warning } : {}),
        ...(matches && record.storageWarning ? { storageWarning: record.storageWarning } : {}),
      };
    } catch {
      exec?.signal?.throwIfAborted();
      return STOPPED;
    }
  }

  function detach(agent) {
    const owner = watchOwner(agent);
    if (owner) releaseAuto(owner);
  }

  async function refreshAfterChange(args, exec) {
    const member = members.get(watchOwner(exec?.agent));
    if (!member) return;
    try {
      const root = await resolveScanRoot(args.root, exec);
      if (valid(member) && !relative(root, member.pool.root)) bindingChanged(member.owner);
    } catch { exec?.signal?.throwIfAborted(); }
  }

  async function call(args, exec) {
    if (args.action === 'start') return schedule(args, exec);
    if (args.action === 'status') return { ok: true, watcher: await status(args, exec) };
    const owner = watchOwner(exec?.agent);
    const member = members.get(owner);
    if (!member) return { ok: false, code: 'WATCH_NOT_OWNED', message: '当前会话没有可以停止的监听。' };
    if (args.root !== undefined) {
      try {
        const root = await resolveScanRoot(args.root, exec);
        if (!valid(member) || relative(root, member.pool.root)) return rootMismatch();
      } catch { exec?.signal?.throwIfAborted(); return rootMismatch(); }
    }
    if (args.action === 'check') {
      if (!checkNow(owner)) return { ok: false, code: 'CHECK_FAILED', message: '监听未就绪，请稍后检查。' };
      return { ok: true, watcher: await status(args, exec) };
    }
    if (pause && !await pause(owner)) return { ok: false, code: 'WATCH_PAUSE_FAILED' };
    if (!isPaused) manuallyStopped.add(owner);
    report(member, stopped());
    remove(member);
    return { ok: true, watcher: STOPPED };
  }

  function bindingChanged(owner) {
    const member = members.get(owner);
    if (!member) return;
    const { pool } = member;
    member.record = undefined;
    pool.runtime?.invalidate(pool.root, pool.root);
  }

  function dispose() {
    disposed = true;
    starting.clear();
    for (const member of members.values()) remove(member);
  }

  return { call, status, schedule, startAuto, releaseAuto, checkNow, refreshAfterChange, bindingChanged, detach, dispose };
}

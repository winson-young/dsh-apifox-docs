import { createHash } from 'node:crypto';
import { relative, resolve } from 'node:path';
import { inspectWatchDiff, readBaselineStatus } from './baseline-tools.js';
import { resolveScanRoot } from './scan.js';
import { createProjectWatcher } from './watch/index.js';
import { createWatchNotifier } from './watch/notify.js';
import { readWatchState, writeWatchState } from './watch/state.js';

const KINDS = ['added', 'modified', 'removed'];
const PENDING_LIMIT = 50;
const PENDING_BYTES = 2400;
const STOPPED = { phase: 'stopped' };

export function watchOwner(agent) {
  const header = agent?.session?.header;
  if (header?.origin === 'subagent' || header?.delegationDepth > 0) return undefined;
  const id = header?.id ?? agent?.session?.id ?? agent?.id;
  return typeof id === 'string' && id ? id : undefined;
}

function scopeOf(config) {
  return JSON.stringify([config.adapter, config.include, config.exclude, config.projectId, config.branchId]);
}

function summarizePending({ changes, summary }, previous, now) {
  const confirmed = changes.filter(({ kind, confidence }) => KINDS.includes(kind) && confidence === 'certain');
  if (!confirmed.length) return null;
  const signature = createHash('sha256').update(JSON.stringify(confirmed.map((change) => [
    change.kind, change.id, change.previousFingerprint, change.currentFingerprint,
  ]))).digest('hex');
  if (previous?.signature === signature && previous.summary.uncertain === summary.uncertain) return previous;
  const pending = {
    signature, added: [], modified: [], removed: [],
    summary: { added: 0, modified: 0, removed: 0, uncertain: summary.uncertain, total: confirmed.length },
    detectedAt: previous?.signature === signature ? previous.detectedAt : now,
  };
  let listed = 0;
  let bytes = 0;
  for (const { id, kind } of confirmed) {
    pending.summary[kind]++;
    const charge = Buffer.byteLength(JSON.stringify(id)) + 1;
    if (listed >= PENDING_LIMIT || bytes + charge > PENDING_BYTES) continue;
    pending[kind].push(id);
    listed++;
    bytes += charge;
  }
  return pending;
}

export function createWatchTools(ctx, readConfig, {
  storageHome, now = Date.now, notifier = createWatchNotifier(ctx), watcherOptions = {},
} = {}) {
  const manuallyStopped = new Set();
  let current;
  let requested;
  const runtime = createProjectWatcher({
    ...watcherOptions, now, readConfig,
    inspect: ({ projectRoot, signal, config }) => inspectWatchDiff(projectRoot, config, { storageHome, signal }),
    onStop({ owner, projectRoot }) {
      if (current?.owner === owner && !relative(projectRoot, current.state.projectRoot)) current = undefined;
    },
    onInvalidate({ owner, projectRoot }) {
      if (current?.owner === owner && !relative(projectRoot, current.state.projectRoot)) current = undefined;
    },
    async onResult(result, { owner, signal, config, isCurrent }) {
      const { identity } = result;
      const scope = scopeOf(config);
      const cached = current?.owner === owner && current.scope === scope && current.state.projectKey === identity.key;
      const stored = cached ? { state: current.state, warning: current.storageWarning }
        : await readWatchState(identity, { storageHome, signal });
      if (!isCurrent()) return;
      const time = now();
      const timestamp = new Date(time).toISOString();
      const pending = result.baselineExists ? summarizePending(result, stored.state?.pending, timestamp) : null;
      const status = runtime.status(identity.projectRoot, owner);
      if (!isCurrent()) return;
      const state = {
        version: 1, projectRoot: identity.projectRoot, projectKey: identity.key,
        ...(status.lastEventAt ? { lastEventAt: status.lastEventAt } : {}), lastScanAt: timestamp,
        pending,
        ...(stored.state?.cooldownUntil ? { cooldownUntil: stored.state.cooldownUntil } : {}),
        ...(pending && stored.state?.notifiedSignature ? { notifiedSignature: stored.state.notifiedSignature } : {}),
      };
      const record = { owner, scope, state, warning: result.warning, storageWarning: stored.warning, baselineExists: result.baselineExists };
      if (pending && config.askOnChange && config.projectId && notifier.available
        && pending.signature !== state.notifiedSignature && time >= (Date.parse(state.cooldownUntil) || 0)) {
        let delivered = false;
        try {
          delivered = await notifier.notify(owner, {
            projectRoot: identity.projectRoot, summary: pending.summary,
            ids: { added: pending.added, modified: pending.modified, removed: pending.removed },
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
        const written = await writeWatchState(identity, state, { storageHome, signal });
        if (written.warning) record.storageWarning = written.warning;
      }
      if (isCurrent()) current = record;
    },
  });

  async function schedule(args, exec, options = {}) {
    const owner = watchOwner(exec?.agent);
    if (!owner) return { ok: false, code: 'WATCH_SESSION_REQUIRED', message: '请在项目的主会话中开启监听。' };
    if (!readConfig().watchEnabled) return { ok: false, code: 'WATCH_DISABLED', message: '请在插件设置中开启监听。' };
    if (options.automatic && manuallyStopped.has(owner)) return { ok: false, code: 'WATCH_MANUALLY_STOPPED' };
    try {
      const projectRoot = await resolveScanRoot(args.root, exec);
      if (options.automatic && requested && (requested.owner !== owner || relative(requested.projectRoot, projectRoot))
        && runtime.status(requested.projectRoot, requested.owner).phase !== 'stopped') {
        return { ok: false, code: 'WATCH_BUSY' };
      }
      const started = runtime.start({ projectRoot, owner });
      if (!started) return { ok: false, code: 'WATCH_BUSY', message: '已有其他会话在使用监听。' };
      requested = { projectRoot, owner };
      manuallyStopped.delete(owner);
      return { ok: true, watcher: runtime.status(projectRoot, owner) };
    } catch {
      exec?.signal?.throwIfAborted();
      return { ok: false, code: 'WATCH_START_FAILED', message: '无法监听指定项目目录。' };
    }
  }

  async function status(args, exec, baseline) {
    const owner = watchOwner(exec?.agent);
    if (!owner || requested?.owner !== owner) return STOPPED;
    let projectRoot;
    try {
      projectRoot = await resolveScanRoot(args.root, exec);
      const stats = runtime.status(projectRoot, owner);
      if (!stats.projectRoot) return stats;
      const config = readConfig();
      const identity = baseline?.key ? baseline : await readBaselineStatus(args, config, exec, { storageHome });
      const latest = runtime.status(projectRoot, owner);
      if (!latest.projectRoot || latest.phase === 'stopped') return latest;
      if (scopeOf(config) !== scopeOf(readConfig())) return latest;
      const record = current;
      const matches = record?.owner === owner && record.state.projectKey === identity.key && record.scope === scopeOf(config);
      const pending = matches && identity.exists ? record.state.pending : null;
      return {
        ...latest,
        ...(matches ? { lastScanAt: record.state.lastScanAt } : {}),
        notification: !config.askOnChange || !config.projectId ? 'off' : notifier.available ? 'host' : 'status-only',
        baselineExists: identity.exists,
        pendingCount: pending?.summary.total ?? 0,
        ...(pending ? { pending } : {}),
        ...(matches && record.state.cooldownUntil ? { cooldownUntil: record.state.cooldownUntil } : {}),
        ...(matches && record.warning ? { comparisonWarning: record.warning } : {}),
        ...(matches && record.storageWarning ? { storageWarning: record.storageWarning } : {}),
      };
    } catch {
      exec?.signal?.throwIfAborted();
      if (projectRoot) return runtime.status(projectRoot, owner);
      // For a lost root, keep the terminal error visible to its owning session.
      const selected = requested;
      if (!selected || selected.owner !== owner) return STOPPED;
      const cwd = exec.agent?.session?.header?.cwd;
      if (typeof cwd !== 'string' || relative(selected.projectRoot, resolve(cwd, args.root ?? '.'))) return STOPPED;
      return runtime.status(selected.projectRoot, owner);
    }
  }

  function detach(agent) {
    const owner = watchOwner(agent);
    if (!owner) return;
    manuallyStopped.delete(owner);
    runtime.stop(owner);
    if (requested?.owner === owner) requested = undefined;
  }

  async function refreshAfterChange(args, exec) {
    const owner = watchOwner(exec?.agent);
    if (!owner || requested?.owner !== owner) return;
    try {
      const projectRoot = await resolveScanRoot(args.root, exec);
      if (!relative(projectRoot, requested.projectRoot)) {
        if (current?.owner === owner) current.state.pending = null;
        runtime.invalidate(projectRoot, owner);
      }
    } catch {
      exec?.signal?.throwIfAborted();
    }
  }

  async function call(args, exec) {
    if (args.action === 'start') return schedule(args, exec);
    if (args.action === 'status') return { ok: true, watcher: await status(args, exec) };
    const owner = watchOwner(exec?.agent);
    if (!owner || !runtime.stop(owner)) return { ok: false, code: 'WATCH_NOT_OWNED', message: '当前会话没有可以停止的监听。' };
    if (manuallyStopped.size >= 100) manuallyStopped.delete(manuallyStopped.values().next().value);
    manuallyStopped.add(owner);
    if (requested?.owner === owner) requested = undefined;
    return { ok: true, watcher: STOPPED };
  }

  return { call, status, schedule, refreshAfterChange, detach, dispose: () => runtime.dispose() };
}

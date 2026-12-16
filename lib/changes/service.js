import { randomUUID } from 'node:crypto';
import { relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readBaseline, withBaseline } from '../baseline.js';
import { readProjectFile } from '../project-files.js';
import { digest, identify, requireState } from '../publish/plan.js';
import { isSyncBusy, withSyncLock } from '../sync.js';
import { buildView, listKinds, listView } from './view.js';
import { applyIgnore } from './ignore.js';
import * as defaultRemote from './remote.js';

const codes = new Set(['NOT_READY', 'INVALID_TARGET', 'PLAN_CHANGED', 'SOURCE_UNAVAILABLE', 'SOURCE_INCOMPLETE',
  'SYNC_BUSY', 'CONFIG_MISSING', 'PROJECT_NOT_AVAILABLE', 'STORAGE_ERROR', 'DELETE_UNAVAILABLE', 'REMOTE_MISMATCH']);
const valid = (x) => typeof x?.id === 'string' && x.id.length > 0 && x.id.length <= 4096
  && typeof x.version === 'string' && /^[a-f0-9]{64}$/.test(x.version);

export function createWorkbench({ auto, projects, publisher, localConfig, scans, storageHome, remote = defaultRemote }) {
  const plans = new WeakMap();
  const cache = new WeakMap();
  const refreshed = new WeakMap();

  async function load(ctx, fresh) {
    const { scope, config, signal } = ctx;
    const identity = await identify(ctx);
    requireState(identity.key === scope.key, 'PLAN_CHANGED');
    const snapshot = auto().snapshotFor(ctx.id);
    const cached = refreshed.get(scope);
    let scan = cached && cached.snapshot === snapshot ? cached.scan : snapshot;
    if (fresh || !scan) {
      scans.invalidate(identity.projectRoot);
      scan = await scans.request({ projectRoot: identity.projectRoot, config, signal });
      refreshed.set(scope, { snapshot, scan });
    }
    requireState(identity.projectRoot === scan.projectRoot && identity.branch === scan.branch, 'PLAN_CHANGED');
    const { baseline, warning } = await readBaseline(identity, { storageHome, signal });
    requireState(!warning && baseline?.meta.initialized, 'NOT_READY');
    const views = cache.get(scan) ?? new Map();
    cache.set(scan, views);
    const version = digest([baseline.updatedAt, baseline.meta, baseline.confirmations, baseline.attempts, baseline.ignores]);
    let entry = views.get(identity.key);
    if (entry?.version !== version) {
      entry = { version, view: buildView({ scan, baseline, identity, config }) };
      views.set(identity.key, entry);
    }
    return { identity, baseline, scan, snapshot, view: entry.view };
  }

  async function handle(method, args, workspace, requestSignal = new AbortController().signal) {
    const { sessionId: id, projectId, revision } = args;
    const service = auto();
    const scope = service?.scopeFor(id);
    requireState(scope && scope.projectId === projectId && !scope.signal.aborted, 'NOT_READY');
    const current = () => !scope.signal.aborted && scope.projectId === projectId && service.scopeFor(id) === scope
      && service.autoStatus(id).revision === revision
      && ['watching', 'ready', 'waiting'].includes(service.autoStatus(id).phase);
    requireState(current(), 'PLAN_CHANGED');
    const binding = await projects.getBinding(id);
    requireState(binding?.revision === revision && binding.workspaceRoot === workspace && !binding.paused, 'PLAN_CHANGED');
    const signal = AbortSignal.any([requestSignal, scope.signal]);
    const commit = method === 'changeCommit';
    const saved = plans.get(scope);
    if (commit) {
      requireState(saved && saved.planId === args.planId && saved.expires > Date.now(), 'PLAN_CHANGED');
      plans.delete(scope);
    }
    const write = commit || method === 'changePrepare';
    const { action, selected = [] } = commit ? saved : args;
    requireState(Array.isArray(selected) && selected.length <= 5000 && selected.every(valid), 'INVALID_TARGET');
    if (write) {
      requireState(['sync', 'ignore', 'unignore', 'delete'].includes(action) && selected.length &&
        new Set(selected.map((x) => x.id)).size === selected.length, 'INVALID_TARGET');
    }
    if (method === 'changeList') {
      requireState((args.kind === undefined || listKinds.includes(args.kind))
        && (args.query === undefined || (typeof args.query === 'string' && args.query.length <= 512))
        && (args.page === undefined || (Number.isSafeInteger(args.page) && args.page > 0)), 'INVALID_TARGET');
    }
    const network = write && ['sync', 'delete'].includes(action);
    const ctx = network ? await publisher.context(id, projectId, workspace, signal)
      : { workspace, root: scope.root, key: scope.key, scope, config: localConfig(id), signal };
    const { config } = ctx;
    const data = await load({ ...ctx, id }, write || (method === 'changeList' && args.refresh === true));
    const { view, scan, identity, baseline } = data;
    requireState(current(), 'PLAN_CHANGED');
    if (method === 'changeList') {
      if (scan !== data.snapshot) service.acceptView?.(id, scope, data.snapshot, scan, view);
      return { ok: true, ...listView(view, args) };
    }
    const byId = new Map(view.items.map((item) => [item.id, item]));
    if (!write) {
      const item = byId.get(args.id);
      requireState(item && item.version === args.version, 'PLAN_CHANGED');
      if (method === 'changeDetail') return { ok: true, ...view.details.get(item.id) };
      const source = item.source;
      requireState(source?.file && /\.php$/i.test(source.file) && item.underlyingKind !== 'removed', 'SOURCE_UNAVAILABLE');
      try {
        const file = resolve(identity.projectRoot, source.file);
        const text = await readProjectFile(identity.projectRoot, source.file, signal);
        requireState(source.line > 0 && source.line <= text.split('\n').length, 'SOURCE_UNAVAILABLE');
        return { ok: true, source: { file: relative(workspace, file).replaceAll('\\', '/'), line: source.line } };
      } catch { requireState(false, 'SOURCE_UNAVAILABLE'); }
    }
    requireState(!publisher.busy(scope.key) && !isSyncBusy(identity), 'SYNC_BUSY');
    requireState(scan.sourceComplete, 'SOURCE_INCOMPLETE');
    const ids = selected.map((x) => {
      const item = byId.get(x.id);
      const allowed = action === 'delete' ? item?.canDelete && scan.complete && baseline.confirmations[x.id]
        : item?.[{ sync: 'canSync', ignore: 'canIgnore', unignore: 'canUnignore' }[action]];
      requireState(allowed && item.version === x.version, 'PLAN_CHANGED');
      return x.id;
    });
    const { projectName, branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior } = config;
    const plan = { action, total: ids.length, ids, projectId, projectName, root: scope.root, branch: identity.branch,
      branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior };
    if (action === 'delete') plan.remote = await remote.resolveRemote(config, ids, signal);
    const signature = digest([plan, identity, revision, selected, config.include, config.exclude, digest(config.accessToken ?? null),
      ids.map((key) => [baseline.confirmations[key], baseline.ignores[key], baseline.attempts[key]]),
      action === 'sync' ? scan.projectTitle : null]);
    requireState(current(), 'PLAN_CHANGED');
    if (!commit) {
      const planId = randomUUID();
      plans.set(scope, { planId, action, selected, signature, expires: Date.now() + 300000 });
      return { ok: true, plan: { ...plan, planId, counts: view.counts } };
    }
    requireState(saved.signature === signature && saved.expires > Date.now(), 'PLAN_CHANGED');
    if (action === 'sync') return publisher.launch(id, ctx, { ...data, plan, endpointIds: ids });
    return withSyncLock(identity, async () => {
      try {
        if (action !== 'delete') return await applyIgnore({ action, selected, identity, baseline, scan, storageHome, signal, isCurrent: current });
        return await removeSelected({ ...ctx, id }, data, plan, current);
      } finally { if (current()) await service.refresh(scope.key); }
    });
  }

  async function removeSelected(ctx, { identity, baseline }, plan, current) {
    const deleted = [];
    const { signal, config } = ctx;
    const guard = () => {
      requireState(current(), 'PLAN_CHANGED');
      signal.throwIfAborted();
    };
    const check = async () => {
      guard();
      requireState((await identify(ctx)).key === identity.key, 'PLAN_CHANGED');
      guard();
    };
    try {
      for (const item of plan.remote) {
        const id = item.id;
        await check();
        const fresh = await load(ctx, true);
        requireState(fresh.view.items.some((x) => x.id === id && x.canDelete), 'PLAN_CHANGED');
        await withBaseline(identity, { storageHome, signal }, async ({ baseline: live, save }) => {
          requireState(live?.meta.initialized && live.createdAt === baseline.createdAt && live.meta.scanScope === baseline.meta.scanScope
            && ['confirmations', 'attempts', 'ignores'].every((field) => isDeepStrictEqual(live[field][id], baseline[field][id])), 'PLAN_CHANGED');
          await check();
          try {
            requireState(await remote.deleteRemote(config, item, signal) === true, 'DELETE_FAILED');
          } catch (error) {
            guard();
            const code = error?.code === 'REMOTE_MISMATCH' ? 'REMOTE_MISMATCH' : 'DELETE_FAILED';
            live.updatedAt = new Date().toISOString();
            live.attempts[id] = { fingerprint: `removed:${live.confirmations[id].fingerprint}`, at: live.updatedAt, code };
            await save(live, guard);
            throw error;
          }
          guard();
          for (const field of ['confirmations', 'endpoints', 'attempts', 'ignores']) delete live[field][id];
          if (live.meta.initialIds) live.meta.initialIds = live.meta.initialIds.filter((key) => key !== id);
          live.meta.hasPublished = true;
          live.updatedAt = new Date().toISOString();
          await save(live, guard);
        });
        deleted.push(id);
      }
      return { ok: true, deleted };
    } catch (error) {
      const code = current() ? (codes.has(error?.code) ? error.code : 'DELETE_FAILED') : 'PLAN_CHANGED';
      return { ok: false, code, deleted,
        remaining: plan.ids.filter((id) => !deleted.includes(id)) };
    }
  }

  return { async request(...args) {
    try { return await handle(...args); }
    catch (error) { return { ok: false, code: codes.has(error?.code) ? error.code : 'CHANGE_FAILED' }; }
  } };
}

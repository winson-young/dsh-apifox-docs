import { randomUUID } from 'node:crypto';
import { relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readBaseline, withBaseline } from '../baseline.js';
import { fingerprintEndpoint } from '../fingerprint.js';
import { describeDestinations, resolveDestinations } from '../folder-policy.js';
import { readProjectFile } from '../project-files.js';
import { digest, identify, remotePlanDigest, requireState } from '../publish/plan.js';
import { isSyncBusy, withSyncLock, workbenchAttempts } from '../sync.js';
import { listView } from './catalog.js';
import { buildView } from './view.js';
import { describePlan, parseAction, selectItems, signatureFor, validateSelection } from './plan.js';
import { applyIgnore } from './ignore.js';
import * as defaultRemote from './remote.js';

const codes = new Set(['NOT_READY', 'INVALID_TARGET', 'PLAN_CHANGED', 'SOURCE_UNAVAILABLE', 'SOURCE_INCOMPLETE',
  'SYNC_BUSY', 'CONFIG_MISSING', 'PROJECT_NOT_AVAILABLE', 'STORAGE_ERROR', 'DELETE_UNAVAILABLE', 'REMOTE_MISMATCH',
  'NO_ENDPOINTS', 'ROOT_CONFIRM_REQUIRED', 'REMOTE_PRESERVE_FAILED', 'BASELINE_FAILED', 'DELETE_UNCONFIRMED']);

function historyInput(sessionId, plan, { identity, scan, baseline, view }) {
  const { projectId, projectName, branchId, moduleId, action } = plan;
  const endpoints = new Map(scan.endpoints.map(endpoint => [endpoint.id, endpoint]));
  const items = plan.ids.map(endpointId => {
    const { underlyingKind } = view.byId.get(endpointId);
    const fingerprintBefore = baseline.confirmations[endpointId]?.fingerprint;
    const endpoint = endpoints.get(endpointId);
    const fingerprintAfter = endpoint ? fingerprintEndpoint(endpoint).fingerprint
      : fingerprintBefore ? `removed:${fingerprintBefore}` : baseline.ignores[endpointId]?.fingerprint;
    return { endpointId, action, underlyingKind, fingerprintBefore, fingerprintAfter };
  });
  return { sessionId, scopeKey: identity.key, kind: action, items,
    target: { projectId, projectName, branchId, moduleId, branchName: identity.branch } };
}

export function createWorkbench({ auto, projects, publisher, localConfig, scans, storageHome, inventory, history, remote = defaultRemote, now = Date.now }) {
  const plans = new WeakMap();
  const cache = new WeakMap();
  const refreshed = new WeakMap();

  async function load(ctx, fresh, checkRemote = false) {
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
    if (checkRemote) await inventory?.check(ctx.id, scope, ctx.workspace, scan, signal, false, ctx.progress);
    const remoteState = inventory?.snapshot(scope, identity);
    const { baseline, warning } = await readBaseline(identity, { storageHome, signal });
    requireState(!warning && baseline?.meta.initialized, 'NOT_READY');
    inventory?.observe?.(scope, baseline.confirmations);
    const views = cache.get(scan) ?? new Map();
    cache.set(scan, views);
    const attempts = workbenchAttempts(identity, baseline.attempts);
    const version = digest([baseline.updatedAt, baseline.meta, baseline.confirmations, attempts, baseline.ignores,
      config.include, config.exclude, config.overwriteBehavior, remoteState?.version]);
    let entry = views.get(identity.key);
    if (entry?.version !== version) {
      entry = { version, view: buildView({ scan, baseline: { ...baseline, attempts }, identity, config,
        issues: remoteState?.issues,
        folders: remoteState?.folders, unverified: remoteState?.unverified, unavailable: remoteState?.remoteCheck === 'unavailable' }) };
      views.set(identity.key, entry);
    }
    return { identity, baseline, scan, snapshot, remoteState, view: entry.view };
  }

  async function handle(method, args, workspace, requestSignal = new AbortController().signal) {
    const { sessionId: id, projectId, revision } = args;
    const service = auto();
    const scope = service?.scopeFor(id);
    requireState(scope && scope.projectId === projectId && !scope.signal.aborted, 'NOT_READY');
    requireState(args.scopeKey === scope.key, 'PLAN_CHANGED');
    if (method !== 'changeList') requireState(typeof args.expectedVersion === 'string', 'PLAN_CHANGED');
    const current = () => !scope.signal.aborted && scope.projectId === projectId && service.scopeFor(id) === scope
      && service.autoStatus(id).revision === revision
      && ['watching', 'ready', 'waiting'].includes(service.autoStatus(id).phase);
    requireState(current(), 'PLAN_CHANGED');
    const binding = await projects.getBinding(id);
    requireState(binding?.revision === revision && binding.workspaceRoot === workspace && !binding.paused
      && binding.id === projectId && binding.localRoot === scope.root, 'PLAN_CHANGED');
    const signal = AbortSignal.any([requestSignal, scope.signal]);
    const commit = method === 'changeCommit';
    const write = commit || method === 'changePrepare';
    const saved = plans.get(scope);
    if (commit) {
      requireState(saved && saved.planId === args.planId && saved.id === id && saved.revision === revision
        && saved.expiresAt > now() && saved.request.expectedVersion === args.expectedVersion, 'PLAN_CHANGED');
      plans.delete(scope);
    }
    if (method === 'changeList') validateSelection(args.selected ?? []);
    const request = commit ? saved.request : write ? parseAction(args) : {};
    const { action, selected, reason, verifiedRemote } = request;
    const network = write && ['sync', 'delete'].includes(action);
    const ctx = network ? await publisher.context(id, projectId, workspace, signal)
      : { workspace, root: scope.root, key: scope.key, scope, config: localConfig(id), signal };
    const { config } = ctx;
    const rescan = method === 'changeList' && args.refresh === true;
    const progress = rescan ? service.beginCheck?.(id, scope) : undefined;
    let data;
    try { data = await load({ ...ctx, id, progress }, write || rescan, rescan); }
    finally { progress?.(null); }
    const { view, scan, identity, baseline } = data;
    requireState(current(), 'PLAN_CHANGED');
    if (method === 'changeList') {
      const { remoteCheck, report } = data.remoteState ?? {};
      if (scan !== data.snapshot || rescan) {
        await service.acceptView?.(id, scope, data.snapshot, scan, view, remoteCheck, report, rescan ? signal : undefined);
        requireState(current() && !signal.aborted, 'PLAN_CHANGED');
      }
      return { ...listView(view, args), ...(remoteCheck && { remoteCheck }), ...(report && { checkReport: report }) };
    }
    if (!write) {
      const item = view.byId.get(args.id);
      requireState(item && item.version === args.version && args.expectedVersion === view.version, 'PLAN_CHANGED');
      if (method === 'changeDetail') return { ok: true, ...view.details.get(item.id) };
      const source = item.source;
      requireState(source?.file && /\.php$/i.test(source.file) && item.underlyingKind !== 'removed', 'SOURCE_UNAVAILABLE');
      const file = resolve(identity.projectRoot, source.file);
      try {
        const text = await readProjectFile(identity.projectRoot, source.file, signal);
        requireState(source.line > 0 && source.line <= text.split('\n').length, 'SOURCE_UNAVAILABLE');
      } catch { requireState(false, 'SOURCE_UNAVAILABLE'); }
      requireState(current() && !signal.aborted, 'PLAN_CHANGED');
      return { ok: true, source: { file: relative(workspace, file).replaceAll('\\', '/'), line: source.line } };
    }
    requireState(!publisher.busy(scope.key) && !isSyncBusy(identity), 'SYNC_BUSY');
    requireState(scan.sourceComplete, 'SOURCE_INCOMPLETE');
    const items = selectItems(request, data);
    // Commit is bound to the preview and its selected rows. Unselected changes can wait.
    if (!commit) requireState(request.expectedVersion === view.version, 'PLAN_CHANGED');
    const ids = items.map((item) => item.id);
    const { projectName, branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior } = config;
    const plan = { action, total: ids.length, ids, items, projectId, projectName, root: scope.root, branch: identity.branch,
      branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior,
      ...(reason && { reason }), ...(verifiedRemote && { verifiedRemote }) };
    if (action === 'delete') plan.remote = await remote.resolveRemote(config, ids, signal);
    let remoteDigest, checkedInventory, resolved;
    if (action === 'sync') {
      const result = await inventory?.preview(ctx, data, ids);
      checkedInventory = result?.inventory;
      const selected = new Set(ids);
      remoteDigest = remotePlanDigest(checkedInventory, scan.endpoints.filter(endpoint => selected.has(endpoint.id)));
      plan.remoteCheck = result?.remoteCheck ?? 'unavailable';
      resolved = resolveDestinations(ids, { folders: result?.folders, conflicts: result?.conflicts, inventory: checkedInventory,
        targetEndpointFolderId, overwriteBehavior, index: result?.index, config, folderChoices: request.folderChoices });
      describeDestinations(plan, resolved);
      for (const item of items) if (resolved.folders.has(item.id)) item.folder = resolved.folders.get(item.id);
    }
    if (action === 'sync' && items.some(item => item.partialSections)) {
      requireState(checkedInventory, 'REMOTE_PRESERVE_FAILED');
    }
    const signature = digest([signatureFor(plan, request, data, config), remoteDigest, request.folderChoices, resolved?.mappingUpdate?.revision]);
    signal.throwIfAborted();
    requireState(current(), 'PLAN_CHANGED');
    if (!commit) {
      const planId = randomUUID();
      const expiresAt = now() + 300000;
      if (resolved?.folderEditor) plan.folderEditor = resolved.folderEditor;
      plans.set(scope, { id, revision, planId, request, signature, expiresAt });
      return { ok: true, plan: { ...describePlan(plan, view.counts, expiresAt), planId, scopeKey: scope.key, version: view.version } };
    }
    requireState(saved.signature === signature && saved.expiresAt > now(), 'PLAN_CHANGED');
    if (action === 'sync') return publisher.launch(id, ctx, { ...data, plan, endpointIds: ids, inventory: checkedInventory,
      folders: resolved.folders, destinations: resolved.destinations, mappingUpdate: resolved.mappingUpdate,
      confirmRoot: args.confirmRoot === true });
    return withSyncLock(identity, async () => {
      const op = await history?.begin(historyInput(id, plan, data));
      const link = op?.operationId ? { operationId: op.operationId } : {};
      try {
        if (action === 'delete') return { ...await removeSelected({ ...ctx, id }, data, plan, current, op), ...link };
        let reply;
        try {
          reply = await applyIgnore({ action, selected, reason, identity, baseline, scan, storageHome, signal, isCurrent: current });
        } catch (error) {
          reply = { ok: false, code: codes.has(error?.code) ? error.code : 'CHANGE_FAILED' };
        }
        const cancelled = !reply.ok && signal.aborted;
        const result = reply.ok ? 'success' : cancelled ? 'skipped' : 'failed';
        await op?.finish({ items: ids.map(endpointId => ({ endpointId, result })), cancelled, code: reply.code });
        return { ...reply, ...link };
      } finally { if (current()) await service.refresh(scope.key); }
    });
  }

  async function removeSelected(ctx, { identity, baseline }, plan, current, op) {
    const deleted = [];
    let activeId;
    let inFlight = false;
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
        activeId = id;
        await check();
        const fresh = await load(ctx, true);
        requireState(fresh.view.byId.get(id)?.canDelete, 'PLAN_CHANGED');
        await withBaseline(identity, { storageHome, signal }, async ({ baseline: live, save }) => {
          requireState(live?.meta.initialized && live.createdAt === baseline.createdAt && live.meta.scanScope === baseline.meta.scanScope
            && ['confirmations', 'attempts', 'ignores'].every((field) => isDeepStrictEqual(live[field][id], baseline[field][id])), 'PLAN_CHANGED');
          await check();
          try {
            inFlight = true;
            requireState(await remote.deleteRemote(config, item, signal) === true, 'DELETE_FAILED');
          } catch (error) {
            if (error?.code === 'DELETE_UNAVAILABLE') inFlight = false;
            guard();
            const code = ['REMOTE_MISMATCH', 'DELETE_FAILED', 'DELETE_UNAVAILABLE'].includes(error?.code)
              ? error.code : 'DELETE_UNCONFIRMED';
            inFlight = code === 'DELETE_UNCONFIRMED';
            live.updatedAt = new Date().toISOString();
            live.attempts[id] = { fingerprint: `removed:${live.confirmations[id].fingerprint}`, at: live.updatedAt, code,
              ...(op?.operationId && { operationId: op.operationId }) };
            await save(live, guard);
            requireState(false, code);
          }
          guard();
          for (const field of ['confirmations', 'endpoints', 'attempts', 'ignores']) delete live[field][id];
          if (live.meta.initialIds) live.meta.initialIds = live.meta.initialIds.filter((key) => key !== id);
          live.meta.hasPublished = true;
          live.updatedAt = new Date().toISOString();
          await save(live, guard);
        });
        inFlight = false;
        deleted.push(id);
        await op?.progress({ items: [{ endpointId: id, result: 'success' }] });
      }
      await op?.finish({ items: deleted.map(endpointId => ({ endpointId, result: 'success' })) });
      return { ok: true, deleted };
    } catch (error) {
      const cancelled = signal.aborted || !current();
      const code = !current() ? 'PLAN_CHANGED' : inFlight ? 'DELETE_UNCONFIRMED'
        : codes.has(error?.code) ? error.code : 'DELETE_FAILED';
      const uncertain = inFlight || code === 'DELETE_UNCONFIRMED' || code === 'REMOTE_MISMATCH';
      const completed = new Set(deleted);
      await op?.finish({ cancelled, code, items: plan.ids.map(endpointId => {
        if (completed.has(endpointId)) return { endpointId, result: 'success' };
        if (endpointId !== activeId || (cancelled && !uncertain)) return { endpointId, result: 'skipped' };
        return { endpointId, result: uncertain ? 'uncertain' : 'failed', code: inFlight ? 'DELETE_UNCONFIRMED' : code };
      }) });
      return { ok: false, code, deleted,
        remaining: plan.ids.filter((id) => !completed.has(id)) };
    }
  }

  return { async request(...args) {
    try { return await handle(...args); }
    catch (error) {
      return { ok: false, code: codes.has(error?.code) ? error.code : 'CHANGE_FAILED',
        ...(error?.code === 'PLAN_CHANGED' && Array.isArray(error.conflicts) && { conflicts: error.conflicts }) };
    }
  } };
}

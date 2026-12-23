import { resolveApifoxToken, resolveConfig, resolvePreviewConfig, resolveSyncConfig, resolveWatchConfig } from './config.js';
import { listApifoxProjects } from './project-catalog.js';
import { registerProjectRpc } from './project-rpc.js';
import { createAutoService } from './auto/service.js';
import { panelStatus } from './auto/panel.js';
import { createWorkbench } from './changes/service.js';
import { readInventory } from './changes/inventory.js';
import { createInventoryChecks } from './changes/reconcile.js';
import { createHistory } from './history/service.js';
import { createHistoryRequest } from './history/request.js';
import { createFolderRequest } from './folder-index/service.js';
import { createLocalChanges } from './local-changes/service.js';
import { createPublisher } from './publish/service.js';
import { createSessionProjects } from './session-projects.js';
import { registerTools } from './tools.js';
import { createWatchTools, watchOwner } from './watch-tools.js';
import { createScanPool } from './watch/scans.js';
import { clearScanCache } from './incremental/index.js';
import { resolveProjectRoot } from './project-files.js';
import { createStatusEvents } from './watch/status-events.js';
import { createNoticeCoordinator } from './notifications/coordinator.js';

export { Config } from './config.js';

export const name = 'apifox-docs';
export const inject = ['tools'];

export function apply(ctx, config) {
  registerHost(ctx, config);
}

export function registerHost(ctx, config, { storageHome, listProjects = listApifoxProjects, syncOptions, scanOptions, watcherOptions, remote, inventoryReader = readInventory } = {}) {
  // DSH 的设置服务按插件实例 ID 投影 Config 中标记为 volatile 的字段。
  const events = createStatusEvents();
  ctx.effect?.(() => () => events.dispose());
  const notices = createNoticeCoordinator({ storageHome, notify: events.changed });
  ctx.effect?.(() => () => notices.dispose());
  function releaseWatch(id) {
    if (auto) auto.close(id);
    else watcher.releaseAuto(id);
  }
  const projects = createSessionProjects({ readToken: () => resolveApifoxToken(config), listProjects,
    storageHome, notify: events.changed,
    invalidate: releaseWatch,
    activate(id) { auto?.open(id); },
  });
  const scoped = (readConfig, shouldVerify = () => false) => async (exec, args) => {
    const owner = watchOwner(exec?.agent);
    return projects.toolConfig(readConfig(config), owner, exec?.agent?.session?.header?.cwd, args?.root, shouldVerify(args));
  };
  const localConfig = (owner) => projects.routeConfig(resolveWatchConfig(config), owner);
  let auto;
  const local = createLocalChanges({ storageHome, getBinding: projects.getBinding, readToken: () => resolveApifoxToken(config).token });
  const scans = createScanPool({ storageHome, ...scanOptions });
  const scanShared = (request) => scans.request(request);
  ctx.effect?.(() => () => scans.dispose());
  const watcher = createWatchTools(ctx, localConfig, {
    noticeDiagnostics: notices.diagnostics,
    storageHome, scanShared, watcherOptions, invalidate: (path) => scans.invalidate(path),
    isPaused: async (id) => Boolean((await projects.getBinding(id))?.paused),
    async pause(id) {
      const binding = await projects.getBinding(id);
      if (!binding) return true;
      const result = await auto?.setPaused(id, binding.id, binding.revision, true);
      return result?.phase === 'paused';
    },
    async prepare(owner, exec) {
      await projects.prepare(owner, { workspace: exec?.agent?.session?.header?.cwd });
      return projects.getBinding(owner);
    },
  });
  ctx.effect?.(() => () => projects.dispose());
  ctx.effect?.(() => () => watcher.dispose());
  const history = createHistory({ storageHome });
  const readConfig = (id) => projects.routeConfig(resolveSyncConfig(config), id);
  const inventory = inventoryReader && createInventoryChecks({ readInventory: inventoryReader, storageHome, readConfig });
  const publisher = createPublisher({ notify: events.changed, history, projects, storageHome, syncOptions, inventory,
    scopeFor: (id) => auto?.scopeFor(id), refresh: (key) => auto?.refresh(key),
    readConfig: (id) => projects.routeConfig(resolveSyncConfig(config), id, { verify: true }),
  });
  ctx.effect?.(() => publisher.dispose);
  const historyRequest = createHistoryRequest({ auto: () => auto, projects, localConfig, readConfig, history, publisher, inventory });
  const folderRequest = createFolderRequest({ auto: () => auto, projects, localConfig, readConfig, inventory, publisher, storageHome });
  const changes = createWorkbench({ history, auto: () => auto, projects, publisher, localConfig, scans, storageHome, inventory, remote });
  function attach(session) {
    const id = watchOwner({ session });
    if (!id || !session.header?.cwd) return;
    void projects.prepare(id, { workspace: session.header.cwd }).catch(() => ctx.logger?.warn('Apifox directory lookup failed'));
  }
  ctx.on?.('session/created', attach);
  ctx.on?.('session/disposed', (session) => {
    const id = watchOwner({ session });
    if (!id) return;
    releaseWatch(id);
    events.release(id);
    void projects.release(id).catch(() => {});
  });
  ctx.inject?.(['sessionPersistence', 'sessions'], (host) => {
    host.effect(() => {
      async function workspaceFor(id, signal) {
        const header = host.sessions.get(id)?.header ?? (await host.sessionPersistence.stat(id))?.header;
        signal.throwIfAborted();
        if (!header || header.id !== id || ['subagent', 'side'].includes(header.origin) || header.delegationDepth > 0) return null;
        return header.cwd;
      }
      const service = createAutoService({ projects, watcher, storageHome, readConfig: localConfig, scanShared, inventory,
        workspaceFor, notify: events.changed, invalidate: scans.invalidate, notices, local,
      });
      auto = service;
      for (const session of host.sessions.list()) attach(session);
      return () => { service.dispose(); if (auto === service) auto = undefined; };
    });
  });
  // rpc.handle registers the channel immediately and needs an active webServer.
  ctx.inject?.(['connection', 'sessionQuery', 'webServer'], (rpcCtx) => {
    async function panel(id, state) {
      const status = await publisher.status(id, state);
      const { root, bindingRevision, directoryRevision, ...context } = projects.panelContext(id);
      // A rebind or pause may have completed while the publish journal was loading.
      if (state?.revision && state.revision !== bindingRevision) {
        return panelStatus({ root, bindingRevision, directoryRevision, projectId: context.project?.id ?? null,
          phase: 'error', code: 'BINDING_CHANGED' }, context);
      }
      const target = auto?.scopeFor(id);
      const { projectName, branchId, moduleId, overwriteBehavior } = localConfig(id);
      const scanMetrics = auto?.snapshotFor(id)?.metrics;
      return panelStatus({ root, ...status, bindingRevision, directoryRevision, scopeKey: target?.key,
        projectName, branchId, moduleId, overwriteBehavior, ...(scanMetrics && { scanMetrics }) }, context);
    }
    rpcCtx.effect(() => registerProjectRpc(rpcCtx, {
      overview: projects.overview, recommend: projects.recommend, historyRequest, localRequest: local.request,
      folderRequest, changes,
      prepare: projects.prepare,
      watchStatusChanged: events.wait,
      async clearCache(id, projectId, revision, workspace, signal) {
        const binding = await projects.getBinding(id);
        const stale = { ok: false, code: 'BINDING_CHANGED' };
        if (binding?.id !== projectId || binding.revision !== revision || binding.workspaceRoot !== workspace) return stale;
        try {
          const root = await resolveProjectRoot(workspace, binding.localRoot, signal);
          if (root !== binding.canonicalRoot || (await projects.getBinding(id))?.revision !== revision) return stale;
          signal?.throwIfAborted();
          scans.invalidate(root);
          return { ok: true, cleared: await clearScanCache(storageHome, root) };
        } catch { signal?.throwIfAborted(); return { ok: false, code: 'STORAGE_ERROR' }; }
      },
      async notice(method, args) {
        const id = args.sessionId;
        const target = auto?.scopeFor(id);
        const state = auto?.autoStatus(id);
        const result = await notices.request(method, args, target, state);
        if (target !== auto?.scopeFor(id) || state?.revision !== auto?.autoStatus(id)?.revision) return { ok: false, code: 'NOTICE_EXPIRED' };
        if (!result.ok) return result;
        const route = method === 'noticeOpen' ? { ...result.route, scopeKey: target.key } : result.route;
        return { ...result, ...(route && { route }), directoryRevision: projects.directoryRevision(id) };
      },
      checkNow: (id, projectId, revision) => panel(id, auto?.checkNow(id, projectId, revision)),
      autoStatus: (id) => panel(id, auto?.autoStatus(id)),
      setPaused: async (...args) => panel(args[0], await auto?.setPaused(...args)),
      publisher,
      retry: (id, projectId) => panel(id, auto?.retry(id, projectId)),
      bind: projects.bind,
    }));
  });
  const scopedRequest = request => async (method, args, exec) => {
    const sessionId = watchOwner(exec?.agent);
    const workspace = exec?.agent?.session?.header?.cwd;
    if (!sessionId || !workspace) return { ok: false, code: 'SESSION_UNAVAILABLE' };
    await projects.prepare(sessionId, { workspace });
    const scope = auto?.scopeFor(sessionId);
    if (!scope) return { ok: false, code: 'NOT_READY' };
    return request(method, { ...args, sessionId, projectId: scope.projectId, scopeKey: scope.key,
      revision: auto.autoStatus(sessionId).revision }, workspace, exec.signal);
  };
  registerTools(
    ctx,
    scoped(resolveConfig),
    () => resolvePreviewConfig(config),
    scoped(resolvePreviewConfig),
    scoped(resolveSyncConfig, (args) => !args.dryRun),
    watcher,
    async (exec) => {
      const owner = watchOwner(exec?.agent);
      if (!owner) return;
      await projects.prepare(owner, { workspace: exec.agent.session?.header?.cwd });
      return projects.selectedRoot(owner);
    },
    (exec, root, action, token) => auto?.afterTool(watchOwner(exec?.agent), root, action, token),
    { scanShared, storageHome, history, inventoryReader,
      toolToken: (exec) => auto?.toolToken(watchOwner(exec?.agent)),
      historyRequest: scopedRequest(historyRequest), localRequest: scopedRequest(local.request),
      folderRequest: scopedRequest(folderRequest),
      status: (exec) => auto?.autoStatus(watchOwner(exec?.agent)),
      checkNow: (exec, projectId, revision) => auto?.checkNow(watchOwner(exec?.agent), projectId, revision) },
  );
}

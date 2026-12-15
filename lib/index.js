import { resolveApifoxToken, resolveBaselineConfig, resolveConfig, resolvePreviewConfig, resolveSyncConfig, resolveWatchConfig } from './config.js';
import { listApifoxProjects } from './project-catalog.js';
import { registerProjectRpc, sessionWorkspace } from './project-rpc.js';
import { createAutoService } from './auto/service.js';
import { createWorkbench } from './changes/service.js';
import { createPublisher } from './publish/service.js';
import { createSessionProjects, createSessionProjectStore } from './session-projects.js';
import { registerTools } from './tools.js';
import { createWatchTools, watchOwner } from './watch-tools.js';
import { createScanPool } from './watch/scans.js';

export { Config } from './config.js';

export const name = 'apifox-docs';
export const inject = ['tools'];

export function apply(ctx, config) {
  registerHost(ctx, config);
}

export function registerHost(ctx, config, { storageHome, listProjects = listApifoxProjects, syncOptions, scanOptions, watcherOptions, remote } = {}) {
  // DSH 的设置服务按插件实例 ID 投影 Config 中标记为 volatile 的字段。
  const projects = createSessionProjects({ readToken: () => resolveApifoxToken(config), listProjects,
    store: createSessionProjectStore(storageHome) });
  const scoped = (readConfig, shouldVerify = () => false) => async (exec, args) => {
    const owner = watchOwner(exec?.agent);
    const verify = shouldVerify(args);
    await projects.prepare(owner, { verify });
    return projects.routeConfig(readConfig(config), owner, { verify });
  };
  const localConfig = (owner) => projects.routeConfig(resolveWatchConfig(config), owner);
  let auto;
  const scans = createScanPool(scanOptions);
  const scanShared = (request) => scans.request(request);
  ctx.effect?.(() => () => scans.dispose());
  const watcher = createWatchTools(ctx, localConfig, {
    storageHome, scanShared, watcherOptions, invalidate: (path) => scans.invalidate(path),
    isPaused: async (id) => Boolean((await projects.getBinding(id))?.paused),
    async pause(id) {
      const binding = await projects.getBinding(id);
      if (!binding) return true;
      const result = await auto?.setPaused(id, binding.id, binding.revision, true);
      return result?.phase === 'paused';
    },
    prepare: (owner) => projects.prepare(owner),
  });
  ctx.effect?.(() => () => projects.dispose());
  ctx.effect?.(() => () => watcher.dispose());
  const publisher = createPublisher({ projects, storageHome, syncOptions,
    scopeFor: (id) => auto?.scopeFor(id), refresh: (key) => auto?.refresh(key),
    readConfig: (id) => projects.routeConfig(resolveSyncConfig(config), id, { verify: true }),
  });
  ctx.effect?.(() => publisher.dispose);
  const changes = createWorkbench({ auto: () => auto, projects, publisher, localConfig, scans, storageHome, remote });
  ctx.on?.('session/created', (session) => { auto?.open(watchOwner({ session })); });
  ctx.on?.('session/disposed', (session) => {
    const id = watchOwner({ session });
    if (id && auto?.autoStatus(id).projectId) void auto.recheck(id);
    else watcher.detach({ session });
  });
  ctx.inject?.(['sessionQuery', 'sessionPersistence', 'sessions'], (host) => {
    host.effect(() => {
      async function workspaceFor(id, signal) {
        if (!host.sessionPersistence) return sessionWorkspace(host, id, signal);
        const header = host.sessions.get(id)?.header ?? (await host.sessionPersistence.stat(id))?.header;
        signal.throwIfAborted();
        if (!header || header.id !== id || ['subagent', 'side'].includes(header.origin) || header.delegationDepth > 0) return null;
        return header.cwd;
      }
      const service = createAutoService({ projects, watcher, storageHome, readConfig: localConfig, scanShared,
        workspaceFor,
        onError: (message) => host.logger?.warn(message),
      });
      auto = service;
      void service.restore();
      return () => { service.dispose(); if (auto === service) auto = undefined; };
    });
  });
  ctx.inject?.(['connection', 'sessionQuery'], (rpcCtx) => {
    rpcCtx.effect(() => registerProjectRpc(rpcCtx, {
      overview: projects.overview,
      changes,
      autoStatus: (id) => publisher.status(id, auto?.autoStatus(id)),
      setPaused: async (...args) => publisher.status(args[0], await auto?.setPaused(...args)),
      publisher,
      retry: (id, projectId) => auto?.retry(id, projectId),
      selectRoot: (id, projectId, candidateId) => auto?.selectRoot(id, projectId, candidateId),
      async bind(owner, projectId, previousProjectId, workspace) {
        const result = await projects.bind(owner, projectId, previousProjectId, workspace);
        if (result.bindingSaved) {
          if (projectId !== previousProjectId) watcher.bindingChanged(owner);
          if (projectId === null) auto?.close(owner);
          else auto?.open(owner, { force: true });
        }
        return result;
      },
    }));
  });
  registerTools(
    ctx,
    scoped(resolveConfig),
    () => resolvePreviewConfig(config),
    scoped(resolveBaselineConfig),
    scoped(resolveSyncConfig, (args) => !args.dryRun),
    watcher,
    async (exec) => {
      const owner = watchOwner(exec?.agent);
      if (!owner) return;
      const binding = await projects.getBinding(owner);
      if (binding?.workspaceRoot === exec.agent.session?.header?.cwd) return binding?.localRoot;
    },
    (exec, root, action) => auto?.afterTool(watchOwner(exec?.agent), root, action),
    { scanShared, storageHome, status: (exec) => auto?.autoStatus(watchOwner(exec?.agent)) },
  );
}

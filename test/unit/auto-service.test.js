import assert from 'node:assert/strict';
import { appendFile, cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createLocalChanges } from '../../lib/local-changes/service.js';
import { scanProject } from '../../lib/scan.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { registerHost } from '../../lib/index.js';
import { registerTools } from '../../lib/tools.js';
import { withStore } from '../../lib/sqlite.js';
import { createAutoService } from '../../lib/auto/service.js';

async function until(read, check) {
  const deadline = Date.now() + 10000;
  let state;
  do {
    state = await read();
    if (check(state)) return state;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail(JSON.stringify(state));
}

test('初次 PHP 语法错误提供脱敏位置，不创建基线；修正后重试恢复跟踪', async t => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-scan-diagnostic-'));
  const workspace = join(home, 'app');
  const fixture = new URL('../fixtures/webman-change/A/', import.meta.url);
  await cp(fixture, workspace, { recursive: true });
  const route = join(workspace, 'config/route.php');
  const service = createAutoService({ storageHome: home, workspaceFor: async () => workspace,
    projects: { getBinding: async () => ({ id: 3, localRoot: '.', workspaceRoot: workspace }) },
    readConfig: () => ({ enabled: true, projectId: 3, watchEnabled: false }), watcher: { releaseAuto() {} },
    local: createLocalChanges({ storageHome: home }),
  });
  t.after(async () => { service.dispose(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  await writeFile(route, '<?php function broken( {');
  service.open('one');
  await service.idle('one');
  assert.equal(service.autoStatus('one').code, 'INCOMPLETE_SOURCE');
  assert.deepEqual(service.autoStatus('one').diagnostic, { file: 'config/route.php', line: 1, code: 'sourceSyntax' });
  await cp(new URL('config/route.php', fixture), route);
  service.open('one', { force: true });
  await service.idle('one');
  assert.equal(service.autoStatus('one').diagnostic, undefined);
  assert.ok(service.autoStatus('one').localChanges?.startedAt);
});

test('绑定后无工具调用建立本地基准，重新加载离线复用，解绑释放', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'auto-host-'));
  const cwd = join(home, 'workspace');
  await cp(new URL('../fixtures/laravel-basic/', import.meta.url), join(cwd, 'api'), { recursive: true });
  const cleanups = [];
  const events = new Map();
  const registered = new Map();
  let dispatch;
  let catalogs = 0;
  const ctx = {
    effect(fn) { cleanups.push(fn()); },
    inject(deps, fn) { fn(ctx); },
    on(name, fn) { events.set(name, fn); },
    tools: { register(tool) { registered.set(tool.name, tool); } },
    connection: { rpc: { handle(path, fn) { dispatch = fn; return () => {}; } } },
    sessions: { get: () => undefined, list: () => [] },
    sessionPersistence: { stat: async (id) => ({ header: { id, cwd } }) },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } },
  };
  const unload = () => { for (const fn of cleanups.splice(0).reverse()) fn(); };
  t.after(async () => { unload(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const inventoryReader = t.mock.fn(async () => new Map());
  const options = { storageHome: home, inventoryReader, async listProjects() { catalogs++; return { projects: [{ id: 7, name: 'test' }] }; } };
  const call = async (method, args = {}) => (await dispatch(method, { sessionId: 'one', ...args }, undefined, { principal: { kind: 'owner' } })).value;
  const status = () => call('autoStatus');
  registerHost(ctx, { accessToken: 'fixture-only', watch: false }, options);
  assert.equal((await call('bind', { mode: 'directory', revision: null, projectId: 7, previousProjectId: null })).bindingSaved, true);
  const snapshot = () => withStore(home, false, store => store.list('baselines')[0]);
  const before = await until(snapshot, Boolean);
  const state = await until(status, (s) => s.phase === 'ready');
  assert.equal(state.code, 'WATCH_DISABLED');
  assert.equal(state.root, 'api');
  assert.equal(state.counts.unpublished, 5);
  assert.equal(state.counts.pending, 5);
  assert.equal(state.counts.changed, 0);
  assert.equal(Object.hasOwn(state, 'pending'), false);
  assert.equal(state.counts.synced, 0);
  const scan = await registered.get('apifox_docs_scan').execute({}, { agent: { session: { header: { id: 'one', cwd } } } });
  assert.equal(scan.framework, 'laravel');
  unload();
  const session = { header: { id: 'one', cwd } };
  ctx.sessions = { list: () => [session], get: () => session };
  ctx.sessionPersistence = { stat: async () => assert.fail('活动会话优先使用内存头') };
  const backgroundScan = t.mock.fn((args) => scanProject(args));
  registerHost(ctx, {}, { ...options, scanOptions: { scan: backgroundScan } });
  // 在第一次 RPC 之前验证重新加载后主动开始扫描。
  await until(() => backgroundScan.mock.callCount(), (count) => count > 0);
  await until(status, (s) => s.phase === 'watching');
  assert.equal(snapshot().revision, before.revision);
  assert.equal(catalogs, 1);
  assert.equal(inventoryReader.mock.callCount(), 0);
  events.get('session/disposed')({ header: { id: 'one', cwd } });
  await until(status, (s) => s.phase === 'watching');
  events.get('session/created')({ header: { id: 'one', cwd } });
  await until(status, (s) => s.phase === 'watching');
  const exec = { agent: { session } };
  assert.ok((await registered.get('apifox_docs_baseline').execute({ action: 'reset' }, exec)).ok);
  assert.equal((await status()).code, 'RESET');
  assert.equal((await registered.get('apifox_docs_diff').execute({}, exec)).initialized, true);
  await until(status, (s) => s.phase === 'watching');
  assert.equal((await call('bind', { mode: 'directory', projectId: null, previousProjectId: 7, revision: (await status()).revision })).bindingSaved, true);
  assert.equal((await status()).phase, 'unbound');
});

test('Webman 离线跟踪：首扫静默，工作台显式刷新后跨重启可查，工具处理不改同步状态', async t => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-local-webman-'));
  const cwd = join(home, 'api');
  const copy = version => cp(new URL(`../fixtures/webman-change/${version}/`, import.meta.url), cwd, { recursive: true });
  await copy('A');
  await appendFile(join(cwd, 'config/route.php'), 'Route::fallback(function () { throw new RouteNotFoundException(); });');
  const effects = [], tools = new Map();
  let dispatch;
  const ctx = {
    effect(fn) { effects.push(fn()); }, inject(_, fn) { fn(ctx); },
    tools: { register(tool) { tools.set(tool.name, tool); } },
    connection: { rpc: { handle(_, handler) { dispatch = handler; return () => {}; } } },
    sessions: { get: () => undefined, list: () => [] },
    sessionPersistence: { stat: async (id) => ({ header: { id, cwd } }) },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } },
  };
  const unload = async () => { for (const fn of effects.splice(0).reverse()) await fn(); };
  t.after(async () => { await unload(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const load = () => registerHost(ctx, { accessToken: 'fixture', watch: false, askOnChange: false }, {
    inventoryReader: null, storageHome: home, listProjects: async () => ({ projects: [{ id: 7, name: 'test' }] }),
  });
  load();
  const call = async (method, args = {}) => (await dispatch(method, { sessionId: 'one', projectId: 7, ...args },
    AbortSignal.timeout(5000), { principal: { kind: 'owner' } })).value;
  const status = () => call('autoStatus');
  await call('bind', { mode: 'directory', revision: null, previousProjectId: null });
  const initial = await until(status, (state) => state.phase === 'ready');
  assert.equal(initial.localChanges.total, 0);
  assert.ok(initial.localChanges.startedAt);
  const { scopeKey, revision } = initial;
  const target = { scopeKey, revision };
  await copy('B');
  assert.equal((await call('localList', target)).total, 0);
  assert.equal((await call('changeList', { ...target, refresh: true })).ok, true);
  const updated = await status();
  assert.equal(updated.localChanges.total, 5);
  assert.equal(updated.counts.changed, 0);
  assert.equal(updated.counts.unpublished, 5);
  assert.equal(updated.counts.uncertain, 0);
  const list = await call('localList', target);
  const reviews = list.items.filter(row => row.kind === 'reviewRequired');
  assert.deepEqual(reviews.map(row => row.syncState), ['unpublished', 'unpublished']);
  assert.equal(list.items.filter(row => row.kind === 'localModified').length, 3);
  const key = list.items.find(row => row.id === 'GET /apps/vehiclekey/list');
  assert.equal(key.syncState, 'unpublished');
  assert.deepEqual(key.fieldSummary, { added: 6, removed: 0, changed: 0 });
  const selection = { id: key.id, version: key.version };
  const detail = await call('localDetail', { ...target, ...selection });
  assert.ok(detail.baseFingerprint);
  assert.equal(detail.confirmedFingerprint, null);
  assert.deepEqual(detail.details.filter(d => d.operation === 'added' && /^query\.\w+$/.test(d.path)).map(d => d.path).sort(),
    ['key_pn', 'key_software_id', 'key_type', 'remote_button_functions', 'status', 'vin'].map(name => 'query.' + name));
  await unload();
  load();
  const restored = await until(status, state => state.phase === 'ready');
  assert.deepEqual(restored.localChanges, updated.localChanges);
  const exec = { agent: { session: { header: { id: 'one', cwd } } } };
  const request = args => tools.get('apifox_docs_local_changes').execute(args, exec);
  assert.deepEqual(await request({ action: 'dismiss', ...selection }), { ok: true });
  assert.equal((await request({ action: 'dismiss', ...selection })).code, 'PLAN_CHANGED');
  const after = await status();
  assert.equal(after.localChanges.total, 4);
  assert.deepEqual(after.counts, updated.counts);
  await copy('A');
  await call('checkNow', { revision: restored.revision });
  await until(status, state => state.localChanges?.total === 1);
  const reopened = await request({ action: 'list' });
  assert.equal(reopened.items[0].id, key.id);
  assert.notEqual(reopened.items[0].version, key.version);
  await unload();
  registerHost(ctx, { watchDebounceMs: 300 }, { storageHome: home, inventoryReader: null });
  await until(status, state => state.phase === 'watching' && state.scan?.phase === 'idle' && state.localChanges?.total === 1);
  await copy('B');
  await until(status, state => state.localChanges?.total === 4);
});

test('通过主会话 RPC 主动检查，合并连续请求，失败保留结果并允许恢复', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-check-now-'));
  const cwd = join(home, 'api');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), cwd, { recursive: true });
  const effects = [], tools = new Map();
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let dispatch, scans = 0, fail = false;
  const ctx = {
    effect(fn) { effects.push(fn()); }, inject(_, fn) { fn(ctx); },
    tools: { register(tool) { tools.set(tool.name, tool); } },
    connection: { rpc: { handle(_, handler) { dispatch = handler; return () => {}; } } },
    sessions: { get: () => undefined, list: () => [] },
    sessionPersistence: { stat: async (id) => ({ header: { id, cwd } }) },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } },
  };
  t.after(async () => {
    gate.resolve();
    for (const dispose of effects.reverse()) await dispose?.();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  registerHost(ctx, { accessToken: 'fixture', watch: false }, {
    inventoryReader: null,
    storageHome: home, listProjects: async () => ({ projects: [{ id: 7, name: 'test' }] }),
    scanOptions: { async scan(args) {
      if (++scans === 2) { entered.resolve(); await gate.promise; }
      if (fail) throw new Error('模拟文件读取失败');
      return scanProject(args);
    } },
  });
  const call = async (method, args = {}) => (await dispatch(method, { sessionId: 'one', projectId: 7, ...args },
    AbortSignal.timeout(5000), { principal: { kind: 'owner' } })).value;
  const status = () => call('autoStatus');
  await call('bind', { mode: 'directory', revision: null, previousProjectId: null });
  const initial = await until(status, (state) => state.phase === 'ready');
  const { revision } = initial;
  const check = () => call('checkNow', { revision });
  const { cursor } = await call('watchStatusChanged');
  const event = call('watchStatusChanged', { since: cursor });
  assert.equal((await check()).scan.phase, 'scanning');
  assert.equal((await event).changed, true);
  await entered.promise;
  for (let i = 0; i < 3; i++) assert.equal((await check()).scan.phase, 'scanningDirty');
  gate.resolve();
  const stable = await until(status, (s) => s.scan.phase === 'idle');
  assert.equal(scans, 3);
  assert.equal(stable.scan.generation, stable.scan.lastResultGeneration);
  fail = true;
  await check();
  const failed = await until(status, (s) => s.scan.phase === 'failed');
  assert.equal(failed.scan.outdated, true);
  assert.deepEqual(failed.counts, initial.counts);
  assert.equal(failed.lastCheckedAt, stable.lastCheckedAt);
  fail = false;
  const exec = { agent: { session: { header: { id: 'one', cwd } } } };
  const watchStatus = async () => (await tools.get('apifox_docs_watch').execute({ action: 'status' }, exec)).watcher;
  const stale = await watchStatus();
  assert.equal(stale.phase, 'stopped');
  assert.equal(stale.scan.phase, 'failed');
  assert.deepEqual(stale.counts, initial.counts);
  assert.ok((await tools.get('apifox_docs_watch').execute({ action: 'check' }, exec)).ok);
  const recovered = await until(watchStatus, (s) => s.scan.phase === 'idle' && !s.scan.outdated);
  assert.equal(recovered.phase, 'stopped');
  assert.deepEqual(recovered.scan, (await status()).scan);
  assert.equal(recovered.pendingCount, recovered.counts.pending);
  const paused = await call('pauseWatch', { revision });
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.scan, undefined);
  assert.equal((await check()).code, 'BINDING_CHANGED');
  assert.equal(scans, 5);
});

test('同目录两项目共享扫描，暂停持久化且工具不能恢复', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'multi-session-'));
  const cwd = join(home, 'api');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), cwd, { recursive: true });
  const effects = [], tools = new Map();
  let dispatch, scans = 0;
  const ctx = {
    effect(fn) { effects.push(fn()); }, inject(_, fn) { fn(ctx); },
    tools: { register(tool) { tools.set(tool.name, tool); } },
    connection: { rpc: { handle(_, fn) { dispatch = fn; return () => {}; } } },
    sessions: { get: () => undefined, list: () => [] },
    sessionPersistence: { stat: async (id) => ({ header: { id, cwd } }) },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } },
  };
  const unload = async () => { for (const fn of effects.splice(0).reverse()) await fn(); };
  t.after(async () => { await unload(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const remoteReads = [];
  const load = () => registerHost(ctx, { accessToken: 'fixture', watchDebounceMs: 300 }, {
    inventoryReader: async config => { remoteReads.push(config.projectId); return new Map(); },
    storageHome: home, watcherOptions: { minIntervalMs: 20 },
    listProjects: async () => ({ projects: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] }),
    scanOptions: { scan(args) { scans++; return scanProject(args); } },
  });
  load();
  const call = async (id, method = 'autoStatus', args = {}) => (await dispatch(method,
    { sessionId: String(id), projectId: id, ...args }, new AbortController().signal, { principal: { kind: 'owner' } })).value;
  const both = (check) => Promise.all([1, 2].map((id) => until(() => call(id), check)));
  const saved = await call(1, 'bind', { mode: 'directory', revision: null, previousProjectId: null });
  const override = await call(2, 'bind', { mode: 'session-override', previousProjectId: 1, revision: saved.binding.revision });
  assert.equal(override.binding.id, 2);
  // 初始化也会设置 lastCheckedAt。等两次订阅都完成初扫，再单独测量一次保存。
  const [a] = await both((s) => s.phase === 'watching' && s.scan?.phase === 'idle' && !s.scan.outdated);
  assert.equal(a.localChanges.total, 0);
  const route = join(cwd, 'config/route.php');
  const add = (n) => appendFile(route, `\nRoute::get('/extra${n}', [AssetController::class, 'index']);\n`);
  const before = scans;
  await add(1);
  const [updated] = await both((s) => s.counts?.pending === a.counts.pending + 1);
  assert.equal(updated.counts.unpublished, updated.counts.pending);
  assert.equal(updated.counts.changed, 0);
  assert.equal(scans - before, 1);
  assert.deepEqual(remoteReads, []);
  // webman-basic 包含动态路由，现有日常统计仍可用，但不能据此推断本地消失。
  const [incomplete] = await both(s => s.localChanges?.code === 'LOCAL_INCOMPLETE');
  assert.deepEqual(incomplete.localChanges.diagnostic, { code: 'routeDynamic', file: 'config/route.php', line: 22 });
  await call(1, 'checkNow', { revision: a.revision });
  await until(() => call(1), s => s.remoteCheck === 'checked' && s.scan?.phase === 'idle');
  assert.deepEqual(remoteReads, [1]);

  const paused = await call(1, 'pauseWatch', { revision: a.revision });
  assert.equal(paused.phase, 'paused');
  await add(2);
  await until(() => call(2), (s) => s.counts?.pending === a.counts.pending + 2);
  assert.equal((await call(1)).counts.pending, updated.counts.pending);
  await unload(); load();
  await until(() => call(1), (s) => s.phase === 'paused');
  await until(() => call(2), (s) => s.counts?.pending === a.counts.pending + 2 && s.projectId === 1);
  const exec = { agent: { session: { header: { id: '1', cwd } } } };
  assert.equal((await tools.get('apifox_docs_watch').execute({ action: 'start' }, exec)).ok, false);
  assert.equal((await call(1, 'resumeWatch', { revision: a.revision })).code, 'BINDING_CHANGED');
  await call(1, 'resumeWatch', { revision: paused.revision });
  await both((s) => s.phase === 'watching' && s.counts?.pending === a.counts.pending + 2);
});

test('初始化、复用和刷新只保存内存原始扫描，监听替换引用，过期回调无效', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'auto-snapshot-'));
  const workspace = join(home, 'workspace');
  await cp(new URL('../fixtures/laravel-basic/', import.meta.url), workspace, { recursive: true });
  const config = { enabled: true, projectId: 3, watchEnabled: false };
  const scans = [];
  let publish;
  const service = createAutoService({
    storageHome: home, readConfig: () => config, workspaceFor: async () => workspace,
    projects: { getBinding: async () => ({ id: 3, localRoot: '.', workspaceRoot: workspace }) },
    watcher: { releaseAuto() {}, async startAuto({ onChange }) { publish = onChange; return { watching: true }; } },
    async scanShared({ projectRoot }) {
      const scan = await scanProject({ workspace: projectRoot, root: '.', withBaselineCoverage: true });
      scans.push(scan);
      return scan;
    },
  });
  t.after(async () => { service.dispose(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  for (const reconcile of [false, false, true]) {
    const before = scans.length;
    service.open('a', { force: true, reconcile });
    await service.idle('a');
    assert.equal(scans.length, before + 1);
    assert.equal(service.snapshotFor('a'), scans.at(-1));
    assert.equal(service.autoStatus('a').scan, undefined);
    assert.equal(service.autoStatus('a').counts.pending, 5);
  assert.equal(Object.hasOwn(service.autoStatus('a'), 'pending'), false);
  }
  const state = { counts: service.autoStatus('a').counts, watching: true };
  config.watchEnabled = true;
  assert.equal(service.snapshotFor('a'), undefined);
  service.checkConfig();
  await service.idle('a');
  assert.equal(scans.length, 3);
  assert.equal(service.autoStatus('a').counts, undefined, '首次监听事件前不把旧观测展示为当前统计');
  publish(state, scans[0]);
  assert.equal(service.snapshotFor('a'), scans[0]);
  publish({ waiting: true, pending: 0 });
  assert.equal(service.autoStatus('a').counts.pending, 5, '排队事件不能用其他字段覆盖统一计数');
  publish(state, scans[1]);
  assert.equal(service.snapshotFor('a'), scans[1]);
  service.afterTool('a', '.', 'reset', service.toolToken('a'));
  publish(state, scans[2]);
  assert.equal(service.snapshotFor('a'), undefined);
  service.close('a');
  assert.equal(service.snapshotFor('a'), undefined);
});

test('旧工具回调不能重置或重启同目录换绑、重开的自动任务', async t => {
  const home = await mkdtemp(join(tmpdir(), 'auto-tool-epoch-'));
  const workspace = join(home, 'api');
  await cp(new URL('../fixtures/laravel-basic/', import.meta.url), workspace, { recursive: true });
  let projectId = 3;
  const config = () => ({ enabled: true, projectId, watchEnabled: false });
  const watcher = { releaseAuto() {}, refreshAfterChange: t.mock.fn(), schedule: t.mock.fn(() => ({ ok: true })) };
  const service = createAutoService({ storageHome: home, watcher, readConfig: config, workspaceFor: async () => workspace,
    projects: { getBinding: async () => ({ id: projectId, localRoot: '.', workspaceRoot: workspace, revision: String(projectId) }) },
  });
  t.after(async () => { service.dispose(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const tools = new Map();
  const ctx = { tools: { register(tool) { tools.set(tool.name, tool); } } };
  const exec = { agent: { session: { header: { id: 'a', cwd: workspace } } } };
  let blocked;
  registerTools(ctx, null, null, async () => {
    const snapshot = config();
    await blocked;
    return snapshot;
  }, null, watcher, async () => '.', (_, ...args) => service.afterTool('a', ...args),
    { storageHome: home, toolToken: () => service.toolToken('a') });
  const reset = () => tools.get('apifox_docs_baseline').execute({ root: '.', action: 'reset' }, exec);
  const diff = () => tools.get('apifox_docs_diff').execute({ root: '.' }, exec);
  const reopen = async () => {
    service.open('a', { force: true });
    await service.idle('a');
    assert.equal(service.autoStatus('a').phase, 'ready');
  };
  await reopen();
  const selecting = tools.get('apifox_docs_baseline').execute({ action: 'reset' }, exec);
  await reopen();
  assert.equal((await selecting).code, 'BINDING_CHANGED');

  for (const [action, next] of [[reset, 4], [reset, 4], [diff, 5]]) {
    const gate = Promise.withResolvers();
    blocked = gate.promise;
    const pending = action();
    projectId = next;
    await reopen();
    const scope = service.scopeFor('a');
    gate.resolve();
    const result = await pending;
    assert.ok(result.ok);
    if (action === diff) assert.equal(result.initialized, true);
    assert.equal(service.scopeFor('a'), scope);
    assert.equal(scope.signal.aborted, false);
  }
  assert.equal(watcher.refreshAfterChange.mock.callCount(), 0);
  assert.equal(watcher.schedule.mock.callCount(), 0);

  for (const bound of [true, false]) {
    if (!bound) service.close('a');
    assert.ok((await reset()).ok);
    if (bound) assert.equal(service.autoStatus('a').code, 'RESET');
    assert.equal((await diff()).initialized, true);
    await service.idle('a');
    assert.equal(service.autoStatus('a').phase, bound ? 'ready' : 'unbound');
  }
  assert.equal(watcher.refreshAfterChange.mock.callCount(), 2);
  assert.equal(watcher.schedule.mock.callCount(), 2);
});

function createService(t, init) {
  const roots = new Map();
  const started = [];
  const config = { enabled: true, watchEnabled: true, projectId: 3 };
  const service = createAutoService({
    projects: {
      getBinding: async (id) => ({ id: 3, localRoot: roots.get(id) ?? '.', workspaceRoot: tmpdir() }),
    },
    watcher: { releaseAuto() {}, async startAuto({ sessionId }) { started.push(sessionId); return { watching: true }; } },
    readConfig: () => ({ ...config }), workspaceFor: async () => tmpdir(),
    init,
  });
  t.after(service.dispose);
  return { service, started, roots, config };
}

test('两个会话共用正在运行的扫描，一方关闭不会取消另一方', async (t) => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const { service, started } = createService(t, async ({ signal, isCurrent }) => {
    calls++;
    await gate.promise;
    assert.ok(!signal.aborted && isCurrent());
    return { endpoints: 1 };
  });
  service.open('a'); service.open('b');
  await until(() => service.autoStatus('b'), (s) => s.phase === 'initializing');
  service.close('a');
  gate.resolve();
  await service.idle('b');
  assert.equal(calls, 1);
  assert.deepEqual(started, ['b']);
});

test('切换本地项目后旧目录任务无法覆盖新选择，配置变化停止工作', async (t) => {
  const gate = Promise.withResolvers();
  let stale;
  const { service, started, roots, config } = createService(t, async ({ root, isCurrent }) => {
    if (root === 'a') { await gate.promise; stale = !isCurrent(); }
    return { endpoints: 8 };
  });
  roots.set('main', 'a');
  service.open('main');
  await until(() => service.autoStatus('main'), (s) => s.phase === 'initializing');
  roots.set('main', 'b');
  service.open('main', { force: true });
  gate.resolve();
  await service.idle('main');
  assert.equal(stale, true);
  assert.deepEqual(started, ['main']);
  assert.equal(roots.get('main'), 'b');
  config.enabled = false;
  service.checkConfig(); await service.idle('main');
  assert.equal(service.autoStatus('main').code, 'DISABLED');
});

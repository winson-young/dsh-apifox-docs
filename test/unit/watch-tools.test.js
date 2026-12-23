import assert from 'node:assert/strict';
import { appendFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { runBaseline, runDiff } from '../../lib/baseline-tools.js';
import { resolveSyncConfig, resolveWatchConfig } from '../../lib/config.js';
import { runSync } from '../../lib/sync.js';
import { scanProject } from '../../lib/scan.js';
import { createWatchTools } from '../../lib/watch-tools.js';

async function until(check) {
  const deadline = Date.now() + 10_000;
  let value;
  while (Date.now() < deadline) {
    value = await check();
    if (value) return value;
    await delay(30);
  }
  throw new Error('监听在限定时间内未得到预期结果。');
}

function execution(cwd, id, metadata = {}) {
  return { agent: { session: { header: { cwd, id, ...metadata } } } };
}

function boundWatchConfig(projectId, config) {
  return { ...resolveWatchConfig(config), projectId };
}

function upload(exec, storage, projectId, id, failed = false) {
  const config = { ...resolveSyncConfig({ accessToken: 'test-watch-token' }, {}), projectId };
  return runSync({ endpointIds: [id], confirm: true, confirmRoot: true }, config, exec, {
    ...storage,
    fetchImpl: async () => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ data: { counters: failed ? { endpointFailed: 1 } : { endpointCreated: 1 }, errors: [] } }),
    }),
  });
}

test('保存合并检测，忽略后保留未发布，失败独立计数，停用后释放监听', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-watch-test-'));
  const projectRoot = join(home, 'fixture');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), projectRoot, { recursive: true });
  const exec = execution(projectRoot, 'session-1');
  const storage = { storageHome: home };
  let enabled = true;
  const readConfig = () => boundWatchConfig(5451, { watch: enabled, askOnChange: true, watchDebounceMs: 300 });
  const delivered = [];
  let paused = false;
  const notifier = { available: true, async notify(owner, payload) { delivered.push({ owner, payload }); return true; } };
  const watcher = createWatchTools({}, readConfig, { ...storage, notifier, watcherOptions: { minIntervalMs: 20 },
    pause: () => { paused = true; return true; }, isPaused: () => paused,
  });
  const fetch = globalThis.fetch;
  let network = 0;
  globalThis.fetch = async () => { network++; throw new Error('后台扫描发起了请求'); };
  t.after(async () => {
    watcher.dispose();
    globalThis.fetch = fetch;
    await rm(home, { force: true, recursive: true });
  });

  const first = await runDiff({}, readConfig(), exec, storage);
  assert.equal(first.initialized, true);
  assert.equal((await upload(exec, storage, 5451, 'GET /v2/assets')).ok, true);
  assert.equal((await watcher.call({ action: 'start' }, exec)).ok, true);
  await until(async () => (await watcher.status({}, exec)).lastScanAt);
  const initial = await watcher.status({}, exec);
  assert.equal(initial.counts.synced, 1);
  assert.ok(initial.counts.unpublished > 0);
  assert.equal(initial.pendingCount, initial.counts.unpublished);
  assert.equal(initial.dailyChanges, undefined);
  assert.deepEqual(delivered, []);
  const wrongSession = execution(projectRoot, 'another-session');
  const child = execution(projectRoot, 'child-session', { origin: 'subagent' });
  assert.equal((await watcher.status({}, wrongSession)).phase, 'stopped');
  assert.equal((await watcher.status({ root: 'missing-subproject' }, exec)).phase, 'stopped');
  assert.equal(Object.hasOwn(await watcher.status({ root: '..' }, exec), 'projectRoot'), false);
  assert.equal((await watcher.call({ action: 'start' }, wrongSession)).ok, true);
  watcher.releaseAuto(wrongSession.agent.session.header.id);
  assert.equal((await watcher.call({ action: 'start' }, child)).code, 'WATCH_SESSION_REQUIRED');

  const routes = join(projectRoot, 'config', 'route.php');
  const id = 'GET /m5-watch-test';
  await appendFile(routes, "\nRoute::get('/m5-watch-test', [AssetController::class, 'index']);\n");
  for (let index = 0; index < 4; index++) await appendFile(routes, '\n');
  const pending = await until(async () => {
    const status = await watcher.status({}, exec);
    return status.dailyChanges?.added.includes(id) && status;
  });
  assert.equal(pending.pendingCount, initial.pendingCount + 1);
  assert.equal(pending.pendingCount, pending.counts.pending);
  assert.equal(pending.counts.changed, 1);
  assert.deepEqual(delivered[0].payload.summary, { added: 1, modified: 0, removed: 0, failed: 0, changed: 1 });
  assert.deepEqual(delivered.map(({ owner, payload }) => [owner, payload.ids.added, payload.strategy]), [
    ['session-1', [id], 'AUTO_MERGE'],
  ]);
  const epoch = pending.lastScanAt;
  await appendFile(routes, '\n');
  await until(async () => (await watcher.status({}, exec)).lastScanAt !== epoch);
  assert.equal(delivered.length, 1);
  assert.deepEqual((await runBaseline({ action: 'show' }, readConfig(), exec, storage)).baseline.counts, pending.counts);

  const ignored = await runBaseline({ action: 'ignore', endpointIds: [id] }, readConfig(), exec, storage);
  assert.equal(ignored.changed, 1);
  const refreshed = await watcher.status({}, exec, ignored.baseline);
  assert.deepEqual(refreshed.counts, ignored.baseline.counts);
  assert.equal(refreshed.dailyChanges, undefined);
  await watcher.refreshAfterChange({}, exec);
  await until(async () => (await watcher.status({}, exec)).counts?.ignored === 1);
  assert.equal((await watcher.status({}, exec)).pendingCount, initial.pendingCount);
  const second = 'GET /m5-watch-second';
  await appendFile(routes, "\nRoute::get('/m5-watch-second', [AssetController::class, 'index']);\n");
  await until(async () => (await watcher.status({}, exec)).dailyChanges?.added.includes(second));
  assert.equal(delivered.length, 1, '冷却期内只更新待确认状态');
  assert.equal((await watcher.call({ action: 'stop' }, exec)).ok, true);
  assert.equal((await watcher.schedule({}, exec, { automatic: true })).code, 'WATCH_MANUALLY_STOPPED');
  assert.equal((await watcher.call({ action: 'start' }, exec)).code, 'WATCH_MANUALLY_STOPPED');
  paused = false;
  assert.equal((await watcher.call({ action: 'start' }, exec)).ok, true);
  await until(async () => (await watcher.status({}, exec)).dailyChanges?.added.includes(second));
  assert.equal(delivered.length, 1, '手动重启仍恢复之前的提示冷却');
  assert.equal((await upload(exec, storage, 5451, second, true)).code, 'IMPORT_FAILED');
  await watcher.refreshAfterChange({}, exec);
  const failed = await until(async () => {
    const status = await watcher.status({}, exec);
    return status.dailyChanges?.failed.includes(second) && status;
  });
  assert.deepEqual(failed.dailyChanges.summary, { added: 0, modified: 0, removed: 0, failed: 1, changed: 1 });
  assert.equal(failed.pendingCount, initial.pendingCount + 1);
  assert.equal(failed.counts.safe, 0);
  const synced = await upload(exec, storage, 5451, second);
  assert.equal(synced.ok, true);
  assert.equal(synced.baseline.updated, 1);
  await watcher.refreshAfterChange({}, exec);
  await until(async () => (await watcher.status({}, exec)).counts?.synced === 2);
  const compared = await runDiff({}, readConfig(), exec, storage);
  assert.equal(compared.baseline.counts.changed, 0);
  assert.deepEqual((await watcher.status({}, exec)).counts, compared.baseline.counts);
  const reset = await runBaseline({ action: 'reset' }, readConfig(), exec, storage);
  assert.equal(reset.ok, true);
  await watcher.refreshAfterChange({}, exec);
  await until(async () => (await watcher.status({}, exec)).baselineExists === false);
  assert.equal((await runBaseline({ action: 'show' }, readConfig(), exec, storage)).baseline.exists, false);
  enabled = false;
  assert.equal((await watcher.status({}, exec)).phase, 'stopped');
  assert.equal((await watcher.call({ action: 'start' }, exec)).code, 'WATCH_DISABLED');
  assert.equal(network, 0);
});

test('唯一已确认接口本地删除后监测到一项日常变更', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-watch-removed-'));
  const cwd = join(home, 'api');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), cwd, { recursive: true });
  const route = join(cwd, 'config/route.php');
  const header = '<?php\nuse app\\controller\\AssetController;\nuse Webman\\Route;\nRoute::disableDefaultRoute();\n';
  await writeFile(route, header + "Route::get('/only', [AssetController::class, 'index']);\n");
  const exec = execution(cwd, 'session');
  const storage = { storageHome: home };
  const config = boundWatchConfig(35);
  const watcher = createWatchTools({}, () => config, { ...storage, isPaused: () => false });
  t.after(async () => { watcher.dispose(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  assert.equal((await runDiff({}, config, exec, storage)).initialized, true);
  assert.equal((await upload(exec, storage, 35, 'GET /only')).ok, true);
  await writeFile(route, header);
  assert.equal((await watcher.call({ action: 'start' }, exec)).ok, true);
  const result = await until(async () => {
    const status = await watcher.status({}, exec);
    return status.lastScanAt && status;
  });
  assert.equal(result.counts.total, 1);
  assert.equal(result.counts.removed, 1);
  assert.equal(result.counts.changed, 1);
  assert.equal(result.pendingCount, 1);
  assert.deepEqual(result.dailyChanges.removed, ['GET /only']);
});

test('监听配置忽略超出范围的值且不读取访问令牌', () => {
  const config = resolveWatchConfig({
    watchDebounceMs: 1, watchCooldownMs: '60000', watchMaxFiles: 5001,
    accessToken: { get() { throw new Error('监听读取了令牌'); } },
  });
  assert.equal(config.watchEnabled, true);
  assert.equal(config.watchDebounceMs, 400);
  assert.equal(config.watchCooldownMs, 45_000);
  assert.equal(config.watchMaxFiles, 5000);
  assert.equal(Object.hasOwn(config, 'accessToken'), false);
});

test('自动监听首轮补扫初始化窗口中的修改，不调用模型、通知或网络，也不抢占其他会话', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'apifox-auto-watch-'));
  const root = '业务目录';
  const project = join(workspace, root);
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), project, { recursive: true });
  const config = boundWatchConfig(31, { watchDebounceMs: 300 });
  const sessionId = 'auto-1';
  const exec = execution(workspace, sessionId);
  const storage = { storageHome: workspace };
  const changes = [];
  const onChange = (s) => changes.push(s);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async () => { calls.push('fetch'); throw new Error(); });
  let paused = false;
  const watcher = createWatchTools({}, () => config, {
    ...storage,
    isPaused: () => paused,
    pause: () => { paused = true; return true; },
    notifier: { available: true, notify: () => calls.push('notify') },
    prepare: () => calls.push('prepare'),
    watcherOptions: { minIntervalMs: 10 },
  });
  t.after(async () => {
    watcher.dispose();
    await rm(workspace, { recursive: true, force: true });
  });
  const initial = await runDiff({ root }, config, exec, storage);
  assert.equal(initial.initialized, true);
  const pending = initial.baseline.counts.pending;
  const route = join(project, 'config', 'route.php');
  await appendFile(route, "\nRoute::get('/before-start', [AssetController::class, 'index']);\n");
  const target = { sessionId, workspace, root, onChange };
  assert.equal((await watcher.startAuto(target)).watching, true);
  const first = await until(() => changes.find((s) => s.pending === pending + 1));
  assert.equal(first.counts.pending, first.pending);
  assert.equal(first.counts.unpublished, first.pending);
  assert.equal(first.counts.changed, 0);
  assert.ok(first.watching && Date.parse(first.lastCheckedAt));
  assert.equal((await watcher.startAuto({ ...target, sessionId: 'auto-2' })).watching, true);
  watcher.releaseAuto('auto-2');
  await appendFile(route, "\nRoute::get('/after-start', [AssetController::class, 'index']);\n");
  await until(() => changes.some((s) => s.pending === pending + 2));
  assert.deepEqual(calls, []);
  assert.equal((await watcher.call({ action: 'stop', root: '.' }, exec)).code, 'WATCH_ROOT_MISMATCH');
  assert.equal((await watcher.call({ action: 'start', root: '.' }, exec)).code, 'WATCH_ROOT_MISMATCH');
  assert.equal(changes.at(-1).watching, true);
  assert.equal((await watcher.call({ action: 'stop' }, exec)).ok, true);
  assert.equal(changes.at(-1).code, 'WATCH_MANUALLY_STOPPED');
  const stoppedCount = changes.length;
  watcher.releaseAuto(sessionId);
  assert.equal((await watcher.startAuto(target)).code, 'WATCH_MANUALLY_STOPPED');
  assert.equal((await watcher.call({ action: 'start', root }, exec)).code, 'WATCH_MANUALLY_STOPPED');
  assert.equal(changes.length, stoppedCount, '异步停止清理不能覆盖手动暂停通知');
  assert.equal((await watcher.call({ action: 'stop' }, exec)).code, 'WATCH_NOT_OWNED');
});

test('自动监听支持取消、换绑、分支变化和停用，不遗留旧监听', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'apifox-auto-cancel-'));
  const sessionId = 'auto-2';
  const exec = execution(workspace, sessionId);
  const changes = [];
  await mkdir(join(workspace, '.git'));
  const head = join(workspace, '.git', 'HEAD');
  await writeFile(head, 'ref: refs/heads/main\n');
  let enabled = true;
  const watcher = createWatchTools({}, () => boundWatchConfig(99, { watch: enabled }), {
    isPaused: () => false,
    storageHome: workspace, watcherOptions: { minIntervalMs: 10 },
  });
  t.after(async () => {
    watcher.dispose();
    await rm(workspace, { recursive: true, force: true });
  });
  const target = { sessionId, workspace, root: '.', onChange: (s) => changes.push(s) };
  assert.equal((await watcher.startAuto({ ...target, root: '..' })).code, 'WATCH_START_FAILED');
  assert.equal((await watcher.startAuto({ ...target, root: workspace })).code, 'WATCH_START_FAILED');
  const starting = watcher.startAuto(target);
  watcher.releaseAuto(sessionId);
  assert.equal((await starting).code, 'WATCH_CANCELLED');
  const controller = new AbortController();
  assert.equal((await watcher.startAuto({ ...target, signal: controller.signal })).watching, true);
  controller.abort();
  assert.equal((await watcher.status({}, exec)).phase, 'stopped');
  assert.equal((await watcher.startAuto(target)).watching, true);
  await until(() => changes.some((s) => s.lastCheckedAt));
  await writeFile(head, 'ref: refs/heads/dev\n');
  await until(() => changes.some((s) => s.scopeChanged));
  watcher.releaseAuto(sessionId);
  assert.equal((await watcher.status({}, exec)).phase, 'stopped');
  assert.equal((await watcher.startAuto(target)).watching, true);
  enabled = false;
  assert.equal((await watcher.status({}, exec)).phase, 'stopped');
  await until(() => changes.some((s) => s.code === 'WATCH_DISABLED'));
  assert.equal((await watcher.startAuto(target)).code, 'WATCH_DISABLED');
});

test('同一目录三会话共享一次保存扫描，手动进度隔离，暂停一方保留其他会话', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-pool-'));
  const project = join(home, 'api');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), project, { recursive: true });
  const configs = new Map(['a', 'b'].map((owner, i) => [owner, boundWatchConfig(i + 1, { watchDebounceMs: 300 })]));
  configs.set('c', configs.get('b'));
  const a = execution(project, 'a');
  const b = execution(project, 'b');
  const route = join(project, 'config', 'route.php');
  const roots = new Map();
  const paused = new Set();
  const reports = { a: [], b: [], c: [] };
  const progress = { a: [], b: [], c: [] };
  let scans = 0;
  let invalidated = 0;
  const watcher = createWatchTools({}, (owner) => configs.get(owner), {
    storageHome: home,
    isPaused: async (id) => paused.has(id),
    pause: async (id) => { paused.add(id); watcher.releaseAuto(id); return true; },
    invalidate: (dir) => { assert.equal(dir, project); invalidated++; },
    scanShared: ({ projectRoot, config, signal }) => {
      scans++;
      return scanProject({ workspace: projectRoot, ...config, signal, withBaselineCoverage: true });
    },
    watcherOptions: {
      minIntervalMs: 10,
      watchImpl(dir, options, fire) {
        assert.equal(roots.has(dir), false);
        roots.set(dir, fire);
        return { close() { roots.delete(dir); } };
      },
    },
  });
  t.after(async () => { watcher.dispose(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  await runDiff({}, configs.get('a'), a, { storageHome: home });
  assert.equal((await upload(a, { storageHome: home }, 1, 'GET /v2/assets')).ok, true);
  await appendFile(route, "\nRoute::get('/only-a', [AssetController::class, 'index']);\n");
  await runDiff({}, configs.get('b'), b, { storageHome: home });
  assert.equal((await upload(b, { storageHome: home }, 2, 'GET /v2/assets')).ok, true);
  const start = (id) => watcher.startAuto({ sessionId: id, workspace: home, root: 'api',
    onChange: (change) => reports[id].push(change), onProgress: (scan) => progress[id].push(scan) });
  await Promise.all([start('a'), start('b'), start('c')]);
  const idle = () => Object.values(progress).every((events) => events.at(-1)?.phase === 'idle');
  await until(() => idle() && reports.a.at(-1)?.counts?.changed === 1 && reports.b.at(-1)?.counts?.changed === 0);
  assert.deepEqual(reports.c.at(-1).counts, reports.b.at(-1).counts);
  assert.equal(reports.a.at(-1).pending, reports.b.at(-1).pending);
  const before = scans;
  const handles = roots.size;
  await appendFile(route, "\nRoute::get('/both', [AssetController::class, 'index']);\n");
  for (let i = 0; i < 5; i++) roots.get(join(project, 'config'))('change', 'route.php');
  assert.equal(invalidated, 5);
  await until(() => idle() && reports.a.at(-1)?.counts?.changed === 2 && reports.b.at(-1)?.counts?.changed === 1);
  assert.deepEqual(reports.c.at(-1).counts, reports.b.at(-1).counts);
  assert.equal(scans, before + 1);
  const others = () => [progress.b.length, progress.c.length, reports.b.length, reports.c.length];
  const unaffected = others();
  assert.equal((await watcher.call({ action: 'check' }, a)).ok, true);
  await until(() => idle() && progress.a.at(-1)?.source === 'manual');
  assert.deepEqual(others(), unaffected);
  assert.equal(scans, before + 2);
  watcher.releaseAuto('c');
  assert.equal((await watcher.call({ action: 'stop' }, a)).ok, true);
  assert.equal((await watcher.call({ action: 'start' }, a)).code, 'WATCH_MANUALLY_STOPPED');
  assert.equal((await start('a')).code, 'WATCH_MANUALLY_STOPPED');
  assert.equal(roots.size, handles);
  const stopped = reports.a.length;
  await appendFile(route, "\nRoute::get('/only-b', [AssetController::class, 'index']);\n");
  roots.get(join(project, 'config'))('change', 'route.php');
  await until(() => reports.b.at(-1)?.counts?.changed === 2);
  assert.equal(reports.a.length, stopped);
  watcher.releaseAuto('b');
  assert.equal(roots.size, 0);
});

test('不同目录独立运行，队列按目录 FIFO 接续并跳过已解绑会话', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-watch-wait-'));
  for (const root of ['one', 'two', 'skip', 'three', 'four']) await mkdir(join(home, root));
  const active = [];
  const watcher = createWatchTools({}, () => boundWatchConfig(1), {
    isPaused: () => false,
    storageHome: home, maxActiveRoots: 2,
    watcherOptions: { minIntervalMs: 10 },
  });
  t.after(async () => { watcher.dispose(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const start = (id) => watcher.startAuto({ sessionId: id, workspace: home, root: id,
    onChange: (s) => { if (s.watching) active.push(id); } });
  assert.equal((await start('one')).watching, true);
  assert.equal((await start('two')).watching, true);
  for (const id of ['skip', 'three', 'four']) assert.equal((await start(id)).waiting, true);
  await until(() => active.includes('one') && active.includes('two'));
  watcher.releaseAuto('skip');
  watcher.releaseAuto('one');
  await until(() => active.includes('three'));
  assert.ok(!active.includes('four'));
  watcher.releaseAuto('two');
  await until(() => active.includes('four'));
  assert.ok(!active.includes('skip'));
});

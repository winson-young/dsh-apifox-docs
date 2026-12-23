import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { registerHost } from '../../lib/index.js';
import { initialize } from '../../lib/auto/initialize.js';
import { withBaseline } from '../../lib/baseline.js';
import { resolveWatchConfig } from '../../lib/config.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';

async function until(read, ready, label) {
  let value;
  for (let i = 0; i < 320; i++) {
    value = await read();
    if (ready(value)) return value;
    await delay(25);
  }
  assert.fail(`等待${label}超时：${JSON.stringify(value)}`);
}

async function host(t, fixture, { confirmed = [], prepare, fetchImpl = assert.fail } = {}) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-notices-'));
  const cwd = join(storageHome, 'api');
  const effects = [];
  const registered = new Map();
  let dispatch;
  async function unload() { for (const dispose of effects.splice(0).reverse()) await dispose?.(); }
  t.after(async () => { await unload(); await rm(storageHome, { recursive: true, force: true, maxRetries: 3 }); });
  await cp(new URL(`../fixtures/${fixture}/`, import.meta.url), cwd, { recursive: true });
  await prepare?.(cwd);
  if (confirmed.length) {
    const config = { ...resolveWatchConfig({ askOnChange: true }), projectId: 1 };
    await initialize({ workspace: cwd, storageHome, config });
    const identity = await resolveBaselineIdentity(cwd, config);
    await withBaseline(identity, { storageHome }, async ({ baseline, save }) => {
      for (const id of confirmed === 'all' ? Object.keys(baseline.endpoints) : confirmed) {
        const { contract, fingerprint } = baseline.endpoints[id];
        baseline.confirmations[id] = { contract, fingerprint, confirmedAt: new Date().toISOString() };
      }
      baseline.meta.hasPublished = true;
      await save(baseline);
    });
  }
  function load() {
    const ctx = { effect(fn) { effects.push(fn()); }, inject(_, fn) { fn(ctx); },
      tools: { register(tool) { registered.set(tool.name, tool); } },
      connection: { rpc: { handle(_, fn) { dispatch = fn; return () => {}; } } },
      sessions: { get: () => undefined, list: () => [] },
      sessionPersistence: { stat: async (id) => ({ header: { id, cwd } }) },
      sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } } };
    registerHost(ctx, { accessToken: 'fixture-only', askOnChange: true, incrementalScan: 'on' }, { storageHome, inventoryReader: null,
      syncOptions: { fetchImpl },
      watcherOptions: { minIntervalMs: 25 }, listProjects: async () => ({ projects: [{ id: 1, name: 'Demo' }, { id: 2, name: 'Other' }] }) });
  }
  const call = async (sessionId, method, args = {}, kind = 'owner') => (await dispatch(method, { sessionId, ...args },
    AbortSignal.timeout(5000), { principal: { kind } })).value;
  const poll = (sessionId) => call(sessionId, 'noticeStatus', { desktop: true, active: true });
  const stable = (sessionId, modified, ready = () => true) => until(() => call(sessionId, 'autoStatus'),
    state => state.scan?.phase === 'idle' && !state.scan.outdated && state.counts?.modified === modified && ready(state), '稳定扫描');
  // Readiness checks must not reserve a desktop delivery before the competing clients poll.
  const notice = (sessionId, ready = () => true) => until(() => call(sessionId, 'noticeStatus', { active: false, desktop: true }),
    state => state.ok && ready(state), '通知就绪');
  load();
  const saved = await call('a', 'bind', { mode: 'directory', revision: null, projectId: 1, previousProjectId: null });
  assert.ok(saved.bindingSaved);
  return { cwd, registered, call, stable, notice, poll, unload, load, saved };
}

test('真实文件改动共享一条提醒，跨宿主重启保留未读，点击能定位工作台，换绑后失效', { timeout: 25000 }, async (t) => {
  const id = 'GET /v2/assets';
  const { cwd, registered, call, stable, notice, poll, unload, load, saved } = await host(t, 'webman-basic', { confirmed: [id] });
  const initial = await Promise.all(['a', 'b'].map((s) => stable(s, 0)));
  await notice('a');
  const first = await poll('a');
  assert.equal(first.pending, initial[0].counts.pending);
  assert.equal(first.claim, undefined);
  const file = join(cwd, 'app/controller/AssetController.php');
  const source = await readFile(file, 'utf8');
  await writeFile(file, source.replace("'kind'", "'notice_test_field'"));
  await Promise.all(['a', 'b'].map((s) => stable(s, 1)));
  await Promise.all(['a', 'b'].map(s => notice(s, state => state.summary.modified === 1)));
  const pair = await Promise.all(['a', 'b'].map(poll));
  assert.equal(pair.filter((item) => item.claim).length, 1, JSON.stringify(pair));
  const { claim, route, summary } = pair.find((item) => item.claim);
  assert.equal(summary.modified, 1);
  assert.doesNotMatch(JSON.stringify(pair), /notice_test_field|fixture-only|AssetController/);
  assert.equal((await call(route.sessionId, 'noticeAck', { ...route, claim, delivered: 'desktop' })).ok, true);
  const exec = { agent: { session: { header: { id: route.sessionId, cwd } } } };
  const { watcher } = await registered.get('apifox_docs_watch').execute({ action: 'status' }, exec);
  assert.equal(watcher.capability, 'desktop');
  assert.equal(watcher.lastDeliveryResult, 'desktop');
  assert.equal(watcher.lastFailureCode, null);
  await unload(); load();
  await stable('a', 1);
  await notice('a', state => state.summary.modified === 1);
  const restored = await poll('a');
  assert.equal(restored.unread, true);
  assert.equal(restored.claim, undefined);
  assert.equal((await call('a', 'noticeOpen', restored.route, 'guest')).code, 'ACCESS_DENIED');
  const opened = await call('a', 'noticeOpen', restored.route);
  assert.equal(opened.expired, false);
  assert.equal(opened.initialKind, undefined);
  const state = await stable('a', 1);
  assert.equal(state.scopeKey, opened.route.scopeKey);
  assert.equal(state.projectName, 'Demo');
  assert.ok(state.scanMetrics.cacheHits > 0);
  assert.equal((await call('a', 'clearCache', opened.route, 'guest')).code, 'ACCESS_DENIED');
  assert.equal((await call('a', 'clearCache', { ...opened.route, projectId: 2 })).code, 'BINDING_CHANGED');
  assert.equal((await call('a', 'clearCache', opened.route)).cleared, true);
  assert.equal((await call('a', 'clearCache', opened.route)).cleared, false);
  assert.equal(opened.directoryRevision, saved.directoryBinding.revision);
  assert.equal((await poll('a')).unread, false);
  const list = await call('a', 'changeList', { ...opened.route, kind: 'modified' });
  assert.deepEqual(list.items.map((row) => row.id), [id]);
  assert.equal(list.scopeKey, state.scopeKey);
  const detail = await call('a', 'changeDetail', { ...opened.route, expectedVersion: list.version, id, version: list.items[0].version });
  assert.ok(detail.details.some((field) => field.path === 'query.notice_test_field'));
  await writeFile(file, source);
  await stable('a', 0);
  await notice('a', state => state.summary.modified === 0);
  assert.equal((await call('a', 'noticeOpen', restored.route)).expired, true);
  assert.ok((await call('a', 'bind', { mode: 'directory', projectId: 2, previousProjectId: 1, revision: opened.route.revision })).bindingSaved);
  assert.equal((await call('a', 'noticeOpen', restored.route)).code, 'NOTICE_EXPIRED');
});

test('首绑 534 条列表和 421 条响应未知的导出均待首次发布，只建档不投递存量', { timeout: 25000 }, async t => {
  const { stable, notice, poll } = await host(t, 'webman-change/B', {
    async prepare(cwd) {
      const routes = join(cwd, 'config/route.php');
      const source = await readFile(routes, 'utf8');
      const rows = (method, count) => Array.from({ length: count }, (_, i) =>
        `Route::get('/apps/${method}/${i}', [VehicleConfigController::class, '${method}']);`);
      await writeFile(routes, [source.slice(0, source.indexOf('Route::get')), ...rows('list', 534), ...rows('export', 421)].join('\n'));
    },
  });
  const state = await stable('a', 0, s => s.localChanges?.startedAt);
  assert.equal(state.counts.unpublished, 955);
  assert.equal(state.counts.uncertain, 0);
  assert.equal(state.localChanges.total, 0);
  await notice('a');
  const first = await poll('a');
  assert.equal(first.pending, 955);
  assert.equal(first.badgeCount, 955);
  assert.equal(first.localPending, 0);
  assert.equal(first.route.signature, null);
  assert.equal(first.unread, false);
  assert.equal(first.claim, undefined);
});

test('新增无法定位处理器的导出：双会话只投递一次，刷新重启不重报，打开只读，处理才清除本地提醒', { timeout: 25000 }, async t => {
  const { cwd, registered, call, stable, notice, poll, unload, load } = await host(t, 'webman-change/B', { confirmed: 'all' });
  const sessions = ['a', 'b'];
  const initial = await Promise.all(sessions.map(s => stable(s, 0, state => state.localChanges?.startedAt)));
  assert.equal(initial[0].counts.pending, 0);
  assert.equal(initial[0].counts.synced, 5);
  assert.equal(initial[0].counts.uncertain, 0);
  assert.equal(initial[0].localChanges.total, 0);
  const file = join(cwd, 'config/route.php');
  const line = "Route::get('/apps/private-export', [VehicleConfigController::class, 'missingExport']);";
  await writeFile(file, `${await readFile(file, 'utf8')}\n${line}\n`);
  const [state] = await Promise.all(sessions.map(s => stable(s, 0, next => next.counts.uncertain === 1 && next.localChanges?.total === 1)));
  const { projectId, revision, scopeKey } = state;
  const target = { projectId, revision, scopeKey };
  await Promise.all(sessions.map(s => notice(s, next => next.localPending === 1)));
  const pair = await Promise.all(sessions.map(poll));
  assert.equal(pair.filter(item => item.claim).length, 1, JSON.stringify(pair));
  const { route, claim } = pair.find(item => item.claim);
  for (const item of pair) {
    assert.equal(item.unread, true);
    assert.equal(item.pending, 0);
    assert.equal(item.badgeCount, 1);
    assert.equal(item.summary.reviewRequired, 1);
    assert.equal(item.route.signature, route.signature);
  }
  assert.doesNotMatch(JSON.stringify(pair), /private-export|vehicleconfig|fixture-only|start_time/i);
  assert.equal((await call(route.sessionId, 'noticeAck', { ...route, claim, delivered: 'badge' })).ok, true);
  assert.equal((await notice(route.sessionId)).lastFailureCode, 'DESKTOP_UNAVAILABLE');
  async function unchanged() {
    const current = await poll('a');
    assert.equal(current.route.signature, route.signature);
    assert.equal(current.unread, true);
    assert.equal(current.claim, undefined);
    assert.equal(current.localPending, 1);
    return current;
  }
  const refreshed = await call('a', 'changeList', { ...target, kind: 'pending', refresh: true });
  assert.equal(refreshed.total, 0);
  await unchanged();
  await call('a', 'checkNow', target);
  await stable('a', 0, next => next.scan.lastResultGeneration > state.scan.lastResultGeneration);
  // Read behind the settled manual scan in the shared local queue before unloading.
  const beforeRestart = await call('a', 'localList', target);
  assert.equal(beforeRestart.total, 1);
  await unchanged();
  await unload();
  // A restart within the cooldown would hide an accidentally lost delivery receipt.
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + 46_000);
  load();
  await stable('a', 0, next => next.localChanges?.total === 1);
  await notice('a', next => next.localPending === 1);
  const restored = await unchanged();
  const opened = await call('a', 'noticeOpen', restored.route);
  assert.equal(opened.expired, false);
  assert.equal(opened.initialKind, 'local');
  assert.equal(opened.route.scopeKey, scopeKey);
  await unload(); load();
  await stable('a', 0, next => next.localChanges?.total === 1);
  await notice('a', next => next.localPending === 1);
  const read = await poll('a');
  assert.equal(read.unread, false);
  assert.equal(read.badgeCount, 1);
  const list = await call('a', 'localList', target);
  assert.deepEqual(list, beforeRestart);
  const exec = { agent: { session: { header: { id: 'a', cwd } } } };
  assert.deepEqual(await registered.get('apifox_docs_local_changes').execute({}, exec), list);
  assert.deepEqual(list.items.map(row => [row.id, row.kind, row.syncState]), [['GET /apps/private-export', 'reviewRequired', 'uncertain']]);
  assert.equal(list.items[0].issue, 'parseUnknown');
  assert.ok(list.items[0].reasons.includes('handler_unknown'));
  const { id, version } = list.items[0];
  assert.equal((await call('a', 'localDismiss', { ...target, id, version })).ok, true);
  const closed = await notice('a', next => next.localPending === 0);
  assert.equal(closed.badgeCount, 0);
  assert.equal(closed.unread, false);
  assert.equal(closed.route.signature, null);
  assert.equal((await call('a', 'noticeOpen', restored.route)).expired, true);
  assert.equal((await call('a', 'autoStatus')).counts.uncertain, 1);
});

test('只改公共规则时，同轮汇总受影响的列表和导出，未获桌面权限仍能打开', { timeout: 25000 }, async t => {
  const { cwd, stable, notice, call } = await host(t, 'webman-change/B');
  await stable('a', 0, state => state.localChanges?.startedAt);
  const file = join(cwd, 'app/controller/VehicleConfigController.php');
  const source = await readFile(file, 'utf8');
  await writeFile(file, source.replace("'model' =>", "'vehicle_model' =>"));
  await stable('a', 0, state => state.localChanges?.total === 2);
  await notice('a', next => next.localPending === 2);
  const badge = await call('a', 'noticeStatus', { active: true, desktop: false });
  assert.equal(badge.capability, 'badge');
  assert.equal(badge.claim, undefined);
  assert.equal(badge.unread, true);
  assert.equal(badge.pending, 5);
  assert.equal(badge.badgeCount, 5);
  assert.equal(badge.summary.localModified, 1);
  assert.equal(badge.summary.reviewRequired, 1);
  const opened = await call('a', 'noticeOpen', badge.route);
  assert.equal(opened.initialKind, 'local');
  assert.equal((await notice('a')).unread, false);
});

const key = 'GET /apps/vehiclekey/list';

test('已确认钥匙列表改动只提醒一次，取消预览保留两处待办，确认模拟同步后同时清除', { timeout: 25000 }, async t => {
  const uploads = [];
  const { cwd, stable, call, notice, poll } = await host(t, 'webman-change/A', {
    confirmed: 'all',
    async fetchImpl(_, request) {
      uploads.push(JSON.parse(JSON.parse(request.body).input).paths);
      return Response.json({ data: { counters: { endpointUpdated: 1 }, errors: [] } });
    },
  });
  const baseline = await stable('a', 0, state => state.localChanges?.startedAt);
  assert.equal(baseline.counts.pending, 0);
  const file = 'app/controller/VehicleKeyController.php';
  await cp(new URL(`../fixtures/webman-change/B/${file}`, import.meta.url), join(cwd, file));
  await stable('a', 1, state => state.localChanges?.total === 1);
  await notice('a', next => next.localPending === 1);
  const { claim, route, pending, badgeCount, summary } = await poll('a');
  assert.ok(claim);
  assert.equal(pending, 1);
  assert.equal(badgeCount, 1);
  assert.equal(summary.modified, 1);
  assert.equal(summary.localModified ?? 0, 0);
  assert.equal((await call('a', 'noticeAck', { ...route, claim, delivered: 'desktop' })).ok, true);
  const opened = await call('a', 'noticeOpen', route);
  assert.equal(opened.expired, false);
  const { projectId, revision, scopeKey } = opened.route;
  const target = { projectId, revision, scopeKey };
  const list = await call('a', 'changeList', { ...target, kind: 'modified' });
  assert.deepEqual(list.items.map(row => row.id), [key]);
  const expectedVersion = list.version;
  const prepare = () => call('a', 'changePrepare', { ...target, expectedVersion, action: 'sync',
    selected: [{ id: key, version: list.items[0].version }] });
  // Cancelling the preview on the client drops the plan without sending a commit.
  const cancelled = await prepare();
  assert.ok(cancelled.ok, JSON.stringify(cancelled));
  const retained = await poll('a');
  assert.equal(retained.route.signature, route.signature);
  assert.equal(retained.unread, false);
  assert.equal(retained.claim, undefined);
  assert.equal(retained.pending, 1);
  assert.equal(retained.localPending, 1);
  const blocked = await prepare();
  assert.deepEqual(blocked.plan.rootIds, [key]);
  assert.equal(blocked.plan.remoteCheck, 'unavailable');
  const refusal = await call('a', 'changeCommit', { ...target, expectedVersion, planId: blocked.plan.planId });
  assert.equal(refusal.code, 'ROOT_CONFIRM_REQUIRED');
  const { plan } = await prepare();
  assert.notEqual(plan.planId, cancelled.plan.planId);
  assert.equal(uploads.length, 0);
  const result = await call('a', 'changeCommit', { ...target, expectedVersion, planId: plan.planId, confirmRoot: true });
  assert.ok(result.ok, JSON.stringify(result));
  const synced = await stable('a', 0, state => state.job?.phase === 'completed' && state.localChanges?.total === 0);
  assert.equal(synced.counts.pending, 0);
  assert.equal(uploads.length, 1);
  assert.deepEqual(Object.keys(uploads[0]), ['/apps/vehiclekey/list']);
  assert.ok(uploads[0]['/apps/vehiclekey/list'].get);
  await notice('a', next => next.localPending === 0);
  const cleared = await poll('a');
  assert.equal(cleared.pending, 0);
  assert.equal(cleared.badgeCount, 0);
  assert.equal(cleared.route.signature, null);
  assert.equal(cleared.claim, undefined);
  assert.equal(cleared.unread, false);
  assert.equal((await call('a', 'localList', target)).total, 0);
});

for (const confirmed of [[], [key]]) {
  const modified = confirmed.length;
  test(`Webman A → B（${modified ? '钥匙已确认' : '从未上传'}）按路径合并待办，日常修改不重复计入本地摘要`,
    { timeout: 25000 }, async t => {
      const { cwd, call, stable, notice, poll } = await host(t, 'webman-change/A', { confirmed });
      const initial = await stable('a', 0, state => state.localChanges?.startedAt);
      assert.equal(initial.localChanges.total, 0);
      await cp(new URL('../fixtures/webman-change/B/', import.meta.url), cwd, { recursive: true });
      const state = await stable('a', modified, next => next.localChanges?.total === 5);
      const added = modified ? 2 : 0;
      assert.equal(state.counts.unpublished, 5 - modified - added);
      assert.equal(state.counts.added, added);
      assert.equal(state.counts.uncertain, 0);
      await notice('a', next => next.localPending === 5);
      const delivery = await poll('a');
      assert.ok(delivery.claim);
      assert.equal(delivery.pending, 5);
      assert.equal(delivery.badgeCount, 5);
      assert.equal(delivery.summary.added, added);
      assert.equal(delivery.summary.modified, modified);
      assert.equal(delivery.summary.localModified, 3 - modified);
      assert.equal(delivery.summary.reviewRequired, modified ? undefined : 2);
      const opened = await call('a', 'noticeOpen', delivery.route);
      assert.equal(opened.initialKind, modified ? 'mixed' : 'local');
      const { projectId, revision, scopeKey } = opened.route;
      const target = { projectId, revision, scopeKey };
      const list = await call('a', 'localList', target);
      assert.equal(list.total, 5);
      const exports = list.items.filter(item => item.kind === 'reviewRequired');
      assert.equal(exports.length, 2);
      for (const item of exports) {
        assert.equal(item.issue, 'responseUnknown');
        assert.equal(item.syncState, modified ? 'added' : 'unpublished');
        const detail = await call('a', 'localDetail', { ...target, id: item.id, version: item.version });
        assert.deepEqual(detail.partialSections, ['responses']);
        assert.equal(detail.currentContract.completeness.responses, 'unknown');
        assert.deepEqual(detail.currentContract.responses, []);
      }
      const row = list.items.find(item => item.id === key);
      assert.equal(row.syncState, modified ? 'modified' : 'unpublished');
      assert.equal(row.fieldSummary.added, 6);
      assert.equal((await call('a', 'localDismiss', { ...target, id: key, version: row.version })).ok, true);
      const remaining = await notice('a', next => next.localPending === 4);
      assert.equal(remaining.pending, 5);
      assert.equal(remaining.badgeCount, 5);
      assert.equal(remaining.unread, false);
      assert.equal(remaining.summary.added, added);
      assert.equal(remaining.summary.reviewRequired, modified ? undefined : 2);
      assert.equal(remaining.summary.modified, modified);
      assert.equal(remaining.summary.localModified, 2);
      assert.equal((await poll('a')).claim, undefined);
    });
}

import assert from 'node:assert/strict';
import { appendFile, cp, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { registerHost } from '../../lib/index.js';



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

async function fixture(t, respond, remote) {
  const home = await mkdtemp(join(tmpdir(), 'auto-host-'));
  const cwd = join(home, 'workspace');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), join(cwd, 'api'), { recursive: true });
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
  const options = { storageHome: home, async listProjects() { catalogs++; return { projects: [{ id: 7, name: 'test' }] }; } };
  let requests = 0;
  const call = async (method, args = {}) => (await dispatch(method, { sessionId: 'one', projectId: 7, ...args }, new AbortController().signal, { principal: { kind: 'owner' } })).value;
  const status = () => call('autoStatus');
  options.syncOptions = { batchSize: 2, fetchImpl: async (_, request) => {
    const count = await respond(++requests, request);
    if (typeof count !== 'number') return count;
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: { counters: { endpointCreated: count }, errors: [] } }) };
  } };
  registerHost(ctx, { accessToken: 'fixture-only', watch: false }, { ...options, remote });
  assert.equal((await call('bind', { mode: 'directory', revision: null, projectId: 7, previousProjectId: null })).bindingSaved, true);
  await until(status, (s) => s.phase === 'ready');
  return { call, status, cwd, requests: () => requests };
}

test('预览和过期确认不上传，换绑拒绝旧计划', async (t) => {
  const { call, cwd, requests, status } = await fixture(t, () => 2);
  const { plan } = await call('publishPlan');
  assert.equal(plan.total, 6);
  await appendFile(join(cwd, 'api/config/route.php'), "\nRoute::get('/extra', [AssetController::class, 'index']);\n");
  assert.equal((await call('publishConfirm', { planId: plan.planId })).code, 'PLAN_CHANGED');
  const second = await call('publishPlan');
  assert.ok((await call('bind', { mode: 'directory', projectId: null, previousProjectId: 7, revision: (await status()).revision })).bindingSaved);
  assert.equal((await call('publishConfirm', { planId: second.plan.planId })).code, 'PLAN_CHANGED');
  assert.equal(requests(), 0);
});

test('部分成功只重试明确失败批次，旧计划不可重复消费', async (t) => {
  const { call, status, requests } = await fixture(t, (n) => n === 3
    ? Response.json({ data: { counters: { endpointFailed: 2 }, errors: [] } }) : 2);
  const { plan } = await call('publishPlan');
  assert.equal(requests(), 0);
  const reply = await call('publishConfirm', { planId: plan.planId });
  assert.ok(reply.ok, JSON.stringify(reply));
  assert.equal((await call('publishConfirm', { planId: plan.planId })).code, 'PLAN_CHANGED');
  const first = await until(status, (s) => s.job?.phase === 'partial' && s.counts?.synced === 4);
  assert.equal(first.job.failed, 2);
  assert.equal(first.canRetryUpload, true);
  assert.equal((await call('publishPlan')).code, 'NO_ENDPOINTS');
  const retry = await call('publishPlan', { retry: true });
  assert.equal(retry.plan.total, 2);
  assert.ok((await call('publishConfirm', { planId: retry.plan.planId })).ok);
  await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 6);
  assert.equal(requests(), 4);
  assert.equal((await call('publishPlan')).code, 'NO_ENDPOINTS');
});

test('计数不完整后全局重试与普通勾选均拒绝，核实远端后只能单项再确认', async (t) => {
  const { call, status, requests } = await fixture(t, (n) => n >= 3 ? 1 : 2);
  const { plan } = await call('publishPlan');
  await call('publishConfirm', { planId: plan.planId });
  const first = await until(status, (s) => s.job?.phase === 'partial' && s.counts?.synced === 4);
  assert.equal(first.canRetryUpload, false);
  assert.equal((await call('publishPlan', { retry: true })).code, 'NO_ENDPOINTS');
  const { revision } = first;
  const list = await call('changeList', { revision, scopeKey: first.scopeKey, kind: 'failed' });
  const selected = list.items.map(({ id, version }) => ({ id, version }));
  assert.equal(selected.length, 2);
  assert.ok(list.items.every((row) => row.uncertainResult && !row.canSync && row.canRetryVerified));
  const context = { revision, scopeKey: list.scopeKey, expectedVersion: list.version };
  const prepare = (extra) => call('changePrepare', { ...context, action: 'sync', selected, ...extra });
  assert.equal((await prepare()).code, 'PLAN_CHANGED');
  assert.equal((await prepare({ verifiedRemote: true })).code, 'INVALID_TARGET');
  assert.equal((await prepare({ verifiedRemote: true, selected: selected.slice(0, 1), expectedVersion: undefined })).code, 'PLAN_CHANGED');
  const retry = await prepare({ verifiedRemote: true, selected: selected.slice(0, 1) });
  assert.equal(retry.plan?.verifiedRemote, true, JSON.stringify(retry));
  assert.equal(requests(), 3);
  assert.ok((await call('changeCommit', { ...context, planId: retry.plan.planId })).ok);
  const after = await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 5);
  assert.equal(after.counts.failed, 1);
  assert.equal(requests(), 4);
});

test('首次上传期间新增的接口只进入日常变更', async (t) => {
  const api = await fixture(t, async (n) => {
    if (n === 1) await appendFile(join(api.cwd, 'api/config/route.php'), "\nRoute::get('/extra', [AssetController::class, 'index']);\n");
    return 2;
  });
  const { plan } = await api.call('publishPlan');
  assert.ok((await api.call('publishConfirm', { planId: plan.planId })).ok);
  const result = await until(api.status, (s) => s.job?.phase === 'completed' && s.counts?.added === 1);
  assert.equal(result.counts.synced, 6);
  assert.equal(result.counts.unpublished, 0);
  assert.equal(result.counts.pending, 1);
  assert.equal((await api.call('publishPlan')).code, 'NO_ENDPOINTS');
  const list = await api.call('changeList', { revision: result.revision, scopeKey: result.scopeKey, kind: 'added' });
  assert.deepEqual(list.counts, result.counts);
  assert.deepEqual(list.items.map((item) => item.id), ['GET /extra']);
  assert.equal(api.requests(), 3);
});

test('暂停监听保留已确认上传的进度和后续批次', { timeout: 10000 }, async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { call, status, requests } = await fixture(t, async () => {
    entered.resolve();
    await release.promise;
    return 2;
  });
  const { plan } = await call('publishPlan');
  const { job } = await call('publishConfirm', { planId: plan.planId });
  await entered.promise;
  try {
    const paused = await call('pauseWatch', { revision: (await status()).revision });
    assert.equal(paused.phase, 'paused');
    assert.equal(paused.job.jobId, job.jobId);
  } finally { release.resolve(); }
  const result = await until(status, (s) => s.job?.phase === 'completed');
  assert.equal(result.phase, 'paused');
  assert.equal(result.job.succeeded, 6);
  assert.equal(requests(), 3);
});

async function publishInitial(call, status) {
  const { plan } = await call('publishPlan');
  assert.equal(plan.total, 6);
  assert.deepEqual(plan.counts, (await status()).counts);
  assert.ok((await call('publishConfirm', { planId: plan.planId })).ok);
  await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 6);
}

test('工作台只发布勾选项，未选变化不影响确认，已选变化、重复提交和旧绑定均拒绝', async (t) => {
  const { call, status, cwd, requests } = await fixture(t, (n) => n <= 3 ? 2 : 1);
  await publishInitial(call, status);
  const { revision, scopeKey } = await status();
  let expectedVersion;
  const request = (name, args = {}) => call(name, { revision, scopeKey,
    ...(name !== 'changeList' && { expectedVersion }), ...args });
  const add = (path) => appendFile(join(cwd, 'api/config/route.php'), `
Route::get('/${path}', [AssetController::class, 'index']);
`);
  await add('first');
  const list = await request('changeList', { refresh: true, kind: 'added' });
  assert.ok(list.ok, JSON.stringify(list));
  expectedVersion = list.version;
  const item = list.items.find((row) => row.id === 'GET /first');
  assert.ok(item?.canSync);
  const selected = [{ id: item.id, version: item.version }];
  assert.ok((await request('changeDetail', selected[0])).ok);
  const { source } = await request('changeSource', selected[0]);
  assert.equal(source.file, 'api/app/controller/AssetController.php');
  assert.match((await readFile(join(cwd, source.file), 'utf8')).split(/\r?\n/)[source.line - 1], /function index/);
  const prepare = () => request('changePrepare', { action: 'sync', selected });
  const stale = await prepare();
  assert.equal(stale.plan.total, 1);
  await add('second');
  const confirm = (planId) => request('changeCommit', { planId });
  const result = await confirm(stale.plan.planId);
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal((await confirm(stale.plan.planId)).code, 'PLAN_CHANGED');
  await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 7);
  assert.equal(requests(), 4);
  const remaining = await request('changeList', { kind: 'added' });
  assert.deepEqual(remaining.items.map((x) => x.id), ['GET /second']);
  expectedVersion = remaining.version;
  selected[0] = { id: remaining.items[0].id, version: remaining.items[0].version };
  const next = await prepare();
  const route = join(cwd, 'api/config/route.php');
  await writeFile(route, (await readFile(route, 'utf8')).replace('/second', '/third'));
  assert.equal((await confirm(next.plan.planId)).code, 'PLAN_CHANGED');
  assert.equal(requests(), 4);
  assert.ok((await call('bind', { mode: 'directory', projectId: null, previousProjectId: 7, revision })).bindingSaved);
  assert.equal((await request('changeList')).ok, false);
});

test('工作台批量忽略与解除不上传', async (t) => {
  const { call, cwd, status, requests } = await fixture(t, () => 2);
  await publishInitial(call, status);
  const { revision, scopeKey } = await status();
  await appendFile(join(cwd, 'api/config/route.php'), "\nRoute::get('/sample', [AssetController::class, 'index']);\n");
  for (const [kind, action] of [['added', 'ignore'], ['ignored', 'unignore']]) {
    const { items, version: expectedVersion } = await call('changeList', { revision, scopeKey, kind, refresh: true });
    assert.equal(items.length, 1);
    const { id, version } = items[0];
    const { plan } = await call('changePrepare', { revision, scopeKey, expectedVersion, action, selected: [{ id, version }] });
    const result = await call('changeCommit', { revision, scopeKey, expectedVersion, planId: plan.planId });
    assert.ok(result.ok, JSON.stringify(result));
    await until(status, (s) => s.phase === 'ready');
  }
  assert.equal(requests(), 3);
});

test('工作台精确删除仅结算已确认的远端 ID', async (t) => {
  const calls = [];
  const remote = {
    async resolveRemote(config, ids) { return ids.map((id, i) => ({ id, remoteId: 100 + i, version: 'fixed' })); },
    async deleteRemote(config, item) { calls.push(item.remoteId); return calls.length === 1; },
  };
  const { call, cwd, status } = await fixture(t, () => 2, remote);
  const { revision, scopeKey } = await status();
  const route = join(cwd, 'api/config/route.php');
  const source = (await readFile(route, 'utf8')).split('Route::get(getenv')[0];
  await writeFile(route, source + ["Route::get('/first', [AssetController::class, 'index']);",
    "Route::get('/second', [AssetController::class, 'index']);"].join('\n'));
  const initial = await call('publishPlan');
  assert.equal(initial.plan.total, 8);
  assert.ok((await call('publishConfirm', { planId: initial.plan.planId })).ok);
  await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 8);
  await writeFile(route, source);
  const list = await call('changeList', { revision, scopeKey, refresh: true, kind: 'removed' });
  assert.ok(list.items.every((row) => row.canDelete));
  assert.equal(list.total, 2, JSON.stringify(list));
  assert.deepEqual((await status()).counts, list.counts);
  const selected = list.items.map(({ id, version }) => ({ id, version }));
  const { plan } = await call('changePrepare', { revision, scopeKey, expectedVersion: list.version, action: 'delete', selected });
  assert.deepEqual(calls, []);
  const outcome = await call('changeCommit', { revision, scopeKey, expectedVersion: list.version, planId: plan.planId });
  assert.deepEqual(calls, [100, 101]);
  assert.deepEqual(outcome.deleted, [selected[0].id]);
  assert.deepEqual(outcome.remaining, [selected[1].id]);
  await until(status, (s) => s.phase === 'ready');
  const remaining = await call('changeList', { revision, scopeKey, kind: 'failed' });
  assert.equal(remaining.counts.removed, 0);
  assert.equal(remaining.counts.failed, 1);
  assert.equal((await status()).canRetryUpload, false);
  assert.equal(remaining.counts.pending, 1);
  assert.equal(remaining.items[0].underlyingKind, 'removed');
  assert.equal((await call('publishPlan', { retry: true })).code, 'NO_ENDPOINTS');
  assert.deepEqual(remaining.items.map((item) => item.id), outcome.remaining);
});

test('取消不再发送后续批次', { timeout: 10000 }, async (t) => {
  const first = Promise.withResolvers();
  const { call, status, requests } = await fixture(t, (_, { signal }) => {
    first.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  const { plan } = await call('publishPlan');
  const { job } = await call('publishConfirm', { planId: plan.planId });
  await first.promise;
  assert.ok((await call('publishCancel', { jobId: job.jobId })).ok);
  await until(status, (s) => s.job?.phase === 'cancelled');
  assert.equal(requests(), 1);
});

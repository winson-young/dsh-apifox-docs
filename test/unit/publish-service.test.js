import assert from 'node:assert/strict';
import { appendFile, cp, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { registerHost } from '../../lib/index.js';
import { createJournal } from '../../lib/publish/journal.js';
import { createPublisher } from '../../lib/publish/service.js';
import { createHistory } from '../../lib/history/service.js';
import { databasePath } from '../../lib/sqlite.js';
import { readMappings, saveMappings } from '../../lib/folder-index/mappings.js';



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

async function fixture(t, respond, remote, inventoryReader = null, multiBatch = false) {
  const home = await mkdtemp(join(tmpdir(), 'auto-host-'));
  const cwd = join(home, 'workspace');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), join(cwd, 'api'), { recursive: true });
  if (multiBatch) {
    const extra = [1, 2, 3].map(n => `Route::get('/extra${n}', [AssetController::class, 'index']);`);
    await appendFile(join(cwd, 'api/config/route.php'), '\n' + extra.join('\n'));
  }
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
  const unload = async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); };
  t.after(async () => { await unload(); await rm(home, { recursive: true, force: true, maxRetries: 3 }); });
  const options = { storageHome: home, async listProjects() { catalogs++; return { projects: [{ id: 7, name: 'test' }] }; } };
  let requests = 0;
  const call = async (method, args = {}) => (await dispatch(method, { sessionId: 'one', projectId: 7, ...args }, new AbortController().signal, { principal: { kind: 'owner' } })).value;
  const status = () => call('autoStatus');
  options.syncOptions = { batchSize: multiBatch ? 2 : 1, fetchImpl: async (_, request) => {
    const count = await respond(++requests, request);
    if (typeof count !== 'number') return count;
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: { counters: { endpointCreated: count }, errors: [] } }) };
  } };
  const start = () => registerHost(ctx, { accessToken: 'fixture-only', watch: false }, { ...options, remote, inventoryReader });
  const restart = async () => { await unload(); start(); };
  start();
  assert.equal((await call('bind', { mode: 'directory', revision: null, projectId: 7, previousProjectId: null })).bindingSaved, true);
  await until(status, (s) => s.phase === 'ready');
  return { call, status, home, cwd, restart, requests: () => requests };
}

async function detail(call, { revision, scopeKey, job }) {
  const result = await call('historyDetail', { revision, scopeKey, operationId: job.jobId });
  assert.ok(result.ok, JSON.stringify(result));
  return result.operation;
}

test('按远端文档校正格式后再次打开仍一致，预览后远端修改阻止上传', async t => {
  const { readInventory } = await import('../../lib/changes/inventory.js');
  const { scanProject } = await import('../../lib/scan.js');
  const { generateOpenApi } = await import('../../lib/openapi.js');
  let doc;
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(String(url), /export-openapi$/);
    return Response.json(doc);
  });
  const { call, status, cwd, requests } = await fixture(t, () => 1, undefined, readInventory);
  const { revision, scopeKey } = await status();
  const request = (name, args) => call(name, { revision, scopeKey, ...args });
  const list = (kind, refresh = true) => request('changeList', { kind, refresh });
  const scan = await scanProject({ workspace: cwd, root: 'api' });
  const endpoint = scan.endpoints.find(e => e.id === 'PUT /v2/assets/{id}');
  assert.equal(endpoint.confidence, 'certain');
  doc = generateOpenApi([endpoint], { title: 'test', version: '1' }).document;
  const body = doc.paths[endpoint.path].put.requestBody;
  const original = body.content;
  body.content = { 'application/json': original['multipart/form-data'] };
  const first = await list('modified');
  assert.equal(first.items[0]?.id, endpoint.id, JSON.stringify(first));
  const ambiguous = { ...original, 'application/json': original['multipart/form-data'] };
  body.content = ambiguous;
  const partial = await list('modified');
  assert.equal(partial.items[0]?.remoteUnverified, true);
  assert.equal(partial.safeSelection.some(row => row.id === endpoint.id), false);
  const saved = doc;
  doc = null;
  const offline = await list('modified');
  assert.equal(offline.remoteCheck, 'unavailable');
  assert.equal(offline.items[0]?.remoteUnverified, true);
  assert.equal(offline.safeSelection.length, 0);
  doc = saved;
  body.content = { 'application/json': original['multipart/form-data'] };
  const restored = await list('modified');
  assert.equal(restored.items[0]?.remoteUnverified, undefined);
  assert.equal(restored.version, first.version);
  const { id, version } = first.items[0];
  const expectedVersion = first.version;
  const { plan } = await request('changePrepare', { expectedVersion, action: 'sync', selected: [{ id, version }] });
  assert.ok(plan);
  body.content = original;
  const commit = await request('changeCommit', { planId: plan.planId, expectedVersion });
  assert.equal(commit.code, 'PLAN_CHANGED');
  assert.equal((await list('modified')).total, 0);
  const after = await list('synced', false);
  assert.equal(after.items[0]?.id, id);
  const details = await request('changeDetail', { id, version: after.items[0].version, expectedVersion: after.version });
  assert.deepEqual(details.details, []);
  assert.equal(requests(), 0);
});

for (const retry of [false, true]) {
  test(`${retry ? '全局失败重试' : '工作台同步'}：部分解析接口的远端参数再次改变，旧计划不能上传`, async t => {
    const { readInventory } = await import('../../lib/changes/inventory.js');
    const path = '/v2/fleet/metadata';
    const param = { in: 'query', name: 'before', schema: { type: 'string' } };
    const doc = { openapi: '3.0.3', info: { title: 'test', version: '1' },
      components: { parameters: { Filter: param } },
      paths: { [path]: { parameters: [{ $ref: '#/components/parameters/Filter' }],
        post: { responses: { 200: { description: 'OK' } } } } } };
    t.mock.method(globalThis, 'fetch', async () => Response.json(doc));
    const { call, status, requests } = await fixture(t, n => n === 1 && retry
      ? Response.json({ data: { counters: { endpointFailed: 1 }, errors: [] } }) : 1, undefined, readInventory);
    const { revision, scopeKey } = await status();
    const request = (name, args) => call(name, { revision, scopeKey, ...args });
    const list = await request('changeList', { kind: 'modified', refresh: true });
    const row = list.items.find(item => item.id === `POST ${path}`);
    assert.deepEqual(row?.partialSections, ['requestBody', 'responses']);
    const expectedVersion = list.version;
    const preview = await request('changePrepare', { action: 'sync', expectedVersion, selected: [row] });
    assert.ok(preview.ok, JSON.stringify(preview));
    const commit = () => request('changeCommit', { expectedVersion, planId: preview.plan.planId });
    let confirm = commit;
    if (retry) {
      assert.ok((await commit()).ok);
      await until(status, s => s.job?.phase === 'failed' && s.counts.failed === 1);
      const result = await call('publishPlan', { retry: true });
      assert.equal(result.plan?.total, 1, JSON.stringify(result));
      assert.equal(result.plan.keptCount, 1);
      assert.equal(result.plan.rootIds, undefined);
      confirm = () => call('publishConfirm', { planId: result.plan.planId });
    }
    // Both names differ from the local field; a boolean mismatch is not a version.
    param.name = 'after';
    assert.equal((await confirm()).code, 'PLAN_CHANGED');
    assert.equal(requests(), retry ? 1 : 0);
  });
}

test('手动重扫按路径恢复远端缺失的接口，保留同步历史和三级目录，离线不改确认', async (t) => {
  const path = '/v2/assets';
  const folder = '商城/资产/图片';
  const rows = new Map([['GET /v2/assets/sample', folder]]);
  let offline = false, reads = 0;
  const sent = [];
  const { call, status } = await fixture(t, (_, req) => {
    const { input, options } = JSON.parse(req.body);
    assert.equal(options.updateFolderOfChangedEndpoint, false);
    const paths = JSON.parse(input).paths;
    sent.push(paths);
    for (const [url, verbs] of Object.entries(paths)) {
      for (const [method, op] of Object.entries(verbs)) rows.set(`${method.toUpperCase()} ${url}`, op['x-apifox-folder'] ?? null);
    }
    return Object.values(paths).reduce((n, verbs) => n + Object.keys(verbs).length, 0);
  }, undefined, async config => {
    assert.equal(config.projectId, 7);
    reads++;
    if (offline) throw new Error('offline');
    return new Map(rows);
  });
  const { revision, scopeKey } = await status();
  const request = (method, args = {}) => call(method, { revision, scopeKey, ...args });
  const list = (kind, refresh = true) => request('changeList', { kind, refresh });
  const all = data => data.items.flatMap(item => [item, ...(item.variants ?? [])]);
  const prepare = (data, item) => request('changePrepare', { action: 'sync', expectedVersion: data.version,
    selected: [{ id: item.id, version: item.version }] });
  const commit = (data, plan) => request('changeCommit', { planId: plan.planId, expectedVersion: data.version });
  const id = 'POST ' + path;
  const before = await list('unpublished');
  assert.equal(before.remoteCheck, 'checked');
  const item = all(before).find(row => row.id === id);
  assert.deepEqual(item.folder, { path: folder, source: 'prefix' });
  const preview = await prepare(before, item);
  assert.deepEqual(preview.plan.items[0].folder, item.folder);
  rows.set('GET /v2/assets/sample', '别的目录');
  assert.equal((await commit(before, preview.plan)).code, 'PLAN_CHANGED');
  assert.equal(sent.length, 0);
  rows.set('GET /v2/assets/sample', folder);
  const { plan } = await prepare(before, item);
  const upload = await commit(before, plan);
  assert.ok(upload.ok, JSON.stringify(upload));
  const done = await until(status, s => s.job?.phase === 'completed' && s.counts.synced === 1);
  assert.equal(sent[0][path].post['x-apifox-folder'], folder);
  const previous = reads;
  rows.delete(id);
  assert.equal(all(await list('synced', false))[0].id, id);
  assert.equal(reads, previous);
  offline = true;
  const local = await list('synced');
  assert.equal(local.remoteCheck, 'unavailable');
  assert.equal(all(local)[0].id, id);
  offline = false;
  await call('checkNow', { revision });
  await until(status, s => s.scan?.phase === 'idle' && s.remoteCheck === 'checked' && s.counts.synced === 0);
  const missing = await list('added', false);
  const restored = all(missing).find(row => row.id === id);
  assert.ok(restored.remoteMissing && restored.canSync);
  assert.deepEqual(restored.folder, { path: folder, source: 'previous' });
  const past = await detail(call, done);
  assert.equal(past.status, 'success');
  assert.equal(past.items[0].remoteMissing, true);
  const retry = await prepare(missing, restored);
  assert.equal(retry.plan.items[0].folder.source, 'previous');
  assert.ok((await commit(missing, retry.plan)).ok);
  await until(status, s => s.job?.phase === 'completed' && s.counts.synced === 1);
  assert.equal(sent[1][path].post['x-apifox-folder'], folder);
  assert.equal(all(await list('synced'))[0].remoteMissing, undefined);
});

test('首发和单项预览均阻止冲突自动归类，保存映射或目录变化后旧授权作废', async t => {
  const rows = new Map([['GET /v2/assets/one', '甲'], ['GET /v2/assets/two', '乙']]);
  const { home, call, status, requests } = await fixture(t, () => 1, undefined, async () => new Map(rows));
  const { revision, scopeKey } = await status();
  const { plan } = await call('publishPlan');
  assert.ok(plan.conflictIds.length > 0 && plan.conflictIds.every(id => plan.rootIds.includes(id)));
  assert.equal((await call('publishConfirm', { planId: plan.planId })).code, 'ROOT_CONFIRM_REQUIRED');
  const list = await call('changeList', { revision, scopeKey, kind: 'unpublished', refresh: true });
  const row = list.items.find(item => item.path === '/v2/assets');
  const prepare = () => call('changePrepare', { revision, scopeKey, action: 'sync', expectedVersion: list.version,
    selected: [{ id: row.id, version: row.version }] });
  const preview = await prepare();
  assert.deepEqual(preview.plan.conflictIds, [row.id]);
  assert.ok(saveMappings(home, { projectId: 7 }, [{ prefix: '/v2/assets', path: '乙' }]));
  const result = await call('changeCommit', { revision, scopeKey, expectedVersion: list.version,
    planId: preview.plan.planId, confirmRoot: true });
  assert.equal(result.code, 'PLAN_CHANGED');
  const fixed = await call('publishPlan');
  assert.ok(fixed.plan.folders.some(folder => folder.path === '乙' && folder.methods.some(item => item.source === 'mapping')));
  rows.delete('GET /v2/assets/two');
  assert.equal((await call('publishConfirm', { planId: fixed.plan.planId, confirmRoot: true })).code, 'PLAN_CHANGED');
  assert.equal(requests(), 0);
});

test('分目录首发成功后记录匹配、不一致和待核对，重启与只读复查均不重发', async t => {
  const rows = new Map([['GET /sample', '运营/经销商']]);
  const sent = [];
  const { call, status, requests, restart } = await fixture(t, (n, request) => {
    const { paths } = JSON.parse(JSON.parse(request.body).input);
    const [url, methods] = Object.entries(paths)[0];
    const [verb, operation] = Object.entries(methods)[0];
    const id = verb.toUpperCase() + ' ' + url;
    const target = operation['x-apifox-folder'];
    sent.push([id, target]);
    rows.set(id, n === 1 ? target : n === 2 ? '意外/目录' : null);
    return 1;
  }, undefined, async () => new Map(rows));
  const { plan } = await call('publishPlan');
  assert.equal(plan.total, 4);
  const folderChoices = plan.folderEditor.items.map(({ id }, i) => ({ id, path: i === 1 ? '运营' : '运营/经销商' }));
  const prepared = await call('publishPlan', { folderChoices });
  assert.ok((await call('publishConfirm', { planId: prepared.plan.planId })).ok);
  const done = await until(status, state => state.job?.phase === 'completed');
  assert.deepEqual(sent.map(([, path]) => path), ['运营/经销商', '运营/经销商', '运营/经销商', '运营']);
  const original = await detail(call, done);
  assert.equal(original.status, 'success');
  assert.deepEqual(original.folderCheck, { matched: 1, mismatch: 1, pending: 2, checkedAt: done.job.folderCheck.checkedAt });
  assert.deepEqual(done.job.folderCheck, original.folderCheck);
  assert.deepEqual(original.items.find(item => item.endpointId === sent[1][0]).folderCheck, { status: 'mismatch', path: '意外/目录' });
  await restart();
  const reloaded = await until(status, state => state.job?.phase === 'completed');
  assert.deepEqual(reloaded.job.folderCheck, done.job.folderCheck);
  assert.deepEqual((await detail(call, reloaded)).folderCheck, original.folderCheck);
  assert.equal((await call('publishPlan', { retry: true })).code, 'NO_ENDPOINTS');
  for (const [id, path] of sent) rows.set(id, path);
  const { revision, scopeKey } = reloaded;
  const checked = await call('historyCheckFolders', { revision, scopeKey, operationId: original.operationId });
  assert.ok(checked.ok, JSON.stringify(checked));
  assert.equal(checked.operation.folderCheck.matched, plan.total);
  assert.deepEqual(checked.operation.summary, original.summary);
  assert.equal((await detail(call, reloaded)).folderCheck.matched, plan.total);
  assert.equal(requests(), plan.total);
});

test('首批落地后下个目录失效：不降级、不误记为失败、只核对实际成功项', async t => {
  const rows = new Map([['GET /old', '旧目录'], ['GET /other', '保留目录']]);
  const { call, status, requests } = await fixture(t, (n, request) => {
    const { paths } = JSON.parse(JSON.parse(request.body).input);
    const [url, methods] = Object.entries(paths)[0];
    rows.delete('GET /old');
    rows.set(Object.keys(methods)[0].toUpperCase() + ' ' + url, '保留目录');
    return 1;
  }, undefined, async () => new Map(rows));
  const { plan } = await call('publishPlan');
  const folderChoices = plan.folderEditor.items.map(({ id }, i) => ({ id, path: i === 0 ? '保留目录' : '旧目录' }));
  const prepared = await call('publishPlan', { folderChoices });
  assert.ok((await call('publishConfirm', { planId: prepared.plan.planId })).ok);
  const stopped = await until(status, state => state.job?.phase === 'partial');
  assert.equal(stopped.job.code, 'PLAN_CHANGED');
  assert.equal(stopped.job.failed, 0);
  assert.equal(stopped.job.folderCheck.matched, 1);
  const record = await detail(call, stopped);
  assert.equal(record.summary.skipped, plan.total - 1);
  assert.equal(record.items.filter(item => item.folderCheck).length, 1);
  assert.equal(requests(), 1);
});

test('首发按新方法逐组调整，过期或目录消失不降级到根；部分成功不保存，重试重新选择并记住', async t => {
  const path = '运营/资产';
  const rows = new Map([['GET /other', path]]);
  const sent = new Map();
  const { home, call, requests, status } = await fixture(t, (n, request) => {
    const { paths } = JSON.parse(JSON.parse(request.body).input);
    const [url, methods] = Object.entries(paths)[0];
    const [method, op] = Object.entries(methods)[0];
    const id = method.toUpperCase() + ' ' + url;
    sent.set(id, op['x-apifox-folder']);
    if (n === 1) return Response.json({ data: { counters: { endpointFailed: 1 }, errors: [] } });
    rows.set(id, op['x-apifox-folder']);
    return 1;
  }, undefined, async () => new Map(rows));
  const { plan } = await call('publishPlan');
  assert.deepEqual(plan.folderEditor.paths, ['运营', path]);
  assert.equal(plan.folderEditor.items.length, plan.total);
  const folderChoices = plan.folderEditor.items.map(({ id, prefix }) => ({ id, path: prefix === '/v2/fleet' ? '运营' : path, remember: true }));
  const prepare = () => call('publishPlan', { folderChoices });
  const confirm = planId => call('publishConfirm', { planId });
  const stale = await prepare();
  assert.equal((await confirm(plan.planId)).code, 'PLAN_CHANGED');
  rows.set('GET /other', '旧目录');
  assert.equal((await confirm(stale.plan.planId)).code, 'PLAN_CHANGED');
  assert.equal(requests(), 0);
  rows.set('GET /other', path);
  const fresh = await prepare();
  assert.equal(fresh.plan.rootIds, undefined);
  assert.equal(fresh.plan.folders.length, 2);
  assert.deepEqual(readMappings(home, { projectId: 7 }).mappings, []);
  assert.ok((await confirm(fresh.plan.planId)).ok);
  const partial = await until(status, s => s.job?.phase === 'partial');
  assert.deepEqual(readMappings(home, { projectId: 7 }).mappings, []);
  for (const row of folderChoices) assert.equal(sent.get(row.id), row.path);
  const id = partial.job.failures[0].id;
  const retry = await call('publishPlan', { retry: true, folderChoices: [{ id, path, remember: true }] });
  assert.equal(retry.plan.total, 1);
  assert.ok((await confirm(retry.plan.planId)).ok);
  const done = await until(status, s => s.job?.phase === 'completed');
  const record = await detail(call, done);
  assert.deepEqual(record.items[0].destination, { source: 'manual', path });
  assert.deepEqual(readMappings(home, { projectId: 7 }).mappings, [{ prefix: retry.plan.folderEditor.items[0].prefix, path }]);
});

test('工作台单项改选根仍需授权，规则在确认前变化则阻止覆盖；确认后仅按新计划发送', async t => {
  const path = '业务/资产';
  const rows = new Map([['GET /v2/assets/sample', path]]);
  const sent = [];
  const { home, status, call } = await fixture(t, (_, request) => {
    const { paths } = JSON.parse(JSON.parse(request.body).input);
    sent.push(Object.values(paths['/v2/assets'])[0]['x-apifox-folder']);
    return 1;
  }, undefined, async () => new Map(rows));
  const { revision, scopeKey } = await status();
  const list = await call('changeList', { revision, scopeKey, kind: 'unpublished', refresh: true });
  const { id, version } = list.items.find(row => row.path === '/v2/assets');
  const address = { revision, scopeKey, expectedVersion: list.version };
  const preview = choice => call('changePrepare', { ...address, selected: [{ id, version }], action: 'sync', folderChoices: [{ id, ...choice }] });
  const confirm = planId => call('changeCommit', { ...address, planId });
  const root = await preview({ path: '' });
  assert.deepEqual(root.plan.rootIds, [id]);
  assert.equal(root.plan.folderEditor.items[0].source, 'manual');
  assert.equal((await confirm(root.plan.planId)).code, 'ROOT_CONFIRM_REQUIRED');
  const choose = () => preview({ path: '业务', remember: true });
  const stale = await choose();
  assert.ok(saveMappings(home, { projectId: 7 }, [{ prefix: '/v2', path }]));
  assert.equal((await confirm(stale.plan.planId)).code, 'PLAN_CHANGED');
  assert.deepEqual(sent, []);
  assert.equal((await choose()).code, 'PLAN_CHANGED', '旧列表中的推荐目录也已失效');
  const fresh = await call('changeList', { revision, scopeKey, kind: 'unpublished' });
  assert.notEqual(fresh.version, address.expectedVersion);
  address.expectedVersion = fresh.version;
  const { plan } = await choose();
  assert.equal(plan.folderEditor.items[0].previousPath, path);
  assert.deepEqual(plan.items[0].folder, { source: 'manual', path: '业务' });
  assert.ok((await confirm(plan.planId)).ok);
  await until(status, s => s.job?.phase === 'completed');
  assert.deepEqual(sent, ['业务']);
  assert.deepEqual(readMappings(home, { projectId: 7 }).mappings, [{ prefix: '/v2', path: '业务' }]);
  assert.deepEqual(readMappings(home, { projectId: 7, branchId: 8 }).mappings, []);
});

test('上传途中规则被其他宿主修改：成功回执保留，保存警告重启可见，不二次上传', async t => {
  const path = '测试/目录';
  const other = [{ prefix: '/other', path }];
  const { home, call, status, requests, restart } = await fixture(t, n => {
    if (n === 1) saveMappings(home, { projectId: 7 }, other);
    return 1;
  }, undefined, async () => new Map([['GET /old', path]]));
  const preview = await call('publishPlan');
  const folderChoices = preview.plan.folderEditor.items.map(({ id }) => ({ id, path, remember: true }));
  const { plan } = await call('publishPlan', { folderChoices });
  assert.ok((await call('publishConfirm', { planId: plan.planId })).ok);
  const done = await until(status, s => s.job?.phase === 'completed');
  assert.equal(done.job.mappingWarning, true);
  await restart();
  const reloaded = await until(status, s => s.job?.phase === 'completed');
  assert.equal(reloaded.job.mappingWarning, true);
  assert.deepEqual(readMappings(home, { projectId: 7 }).mappings, other);
  assert.equal(requests(), plan.total);
});

test('远端核对失败时首发逐项预览根目录，未明确授权不启动、无上传', async t => {
  const { call, status, requests } = await fixture(t, () => 1, undefined, async () => { throw new Error('offline'); });
  const { plan } = await call('publishPlan');
  assert.equal(plan.remoteCheck, 'unavailable');
  assert.deepEqual(plan.rootIds.toSorted(), ['GET /v2/assets', 'GET /v2/assets/{id}', 'GET /v2/fleet/status']);
  assert.equal((await call('publishConfirm', { planId: plan.planId })).code, 'ROOT_CONFIRM_REQUIRED');
  assert.equal((await call('publishConfirm', { planId: plan.planId, confirmRoot: true })).code, 'PLAN_CHANGED');
  assert.ok(!(await status()).job);
  assert.equal(requests(), 0);
  const fresh = await call('publishPlan');
  assert.ok((await call('publishConfirm', { planId: fresh.plan.planId, confirmRoot: true })).ok);
  const record = await detail(call, await until(status, s => s.job?.phase === 'completed'));
  assert.deepEqual(record.items.map(item => item.endpointId), fresh.plan.rootIds);
  for (const item of record.items) assert.deepEqual(item.destination, { source: 'root' });
});

test('首发目录汇总相同但单项去向互换使签名失效，无根目录项时无需额外授权', async t => {
  const rows = new Map([['GET /v2/assets/sample', 'A'], ['GET /v2/fleet/sample', 'B'],
    ['GET /z/one/sample', 'A'], ['GET /z/two/sample', 'B']]);
  const { call, cwd, status, requests } = await fixture(t, () => 1, undefined, async () => new Map(rows));
  await appendFile(join(cwd, 'api/config/route.php'), `
Route::get('/z/one/new', [AssetController::class, 'index']);
Route::get('/z/two/new', [AssetController::class, 'index']);
`);
  const { plan } = await call('publishPlan');
  assert.ok(plan.expiresAt > Date.now());
  assert.equal(plan.rootIds, undefined);
  rows.set('GET /z/one/sample', 'B');
  rows.set('GET /z/two/sample', 'A');
  assert.equal((await call('publishConfirm', { planId: plan.planId })).code, 'PLAN_CHANGED');
  assert.equal(requests(), 0);
  const fresh = await call('publishPlan');
  const counts = plan => plan.folders.map(({ path, methods }) => [path, methods.length]);
  assert.deepEqual(counts(fresh.plan), counts(plan));
  assert.ok(fresh.plan.folders.find(row => row.path === 'B').methods.some(item => item.id === 'GET /z/one/new' && item.source === 'prefix'));
  assert.ok((await call('publishConfirm', { planId: fresh.plan.planId })).ok);
  const record = await detail(call, await until(status, s => s.job?.phase === 'completed'));
  assert.deepEqual(record.items.find(item => item.endpointId === 'GET /z/one/new').destination, { source: 'prefix', path: 'B' });
});

test('首发排除远端已有的路径，保留多级目录，最后一个方法删除才提示手动补发', async (t) => {
  const folder = '管理/资产/维护';
  const path = '/v2/assets/{id}';
  const rows = new Map([['PATCH ' + path, folder], ['PUT ' + path, folder]]);
  const { call, status } = await fixture(t, (_, req) => {
    const paths = JSON.parse(JSON.parse(req.body).input).paths;
    assert.ok(!paths[path]);
    for (const [url, verbs] of Object.entries(paths)) {
      assert.equal(Object.keys(verbs).length, 1);
      for (const [method, op] of Object.entries(verbs)) rows.set(`${method.toUpperCase()} ${url}`, op['x-apifox-folder'] ?? null);
    }
    return 1;
  }, undefined, async () => new Map(rows));
  const { plan } = await call('publishPlan');
  assert.equal(plan.total, 3);
  assert.equal(plan.partialCount, 1);
  assert.ok(plan.folders.some(item => item.path === folder));
  assert.ok((await call('publishConfirm', { planId: plan.planId, confirmRoot: true })).ok);
  const { revision, scopeKey } = await until(status, s => s.job?.phase === 'completed');
  const check = kind => call('changeList', { revision, scopeKey, kind, refresh: true });
  rows.delete('PATCH ' + path);
  assert.deepEqual((await check('added')).items, []);
  assert.equal((await check('synced')).counts.synced, 3, '只计真实上传，清单未提供另一条的契约');
  const observed = (await check('uncertain')).items.find(item => item.path === path);
  assert.equal(observed.id, 'PUT ' + path);
  assert.equal(observed.remoteUnverified, true);
  rows.delete('PUT ' + path);
  const missing = await check('added');
  assert.deepEqual(missing.items.map(item => item.path), [path]);
  assert.deepEqual(missing.safeSelection, []);
  const [first] = missing.items;
  assert.equal(first.variants.length, 3);
  for (const row of [first, ...first.variants]) {
    assert.ok(row.canSync && row.remoteMissing);
    assert.equal(row.folder.source, 'previous');
  }
  rows.set('GET ' + path, folder);
  assert.deepEqual((await check('added')).items, []);
});

test('同路径或同方法不等于契约一致，阻止重复首发，确认前出现兄弟方法会中止', async t => {
  const rows = new Map([['OPTIONS /v2/assets/{id}', null], ['GET /v2/assets', null]]);
  const { call, status, requests, cwd } = await fixture(t, () => 1, undefined, async () => new Map(rows));
  const { revision, scopeKey } = await status();
  const check = kind => call('changeList', { revision, scopeKey, kind, refresh: true });
  const first = await check('uncertain');
  assert.equal(first.counts.synced, 0);
  assert.equal(first.counts.unpublished, 2);
  const same = first.items.find(item => item.id === 'GET /v2/assets');
  const other = first.items.find(item => item.path === '/v2/assets/{id}');
  assert.equal(first.checkReport.unverified, 2);
  assert.ok(same.remoteUnverified && same.canSync);
  assert.ok(other.remoteUnverified && !other.canSync);
  assert.deepEqual(first.safeSelection, []);
  const { plan } = await call('publishPlan');
  assert.equal(plan.total, 2);
  rows.set('PUT /v2/fleet/status', null);
  assert.equal((await call('publishConfirm', { planId: plan.planId })).code, 'PLAN_CHANGED');
  assert.equal(requests(), 0);
  const route = join(cwd, 'api/config/route.php');
  const source = (await readFile(route, 'utf8')).split('Route::get(getenv')[0];
  await writeFile(route, source.replace("Route::get('/assets', [AssetController::class, 'index']);", '')
    .replace("Route::post('/assets', [AssetController::class, 'store']);", ''));
  assert.deepEqual((await check('removed')).items, []);
});

test('首发可以改选 PUT，拒绝同路径双选，确认后扫描不再出现兄弟方法', async t => {
  const sent = [];
  const { call, status } = await fixture(t, (_, req) => {
    sent.push(...Object.entries(JSON.parse(JSON.parse(req.body).input).paths));
    return 1;
  });
  const path = '/v2/assets/{id}';
  const { plan: initial } = await call('publishPlan');
  assert.equal(initial.choices[0].selected, 'GET ' + path);
  assert.equal((await call('publishPlan', { choices: ['GET ' + path, 'PUT ' + path] })).ok, false);
  const { plan } = await call('publishPlan', { choices: ['PUT ' + path] });
  assert.equal(plan.choices[0].selected, 'PUT ' + path);
  assert.equal(plan.remoteCheck, 'unavailable');
  assert.ok(plan.rootIds.includes('PUT ' + path) && !plan.rootIds.includes('GET ' + path));
  assert.ok((await call('publishConfirm', { planId: plan.planId, confirmRoot: true })).ok);
  const { revision, scopeKey } = await until(status, s => s.job?.phase === 'completed');
  assert.equal(sent.length, 3);
  assert.deepEqual(sent.filter(([p]) => p === path).map(([, verbs]) => Object.keys(verbs)), [['put']]);
  const synced = await call('changeList', { revision, scopeKey, refresh: true, kind: 'synced' });
  assert.equal(synced.counts.unpublished, 1);
  assert.equal(synced.items.find(row => row.path === path).id, 'PUT ' + path);
  assert.ok(synced.items.every(row => !row.variants));
});

test('同路径的重复路由不可选；可靠的部分解析可首发，之后只更新可识别的响应', async (t) => {
  const sent = [];
  const { readInventory } = await import('../../lib/changes/inventory.js');
  const doc = { openapi: '3.0.3', info: { title: 'test', version: '1' }, paths: {} };
  t.mock.method(globalThis, 'fetch', async () => Response.json(doc));
  const { call, status, cwd } = await fixture(t, (_, req) => {
    sent.push(JSON.parse(JSON.parse(req.body).input).paths);
    Object.assign(doc.paths, structuredClone(sent.at(-1)));
    return 1;
  }, undefined, readInventory);
  const { revision, scopeKey } = await status();
  const request = (name, args = {}) => call(name, { revision, scopeKey, ...args });
  const list = kind => request('changeList', { kind, refresh: true });
  const route = join(cwd, 'api/config/route.php');
  await appendFile(route, "\nRoute::get('/v2/assets', [AssetController::class, 'index']);\n");
  const before = await list('unpublished');
  const selected = before.items.find(item => item.id === 'POST /v2/assets');
  const blocked = (await list('uncertain')).items.find(item => item.id === 'GET /v2/assets');
  assert.equal(blocked.canSync, false);
  assert.ok(selected.canSync && !selected.canIgnore);
  assert.equal(before.safeSelection.length, 0);
  const prepare = (item) => request('changePrepare', { expectedVersion: before.version, action: 'sync',
    selected: [{ id: item.id, version: item.version }] });
  assert.equal((await prepare(blocked)).code, 'PLAN_CHANGED');
  const { plan } = await prepare(selected);
  assert.equal(plan.summary.unpublished, 1);
  assert.deepEqual(plan.items[0].partialSections, ['params', 'requestBody']);
  assert.equal(sent.length, 0);
  const result = await request('changeCommit', { expectedVersion: before.version, planId: plan.planId, confirmRoot: true });
  assert.ok(result.ok, JSON.stringify(result));
  await until(status, (s) => s.job?.phase && s.job.phase !== 'running');
  assert.equal((await status()).job.phase, 'completed');
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0]), ['/v2/assets']);
  assert.doesNotMatch(JSON.stringify(sent[0]), /x-dsh-|AssetController.php/);
  assert.equal(sent[0]['/v2/assets'].get, undefined);
  const synced = await request('changeList', { kind: 'synced', refresh: true });
  assert.deepEqual(synced.items.map((item) => item.id), [selected.id]);
  const file = join(cwd, 'api/app/controller/AssetController.php');
  await writeFile(file, (await readFile(file, 'utf8')).replace("'created' => true", "'created' => true, 'updated' => true"));
  const remote = doc.paths['/v2/assets'].post;
  remote.parameters = [{ in: 'query', name: 'remoteOnly', schema: { type: 'string' } }];
  remote.requestBody = { content: { 'application/json': { schema: { type: 'integer' } } } };
  const changed = await list('modified');
  const row = changed.items.find(item => item.id === selected.id);
  assert.ok(row.canSync);
  const update = await request('changePrepare', { action: 'sync', expectedVersion: changed.version, selected: [row] });
  assert.ok(update.ok, JSON.stringify(update));
  assert.equal(update.plan.keptCount, 1);
  assert.equal(update.plan.rootIds, undefined);
  remote.requestBody.description = 'latest';
  const committed = await request('changeCommit', { expectedVersion: changed.version, planId: update.plan.planId });
  assert.ok(committed.ok, JSON.stringify(committed));
  await until(status, state => sent.length === 2 && state.job?.phase === 'completed');
  const payload = sent[1]['/v2/assets'].post;
  assert.deepEqual(payload.parameters, remote.parameters);
  assert.deepEqual(payload.requestBody, remote.requestBody);
  assert.match(JSON.stringify(payload.responses), /updated/);
  assert.ok((await list('synced')).items.some(item => item.id === selected.id));
});

test('预览和过期确认不上传，换绑拒绝旧计划', async (t) => {
  const { call, cwd, requests, status } = await fixture(t, () => 2);
  const { plan } = await call('publishPlan');
  assert.equal(plan.total, 3);
  await appendFile(join(cwd, 'api/config/route.php'), "\nRoute::get('/extra', [AssetController::class, 'index']);\n");
  assert.equal((await call('publishConfirm', { planId: plan.planId })).code, 'PLAN_CHANGED');
  const second = await call('publishPlan');
  assert.ok((await call('bind', { mode: 'directory', projectId: null, previousProjectId: 7, revision: (await status()).revision })).bindingSaved);
  assert.equal((await call('publishConfirm', { planId: second.plan.planId })).code, 'PLAN_CHANGED');
  assert.equal(requests(), 0);
});

test('部分成功只重试明确失败批次，旧计划不可重复消费', async (t) => {
  const { call, status, requests } = await fixture(t, (n) => n === 3
    ? Response.json({ data: { counters: { endpointFailed: 2 }, errors: [] } }) : 2, undefined, null, true);
  const { plan } = await call('publishPlan');
  assert.equal(requests(), 0);
  const reply = await call('publishConfirm', { planId: plan.planId, confirmRoot: true });
  assert.ok(reply.ok, JSON.stringify(reply));
  assert.equal((await call('publishConfirm', { planId: plan.planId })).code, 'PLAN_CHANGED');
  const first = await until(status, (s) => s.job?.phase === 'partial' && s.counts?.synced === 4);
  assert.equal(first.job.failed, 2);
  const partial = await detail(call, first);
  assert.equal(partial.kind, 'first-publish');
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.summary, { selected: 6, succeeded: 4, failed: 2, skipped: 0, uncertain: 0 });
  assert.equal(partial.target.projectId, 7);
  assert.equal(partial.target.projectName, 'test');
  assert.ok(partial.items.every((item) => item.action === 'create' && item.fingerprintAfter));
  assert.equal(first.canRetryUpload, true);
  assert.equal((await call('publishPlan')).code, 'REMOTE_PRESERVE_FAILED');
  const blocked = await call('publishPlan', { retry: true });
  assert.equal(blocked.plan.rootIds.length, 2);
  assert.equal((await call('publishConfirm', { planId: blocked.plan.planId, confirmRoot: false })).code, 'ROOT_CONFIRM_REQUIRED');
  assert.equal(requests(), 3);
  const retry = await call('publishPlan', { retry: true });
  assert.equal(retry.plan.total, 2);
  assert.ok((await call('publishConfirm', { planId: retry.plan.planId, confirmRoot: true })).ok);
  const done = await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 6);
  const retried = await detail(call, done);
  assert.equal(retried.kind, 'retry');
  assert.notEqual(retried.operationId, partial.operationId);
  assert.deepEqual(retried.items.map((item) => item.endpointId), partial.items.filter((item) => item.result === 'failed').map((item) => item.endpointId));
  assert.equal(requests(), 4);
  assert.equal((await call('publishPlan')).code, 'REMOTE_PRESERVE_FAILED');
});

test('远端检查按真实请求发布进度，权限错误有独立回执且不泄露原文', async t => {
  const { readInventory } = await import('../../lib/changes/inventory.js');
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async () => {
    entered.resolve();
    await release.promise;
    return new Response('private-error-text', { status: 403 });
  });
  const { call, status, requests } = await fixture(t, () => 0, undefined, readInventory);
  const { scopeKey, revision } = await status();
  const pending = call('changeList', { scopeKey, revision, refresh: true, limit: 1 });
  await entered.promise;
  try { assert.equal((await status()).checkStage, 'exporting'); } finally { release.resolve(); }
  const page = await pending;
  assert.equal(page.remoteCheck, 'unavailable');
  assert.equal(page.checkReport.error, 'checkAccess');
  assert.doesNotMatch(JSON.stringify(page), /private-error-text|fixture-only/);
  assert.equal((await status()).checkStage, null);
  assert.equal(requests(), 0);
});

async function removePartialRoute(cwd) {
  const routes = join(cwd, 'api/config/route.php');
  await writeFile(routes, (await readFile(routes, 'utf8')).replace("Route::post('/metadata', [FleetController::class, 'metadata']);", ''));
}

test('重启后跨会话核对丢失的回执，远端变更使重试失效，重新确认只发送明确失败批次', async t => {
  const { readInventory } = await import('../../lib/changes/inventory.js');
  const doc = { openapi: '3.0.0', info: { title: 'test', version: '1' }, paths: {} };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(String(url), /export-openapi$/);
    return Response.json(doc);
  });
  const sent = [];
  const { call, status, cwd, restart } = await fixture(t, (n, request) => {
    const { paths } = JSON.parse(JSON.parse(request.body).input);
    sent.push(paths);
    if (n === 2) return Response.json({ data: { counters: { endpointFailed: 2 }, errors: [] } });
    Object.assign(doc.paths, paths);
    if (n === 3) throw new Error('connection lost after import');
    return 2;
  }, undefined, readInventory, true);
  await removePartialRoute(cwd);
  const { plan } = await call('publishPlan');
  assert.equal(plan.total, 6);
  assert.ok((await call('publishConfirm', { planId: plan.planId, confirmRoot: true })).ok);
  const first = await until(status, s => s.job?.phase === 'partial' && s.counts.synced === 2);
  const original = await detail(call, first);
  assert.deepEqual(original.summary, { selected: 6, succeeded: 2, failed: 2, uncertain: 2, skipped: 0 });
  assert.equal(sent.length, 3);

  await restart();
  const other = (method, args) => call(method, { ...args, sessionId: 'two' });
  const { revision, scopeKey, job } = await until(() => other('autoStatus'), s => s.phase === 'ready');
  assert.equal(job.jobId, first.job.jobId);
  assert.equal(scopeKey, first.scopeKey);
  const check = () => other('changeList', { revision, scopeKey, kind: 'failed', refresh: true });
  const { path, method } = original.items.find(row => row.result === 'uncertain');
  const changed = structuredClone(sent[2][path]);
  const operation = changed[method.toLowerCase()];
  operation.parameters = [...(operation.parameters ?? []), { in: 'query', name: 'extra', schema: { type: 'string' } }];
  doc.paths[path] = changed;
  const partial = await check();
  assert.equal(partial.checkReport.recovered, 1);
  assert.deepEqual(partial.checkReport.reasons, { checkParams: 1 });
  const failed = original.items.filter(row => row.result === 'failed');
  const preview = await other('publishPlan', { retry: true });
  assert.equal(preview.plan.total, failed.length);
  doc.paths[path] = sent[2][path];
  const checked = await check();
  assert.equal(checked.checkReport.recovered, 1);
  assert.equal(checked.checkReport.pending, 0);
  assert.deepEqual(checked.items.map(row => row.id).sort(), failed.map(row => row.endpointId).sort());

  const stale = await other('publishPlan', { retry: true });
  const conflict = failed[0].path;
  doc.paths[conflict] = sent[1][conflict];
  assert.equal((await other('publishConfirm', { planId: stale.plan.planId })).code, 'PLAN_CHANGED');
  assert.equal(sent.length, 3);
  delete doc.paths[conflict];
  const retry = await other('publishPlan', { retry: true });
  assert.equal(retry.plan.total, 2);
  await until(status, s => s.phase === 'ready');
  assert.equal((await call('publishConfirm', { planId: retry.plan.planId })).code, 'PLAN_CHANGED');
  assert.ok((await other('publishConfirm', { planId: retry.plan.planId, confirmRoot: true })).ok);
  await until(() => other('autoStatus'), s => s.job?.phase === 'completed' && s.counts.synced === 6);
  assert.equal(sent.length, 4);
  assert.deepEqual(sent[3], sent[1]);

  await restart();
  const reopened = await until(status, s => s.phase === 'ready');
  assert.equal(reopened.counts.synced, 6);
  assert.equal((await call('publishPlan', { retry: true })).code, 'NO_ENDPOINTS');
  assert.deepEqual((await detail(call, first)).summary, original.summary);
  assert.equal(sent.length, 4);
});

test('回执不完整时重扫逐条比对远端；只恢复同版本、同方法的上传，不重发也不改写历史', async t => {
  const { readInventory } = await import('../../lib/changes/inventory.js');
  const doc = { openapi: '3.0.0', info: { title: 'test', version: '1' }, paths: {} };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(String(url), /export-openapi$/);
    return Response.json(doc);
  });
  const { call, status, requests, cwd } = await fixture(t, (n, request) => {
    Object.assign(doc.paths, JSON.parse(JSON.parse(request.body).input).paths);
    return n === 3 ? 1 : 2;
  }, undefined, readInventory, true);
  // Keep three two-operation batches; the last batch must end at the dispatch boundary.
  await removePartialRoute(cwd);
  const { plan } = await call('publishPlan');
  await call('publishConfirm', { planId: plan.planId, confirmRoot: true });
  const first = await until(status, s => s.job?.phase === 'partial' && s.counts?.synced === 4);
  const { scopeKey, revision, job } = first;
  assert.equal(job.unconfirmed, 2);
  const initial = await detail(call, first);
  const verify = () => call('historyVerify', { revision, scopeKey, operationId: job.jobId });
  const reload = () => call('changeList', { revision, scopeKey, kind: 'failed', refresh: true });
  const [one, two] = initial.items.filter(row => row.result === 'uncertain');
  const key = two.method.toLowerCase();
  const operation = doc.paths[two.path][key];
  doc.paths[two.path] = { [key === 'post' ? 'get' : 'post']: operation };
  const partial = await reload();
  assert.equal(partial.remoteCheck, 'checked', JSON.stringify(partial));
  assert.deepEqual(partial.items.map(row => row.id), [two.endpointId]);
  assert.equal(partial.items[0].uploadIssue, 'checkAbsent');
  assert.equal(partial.checkReport.recovered, 1);
  assert.equal(partial.checkReport.pending, 1);
  assert.deepEqual(partial.checkReport.reasons, { checkAbsent: 1 });
  const current = await status();
  assert.equal(current.job.succeeded, 5);
  assert.deepEqual(current.checkReport, partial.checkReport);
  assert.equal(current.job.unconfirmed, 1);
  const checked = await verify();
  assert.equal(checked.verification.status, 'still-unknown');
  assert.deepEqual(checked.checkIssues, [[two.endpointId, 'checkAbsent']]);
  assert.equal(checked.operation.checkIssues, undefined);
  doc.paths[two.path] = { [key]: { ...operation, summary: 'other version' } };
  assert.equal((await reload()).items[0].uploadIssue, 'checkText');
  doc.paths[two.path] = { [key]: { ...operation, responses: {} } };
  assert.equal((await reload()).items[0].uploadIssue, 'checkIncomplete');
  doc.paths[two.path] = { [key]: { ...operation, parameters: [...(operation.parameters ?? []),
    { in: 'header', name: 'Content-Type', schema: { type: 'string' } }] } };
  assert.equal((await reload()).total, 0);
  const done = await status();
  assert.equal(done.job.phase, 'completed');
  assert.equal(done.job.failed, 0);
  assert.equal(done.job.succeeded, job.total);
  assert.deepEqual(done.job.failures, []);
  assert.equal(done.counts.synced, job.total);
  const result = await verify();
  assert.equal(result.verification.status, 'confirmed');
  assert.deepEqual(result.operation.summary, initial.summary);
  assert.equal(result.operation.items.find(i => i.endpointId === one.endpointId).result, 'uncertain');
  assert.equal((await reload()).total, 0);
  assert.equal(requests(), 3);
});

test('计数不完整后全局重试与普通勾选均拒绝，核实远端后只能单项再确认', async (t) => {
  const { call, status, requests } = await fixture(t, (n) => n >= 3 ? 1 : 2, undefined, null, true);
  const { plan } = await call('publishPlan');
  await call('publishConfirm', { planId: plan.planId, confirmRoot: true });
  const first = await until(status, (s) => s.job?.phase === 'partial' && s.counts?.synced === 4);
  assert.equal(first.canRetryUpload, false);
  const unknown = await detail(call, first);
  assert.equal(unknown.status, 'uncertain');
  assert.equal(unknown.summary.uncertain, 2);
  assert.equal(unknown.summary.failed, 0);
  assert.equal((await call('publishPlan', { retry: true })).code, 'NO_ENDPOINTS');
  const { revision } = first;
  const list = await call('changeList', { revision, scopeKey: first.scopeKey, kind: 'failed' });
  assert.equal(list.total, 2);
  const operations = list.items.flatMap((item) => [item, ...(item.variants ?? [])]);
  const selected = operations.map(({ id, version }) => ({ id, version }));
  assert.equal(selected.length, 2);
  assert.ok(operations.every((row) => row.uncertainResult && !row.canSync && row.canRetryVerified));
  const context = { revision, scopeKey: list.scopeKey, expectedVersion: list.version };
  const prepare = (extra) => call('changePrepare', { ...context, action: 'sync', selected, ...extra });
  assert.equal((await prepare()).code, 'PLAN_CHANGED');
  assert.equal((await prepare({ verifiedRemote: true })).code, 'INVALID_TARGET');
  assert.equal((await prepare({ verifiedRemote: true, selected: selected.slice(0, 1), expectedVersion: undefined })).code, 'PLAN_CHANGED');
  const retry = await prepare({ verifiedRemote: true, selected: selected.slice(0, 1) });
  assert.equal(retry.plan?.verifiedRemote, true, JSON.stringify(retry));
  assert.equal(requests(), 3);
  assert.ok((await call('changeCommit', { ...context, planId: retry.plan.planId, confirmRoot: true })).ok);
  const after = await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 5);
  assert.equal(after.counts.failed, 1);
  assert.equal((await detail(call, after)).kind, 'retry');
  assert.equal(requests(), 4);
});

test('发布进度只传实际批次和数量，等待期间不提前计入，最后一批按实际大小显示', async t => {
  const seen = [];
  const { call, status, cwd } = await fixture(t, async n => {
    const { job } = await status();
    seen.push([job.succeeded, job.activity]);
    return n === 3 ? 1 : 2;
  }, undefined, null, true);
  const routes = join(cwd, 'api/config/route.php');
  await writeFile(routes, (await readFile(routes, 'utf8')).replace("Route::get('/extra3'", "//Route::get('/extra3'"));
  const { plan } = await call('publishPlan');
  assert.equal(plan.total, 5);
  await call('publishConfirm', { planId: plan.planId, confirmRoot: true });
  const { job } = await until(status, s => s.job && s.job.phase !== 'running');
  assert.deepEqual(seen, [1, 2, 3].map(index => [(index - 1) * 2,
    { index, batchCount: 3, size: index === 3 ? 1 : 2, stage: 'waiting' }]));
  assert.equal(job.phase, 'completed');
  assert.equal(job.succeeded, 5);
  assert.equal(job.activity, undefined);
});

test('上传回执到达前工作台不误报失败，结算后按实际结果更新', async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { call, status, requests } = await fixture(t, async n => {
    if (n === 1) { entered.resolve(); await release.promise; }
    return n === 2 ? 0 : 1;
  });
  const { revision, scopeKey } = await status();
  const failed = () => call('changeList', { revision, scopeKey, kind: 'failed' });
  const { plan } = await call('publishPlan');
  const { job } = await call('publishConfirm', { planId: plan.planId, confirmRoot: true });
  assert.equal(job.phase, 'running');
  await entered.promise;
  let pending;
  try { pending = await failed(); } finally { release.resolve(); }
  await until(status, s => s.job?.phase === 'partial');
  assert.equal(pending.total, 0);
  assert.equal(pending.counts.failed, 0);
  const settled = await failed();
  assert.equal(settled.counts.synced, 1);
  assert.equal(settled.total, 1);
  assert.equal(settled.items[0].uncertainResult, true);
  assert.equal(settled.items[0].canSync, false);
  assert.equal(requests(), 2);
});

test('首次上传期间新增的接口只进入日常变更', async (t) => {
  const api = await fixture(t, async (n) => {
    if (n === 1) await appendFile(join(api.cwd, 'api/config/route.php'), "\nRoute::get('/extra', [AssetController::class, 'index']);\n");
    return 1;
  });
  const { plan } = await api.call('publishPlan');
  assert.ok((await api.call('publishConfirm', { planId: plan.planId, confirmRoot: true })).ok);
  const result = await until(api.status, (s) => s.job?.phase === 'completed' && s.counts?.added === 1);
  assert.equal(result.counts.synced, 3);
  assert.equal(result.counts.unpublished, 1);
  assert.equal(result.counts.pending, 2);
  assert.equal((await api.call('publishPlan')).code, 'REMOTE_PRESERVE_FAILED');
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
    return 1;
  });
  const { plan } = await call('publishPlan');
  const { job } = await call('publishConfirm', { planId: plan.planId, confirmRoot: true });
  await entered.promise;
  try {
    const paused = await call('pauseWatch', { revision: (await status()).revision });
    assert.equal(paused.phase, 'paused');
    assert.equal(paused.job.jobId, job.jobId);
  } finally { release.resolve(); }
  const result = await until(status, (s) => s.job?.phase === 'completed');
  assert.equal(result.phase, 'paused');
  assert.equal(result.job.succeeded, 3);
  assert.equal(requests(), 3);
});

async function publishInitial(call, status) {
  const { plan } = await call('publishPlan');
  assert.equal(plan.total, 3);
  assert.deepEqual(plan.counts, (await status()).counts);
  assert.ok((await call('publishConfirm', { planId: plan.planId, confirmRoot: true })).ok);
  await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 3);
}

test('工作台只发布勾选项，未选变化不影响确认，已选变化、重复提交和旧绑定均拒绝', async (t) => {
  const { call, status, cwd, requests } = await fixture(t, () => 1);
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
  const blocked = await prepare();
  assert.deepEqual(blocked.plan.rootIds, ['GET /first']);
  assert.equal((await request('changeCommit', { planId: blocked.plan.planId })).code, 'ROOT_CONFIRM_REQUIRED');
  assert.equal(requests(), 3);
  const stale = await prepare();
  assert.equal(stale.plan.total, 1);
  await add('second');
  const confirm = (planId) => request('changeCommit', { planId, confirmRoot: true });
  const result = await confirm(stale.plan.planId);
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal((await confirm(stale.plan.planId)).code, 'PLAN_CHANGED');
  const done = await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 4);
  const sync = await detail(call, done);
  assert.equal(sync.kind, 'sync');
  assert.deepEqual(sync.items.map((item) => item.endpointId), ['GET /first']);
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
  const { call, cwd, status, requests } = await fixture(t, () => 1);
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
  const { call, cwd, status } = await fixture(t, () => 1, remote);
  const { revision, scopeKey } = await status();
  const route = join(cwd, 'api/config/route.php');
  const source = (await readFile(route, 'utf8')).split('Route::get(getenv')[0];
  await writeFile(route, source + ["Route::get('/first', [AssetController::class, 'index']);",
    "Route::get('/second', [AssetController::class, 'index']);"].join('\n'));
  const initial = await call('publishPlan');
  assert.equal(initial.plan.total, 5);
  assert.ok((await call('publishConfirm', { planId: initial.plan.planId, confirmRoot: true })).ok);
  await until(status, (s) => s.job?.phase === 'completed' && s.counts?.synced === 5);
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
  assert.equal(remaining.counts.unpublished, 1);
  assert.equal(remaining.counts.pending, 2);
  assert.equal(remaining.items[0].underlyingKind, 'removed');
  assert.equal((await call('publishPlan', { retry: true })).code, 'NO_ENDPOINTS');
  assert.deepEqual(remaining.items.map((item) => item.id), outcome.remaining);
});

test('取消不再发送后续批次', { timeout: 10000 }, async (t) => {
  const first = Promise.withResolvers();
  const { call, status, requests } = await fixture(t, (_, { signal }) => {
    first.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }, undefined, null, true);
  const { plan } = await call('publishPlan');
  const { job } = await call('publishConfirm', { planId: plan.planId, confirmRoot: true });
  await first.promise;
  assert.ok((await call('publishCancel', { jobId: job.jobId })).ok);
  const record = await detail(call, await until(status, (s) => s.job?.phase === 'cancelled'));
  assert.equal(record.error.code, 'CANCELLED');
  assert.equal(record.summary.skipped, 4);
  assert.equal(record.summary.uncertain, 2);
  assert.equal(requests(), 1);
});

test('历史存储不可用时继续结算，恢复后补录原任务且不重复发送', async (t) => {
  const { call, status, home, requests } = await fixture(t, () => 1);
  const exec = sql => {
    const db = new DatabaseSync(databasePath(home));
    try { db.exec(sql); } finally { db.close(); }
  };
  exec("CREATE TRIGGER block_history BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT, 'blocked'); END");
  await publishInitial(call, status);
  const state = await status();
  assert.equal(state.job.historyWarning, true);
  const journal = createJournal({ storageHome: home });
  assert.deepEqual(await journal.pendingIds(state.scopeKey), [state.job.jobId]);
  const record = await journal.readPending(state.scopeKey, state.job.jobId);
  assert.doesNotMatch(JSON.stringify(record), /fixture-only|sessionId"|requestBody|contract/);
  exec('DROP TRIGGER block_history');
  const history = createHistory({ storageHome: home });
  const publisher = createPublisher({ history, storageHome: home });
  assert.equal(await publisher.recover(state.scopeKey), true);
  assert.deepEqual(await journal.pendingIds(state.scopeKey), []);
  const first = await detail(call, state);
  assert.equal(first.status, 'success');
  assert.equal(first.finishedAt, record.finishedAt);
  assert.equal(first.operationId, record.operationId);
  assert.deepEqual(first.items.map(item => item.destination), record.items.map(item => item.destination));
  assert.equal(first.folderCheck.pending, 3);
  assert.deepEqual(first.folderCheck, record.folderCheck);
  assert.equal(requests(), 3);
});

test('另一宿主读取发送中的任务不会抢占、补录、清空或冻结真实回执', { timeout: 15000 }, async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { call, status, home, requests } = await fixture(t, async n => {
    if (n === 2) { entered.resolve(); await release.promise; }
    return 2;
  }, undefined, null, true);
  const { scopeKey: key } = await status();
  const { plan } = await call('publishPlan');
  const { job } = await call('publishConfirm', { planId: plan.planId, confirmRoot: true });
  const history = createHistory({ storageHome: home });
  const scope = { key, projectId: 7, signal: new AbortController().signal };
  const publisher = createPublisher({ history, storageHome: home, scopeFor: () => scope });
  const journal = createJournal({ storageHome: home });
  const query = method => history.query(method, { sessionId: 'one', operationId: job.jobId, confirm: true }, scope);
  try {
    await entered.promise;
    const remote = await publisher.status('two', {});
    assert.equal(remote.job.jobId, job.jobId);
    assert.equal(remote.job.phase, 'running');
    assert.equal(remote.job.succeeded, 2);
    assert.equal(remote.job.canCancel, false);
    assert.equal(publisher.cancel('one', 7, job.jobId).code, 'PLAN_CHANGED');
    assert.equal((await query('historyDetail')).operation.status, 'running');
    assert.equal((await query('historyClear')).code, 'SYNC_BUSY');
    assert.deepEqual(await journal.pendingIds(key), [job.jobId]);
  } finally { release.resolve(); }
  const done = await until(status, s => s.job?.phase === 'completed');
  assert.equal((await detail(call, done)).status, 'success');
  assert.equal((await query('historyDetail')).operation.summary.succeeded, 6);
  assert.equal((await publisher.status('two', {})).job.phase, 'completed');
  assert.deepEqual(await journal.pendingIds(key), []);
  assert.equal(requests(), 3);
});

test('从发送中断的操作日志恢复时，只将已发未结算批次列为待核实', async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { call, status, home } = await fixture(t, async (n) => {
    if (n === 2) { entered.resolve(); await release.promise; }
    return 2;
  }, undefined, null, true);
  const { scopeKey } = await status();
  const { plan } = await call('publishPlan');
  const { job } = await call('publishConfirm', { planId: plan.planId, confirmRoot: true });
  const journal = createJournal({ storageHome: home });
  const storageHome = await mkdtemp(join(tmpdir(), 'recovered-publish-'));
  t.after(() => rm(storageHome, { recursive: true, force: true, maxRetries: 3 }));
  const restored = createJournal({ storageHome });
  try {
    await entered.promise;
    await restored.writePending(await journal.readPending(scopeKey, job.jobId));
  } finally { release.resolve(); }
  await until(status, (s) => s.job?.phase === 'completed');
  assert.deepEqual(await journal.pendingIds(scopeKey), []);
  const history = createHistory({ storageHome });
  const publisher = createPublisher({ storageHome, history });
  assert.deepEqual(await Promise.all([publisher.recover(scopeKey), publisher.recover(scopeKey)]), [true, true]);
  assert.deepEqual(await restored.pendingIds(scopeKey), []);
  const { operation } = await history.query('historyDetail', { sessionId: 'one', operationId: job.jobId }, { key: scopeKey, projectId: 7 });
  assert.equal(operation.status, 'uncertain');
  assert.equal(operation.finishedAt, undefined);
  assert.equal(operation.error.code, 'INTERRUPTED');
  assert.deepEqual(operation.summary, { selected: 6, succeeded: 2, failed: 0, uncertain: 2, skipped: 2 });
});

test('本次记录快捷入口限发起会话且在清除后消失', async (t) => {
  const { call, status } = await fixture(t, () => 1);
  await publishInitial(call, status);
  const { job, scopeKey, revision } = await status();
  assert.equal(job.historyAvailable, true);
  const other = await until(() => call('autoStatus', { sessionId: 'two' }), (s) => s.phase === 'ready');
  assert.equal(other.job.jobId, job.jobId);
  assert.ok(!other.job.historyAvailable);
  assert.equal((await call('historyClear', { scopeKey, revision, confirm: true })).ok, true);
  assert.ok(!(await status()).job.historyAvailable);
});

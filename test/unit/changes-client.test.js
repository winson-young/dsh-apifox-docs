import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { listView, selectSafe, filterOptions as options } from '../../lib/changes/catalog.js';

let entry;
runInNewContext(readFileSync(new URL('../../lib/client.changes.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load: (value) => { entry = value; } } },
});
assert.equal(entry.chunk, 'client.changes.js');
const { controller, pageItems, openSource, syncPreview } = entry.factory();
const target = { sessionId: 's', projectId: 2, revision: 'binding', scopeKey: 'scope' };
const row = (id, kind = 'modified') => ({ id, version: id, kind, reasons: [], summary: id,
  underlyingKind: kind === 'uncertain' ? 'none' : kind === 'ignored' ? 'modified' : kind,
  canSync: ['modified', 'added'].includes(kind), canIgnore: kind !== 'ignored' && kind !== 'uncertain',
  canUnignore: kind === 'ignored', canDelete: kind === 'removed' });

function setup(items, methods = {}, workspaceState, fromLocal) {
  const data = { scopeKey: 'scope', version: 'v1', items,
    get byId() { return new Map(this.items.map((item) => [item.id, item])); },
    get safeSelection() { return selectSafe(this.items); },
    get filterOptions() { return options(this.items); },
  };
  const calls = [];
  const api = { changeList: (args) => listView(data, args), ...methods };
  let view;
  const model = controller(Object.fromEntries(Object.entries(api).map(([name, fn]) => [name, (args) => {
    calls.push([name, args]);
    for (const [key, value] of Object.entries(target)) assert.equal(args[key], value);
    const result = fn(args, data);
    if (name === 'changePrepare' && result.ok) Object.assign(result.plan, { scopeKey: data.scopeKey, version: data.version,
      expiresAt: Date.now() + 60000, items: result.plan.ids.map((id) => data.byId.get(id)) });
    return result;
  }])), target, (next) => { view = next; }, () => {}, new Map([['PLAN_CHANGED', 'planChanged']]), workspaceState, fromLocal);
  return { model, calls, data, get view() { return view; } };
}

test('核对请求不会因状态推送丢失结果，完成后结束动画并保留最新原因', async () => {
  const remote = Promise.withResolvers();
  const app = setup([row('GET /check')], { changeList: async (args, data) => {
    if (args.refresh) await remote.promise;
    return { ...listView(data, args), ...(args.refresh && { checkReport: { pending: 1, reasons: { checkFields: 1 } } }) };
  } });
  await app.model.list();
  const pending = app.model.list({ refresh: true });
  assert.equal(app.view.verifying, true);
  await app.model.list({}, true);
  remote.resolve();
  await pending;
  assert.equal(app.view.verifying, false);
  assert.equal(app.view.checkReport.reasons.checkFields, 1);
});

test('本地列表校验分页版本，旧详情不能覆盖新选择，查看不写入', async () => {
  const a = row('GET /keys'), b = row('POST /keys');
  const wait = Promise.withResolvers();
  const requests = [];
  let view;
  const model = entry.factory().localController({
    localList(args) {
      requests.push({ ...args });
      return args.offset ? { ok: false, code: 'PLAN_CHANGED' } : { ok: true, items: [a, b], version: 'v1', operations: 21 };
    },
    localDetail: ({ id }) => id === a.id ? wait.promise : { ok: true, ...b },
    localDismiss: () => requests.push('dismiss'),
  }, target, (value) => { view = value; });
  await model.list();
  const pending = model.detail(a);
  await model.detail(b);
  wait.resolve({ ok: true, ...a });
  await pending;
  assert.equal(view.detail.id, b.id);
  await model.detail(null);
  assert.equal(view.detail, null);
  await model.list({ page: 2, expectedVersion: view.version });
  assert.equal(view.notice, 'pageReset');
  const first = { ...target, offset: 0, limit: 20 };
  assert.deepEqual(requests, [first, { ...first, offset: 20, expectedVersion: 'v1' }, first]);
});

test('本地路径切换请求方法时丢弃迟到详情，状态刷新保留方法，单项预览不夹带其他方法', async () => {
  const path = '/keys';
  const post = { id: 'POST /keys', path, method: 'POST', version: 'group', syncState: 'unpublished',
    variants: [{ method: 'GET', kind: 'localModified', syncState: 'unpublished' }] };
  const wait = Promise.withResolvers();
  const calls = [];
  let view;
  const local = entry.factory().localController({
    localList: () => ({ ok: true, version: 'page', items: [{ ...post }], total: 1, operations: 2 }),
    localDetail(args) {
      calls.push({ ...args });
      return args.id === post.id ? wait.promise : { ok: true, ...args, path, method: 'GET', syncState: 'unpublished' };
    },
  }, target, next => { view = next; });
  await local.list();
  const pending = local.detail(view.items[0]);
  await local.detail(view.row, 'GET');
  await local.detail(view.row, 'PATCH');
  wait.resolve({ ok: true, ...post });
  await pending;
  assert.equal(view.detail.id, 'GET /keys');
  await local.onStatus({ version: 'page', syncVersion: 'status' });
  assert.equal(view.activeMethod, 'GET');
  assert.equal(view.detail.id, 'GET /keys');
  assert.deepEqual(calls, [post.id, 'GET /keys', 'GET /keys'].map(id => ({ ...target, id, version: 'group' })));
  const rows = ['GET', 'POST'].map(method => ({ ...row(`${method} ${path}`, 'unpublished'), path, method, canSync: true }));
  const app = setup(rows, { changeDetail: () => ({ ok: true, ...rows[0] }),
    changePrepare: ({ selected }) => ({ ok: true, plan: { planId: 'one', action: 'sync', projectId: 2,
      total: selected.length, ids: selected.map(({ id }) => id) } }) }, undefined, view.detail);
  await app.model.onStatus(view.detail.syncState);
  await app.model.detail(app.view.items[0]);
  assert.equal(app.view.selection.size, 0);
  await app.model.submit('sync', undefined, { item: app.view.detail });
  assert.deepEqual(Array.from(app.view.plan.ids), ['GET /keys']);
  assert.deepEqual(app.calls.map(([name]) => name), ['changeList', 'changeDetail', 'changePrepare']);
});

test('忽略状态变化保留本地分页和筛选，刷新打开的详情但不推进处理', async () => {
  const calls = [];
  let view, syncState = 'modified';
  const item = () => ({ id: 'GET /keys', version: 'source', syncState });
  const summary = () => ({ version: 'same-epoch', syncVersion: syncState });
  const model = entry.factory().localController({
    localList(args) { calls.push(args); return { ok: true, ...summary(), items: [item()], operations: 22 }; },
    localDetail() { return { ok: true, ...item() }; },
  }, target, next => { view = next; });
  await model.filter({ query: 'keys' });
  await model.list({ page: 2, expectedVersion: view.version });
  await model.detail(view.items[0]);
  for (syncState of ['ignored', 'modified']) {
    const count = calls.length;
    await model.onStatus(summary());
    await model.onStatus(summary());
    assert.equal(calls.length, count + 1);
    assert.equal(calls.at(-1).offset, 20);
    assert.equal(calls.at(-1).query, 'keys');
    assert.equal(view.row, view.items[0]);
    assert.equal(view.row.syncState, syncState);
    assert.equal(view.detail.syncState, syncState);
    assert.equal(view.detail.version, 'source');
  }
});

test('快速忽略再恢复时，先发后到的旧列表不能覆盖最新状态', async () => {
  const wait = Promise.withResolvers();
  const data = syncVersion => ({ ok: true, version: 'same', syncVersion, items: [{ id: 'GET /keys', version: 'row', syncState: syncVersion }] });
  let view, calls = 0;
  const model = entry.factory().localController({
    localList: () => ++calls === 2 ? wait.promise : data('modified'),
  }, target, next => { view = next; });
  await model.list();
  const earlier = model.onStatus(data('ignored'));
  await model.onStatus(data('modified'));
  wait.resolve(data('ignored'));
  await earlier;
  assert.equal(view.items[0].syncState, 'modified');
  assert.equal(view.loading, false);
});

test('复扫只改变诊断字段时就地更新待核对详情，迟到的结果不重新打开详情', async () => {
  const item = row('POST /review', 'reviewRequired');
  const summary = { version: 'same' };
  const wait = Promise.withResolvers();
  let view, field = 'status';
  const model = entry.factory().localController({
    localList: () => ({ ok: true, ...summary, items: [item] }),
    localDetail: () => field ? { ok: true, ...item, diagnosticFields: { body_unknown: [field] } } : wait.promise,
  }, target, next => { view = next; });
  await model.list();
  await model.detail(item);
  field = 'reason';
  const refresh = model.onStatus(summary);
  assert.equal(view.detail.diagnosticFields.body_unknown[0], 'status');
  await refresh;
  assert.equal(view.detail.diagnosticFields.body_unknown[0], 'reason');
  field = null;
  const pending = model.onStatus(summary);
  await model.detail(null);
  wait.resolve({ ok: true, ...item });
  await pending;
  assert.equal(view.detail, null);
});

test('同步状态刷新期间返回列表，不取消列表读取或重新打开原详情', async () => {
  const wait = Promise.withResolvers();
  const row = { id: 'GET /keys', version: 'row', syncState: 'modified' };
  const data = { ok: true, version: 'same', syncVersion: 'first', items: [row] };
  let view, reads = 0;
  const model = entry.factory().localController({
    localList: () => reads ? wait.promise : data,
    localDetail: () => { reads++; return { ok: true, ...row }; },
  }, target, next => { view = next; });
  await model.list();
  await model.detail(row);
  const pending = model.onStatus({ version: 'same', syncVersion: 'second' });
  await model.detail(null);
  assert.equal(view.row, null);
  wait.resolve({ ...data, syncVersion: 'second', items: [{ ...row, syncState: 'ignored' }] });
  await pending;
  assert.equal(view.items[0].syncState, 'ignored');
  assert.equal(view.row, null);
  assert.equal(view.detail, null);
  assert.equal(reads, 1);
});

test('本地处理仅发送当前详情版本，阻止重复提交，冲突后刷新且不清除新版', async () => {
  let view, refreshed = 0;
  let item = row('GET /keys');
  const sent = [];
  const model = entry.factory().localController({
    localList: () => ({ ok: true, items: item ? [item] : [] }),
    localDetail: () => ({ ok: true, ...item }),
    localDismiss(args) {
      sent.push({ ...args });
      item = sent.length === 1 ? { ...item, version: 'v2' } : null;
      return item ? { ok: false, code: 'PLAN_CHANGED' } : { ok: true };
    },
  }, target, (value) => { view = value; }, () => refreshed++);
  await model.list();
  await model.detail(item);
  const stale = view.detail;
  await Promise.all([model.dismiss(stale), model.dismiss(stale)]);
  assert.equal(view.notice, 'localStale');
  assert.equal(view.items[0].version, 'v2');
  await model.detail(item);
  await model.dismiss(stale);
  assert.equal(sent.length, 1);
  await model.dismiss(view.detail);
  assert.deepEqual(sent, [stale.version, 'v2'].map(version => ({ ...target, id: stale.id, version })));
  assert.equal(view.items.length, 0);
  assert.equal(view.notice, 'localHandled');
  assert.equal(refreshed, 2);
});

test('从本地详情进入工作台只定位当前方法、状态和路径，不勾选任何项', async () => {
  for (const kind of ['unpublished', 'modified', 'uncertain', 'removed']) {
    const item = { ...row('GET /keys', kind), method: 'GET', path: '/keys' };
    const app = setup([item, { ...row('POST /keys'), method: 'POST', path: '/keys' }], {}, undefined, item);
    await app.model.onStatus(kind);
    assert.deepEqual(Array.from(app.view.items, r => r.id), [item.id]);
    assert.equal(app.view.selection.size, 0);
    assert.deepEqual(app.calls.map(([name]) => name), ['changeList']);
  }
});

test('本地详情定位完整操作 ID，不会漏掉同前缀第二页或打开相似项', async () => {
  for (const path of ['/keys', '/' + '长'.repeat(210) + '/keys']) {
    const item = { ...row(`GET ${path}`), method: 'GET', path, updatedAt: '2025' };
    const siblings = Array.from({ length: 45 }, (_, i) => ({ ...row(`${item.id}/${i}`), method: 'GET',
      path: `${path}/${i}`, updatedAt: '2026' }));
    const app = setup([...siblings, item], { changeDetail: () => ({ ok: true, ...item }) }, undefined, item);
    await app.model.onStatus(item.kind);
    assert.deepEqual(Array.from(app.view.items, row => row.id), [item.id]);
    assert.equal(app.calls.length, 1);
    assert.equal(app.view.selection.size, 0);
    await app.model.detail(app.view.items[0]);
    assert.equal(app.view.detail.id, item.id);
    app.data.items = siblings; app.data.version = 'v2';
    await app.model.onStatus(item.kind);
    assert.equal(app.view.total, 0);
    assert.equal(app.view.pinned, null);
    assert.equal(app.view.detail, null);
    await app.model.list({ query: 'GET /' });
    assert.equal(app.view.total, siblings.length);
    assert.equal(app.view.items.length, 20);
  }
});

test('待同步和兼容入口默认全不选，轮询、筛选和重新核对都不自动加入新变化', async () => {
  for (const kind of ['sync', 'pending', 'all']) {
    const manual = row('GET /orders'), other = row('POST /cart', 'added');
    const app = setup([manual, other]);
    await app.model.onStatus(kind);
    assert.equal(app.view.kind, kind);
    assert.equal(app.data.safeSelection.length, 2);
    assert.equal(app.view.selection.size, 0);
    await app.model.submit('sync');
    assert.equal(app.calls.length, 1);
    app.model.choose([manual], true);
    app.data.items.push(row('GET /new', 'added'));
    app.data.version = 'v2';
    await app.model.onStatus(kind);
    assert.equal(app.calls.at(-1)[1].knownVersion, 'v1');
    assert.equal(app.view.items.length, 3);
    assert.deepEqual([...app.view.selection.keys()], [manual.id]);
    await app.model.list({ query: '/new' });
    assert.deepEqual([...app.view.selection.keys()], [manual.id]);
    app.model.choose([manual], false);
    app.data.items.push(row('GET /another'));
    app.data.version = 'v3';
    await app.model.list({ query: '', refresh: true });
    assert.equal(app.view.items.length, 4);
    assert.equal(app.view.selection.size, 0);
  }
});

test('待确认页手动勾选可同步项，刷新保留勾选，取消后不再提交', async () => {
  const manual = { ...row('POST /image', 'uncertain'), canSync: true };
  const blocked = row('GET /conflict', 'uncertain');
  const app = setup([manual, blocked], { changePrepare: () => ({ ok: false, code: 'PLAN_CHANGED' }) });
  await app.model.list({ kind: 'uncertain' });
  assert.equal(app.view.selection.size, 0);
  assert.deepEqual(pageItems(app.view), [manual]);
  app.model.choose(app.view.items, true);
  await app.model.list({}, true);
  assert.deepEqual([...app.view.selection.keys()], [manual.id]);
  await app.model.submit('sync');
  const requests = app.calls.filter(([name]) => name === 'changePrepare');
  assert.equal(requests.length, 1);
  assert.deepEqual([...requests[0][1].selected].map((item) => item.id), [manual.id]);
  app.model.choose([manual], false);
  const count = app.calls.length;
  await app.model.submit('sync');
  assert.equal(app.calls.length, count);
});

const operation = (method, path = '/orders', kind) => ({ ...row(`${method} ${path}`, kind), path, method });
test('安全项优先完整的 GET，但不替换手选的部分解析 POST', () => {
  const get = operation('GET');
  const post = { ...operation('POST'), partialSections: ['responses'] };
  const view = { kind: 'sync', items: [post, get] };
  assert.deepEqual(pageItems(view), [get]);
  assert.deepEqual(pageItems({ ...view, selection: new Map([[post.id, post]]) }), [post]);
});

test('同路径手动全选优先 POST，跨筛选替换方法后全选、预览与取消都使用准确的操作 ID', async () => {
  const rows = ['GET', 'POST', 'PATCH'].map((method) => operation(method));
  const app = setup(rows, { changePrepare: ({ selected }) => ({ ok: true, plan: { planId: 'only', action: 'sync',
    projectId: 2, total: selected.length, ids: selected.map(({ id }) => id) } }) });
  await app.model.list();
  assert.equal(app.view.total, 1);
  assert.equal(app.view.items.length, 3);
  assert.equal(app.view.selection.size, 0);
  assert.deepEqual(pageItems(app.view).map(({ id }) => id), ['POST /orders']);
  app.model.choose(pageItems(app.view), true);
  assert.deepEqual([...app.view.selection.keys()], ['POST /orders']);
  await app.model.list({ methods: ['GET'] });
  app.model.choose(app.view.items, true);
  await app.model.list({ methods: [] });
  assert.deepEqual([...app.view.selection.keys()], ['GET /orders']);
  app.model.choose([app.view.items.find((item) => item.method === 'PATCH')], true);
  app.model.choose(pageItems(app.view), true);
  await app.model.list({}, true);
  assert.deepEqual([...app.view.selection.keys()], ['PATCH /orders']);
  await app.model.submit('sync');
  assert.deepEqual(Array.from(app.calls.at(-1)[1].selected, ({ id }) => id), ['PATCH /orders']);
  const preview = syncPreview(app.view.plan, (key) => key);
  assert.equal(preview.length, 1);
  assert.equal(preview[0].id, 'PATCH /orders');
  assert.equal(preview[0].label, 'modified · keepFolder');
  app.model.dismiss();
  app.model.choose(pageItems(app.view), false);
  await app.model.list({}, true);
  assert.equal(app.view.selection.size, 0);
});

test('筛选隐藏其他已选方法时，列表与单项详情提示将替换的方法，清空后提示消失', async () => {
  const { hiddenMethod, selectionSummary } = entry.factory();
  const app = setup([operation('GET'), operation('POST'), operation('GET', '/cart')]);
  await app.model.list();
  app.model.choose(pageItems(app.view), true);
  await app.model.list({ methods: ['GET'] });
  const hidden = () => hiddenMethod(app.view.items.filter((item) => item.path === '/orders'),
    Map.groupBy(app.view.selection.values(), (item) => item.id.split(' ')[1]));
  assert.equal(hidden(), 'POST');
  assert.equal(selectionSummary(app.view).offPage, 1);
  app.model.choose([app.view.items.find((item) => item.path === '/orders')], true);
  assert.equal(hidden(), null);
  assert.equal(selectionSummary(app.view).offPage, 0);
  await app.model.list({ methods: ['POST'] });
  assert.equal(hidden(), 'GET');
  app.model.choose([...app.view.selection.values()], false);
  assert.equal(hidden(), null);
});

test('全选按路径优先 GET，再按字母，跳过不可选方法、待确认和远端缺失项', async () => {
  const rows = [operation('PUT'), operation('DELETE'), operation('GET', '/cart'), operation('DELETE', '/cart'),
    { ...operation('POST', '/cart'), remoteMissing: true }, operation('POST', '/orders', 'uncertain')];
  const app = setup(rows);
  await app.model.list({ kind: 'all' });
  const expected = ['DELETE /orders', 'GET /cart'];
  assert.equal(app.view.selection.size, 0);
  assert.deepEqual(pageItems(app.view).map(({ id }) => id).sort(), expected);
  app.model.choose(pageItems(app.view), true);
  assert.deepEqual([...app.view.selection.keys()].sort(), expected);
  app.model.choose(app.view.items.filter((row) => row.kind === 'uncertain'), true);
  assert.deepEqual([...app.view.selection.keys()].sort(), expected);
  app.model.choose(app.view.items.filter((row) => row.remoteMissing), true);
  await app.model.list({}, true);
  app.model.choose(pageItems(app.view), true);
  await app.model.list({ methods: ['GET'] });
  assert.equal(pageItems(app.view).length, 0);
  assert.deepEqual([...app.view.selection.keys()].sort(), ['DELETE /orders', 'POST /cart']);
});

test('后台请求发出后切换方法，过时的响应不能恢复旧选择或代选其他方法', async () => {
  const rows = [operation('GET'), operation('POST')];
  const pending = Promise.withResolvers();
  const app = setup(rows, { changeList: (args, data) => args.knownVersion ? pending.promise : listView(data, args) });
  await app.model.list();
  app.model.choose(pageItems(app.view), true);
  assert.deepEqual([...app.view.selection.keys()], ['POST /orders']);
  const polling = app.model.list({}, true);
  app.model.choose(app.view.items.filter(({ method }) => method === 'GET'), true);
  pending.resolve(listView(app.data, app.calls.at(-1)[1]));
  await polling;
  assert.deepEqual([...app.view.selection.keys()], ['GET /orders']);
});

test('手动勾选的方法失效时须重新确认，不自动改选同路径其他方法', async () => {
  const rows = [operation('GET'), operation('POST')];
  const app = setup(rows);
  await app.model.list();
  app.model.choose(pageItems(app.view), true);
  assert.deepEqual([...app.view.selection.keys()], ['POST /orders']);
  rows.pop();
  app.data.version = 'v2';
  await app.model.list({}, true);
  assert.deepEqual([...app.view.dropped], ['POST /orders']);
  await app.model.list({}, true);
  assert.equal(app.view.selection.size, 0);
  app.model.choose(pageItems(app.view), true);
  assert.deepEqual([...app.view.selection.keys()], ['GET /orders']);
});

test('恢复时校验已有方法，过期或取消后即使有新建议方法也不重选', async () => {
  const memory = {};
  const rows = [operation('GET'), operation('PUT'), operation('GET', '/cancel')];
  const first = setup(rows, {}, memory);
  await first.model.onStatus();
  first.model.choose(pageItems(first.view), true);
  assert.deepEqual([...first.view.selection.keys()].sort(), ['GET /cancel', 'GET /orders']);
  first.model.choose(first.view.items.filter((row) => row.path === '/cancel'), false);
  first.model.choose(first.view.items.filter((row) => row.method === 'PUT'), true);
  first.model.dispose();
  rows.push(operation('POST'), operation('POST', '/cancel'));
  const second = setup(rows, {}, memory);
  await second.model.onStatus();
  assert.deepEqual([...second.view.selection.keys()], ['PUT /orders']);
  rows[1] = { ...rows[1], version: 'changed' };
  second.data.version = 'v2';
  await second.model.list({ methods: ['POST'] });
  assert.deepEqual([...second.view.dropped], ['PUT /orders']);
  await second.model.list({ methods: [] });
  assert.equal(second.view.selection.size, 0);
});

test('工作台恢复后，全部接口详情加入其他方法会替换已勾选方法', async () => {
  const rows = [operation('GET'), operation('POST')];
  const memory = {};
  const first = setup(rows, {}, memory);
  await first.model.onStatus();
  first.model.choose(pageItems(first.view), true);
  first.model.dispose();
  const app = setup(rows, { changeDetail: ({ id }, data) => ({ ok: true, ...data.byId.get(id) }) }, memory);
  await app.model.onStatus('catalog');
  assert.deepEqual(Array.from(app.calls[0][1].selected, ({ id }) => id), ['POST /orders']);
  await app.model.detail(app.view.items.find((row) => row.method === 'GET'));
  await app.model.include(app.view.detail);
  assert.deepEqual([...app.view.selection.keys()], ['GET /orders']);
});

test('远端缺失需手动勾选，远端核对恢复后即使列表未变化也更新状态', async () => {
  const item = { ...row('GET /orders', 'added'), remoteMissing: true, folder: { path: '订单', source: 'previous' } };
  let remoteCheck = 'unavailable';
  const app = setup([item], {
    changeList: (args, data) => ({ ...listView(data, args), remoteCheck, safeSelection: [item] }),
    changeDetail: () => ({ ok: true, id: item.id, version: item.version }),
  });
  await app.model.list();
  assert.equal(app.view.remoteCheck, 'unavailable');
  assert.equal(app.view.selection.size, 0);
  assert.equal(pageItems(app.view).length, 0);
  await app.model.detail(item);
  assert.deepEqual(app.view.detail.folder, item.folder);
  app.model.choose([item], true);
  remoteCheck = 'checked';
  await app.model.list({}, true);
  assert.equal(app.view.remoteCheck, 'checked');
  assert.equal(app.view.selection.get(item.id), item);
});

test('不恢复旧快照中的手选或自动勾选项', async () => {
  const manual = row('GET /orders'), auto = row('GET /cart', 'added');
  const memory = { snapshot: { ...target, selected: [manual, auto], automatic: [auto.id] } };
  const app = setup([manual, auto], {}, memory);
  await app.model.onStatus('sync');
  assert.deepEqual(Array.from(app.calls[0][1].selected, ({ id }) => id), []);
  assert.deepEqual([...app.view.selection.keys()], []);
  app.data.items[1] = { ...auto, remoteMissing: true };
  app.data.version = 'v2';
  await app.model.list({ query: 'other' });
  assert.equal(app.view.items.length, 0);
  assert.deepEqual([...app.view.selection.keys()], []);
});

test('同步预览区分方法目录依据、保留原目录和未匹配项，配置的目录优先', () => {
  const op = (method, source, path) => ({ id: `${method} /orders/${method}`, kind: 'added', folder: path && { path, source } });
  const items = [op('GET', 'existing', '订单'), op('POST', 'sibling', '订单'), op('PUT', 'prefix', '商店'),
    op('PATCH', 'controller', '更新'), op('OPTIONS', 'previous', '历史'),
    op('HEAD', 'hierarchy', '订单/列表'), op('TRACE', 'mapping', '已存'), op('DELETE')];
  const label = (key) => key;
  const rows = syncPreview({ items }, label);
  assert.deepEqual(rows.map(({ id }) => id), items.map(({ id }) => id));
  assert.deepEqual(rows.map(({ label }) => label), ['added · originalFolder · 订单',
    'added · suggestedFolder · 订单 · samePath', 'added · suggestedFolder · 商店 · sharedPrefix',
    'added · suggestedFolder · 更新 · sameController', 'added · suggestedFolder · 历史 · previousFolder',
    'added · suggestedFolder · 订单/列表 · folderHierarchy', 'added · suggestedFolder · 已存 · folderMapping',
    'added · keepFolder']);
  assert.equal(syncPreview({ items, rootIds: ['DELETE /orders/DELETE'] }, label).at(-1).label, 'added · unmatchedFolders');
  const rootIds = ['DELETE /orders/DELETE'];
  assert.equal(syncPreview({ items, rootIds, conflictIds: rootIds }, label).at(-1).label, 'added · folderConflict');
  assert.equal(syncPreview({ items: [op('GET', 'manual', '手选')] }, label)[0].label, 'added · folderManual · 手选');
  const forced = syncPreview({ items, targetEndpointFolderId: 21 }, label);
  assert.ok(forced.every(({ label }) => label === 'added'));
});

test('ordinary select-page includes safe additions and edits only', async () => {
  const rows = [row('a'), row('b', 'removed'), row('c', 'added'), row('d', 'uncertain'), { ...row('e'), kind: 'failed' }];
  const app = setup(rows);
  await app.model.list();
  assert.equal(app.view.selection.size, 0);
  assert.deepEqual(pageItems(app.view), [rows[0], rows[2]]);
  app.model.choose(pageItems(app.view), true);
  assert.deepEqual([...app.view.selection.keys()], ['a', 'c']);
  app.model.choose(rows, true);
  assert.equal(app.view.selection.size, 4);
  await app.model.submit('delete');
  await app.model.submit('sync');
  assert.equal(app.calls.length, 1);
  await app.model.list({ kind: 'removed' });
  assert.deepEqual(pageItems(app.view), [rows[1]]);
});

test('只读列表不能改动勾选或提交，回到日常清单保留仍有效的选择', async () => {
  const app = setup([row('a'), row('b', 'added')]);
  await app.model.onStatus('pending');
  app.model.choose(pageItems(app.view), true);
  app.model.choose([app.view.items[1]], false);
  await app.model.onStatus('catalog');
  assert.equal(app.view.kind, 'catalog');
  app.model.choose(app.view.items, false);
  await app.model.submit('sync');
  assert.ok(app.calls.every(([method]) => method === 'changeList'));
  await app.model.onStatus('pending');
  assert.deepEqual([...app.view.selection.keys()], ['a']);
});

test('pending entry keeps explicit selections across filters, status updates and new navigation', async () => {
  const rows = [row('a'), row('b', 'removed'), row('c', 'added'), row('d', 'uncertain'), { ...row('e'), kind: 'failed' }];
  const app = setup(rows);
  await app.model.onStatus();
  assert.equal(app.view.kind, 'pending');
  await app.model.onStatus('all');
  assert.equal(app.view.total, 5);
  await app.model.onStatus('pending');
  assert.equal(app.calls.at(-1)[1].kind, 'pending');
  assert.equal(app.calls.at(-1)[1].knownVersion, undefined);
  assert.equal(app.view.total, 4);
  assert.deepEqual(pageItems(app.view), [rows[0], rows[2]]);
  app.model.choose(pageItems(app.view), true);
  app.model.choose(pageItems(app.view), false);
  app.model.choose([rows[1]], true);
  await app.model.list({ kind: 'uncertain', query: 'd' });
  await app.model.onStatus('pending');
  assert.equal(app.view.kind, 'uncertain');
  assert.equal(app.view.query, 'd');
  assert.deepEqual(app.view.items, [rows[3]]);
  await app.model.onStatus('catalog');
  await app.model.onStatus('pending');
  assert.equal(app.view.kind, 'pending');
  assert.equal(app.view.query, '');
  assert.deepEqual([...app.view.selection.keys()], ['b']);
});

test('按任务筛选：需处理按具体原因查询，已忽略仍能从全部接口找回', async () => {
  const rows = [row('a'), row('b', 'ignored'), { ...row('c', 'uncertain'), issue: 'responseUnknown' },
    { ...row('d', 'failed'), issue: 'uploadUnknown' }];
  const app = setup(rows);
  await app.model.onStatus('issues');
  assert.equal(app.view.total, 2);
  assert.equal(app.view.selection.size, 0);
  const counts = { responseUnknown: 1, uploadUnknown: 1 };
  assert.deepEqual(app.view.options.issueCounts, counts);
  await app.model.list({ issue: 'responseUnknown' });
  assert.deepEqual(app.view.options.issueCounts, counts);
  assert.deepEqual(app.view.items, [rows[2]]);
  await app.model.onStatus('catalog');
  assert.equal(app.view.issue, '');
  assert.equal(app.view.options.issueCounts, undefined);
  await app.model.list({ states: ['ignored'] });
  assert.equal(app.view.items[0].id, 'b');
  await app.model.onStatus('sync');
  assert.deepEqual(app.view.items, [rows[0]]);
});

test('本地列表按路径直达任意页，切换条数和筛选回首页，清空时保留条数', async () => {
  const calls = [];
  let view;
  const model = entry.factory().localController({ localList(args) {
    calls.push({ ...args });
    return { ok: true, items: [row('GET /keys')], version: 'v', total: 110, operations: 120 };
  } }, target, (state) => { view = state; });
  const filters = { query: 'keys', method: 'GET', kind: 'reviewRequired', issue: 'paramsUnknown' };
  await model.filter(filters);
  await model.list({ page: 6, expectedVersion: view.version });
  assert.equal(view.page, 6);
  await model.list({ page: 6, size: 50, expectedVersion: view.version });
  assert.equal(view.page, 1);
  await model.list({ page: 3, expectedVersion: view.version });
  await model.filter({ method: 'POST' });
  assert.equal(view.page, 1);
  await model.filter();
  assert.deepEqual(calls, [{ ...target, ...filters, offset: 0, limit: 20 },
    { ...target, ...filters, offset: 100, limit: 20, expectedVersion: 'v' },
    { ...target, ...filters, offset: 0, limit: 50, expectedVersion: 'v' },
    { ...target, ...filters, offset: 100, limit: 50, expectedVersion: 'v' },
    { ...target, ...filters, method: 'POST', offset: 0, limit: 50 }, { ...target, offset: 0, limit: 50 }]);
});

test('本地列表末页处理最后一条路径后按当前条数退一页，不沿用处理前版本', async () => {
  let view;
  const calls = [];
  const item = row('GET /last');
  const model = entry.factory().localController({
    localList(args) {
      calls.push({ ...args });
      return { ok: true, items: [item], version: 'v' };
    },
    localDetail: () => ({ ok: true, ...item }),
    localDismiss: () => ({ ok: true }),
  }, target, (state) => { view = state; }, () => {});
  await model.list({ size: 10 });
  await model.list({ page: 8, expectedVersion: view.version });
  await model.detail(item);
  await model.dismiss(view.detail);
  assert.deepEqual(calls.at(-1), { ...target, offset: 60, limit: 10 });
  assert.equal(view.page, 7);
  assert.equal(view.notice, 'localHandled');
});

test('offline blocks network previews and commits but allows local ignore and restore', async () => {
  for (const [action, kind] of [['sync', 'added'], ['delete', 'removed'], ['ignore', 'modified'], ['unignore', 'ignored']]) {
    const item = row('a', kind);
    const network = action === 'sync' || action === 'delete';
    const app = setup([item], {
      changePrepare: () => ({ ok: true, plan: { action, planId: 'plan', projectId: 2, total: 1, ids: ['a'],
        remote: [{ id: 'a', remoteId: 1 }] } }),
      changeCommit: () => ({ ok: true }),
    });
    app.model.setOffline(true);
    await app.model.list({ kind });
    app.model.choose([item], true);
    await app.model.submit(action);
    if (network) {
      assert.equal(app.calls.length, 1);
      app.model.setOffline(false);
      await app.model.submit(action);
      app.model.setOffline(true);
    }
    assert.equal(app.view.plan.action, action);
    await app.model.submit(action, 'plan');
    assert.equal(app.calls.filter(([name]) => name === 'changeCommit').length, network ? 0 : 1);
    assert.equal(app.view.selection.size, 1);
  }
});

test('cross-page selection survives polling and failed uploads, expired versions drop across filters', async () => {
  const app = setup(Array.from({ length: 21 }, (_, i) => row(String(i).padStart(2, '0'))), {
    changeList: (args, data) => args.refresh ? { ok: true, scopeKey: 'other' } : listView(data, args),
  });
  await app.model.list();
  assert.equal(app.view.selection.size, 0);
  app.model.choose(pageItems(app.view), true);
  assert.equal(app.view.selection.size, 20);
  assert.equal(app.view.selection.has('20'), false);
  app.model.choose(pageItems(app.view), false);
  app.model.choose([app.view.items[0]], true);
  await app.model.list({ page: 2 });
  assert.deepEqual([...app.view.selection.keys()], ['00']);
  app.model.choose(app.view.items, true);
  await app.model.list({}, true);
  assert.equal(app.calls.at(-1)[1].knownVersion, 'v1');
  assert.equal(app.view.items[0].id, '20');
  assert.equal(app.view.selection.size, 2);
  app.data.items[0] = { ...row('00'), version: 'new' };
  app.data.items[20] = { ...row('20'), kind: 'failed' };
  app.data.version = 'v2';
  await app.model.list({ page: 1, kind: 'modified' });
  assert.equal(app.calls.at(-1)[1].knownVersion, undefined);
  assert.deepEqual([...app.view.dropped], ['00']);
  assert.equal(app.view.selection.get('20').kind, 'failed');
  assert.equal(app.view.selection.get('20').underlyingKind, 'modified');
  await app.model.list({ kind: 'failed' });
  assert.deepEqual(app.view.items, [app.data.items[20]]);
  await app.model.list({ refresh: true });
  assert.equal(app.view.failure, 'projectChanged');
  assert.equal(app.view.selection.size, 0);
});

test('a temporary rescan keeps the failed selection and discards the old plan', async () => {
  const item = row('a');
  let ready = true;
  const app = setup([item], {
    changeList: (args, data) => ready ? listView(data, args) : { ok: false, code: 'NOT_READY' },
    changePrepare: () => ({ ok: true, plan: { planId: 'p', projectId: 2, action: 'sync', total: 1, ids: ['a'] } }),
  });
  await app.model.list();
  app.model.choose([item], true);
  await app.model.submit('sync');
  assert.equal(app.view.plan.planId, 'p');
  ready = false;
  await app.model.list({}, true);
  assert.equal(app.view.plan, null);
  ready = true;
  app.data.items = [{ ...item, kind: 'failed' }];
  await app.model.list({}, true);
  assert.equal(app.view.selection.get('a').kind, 'failed');
  assert.equal(app.view.failure, null);
});

test('search and polling keep workspace counts separate from matching rows', async () => {
  const app = setup([row('a'), row('b', 'uncertain'), row('c', 'ignored'), { ...row('d'), kind: 'failed' }]);
  app.data.counts = { total: 6, unpublished: 2, synced: 0, modified: 1, added: 0, removed: 0, failed: 1, ignored: 1,
    uncertain: 1, pending: 4, changed: 2, actionable: 4, safe: 1 };
  Object.assign(app.data.counts, { sync: 1, issues: 2, catalog: 6 });
  await app.model.list({ query: 'd' });
  await app.model.list({}, true);
  assert.equal(app.view.total, 1);
  assert.equal(app.view.counts.issues, 2);
  assert.deepEqual(app.view.counts, app.data.counts);
  assert.equal(pageItems(app.view).length, 0);
});

test('failed deletions require explicit selection and cannot be retried as uploads', async () => {
  const item = { ...row('a', 'removed'), kind: 'failed', canSync: true };
  const app = setup([item], { changePrepare: ({ action }) => ({ ok: true, plan: { action, planId: 'del',
    projectId: 2, total: 1, ids: ['a'], remote: [{ id: 'a', remoteId: 42 }] } }) });
  await app.model.list();
  assert.equal(pageItems(app.view).length, 0);
  app.model.choose([item], true);
  await app.model.submit('sync');
  assert.equal(app.calls.length, 1);
  await app.model.submit('delete');
  assert.equal(app.view.plan.action, 'delete');
});

test('scan completions during an open list read trigger one catch-up with current filters', async () => {
  const wait = Promise.withResolvers();
  let count = 0;
  const app = setup([row('fresh')], { changeList: (args, data) => ++count === 1 ? wait.promise : listView(data, args) });
  const first = app.model.list({ query: 'fresh', kind: 'modified' });
  await app.model.list({}, true);
  await app.model.list({}, true);
  wait.resolve({ ok: false, code: 'NOT_READY' });
  await first;
  assert.equal(app.calls.length, 2);
  assert.equal(app.calls[1][1].query, 'fresh');
  assert.equal(app.calls[1][1].kind, 'modified');
  assert.equal(app.view.items[0].id, 'fresh');
});

test('latest query wins and disposed requests cannot replace the view', async () => {
  const first = Promise.withResolvers();
  const app = setup([row('new')], { changeList: (args, data) => args.query === 'old' ? first.promise : listView(data, args) });
  const stale = app.model.list({ query: 'old' });
  await app.model.list({ query: 'new' });
  first.resolve({ ok: false });
  await stale;
  assert.equal(app.view.items[0].id, 'new');
  app.model.dispose();
  await app.model.list();
  assert.equal(app.calls.length, 2);
});

test('sync, ignore and unignore only commit explicitly, once and against the same plan', async () => {
  for (const action of ['sync', 'ignore', 'unignore']) {
    const item = row('a', action === 'unignore' ? 'ignored' : 'added');
    const app = setup([item], {
      changePrepare: (args) => ({ ok: true, plan: { action: args.action, planId: 'plan', projectId: 2, total: 1, ids: ['a'] } }),
      changeCommit: () => ({ ok: false, code: 'PLAN_CHANGED' }),
    });
    await app.model.list({ kind: item.kind });
    app.model.choose([item], true);
    await app.model.submit(action);
    assert.equal(app.view.plan.action, action);
    assert.equal(JSON.stringify(app.calls[1][1].selected), JSON.stringify([{ id: 'a', version: 'a' }]));
    app.model.dismiss();
    await app.model.submit(action, 'plan');
    assert.equal(app.calls.length, 2);
    await app.model.submit(action);
    await Promise.all([app.model.submit(action, 'plan'), app.model.submit(action, 'plan')]);
    assert.equal(app.calls.filter(([method]) => method === 'changeCommit').length, 1);
    assert.equal(app.view.notice, 'planChanged');
    assert.equal(app.view.plan, null);
  }
});

test('delete requires a complete remote mapping and reports both sides of partial success', async () => {
  const remote = [{ id: 'a', remoteId: 1 }];
  const app = setup([row('a', 'removed'), row('b', 'removed')], {
    changePrepare: () => ({ ok: true, plan: { planId: 'p', projectId: 2, action: 'delete', total: 2, ids: ['a', 'b'], remote } }),
    changeCommit: (_, data) => {
      data.items.shift();
      return { ok: false, code: 'REMOTE_MISMATCH', deleted: ['a'], remaining: ['b'] };
    },
  });
  await app.model.list();
  app.model.choose(app.view.items, true);
  await app.model.submit('delete');
  assert.equal(app.view.plan, null);
  remote.push({ id: 'b', remoteId: 2 });
  await app.model.submit('delete');
  assert.equal(app.view.plan.remote.length, 2);
  await app.model.submit('delete', 'p');
  assert.equal(app.view.notice, 'deleteUnavailable');
  assert.deepEqual(app.view.deletion.deleted, ['a']);
  assert.deepEqual(app.view.deletion.remaining, ['b']);
  assert.deepEqual([...app.view.selection.keys()], ['b']);
});

test('host file address uses encoded workspace segments and line params', () => {
  const calls = [];
  const ctx = { get: (name) => name === 'sidebarRight' && { openResource: (...args) => calls.push(args) } };
  openSource(ctx, 'a/b', { file: '目录/Order #1.php', line: 42 });
  assert.equal(calls[0][0], 'dsh-resource://file/session/a%2Fb/%E7%9B%AE%E5%BD%95/Order%20%231.php');
  assert.equal(calls[0][1].params.line, 42);
  for (const file of ['/a.php', '../a.php', 'D:/a.php', 'folder/../a.php', 'a\\b.php']) {
    assert.throws(() => openSource(ctx, 's', { file }));
  }
  assert.equal(calls.length, 1);
});

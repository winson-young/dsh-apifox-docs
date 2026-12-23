import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { listView, selectSafe, filterOptions as options } from '../../lib/changes/catalog.js';
import { fieldChanges } from '../../lib/changes/details.js';

const source = readFileSync(new URL('../../lib/client.changes.js', import.meta.url), 'utf8');
function load(overrides = {}) {
  let module;
  runInNewContext(source, { window: { __ModuleLoader__: { load(entry) { module = entry.factory(); } } }, ...overrides });
  return module;
}
const { controller, validPlan, showValue, pageItems } = load();
let validEditor;
runInNewContext(readFileSync(new URL('../../lib/client.session-picker.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load: entry => { validEditor = entry.factory().validEditor; } } },
});
const target = { sessionId: 'session', projectId: 3, revision: 'binding', scopeKey: 'scope' };
const row = (id, kind = 'added') => ({ id, method: 'GET', path: `/${id}`, version: `v${id}`, kind, underlyingKind: kind,
  canSync: ['added', 'modified', 'unpublished', 'failed'].includes(kind), canIgnore: ['added', 'modified', 'removed'].includes(kind),
  canDelete: kind === 'removed', canUnignore: kind === 'ignored' });
function setup(rows, overrides = {}, workspaceState) {
  const data = { items: rows, scopeKey: target.scopeKey, version: 'first',
    get byId() { return new Map(this.items.map((item) => [item.id, item])); },
    get safeSelection() { return selectSafe(this.items); },
    get filterOptions() { return options(this.items); },
  };
  const calls = [];
  let state;
  const api = {
    changeList(args) {
      try { return listView(data, args); } catch ({ code }) { return { ok: false, code }; }
    },
    changeDetail: ({ id }) => ({ ok: true, ...data.items.find((item) => item.id === id) }),
    changePrepare: ({ selected, action, verifiedRemote }) => ({ ok: true, plan: { action, verifiedRemote, planId: 'plan',
      projectId: target.projectId, scopeKey: target.scopeKey, version: data.version, total: selected.length,
      ids: selected.map(({ id }) => id), items: selected.map(({ id }) => ({ id, kind: data.items.find((item) => id === item.id).kind })),
      expiresAt: Date.now() + 60000 } }),
    ...overrides,
  };
  const model = controller(Object.fromEntries(Object.entries(api).map(([method, fn]) => [method, (args) => {
    calls.push({ method, ...args }); return fn(args);
  }])), target, (view) => { state = view; }, () => {}, new Map([['PLAN_CHANGED', 'planChanged']]), workspaceState, undefined, false, validEditor);
  return { model, data, calls, get view() { return state; } };
}

test('954 条路径从首页直达第 40 页和末页，各只请求一次', async () => {
  const app = setup(Array.from({ length: 954 }, (_, i) => row(String(i).padStart(3, '0'))));
  await app.model.onStatus('catalog');
  await app.model.list({ page: 40 });
  assert.equal(app.view.items[0].id, '780');
  assert.equal(app.view.items.length, 20);
  await app.model.list({ page: 48 });
  assert.equal(app.view.items.length, 14);
  assert.equal(app.view.items.at(-1).id, '953');
  assert.deepEqual(app.calls.map(call => call.offset), [0, 780, 940]);
});

test('待同步默认不选，跨页手选后刷新只保留版本有效的选择，不追加新变化', async () => {
  const rows = Array.from({ length: 43 }, (_, i) => row(String(i).padStart(2, '0'), i % 2 ? 'added' : 'modified'));
  rows.push(...['unpublished', 'removed', 'failed', 'ignored', 'uncertain', 'synced'].map((kind) => row(kind, kind)));
  const app = setup(rows);
  await app.model.onStatus('sync');
  assert.equal(app.view.items.length, 20);
  assert.equal(app.data.safeSelection.length, 43);
  assert.equal(app.view.selection.size, 0);
  await app.model.submit('sync');
  assert.equal(app.calls.at(-1).method, 'changeList');
  app.model.choose(pageItems(app.view), true);
  assert.equal(app.view.selection.size, 20);
  app.model.choose([app.view.items[0]], false);
  await app.model.list({ page: 2 });
  assert.equal(app.calls.at(-1).offset, 20);
  assert.equal(app.calls.at(-1).expectedVersion, 'first');
  assert.equal(app.view.selection.size, 19);
  app.model.choose(pageItems(app.view), true);
  app.model.choose([app.view.items[0]], false);
  await app.model.list({ page: 3 });
  app.model.choose(pageItems(app.view), true);
  await app.model.list({ query: '42', methods: ['GET'] });
  assert.equal(app.calls.at(-1).offset, 0);
  assert.equal(app.view.selection.size, 41);
  app.data.version = 'second';
  app.data.items[3] = { ...rows[3], version: 'changed' };
  app.data.items.push(row('new'));
  await app.model.list({}, true);
  assert.deepEqual([...app.view.dropped], ['03']);
  assert.equal(app.view.selection.size, 40);
  await app.model.list({ query: '' });
  for (const id of ['00', '20', '03', 'new']) assert.ok(!app.view.selection.has(id));
  assert.ok(app.calls.every(({ method }) => method === 'changeList'));
  await app.model.submit('sync');
  const prepared = app.calls.at(-1);
  assert.equal(prepared.method, 'changePrepare');
  assert.equal(prepared.expectedVersion, 'second');
  assert.equal(prepared.scopeKey, 'scope');
  assert.deepEqual(Array.from(prepared.selected, ({ id }) => id),
    rows.slice(0, 43).map(({ id }) => id).filter(id => !['00', '20', '03'].includes(id)));
  app.data.version = 'third';
  await app.model.list({}, true);
  assert.equal(app.view.plan, null);
  await app.model.submit('sync', 'plan');
  assert.ok(!app.calls.some(({ method }) => method === 'changeCommit'));
});

test('跨页操作栏区分可同步数量和隐藏选择，混合选择仍需拆分', async () => {
  const { selectionSummary } = load();
  const app = setup([...Array.from({ length: 21 }, (_, i) => row(`item${i}`)), row('z', 'removed')]);
  await app.model.list();
  assert.equal(app.view.selection.size, 0);
  app.model.choose(pageItems(app.view), true);
  await app.model.list({ page: 2 });
  app.model.choose(pageItems(app.view), true);
  await app.model.list({ page: 1 });
  let stats = selectionSummary(app.view);
  assert.equal(stats.ready, 21);
  assert.equal(stats.offPage, 1);
  assert.equal(stats.mixed, false);
  await app.model.list({ page: 2 });
  app.model.choose([app.view.items.find((item) => item.kind === 'removed')], true);
  stats = selectionSummary(app.view);
  assert.equal(stats.selected.length, 22);
  assert.equal(stats.ready, 21);
  assert.equal(stats.offPage, 20);
  assert.equal(stats.mixed, true);
  assert.deepEqual([...stats.eligible], ['ignore']);
  await app.model.submit('sync');
  assert.ok(!app.calls.some(({ method }) => method === 'changePrepare'));
});

test('reopen restores lightweight picks after validation, respects cancellations, and never restores the plan', async () => {
  const memory = {};
  const rows = [row('a'), row('b'), row('c')];
  const first = setup(rows, { changeDetail: () => ({ ok: true, ...rows[1], currentContract: { description: 'private' } }) }, memory);
  await first.model.onStatus('pending');
  first.model.choose(first.view.items, true);
  first.model.choose([first.view.items[0]], false);
  await first.model.list({ query: 'b', sort: 'path' });
  await first.model.detail(rows[1]);
  await first.model.submit('sync');
  assert.ok(first.view.plan);
  first.model.dispose();
  assert.doesNotMatch(JSON.stringify(memory), /private|planId|currentContract/);
  const next = setup([rows[0], rows[1], { ...rows[2], version: 'new' }], {}, memory);
  const loading = next.model.onStatus('pending');
  assert.equal(next.view.selection.size, 0);
  await loading;
  assert.deepEqual([...next.view.selection.keys()], ['b']);
  assert.deepEqual([...next.view.dropped], ['c']);
  assert.equal(next.view.query, 'b');
  assert.equal(next.view.sort, 'path');
  assert.equal(next.view.plan, null);
  memory.snapshot.scopeKey = 'changed';
  const reset = setup(rows, {}, memory);
  await reset.model.onStatus('pending');
  assert.equal(reset.view.selection.size, 0);
  assert.equal(reset.view.query, '');
});

test('工作台直达远页只读取一次，恢复页码、条数和跨页手选，不依赖游标链', async () => {
  const memory = {};
  const rows = Array.from({ length: 245 }, (_, i) => row(String(i).padStart(3, '0')));
  const first = setup(rows, {}, memory);
  await first.model.onStatus();
  first.model.choose([first.view.items[0]], true);
  await first.model.list({ page: 8, size: 10 });
  assert.equal(first.view.page, 1);
  assert.equal(first.view.items.length, 10);
  await first.model.list({ page: 25, size: 10 });
  assert.equal(first.calls.length, 3);
  assert.equal(first.calls.at(-1).offset, 240);
  assert.equal(first.view.items.length, 5);
  first.model.choose([first.view.items[0]], true);
  first.model.dispose();
  assert.ok(!('cursors' in memory.snapshot.filters));
  const next = setup(rows, {}, memory);
  await next.model.onStatus();
  assert.equal(next.calls.length, 1);
  assert.equal(next.calls[0].offset, 240);
  assert.equal(next.calls[0].limit, 10);
  assert.equal(next.calls[0].expectedVersion, 'first');
  assert.equal(next.view.page, 25);
  assert.equal(next.view.items[0].id, '240');
  await next.model.list({ page: 2 });
  assert.equal(next.view.items[0].id, '010');
  await next.model.list({ size: 100 });
  assert.equal(next.view.page, 1);
  assert.equal(next.view.items.length, 100);
  await next.model.list({ page: 3, size: 100 });
  await next.model.list({ query: '24' });
  assert.equal(next.view.page, 1);
  assert.equal(next.calls.at(-1).limit, 100);
  assert.equal(next.calls.at(-1).offset, 0);
  assert.deepEqual([...next.view.selection.keys()], ['000', '240']);
  assert.ok(next.calls.every((call) => !('cursor' in call) && !('page' in call)));
});

test('重开时目录版本改变则回首页，保留筛选及仍有效的勾选', async () => {
  const memory = {};
  const rows = Array.from({ length: 138 }, (_, i) => row(`books${i}`));
  const first = setup(rows, {}, memory);
  await first.model.onStatus('sync');
  await first.model.list({ query: 'books', size: 50 });
  first.model.choose([first.view.items[0]], true);
  await first.model.list({ page: 3 });
  const stale = first.view.items[0];
  first.model.choose([stale], true);
  first.model.dispose();
  const next = setup(rows.map(item => item === stale ? { ...item, version: 'new' } : item), {}, memory);
  next.data.version = 'second';
  await next.model.onStatus('sync');
  assert.deepEqual(next.calls.map(call => call.offset), [100, 0]);
  assert.ok(next.calls.every(call => call.limit === 50 && call.query === 'books'));
  assert.equal(next.view.notice, 'pageReset');
  assert.equal(next.view.page, 1);
  assert.deepEqual([...next.view.selection.keys()], ['books0']);
  assert.deepEqual([...next.view.dropped], [stale.id]);
});

test('a changed version goes back to the first page with the same filters, without mixing rows', async () => {
  const app = setup(Array.from({ length: 43 }, (_, i) => ({ ...row(`test${i}`), tags: ['tag'], controller: 'Users' })));
  await app.model.list({ kind: 'catalog', states: ['added'], query: 'test', tag: 'tag', controller: 'Users', sort: 'path' });
  await app.model.list({ page: 2 });
  app.data.version = 'refresh';
  await app.model.list({ page: 3 });
  assert.equal(app.view.page, 1);
  assert.equal(app.view.notice, 'pageReset');
  assert.equal(app.view.items[0].id, 'test0');
  assert.equal(app.calls.at(-1).tag, 'tag');
  assert.equal(app.calls.at(-1).controller, 'Users');
  assert.equal(app.calls.at(-1).query, 'test');
  assert.equal(app.calls.at(-1).offset, 0);
  assert.equal(app.calls.at(-1).expectedVersion, undefined);
});

test('浏览目录不自动勾选，加入一个接口后不会一并预览其他安全建议', async () => {
  const app = setup([row('one'), row('two')]);
  await app.model.onStatus('catalog');
  assert.equal(app.view.selection.size, 0);
  await app.model.detail(app.view.items[1]);
  await app.model.include(app.view.detail);
  await app.model.list({}, true);
  assert.equal(app.view.kind, 'sync');
  await app.model.submit('sync');
  assert.deepEqual([...app.view.plan.ids], ['two']);
});

test('任务切换保留手动选择，预览仅发送当前任务，未发布不混入日常', async () => {
  const rows = [row('change'), row('retry', 'failed'), row('new', 'unpublished')];
  const app = setup(rows);
  await app.model.onStatus('sync');
  assert.equal(app.view.selection.size, 0);
  app.model.choose(app.view.items, true);
  await app.model.onStatus('issues');
  const summary = () => load().selectionSummary(app.view);
  assert.equal(summary().ready, 0);
  await app.model.submit('sync');
  assert.equal(app.calls.at(-1).method, 'changeList');
  app.model.choose(app.view.items, true);
  await app.model.onStatus('catalog');
  await app.model.detail(app.view.items.find(item => item.id === 'new'));
  await app.model.include(app.view.detail);
  for (const [kind, id] of [['unpublished', 'new'], ['sync', 'change'], ['issues', 'retry']]) {
    await app.model.onStatus(kind);
    assert.equal(summary().ready, 1);
    await app.model.submit('sync');
    assert.deepEqual([...app.view.plan.ids], [id]);
    app.model.dismiss();
  }
});

test('catalog actions are explicit and unpublished endpoints must be added from current detail', async () => {
  const app = setup([row('new', 'unpublished'), row('sent', 'synced')]);
  await app.model.onStatus('catalog');
  assert.equal(app.view.selection.size, 0);
  const [first, synced] = app.view.items;
  await app.model.detail(synced);
  await app.model.include(app.view.detail);
  assert.equal(app.view.selection.size, 0);
  await app.model.detail(first);
  assert.equal(app.calls.at(-1).expectedVersion, 'first');
  await app.model.include(app.view.detail);
  assert.equal(app.view.kind, 'unpublished');
  assert.deepEqual([...app.view.selection.keys()], ['new']);
  assert.ok(app.calls.every(({ method }) => ['changeList', 'changeDetail'].includes(method)));
  await app.model.submit('sync');
  assert.deepEqual([...app.view.plan.ids], ['new']);
});

test('a slow detail request or a changed revision cannot replace the selected endpoint', async () => {
  const wait = Promise.withResolvers();
  const app = setup([row('a'), row('b')], { changeDetail: ({ id }) => id === 'a' ? wait.promise : { ...row('b'), ok: true } });
  await app.model.list();
  const pending = app.model.detail(app.view.items[0]);
  await app.model.detail(app.view.items[1]);
  wait.resolve({ ok: true, ...row('a') });
  await pending;
  assert.equal(app.view.detail.id, 'b');
  const stale = app.view.detail;
  app.data.version = 'other';
  await app.model.list({}, true);
  await app.model.submit('ignore', undefined, { item: stale });
  assert.equal(app.calls.at(-1).method, 'changeList');
});

function renderLocal(view, props = {}, language = 'zh') {
  const buttons = new Map();
  let slot = 0;
  const React = {
    createElement(tag, options, ...children) {
      if (tag === 'button') buttons.set(children.at(-1), options);
      return typeof tag === 'function' ? tag(options) : tag === 'style' ? [] : [tag, ...children];
    },
    useEffect() {}, useRef: (current) => ({ current }),
    useState(value) {
      if (slot++ === 1) value = view;
      return [value, () => {}];
    },
  };
  const ctx = { locale: { getSnapshot: () => ({ active: language }) } };
  const Panel = load().createPanel(ctx, React, {}, new Map(), null, (stage, mode) => `${stage}:${mode}`,
    ({ total }) => `pager:${total}`);
  const text = Panel({ ...target, initialKind: 'local', status: target, t: key => key, ...props }).flat(Infinity).join(' ');
  return { text, buttons };
}

test('混合通知只读取当前列表，丢弃旧快照自动勾选，切换保留手选与取消并隔离绑定', async () => {
  const { data } = setup([row('changed'), row('other', 'modified')]);
  const workspaceState = { snapshot: { ...target, entryKind: 'sync', selected: data.safeSelection, focusId: 'old',
    automatic: ['changed', 'other'], seenPaths: ['/changed', '/other'],
    filters: { kind: 'catalog', query: 'old', page: 3, methods: ['POST'], cursors: [] } } };
  const calls = [];
  const api = new Proxy({}, { get: (_, method) => ['icon', 'uiCss'].includes(method) ? undefined : (args) => {
    calls.push(method);
    if (method === 'changeList') return listView(data, args);
    if (method === 'localList') return { ok: true, items: [], total: 0 };
  } });
  let hooks, index;
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(value) {
      const state = hooks, slot = index++;
      if (!(slot in state)) state[slot] = value;
      return [state[slot], next => { state[slot] = next; }];
    },
    useRef: value => hooks[index++] ??= { current: value },
    useEffect(fn) { if (hooks.mounting) hooks.effects.push(fn); },
  };
  const ctx = { locale: { getSnapshot: () => ({ active: 'en' }) } };
  const Panel = load().createPanel(ctx, React, api, new Map());
  const props = { ...target, workspaceState, initialKind: 'mixed',
    t: key => ({ localChanges: 'Local changes', toSync: 'To sync', issues: 'Needs attention', catalog: 'All endpoints' })[key] ?? key,
    status: { ...target, counts: { sync: 2, issues: 7, catalog: 10 }, localChanges: { total: 3 } } };
  const mixed = Panel(props), outer = [];
  assert.notEqual(mixed.props.key, Panel({ ...props, projectId: 4 }).props.key);
  assert.notEqual(mixed.props.key, Panel({ ...props, status: { ...props.status, revision: 'next' } }).props.key);
  async function mountGroup() {
    hooks = outer; index = 0;
    const child = mixed.type(mixed.props);
    hooks = Object.assign([], { mounting: true, effects: [] }); index = 0;
    child.type(child.props);
    const dispose = hooks.effects.map(fn => fn()).filter(Boolean);
    await setImmediate();
    hooks.mounting = false; index = 0;
    const tree = child.type(child.props);
    const nodes = node => node?.children ? [node, ...node.children.flatMap(nodes)] : [];
    const elements = nodes(tree);
    const groups = elements.find(node => node.props?.role === 'group');
    assert.equal(groups.props['aria-label'], 'Endpoint workspace');
    const [local, daily] = groups.children;
    assert.deepEqual(groups.children.map(button => button.children.at(-1).children.map(node => node.children?.[0] ?? node)),
      [['Local changes', 3], ['To sync', 2], ['Needs attention', 7], ['All endpoints', 10]]);
    const list = elements.find(node => node.props?.view?.selection);
    return { daily, local, list: list?.props, close() { dispose.forEach(fn => fn()); } };
  }
  const start = await mountGroup();
  assert.equal(start.local.props['aria-pressed'], true);
  assert.deepEqual(calls, ['localList']);
  start.daily.props.onClick(); start.close();
  const first = await mountGroup();
  assert.equal(first.daily.props['aria-pressed'], true);
  assert.equal(first.list.view.kind, 'sync');
  assert.equal(first.list.view.query, '');
  assert.equal(first.list.view.page, 1);
  assert.equal(first.list.view.methods.length, 0);
  assert.equal(first.list.view.selection.size, 0);
  first.list.model.choose(first.list.view.items, true);
  first.list.model.choose([first.list.view.items[0]], false);
  await first.list.model.list({ query: 'changed' });
  first.local.props.onClick(); first.close();
  const second = await mountGroup();
  assert.equal(second.local.props['aria-pressed'], true);
  assert.equal(second.list, undefined);
  second.daily.props.onClick(); second.close();
  const third = await mountGroup();
  assert.deepEqual([...third.list.view.selection.keys()], ['other']);
  assert.equal(third.list.view.query, 'changed');
  third.close();
  assert.deepEqual(calls, ['localList', 'changeList', 'changeList', 'localList', 'changeList']);
});

test('本地列表区分立即检查与重新读取，显示当前进度和可重试的失败状态', () => {
  let checks = 0;
  const check = () => checks++;
  const empty = renderLocal({ items: [] }, { check });
  assert.match(empty.text, /暂无待处理的本地变化/);
  empty.buttons.get('checkNow').onClick();
  assert.equal(checks, 1);
  const scanning = renderLocal({ items: [] }, { check, scanStage: 'comparing' });
  assert.match(scanning.text, /comparing:scan/);
  assert.doesNotMatch(scanning.text, /暂无待处理的本地变化/);
  assert.equal(scanning.buttons.get('checkingNow').disabled, true);
  const failed = renderLocal({ items: [], error: 'localFailure' }, { check, checkFailed: true, disabled: true }, 'en');
  assert.match(failed.text, /checkFailed/);
  assert.notEqual(failed.buttons.get('Reload list').onClick, check);
  assert.equal(failed.buttons.get('checkNow').disabled, false);
  assert.equal(failed.buttons.get('checkNow').onClick, check);
});

test('本地重扫成功但远端核对失败时给出原因，重试期间不沿用上次的失败提示', () => {
  const status = { ...target, checkReport: { checkedAt: '2026-01-01', error: 'checkUnavailable' } };
  const view = { items: [] };
  assert.match(renderLocal(view, { status }).text, /checkStopped.*checkUnavailable/);
  for (const stage of [{ scanStage: 'scanning' }, { checkFailed: true }, { outdated: true }]) {
    assert.doesNotMatch(renderLocal(view, { status, ...stage }).text, /checkUnavailable/);
  }
});

test('首次扫描未完成时显示具体诊断而非重复警告', () => {
  const code = 'LOCAL_INCOMPLETE';
  const localWarning = 'config/route.php:20 · Unsupported route call · Route::custom';
  const check = () => {};
  const { text, buttons } = renderLocal({ items: [], error: code }, { check, status: { ...target, localChanges: { code } }, localWarning }, 'en');
  assert.equal(buttons.get('checkNow').onClick, check);
  assert.equal(buttons.has('Reload list'), false);
  assert.equal(text.split(localWarning).length, 2);
  assert.doesNotMatch(text, /LOCAL_INCOMPLETE|No outstanding local changes/);
});

test('扫描降级时保留上次记录，未知诊断不暴露内部码，不允许处理或远端删除', () => {
  const item = { id: 'GET /gone', method: 'GET', path: '/gone', kind: 'reviewRequired', syncState: 'none',
    reasons: ['unexpected_code'], details: [] };
  const panel = renderLocal({ items: [item], row: item, detail: item, code: 'LOCAL_INCOMPLETE', startedAt: '2026-01-01' });
  assert.match(panel.text, /开始跟踪 .*LOCAL_INCOMPLETE .*部分内容无法确认/);
  assert.match(panel.text, /上次的记录仅供查看/);
  assert.doesNotMatch(panel.text, /unexpected_code|查看接口详情|核对问题|查看待同步详情|预览远端删除/);
  assert.equal(panel.buttons.get('标记为本地已处理').disabled, true);
});

test('多方法本地变化只显示一条路径，可在详情切换，提示处理范围且分页不按方法累加', () => {
  const item = { id: 'POST /keys', path: '/keys', method: 'POST', kind: 'localModified', reasons: [], details: [],
    syncState: 'unpublished', variants: [{ method: 'GET', kind: 'localAdded', syncState: 'unpublished' }] };
  const view = { items: [item], page: 1, size: 20, total: 1, operations: 70, row: item, detail: item };
  const { text } = renderLocal(view);
  assert.match(text, /1 条路径/);
  assert.match(text, /2 种方法/);
  assert.match(text, /请求方法 .*POST · 本地修改 .*GET · 本地新增/);
  assert.match(text, /标记此路径全部方法为已处理 .*所有方法的当前变化/);
  assert.match(text, /pager:1\b/);
  const fixed = { ...item, variants: undefined, syncState: 'modified' };
  const panel = renderLocal({ ...view, items: [fixed], row: fixed, detail: fixed });
  assert.doesNotMatch(panel.text, /请求方法|所有方法的当前变化|GET/);
  assert.match(panel.text, /查看待同步详情/);
});

test('本地详情按参数合并新增属性、保留单独变化，区分本地与远端来源且无直接上传或删除', () => {
  const param = (name, required = false) => ({ name, in: 'query', required, schema: { type: 'string' } });
  const params = ['vin', 'maker', 'model', 'status', 'year', 'color'].map(name => param(name));
  const item = { id: 'GET /keys', method: 'GET', path: '/keys', syncState: 'unpublished', kind: 'localModified', reasons: [],
    currentContract: { params, completeness: { params: 'complete', requestBody: 'complete', responses: 'complete' } },
    baseFingerprint: 'abc12345', confirmedFingerprint: 'def56789', fieldSummary: { added: 6, removed: 0, changed: 0 } };
  const render = details => renderLocal({ items: [item], row: item, detail: { ...item, details } }).text;
  const details = fieldChanges({}, { params }, {});
  assert.equal(details.length, 18);
  const text = render(details);
  assert.match(text, /字段 · added 6/);
  assert.doesNotMatch(text, /removedField 0|modified 0/);
  assert.match(text, /相较本地上次可信版本 · 6/);
  assert.equal(text.match(/query\.\w+/g).length, 6);
  assert.match(text, /本地上次可信版本 .*abc12345 .*远端最近确认版本 .*def56789/);
  assert.match(text, /查看接口详情 .*标记为本地已处理/);
  assert.doesNotMatch(text, /预览同步|预览远端删除/);
  assert.match(render(fieldChanges({ params: [param('vin')] }, { params: [param('vin', true)] }, {})), /query\.vin\.required/);
});

function renderWorkspace({ view, model }, focusId, tab = 'overview', controls, editor) {
  let slot = 0, contract = false;
  const React = {
    createElement(tag, props, ...children) {
      if (tag === 'input' || tag === 'button') controls?.push(props);
      if (typeof tag !== 'function') return tag === 'style' ? [] : children;
      contract = tag.name === 'Contract';
      return tag(props);
    },
    useEffect() {}, useRef: current => ({ current: current ?? model }),
    useState(value) {
      if (slot++ === 1) value = view;
      else if (value === 'overview') value = tab;
      else if (contract) value = ({ label }) => label;
      return [value, () => {}];
    },
  };
  const Panel = load().createPanel({}, React, {}, new Map(), null, null, null, editor);
  return Panel({ ...target, status: target, initialKind: view.kind, focusId, t: key => key }).flat(Infinity).join(' ');
}

test('工作台部分失败记录同时显示上传与独立目录核对摘要', async () => {
  const app = setup([row('read')]);
  await app.model.list({ kind: 'sync' });
  const job = { phase: 'partial', total: 2, succeeded: 1, failed: 1, folderCheck: { matched: 0, mismatch: 0, pending: 1 } };
  const text = renderWorkspace({ ...app, view: { ...app.view, job } });
  assert.match(text, /succeeded 1.*uploadFailures 1.*folderCheckSummary/);
  assert.doesNotMatch(text, /pendingCheck/);
});

test('从本地定位单个方法只提供单项预览，不显示批量勾选或全部首发提示', async () => {
  const item = { ...row('GET /keys', 'unpublished'), path: '/keys', remoteMissing: true, details: [] };
  const app = setup([item]);
  await app.model.list({ kind: 'unpublished', exactId: item.id });
  await app.model.detail(app.view.items[0]);
  const text = renderWorkspace(app, item.id);
  assert.match(text, /Apifox 中未找到此接口/);
  assert.match(text, /GET .*[/]keys .*预览此方法/);
  assert.doesNotMatch(text, /勾选|预览同步|预览全部首次上传|已选 0/);
});

test('部分解析项默认不选，详情不展示推测响应，保留已识别请求和独立核实提醒', async () => {
  const item = { ...row('image', 'modified'), partialSections: ['params', 'responses'], remoteUnverified: true,
    currentContract: { params: [{ name: 'known' }], responses: [{ status: 'guessed', example: 'invented' }],
      completeness: { params: 'partial', requestBody: 'complete', responses: 'unknown' } },
    details: [{ area: 'response', operation: 'added', path: 'guessed' }] };
  const app = setup([item]);
  await app.model.list({ kind: 'sync' });
  assert.equal(app.view.selection.size, 0);
  assert.ok(renderWorkspace(app).includes('解析不完整 · parameter / response'));
  await app.model.detail(app.view.items[0]);
  const overview = renderWorkspace(app, item.id);
  assert.match(overview, /远端文档待核实/);
  assert.match(overview, /partialPolicy/);
  assert.doesNotMatch(overview, /guessed|请核对请求和响应/);
  assert.match(renderWorkspace(app, item.id, 'request'), /known/);
  const response = renderWorkspace(app, item.id, 'response');
  assert.match(response, /partialPolicy/);
  assert.doesNotMatch(response, /guessed|invented/);
  const job = { phase: 'failed', code: 'REMOTE_PRESERVE_FAILED', total: 1, succeeded: 0, failed: 0 };
  const blocked = renderWorkspace({ ...app, view: { ...app.view, job } });
  assert.match(blocked, /preserveFailed/);
  assert.doesNotMatch(blocked, /uploadFailed/);
});

test('请求体不完整不隐藏完整响应，预览只为明确的部分解析项启用保留策略', async () => {
  const item = { ...row('read'), partialSections: ['requestBody'], currentContract: {
    completeness: { params: 'complete', requestBody: 'partial', responses: 'complete' },
    responses: [{ status: '201', example: 'confirmed-local' }] } };
  const app = setup([item]);
  await app.model.list({ kind: 'sync' });
  await app.model.detail(app.view.items[0]);
  assert.match(renderWorkspace(app, item.id, 'response'), /201.*confirmed-local/);
  const preview = items => renderWorkspace({ ...app, view: { ...app.view,
    plan: { action: 'sync', items, targetEndpointFolderId: 4, expiresAt: Date.now() + 60000 } } });
  assert.match(preview([item]), /partialPolicy.*解析不完整 · requestBody/);
  assert.doesNotMatch(preview([item]), /只会上传已识别的内容/);
  const legacy = row('legacy', 'uncertain');
  assert.match(preview([legacy]), /只会上传已识别的内容/);
  assert.doesNotMatch(preview([legacy]), /partialPolicy/);
  assert.match(preview([item, legacy]), /partialPolicy.*只会上传已识别的内容/);
});

test('独立异常阻止同步时仍需复核，不把部分解析说明当作同步许可', async () => {
  const item = { ...row('blocked', 'uncertain'), issue: 'parseUnknown', partialSections: ['responses'] };
  const app = setup([item]);
  await app.model.list({ kind: 'issues' });
  await app.model.detail(app.view.items[0]);
  const text = renderWorkspace(app, item.id);
  assert.match(text, /checkUncertain/);
  assert.doesNotMatch(text, /partialPolicy/);
});

test('待确认详情展开前后同一条诊断只显示一次，保留不同字段的提示', async () => {
  const message = '响应「响应体.data.url」类型未知';
  const other = '响应「响应体.data.size」类型未知';
  const item = { ...row('image', 'uncertain'), summary: '上传图片', reasons: [message, message + '。', other] };
  const app = setup([item]);
  await app.model.list({ kind: 'uncertain' });
  await app.model.detail(app.view.items[0]);
  assert.equal(renderWorkspace(app).split(message).length - 1, 1);
  const opened = renderWorkspace(app, item.id);
  assert.equal(opened.split(message).length - 1, 1);
  assert.ok(opened.includes(other));
});

test('后台刷新移出待确认项后不再保留旧警告，再次刷新也不会恢复', async () => {
  const rows = [{ ...row('image', 'uncertain'), reasons: ['响应「响应体.data.url」类型未知'] }];
  const app = setup(rows);
  await app.model.list({ kind: 'uncertain' });
  await app.model.detail(app.view.items[0]);
  rows[0] = row('image', 'unpublished');
  app.data.version = 'resolved';
  for (let i = 0; i < 2; i++) {
    await app.model.list({}, true);
    assert.equal(app.view.total, 0);
    assert.equal(app.view.pinned, null);
    assert.equal(app.view.detail, null);
  }
});

test('已选修改项完成同步后清除旧差异，不再显示已移出当前页', async () => {
  const app = setup([row('order', 'modified')]);
  await app.model.list();
  app.model.choose(app.view.items, true);
  await app.model.detail(app.view.items[0]);
  assert.ok(app.view.selection.has('order'));
  await app.model.setJob({ jobId: 'sync', phase: 'running' });
  app.data.items = [row('order', 'synced')];
  app.data.version = 'confirmed';
  await app.model.setJob({ jobId: 'sync', phase: 'completed', succeeded: 1 });
  assert.equal(app.view.pinned, null);
  assert.equal(app.view.detail, null);
});

test('同步成功移出待处理后不再固定发送中的失败详情', async () => {
  const job = { jobId: 'upload', phase: 'running', total: 1 };
  const app = setup([{ ...row('order', 'failed'), underlyingKind: 'modified', uncertainResult: true,
    lastFailure: { code: 'UNCONFIRMED_BATCH' }, canSync: false }]);
  await app.model.setJob(job);
  await app.model.list();
  await app.model.detail(app.view.items[0]);
  assert.equal(app.view.detail.lastFailure.code, 'UNCONFIRMED_BATCH');
  app.data.items = [row('order', 'synced')];
  app.data.version = 'settled';
  await app.model.setJob({ ...job, phase: 'completed', succeeded: 1, failed: 0 });
  assert.equal(app.view.total, 0);
  assert.equal(app.view.pinned, null);
  await app.model.list({}, true);
  assert.equal(app.view.detail, null);
  assert.equal(app.view.focusId, null);
});

test('background refresh preserves an off-page detail as a read-only snapshot', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => row(`z${i}`));
  const app = setup(rows);
  await app.model.list();
  await app.model.detail(app.view.items.at(-1));
  const old = app.view.detail;
  app.data.version = 'updated';
  rows.push(row('ahead'));
  await app.model.list({}, true);
  assert.equal(app.view.pinned, old);
  assert.ok(!app.view.items.some((item) => item.id === old.id));
  await app.model.submit('ignore', undefined, { item: old });
  assert.equal(app.calls.at(-1).method, 'changeList');
  await app.model.detail(app.view.items[0]);
  assert.equal(app.view.pinned, null);
  assert.equal(app.view.detail.id, 'ahead');
});

test('单项核实重试只重新预览原选择，目录草稿不准直传，新计划仍需单独确认根目录', async () => {
  const retry = { ...row('GET /retry', 'failed'), uncertainResult: true, canRetryVerified: true, canSync: false };
  const items = [row('GET /other'), retry];
  let attempt = 0;
  const app = setup(items, {
    changePrepare: ({ selected, action, verifiedRemote, folderChoices }) => {
      if (++attempt === 2) return { ok: false, code: 'NETWORK' };
      const ids = selected.map(item => item.id);
      return { ok: true, plan: { action, verifiedRemote, planId: 'plan' + attempt, total: ids.length, ids,
        projectId: target.projectId, scopeKey: target.scopeKey, version: 'first', expiresAt: Date.now() + 60000,
        rootConfirmed: true, rootIds: ids, items: [retry], folderEditor: { paths: ['Retry'],
          items: [{ id: retry.id, source: folderChoices ? 'manual' : 'root' }] } } };
    },
    changeCommit: () => ({ ok: true }),
  });
  await app.model.list();
  app.model.choose([items[0]], true);
  await app.model.detail(retry);
  await app.model.submit('sync', undefined, { item: app.view.detail, verifiedRemote: true });
  const original = app.calls.at(-1);
  assert.equal(original.folderChoices, undefined);
  app.model.confirmRoot(app.view.plan, true);
  const choices = [{ id: retry.id, path: '' }];
  let edit;
  const editor = { render(plan, state, setState, apply, disabled, labels) {
    assert.equal(plan, app.view.plan);
    assert.ok(labels.has(retry.id));
    assert.ok(!disabled);
    edit = apply;
    return 'folderSelector';
  } };
  const preview = controls => renderWorkspace(app, undefined, 'overview', controls, editor);
  assert.match(preview(), /folderSelector/);
  edit({ choices });
  app.model.confirmRoot(app.view.plan, true);
  assert.equal(app.view.plan.rootConfirmed, false);
  await app.model.submit('sync', 'plan1');
  assert.equal(app.calls.at(-1), original);
  const controls = [];
  assert.match(preview(controls), /applyFolders/);
  await controls.at(-1).onClick();
  assert.match(preview(), /folderInterrupted/);
  const retryControls = [];
  preview(retryControls);
  await retryControls.at(-1).onClick();
  assert.deepEqual(app.calls.at(-1), { ...original, folderChoices: choices });
  assert.equal(app.view.plan.planId, 'plan3');
  assert.equal(app.view.plan.rootConfirmed, false);
  await app.model.submit('sync', 'plan3');
  assert.equal(app.calls.at(-1).method, 'changePrepare');
  app.model.confirmRoot(app.view.plan, true);
  await app.model.submit('sync', 'plan3');
  const commit = app.calls.find(call => call.method === 'changeCommit');
  assert.equal(commit.confirmRoot, true);
  assert.equal(commit.folderChoices, undefined);
  assert.equal(commit.planId, 'plan3');
});

test('工作台拒绝未回显手选目录的预览，不能用默认值代替', async () => {
  const item = row('GET /sales');
  const app = setup([item], {
    changePrepare: () => ({ ok: true, plan: { action: 'sync', planId: 'plan', total: 1, ids: [item.id], items: [item],
      projectId: target.projectId, scopeKey: target.scopeKey, version: 'first', expiresAt: Date.now() + 60000,
      folderEditor: { paths: ['A', 'B'], items: [{ id: item.id, source: 'controller', path: 'A' }] } } }),
  });
  await app.model.list();
  app.model.choose([item], true);
  await app.model.submit('sync');
  app.model.chooseFolder(app.view.plan, { choices: [{ id: item.id, path: 'B' }] });
  await app.model.submit('sync', 'plan', { repreview: app.view.plan });
  assert.equal(app.view.plan, null);
  assert.equal(app.view.notice, 'planChanged');
  assert.equal(app.calls.some(call => call.method === 'changeCommit'), false);
});

test('工作台勾选仅对当前计划有效，单项重试也不可跳过根目录确认', async () => {
  const retry = { ...row('GET /retry', 'failed'), uncertainResult: true, canRetryVerified: true, canSync: false };
  const items = [row('GET /new'), row('GET /kept', 'modified'), retry];
  const app = setup(items, {
    changePrepare: ({ selected, action, verifiedRemote }) => ({ ok: true, plan: { action, verifiedRemote, planId: 'plan',
      projectId: target.projectId, scopeKey: target.scopeKey, version: 'first', total: selected.length,
      ids: selected.map(item => item.id), items: selected.map(({ id }) => items.find(item => item.id === id)),
      expiresAt: Date.now() + 60000, remoteCheck: 'unavailable', rootIds: [selected[0].id],
      conflictIds: [selected[0].id], rootConfirmed: true } }),
    changeCommit: () => ({ ok: true }),
  });
  await app.model.list();
  app.model.choose(items.slice(0, 2), true);
  await app.model.submit('sync');
  const controls = [];
  const text = renderWorkspace(app, undefined, 'overview', controls);
  assert.match(text, /rootUnchecked/);
  assert.ok(text.includes('unmatchedFolders (1)'));
  assert.match(text, /folderConflictHint.*[/]new.*folderConflict/);
  assert.match(text, /保留原目录/);
  const checkbox = controls.find(control => control.type === 'checkbox');
  assert.equal(checkbox.checked, false);
  const submit = controls.at(-1);
  assert.equal(submit.disabled, true);
  await submit.onClick();
  assert.equal(app.calls.at(-1).method, 'changePrepare');
  checkbox.onChange({ target: { checked: true } });
  assert.equal(app.view.plan.rootConfirmed, true);
  await app.model.submit('sync', 'plan');
  assert.equal(app.calls.find(call => call.method === 'changeCommit').confirmRoot, true);
  await app.model.detail(retry);
  await app.model.submit('sync', undefined, { item: app.view.detail, verifiedRemote: true });
  checkbox.onChange({ target: { checked: true } });
  assert.equal(app.view.plan.rootConfirmed, false);
  await app.model.submit('sync', 'plan');
  assert.equal(app.calls.at(-1).method, 'changePrepare');
  app.model.confirmRoot(app.view.plan, true);
  await app.model.submit('sync', 'plan');
  assert.deepEqual(app.calls.filter(call => call.method === 'changeCommit').map(call => call.confirmRoot), [true, true]);
});

test('unknown result needs a separate remote check before preparing exactly one retry', async () => {
  const uncertain = { ...row('timeout', 'failed'), uncertainResult: true, canRetryVerified: true, canSync: false };
  const app = setup([row('safe'), uncertain]);
  await app.model.list();
  app.model.choose(pageItems(app.view), true);
  await app.model.detail(uncertain);
  const item = app.view.detail;
  await app.model.submit('sync', undefined, { item });
  await app.model.submit('sync', undefined, { verifiedRemote: true });
  assert.equal(app.calls.at(-1).method, 'changeDetail');
  await app.model.submit('sync', undefined, { item, verifiedRemote: true });
  const prepare = app.calls.at(-1);
  assert.equal(prepare.verifiedRemote, true);
  assert.deepEqual(Array.from(prepare.selected, ({ id }) => id), ['timeout']);
  assert.deepEqual([...app.view.selection.keys()], ['safe']);
  assert.equal(app.view.plan.action, 'sync');
  app.model.dismiss();
  await app.model.submit('sync', 'plan');
  assert.ok(!app.calls.some(({ method }) => method === 'changeCommit'));
});

test('取消仅发送一次，部分成功后移除已完成和结果未知项，保留普通失败和未处理的手选', async () => {
  const job = { jobId: 'job', phase: 'running', succeeded: 0, failed: 0, failures: [], total: 4 };
  const app = setup([row('a'), row('b'), row('c'), row('d')], { changeCommit: () => ({ ok: true, job }), publishCancel: () => ({ ok: true }) });
  await app.model.list();
  app.model.choose(app.view.items, true);
  await app.model.submit('sync');
  await app.model.submit('sync', 'plan');
  const commit = app.calls.find(({ method }) => method === 'changeCommit');
  assert.equal(Object.hasOwn(commit, 'confirmRoot'), false);
  assert.equal(commit.scopeKey, 'scope');
  assert.equal(commit.expectedVersion, 'first');
  await Promise.all([app.model.cancel('job'), app.model.cancel('job')]);
  assert.equal(app.calls.filter(({ method }) => method === 'publishCancel').length, 1);
  app.data.items = [{ ...row('b', 'failed'), version: 'unknown', uncertainResult: true, canSync: false }, row('c'), row('d', 'failed')];
  app.data.version = 'new';
  await app.model.setJob({ ...job, phase: 'cancelled', succeeded: 1, failed: 2,
    failures: [{ id: 'b', code: 'TIMEOUT' }, { id: 'd', code: 'REJECTED' }] });
  assert.deepEqual([...app.view.selection.keys()], ['c', 'd']);
  assert.equal(app.view.selection.get('d').kind, 'failed');
  assert.equal(app.view.job.failures[0].id, 'b');
  assert.equal(app.calls.filter(({ method }) => method === 'changeCommit').length, 1);
});

test('a prepare conflict preserves unchanged picks, lists conflicts and does not send a commit', async () => {
  const app = setup([row('a'), row('b')], { changePrepare() {
    app.data.items[0].version = 'changed'; app.data.version = 'fresh';
    return { ok: false, code: 'PLAN_CHANGED', conflicts: ['a'] };
  } });
  await app.model.list();
  app.model.choose(app.view.items, true);
  app.data.items = app.data.items.map((item) => ({ ...item }));
  await app.model.submit('sync');
  assert.deepEqual([...app.view.conflicts], ['a']);
  assert.deepEqual([...app.view.selection.keys()], ['b']);
  assert.equal(app.view.plan, null);
  assert.equal(app.view.notice, 'planChanged');
  assert.equal(app.calls.filter(({ method }) => method === 'changeCommit').length, 0);
});

test('history links require a readable job and disappear after clearing, including stale status updates', async () => {
  const { recordId } = load();
  const job = { phase: 'completed', jobId: 'job', historyAvailable: true };
  assert.equal(recordId({ job: { ...job, historyAvailable: false } }), null);
  assert.equal(recordId({ job: { ...job, phase: 'running' } }), null);
  const app = setup([row('a')], { changeCommit: () => ({ ok: true, operationId: 'ignore' }) });
  await app.model.list();
  await app.model.setJob(job);
  assert.equal(recordId(app.view), 'job');
  app.model.choose(app.view.items, true);
  await app.model.submit('ignore');
  await app.model.submit('ignore', 'plan');
  assert.equal(recordId(app.view), 'ignore');
  app.model.historyCleared();
  await app.model.setJob(job);
  assert.equal(recordId(app.view), null);
  await app.model.setJob({ ...job, jobId: 'new' });
  assert.equal(recordId(app.view), 'new');
});

test('preview identity, scope, revision, rows and expiry must match', () => {
  const item = row('a');
  const selected = new Map([['a', item]]);
  const plan = { planId: 'p', action: 'sync', projectId: 3, total: 1, ids: ['a'], items: [item], scopeKey: 'scope', version: 'v1', expiresAt: Date.now() + 60000 };
  const matches = (patch) => validPlan({ ...plan, ...patch }, 'sync', 3, selected, plan);
  assert.ok(matches({}));
  assert.ok(matches({ rootIds: ['a'] }));
  assert.ok(matches({ rootIds: ['a'], conflictIds: ['a'] }));
  assert.ok(matches({ conflictIds: [] }));
  assert.equal(matches({ conflictIds: ['a'] }), false);
  for (const conflictIds of [null, 'a', [1], ['x'], ['a', 'a']]) {
    assert.equal(matches({ rootIds: ['a'], conflictIds }), false);
  }
  for (const patch of [{ rootIds: ['a'], targetEndpointFolderId: 123 }, { rootIds: ['x'] },
    { rootIds: ['a', 'a'] }, { rootIds: 'a' }]) assert.equal(matches(patch), false);
  for (const patch of [{ scopeKey: undefined }, { version: undefined }, { expiresAt: undefined }, { items: undefined },
    { scopeKey: 'other' }, { version: 'old' }, { expiresAt: Date.now() - 1 }, { items: [row('x')] },
    { items: [row('a', 'modified')] }, { ids: ['a', 'a'] }]) assert.equal(matches(patch), false);
});

test('IME composition cancels pending search and debounces the final value for 300ms', () => {
  const pending = new Map();
  const { searchInput } = load({ setTimeout(fn, ms) { pending.set(fn, ms); return fn; }, clearTimeout(fn) { pending.delete(fn); } });
  const sent = [];
  const search = searchInput((value) => sent.push(value));
  search.change('q');
  search.start();
  search.change('qu');
  assert.equal(pending.size, 0);
  search.end('区');
  search.change('区域');
  assert.deepEqual([...pending.values()], [300]);
  pending.keys().next().value();
  assert.deepEqual(sent, ['区域']);
  search.stop();
  assert.equal(pending.size, 0);
});

test('missing, null, empty, zero and false remain separate in diff text', () => {
  const text = [undefined, null, '', 0, false].map((value) => showValue(value, 'user.enabled', (key) => key));
  assert.deepEqual(text, ['missing', 'null', '""', '0', 'false']);
});

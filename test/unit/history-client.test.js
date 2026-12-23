import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../lib/client.history.js', import.meta.url), 'utf8');
let entry;
runInNewContext(source, { window: { __ModuleLoader__: { load(chunk) { entry = chunk; } } } });
assert.equal(entry.chunk, 'client.history.js');
const { controller } = entry.factory();
const target = { sessionId: 'session', scopeKey: 'scope', revision: 'binding', projectId: 3 };
const endpointId = 'GET /商品';
const op = { operationId: 'operation', status: 'uncertain', scopeKey: 'scope', target: { projectId: 3 }, items: [{ endpointId }] };
function setup(responses = {}) {
  let state;
  const calls = [];
  const api = { historyList: () => ({ ok: true, rows: [op], total: 21, nextCursor: 'next', warning: 'HISTORY_WRITE_FAILED', corrupt: true }),
    historyDetail: () => ({ ok: true, operation: op }), ...responses };
  const model = controller(Object.fromEntries(Object.entries(api).map(([method, fn]) => [method, (args) => {
    calls.push({ method, ...structuredClone(args) }); return fn(args);
  }])), target, (next) => { state = next; });
  return { model, calls, get view() { return state; } };
}

test('history jumps in one request, keeping the binding and resetting to page one on size, filters and refresh', async () => {
  const app = setup({ historyList: () => ({ ok: true, rows: [op], total: 253, warning: 'HISTORY_WRITE_FAILED', corrupt: true }) });
  await app.model.list({ status: 'partial', kind: 'delete' });
  assert.equal(app.view.corrupt, true);
  assert.equal(app.view.warning, 'HISTORY_WRITE_FAILED');
  assert.equal(app.view.total, 253);
  const args = { method: 'historyList', ...target, status: ['partial'], kind: ['delete'] };
  assert.deepEqual(app.calls[0], { ...args, offset: 0, limit: 20 });
  await app.model.list({ page: 13 });
  assert.equal(app.calls.length, 2);
  assert.equal(app.view.page, 13);
  assert.deepEqual(app.calls[1], { ...args, offset: 240, limit: 20 });
  for (const size of [10, 50, 100, 20]) {
    await app.model.list({ page: app.view.page, size });
    assert.equal(app.view.page, 1);
    assert.deepEqual(app.calls.at(-1), { ...args, offset: 0, limit: size });
    await app.model.list({ page: 3, size });
    assert.deepEqual(app.calls.at(-1), { ...args, offset: size * 2, limit: size });
  }
  await app.model.list({ status: '' });
  assert.deepEqual(app.calls.at(-1), { ...args, status: [], offset: 0, limit: 20 });
  await app.model.list({ page: 2 });
  await app.model.list();
  assert.equal(app.view.page, 1);
});

test('failed page changes retain the displayed page, old size and filters; closing ignores late pages', async () => {
  const late = Promise.withResolvers();
  const app = setup({ historyList: ({ offset, limit }) => limit === 50 ? { ok: false, code: 'STORAGE_ERROR' }
    : offset === 20 ? late.promise : { ok: true, rows: [op], total: 83 } });
  await app.model.list({ kind: 'retry' });
  await app.model.list({ page: 4 });
  await app.model.list({ page: 1, size: 50 });
  assert.equal(app.view.code, 'STORAGE_ERROR');
  assert.equal(app.view.page, 4);
  assert.equal(app.view.size, 20);
  assert.equal(app.view.kind, 'retry');
  const pending = app.model.list({ page: 2 });
  const before = app.view;
  app.model.dispose();
  late.resolve({ ok: true, rows: [], total: 0 });
  await pending;
  assert.equal(app.view, before);
});

test('核对上传先请求当前绑定的远端复扫，离线不伪造成功，不重复提交', async () => {
  for (const available of [true, false]) {
    const upload = { ...op, kind: 'sync' };
    const verification = { status: available ? 'confirmed' : 'still-unknown' };
    const app = setup({
      historyDetail: () => ({ ok: true, operation: upload }),
      changeList: () => ({ ok: true, scopeKey: target.scopeKey, remoteCheck: available ? 'checked' : 'unavailable' }),
      historyVerify: () => ({ ok: true, operation: { ...upload, verification } }),
    });
    await app.model.detail(op.operationId);
    await Promise.all([app.model.detail(op.operationId, true), app.model.detail(op.operationId, true)]);
    assert.deepEqual(app.calls.map(c => c.method), ['historyDetail', 'changeList', 'historyVerify']);
    assert.deepEqual(app.calls[1], { method: 'changeList', ...target, refresh: true, limit: 1 });
    assert.equal(app.view.unavailable, !available);
    assert.equal(app.view.operation.verification, verification);
  }
});

test('核对历史按阶段更新，保留同批次原因，导出失败不沿用上一轮结论', async () => {
  const upload = { ...op, kind: 'sync' };
  const compare = Promise.withResolvers();
  const save = Promise.withResolvers();
  let unavailable = false;
  const app = setup({
    historyDetail: () => ({ ok: true, operation: upload }),
    changeList: () => unavailable ? { ok: true, scopeKey: target.scopeKey, remoteCheck: 'unavailable', checkReport: { error: 'checkAccess' } } : compare.promise,
    historyVerify: () => save.promise,
  });
  await app.model.detail(op.operationId);
  const checking = app.model.detail(op.operationId, true);
  assert.equal(app.view.verifying, true);
  compare.resolve({ ok: true, scopeKey: target.scopeKey, remoteCheck: 'checked' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.view.applying, true);
  save.resolve({ ok: true, operation: upload, checkIssues: [[endpointId, 'checkRequired']] });
  await checking;
  assert.equal(app.view.verifying, false);
  upload.verification = { status: 'still-unknown', checkedAt: new Date().toISOString() };
  await app.model.detail(op.operationId);
  assert.equal(app.view.checkIssues.get(endpointId), 'checkRequired');
  unavailable = true;
  await app.model.detail(op.operationId, true);
  assert.equal(app.view.checkError, 'checkAccess');
  assert.equal(app.view.checkIssues, null);
});

const finished = { ...op, kind: 'sync', startedAt: '2026-03-03T00:00:00Z',
  summary: { selected: 3, succeeded: 2, failed: 0, uncertain: 1, skipped: 0 },
  items: [{ endpointId, result: 'success', destination: { source: 'manual', path: 'planned' } },
    { endpointId: 'POST /fixed', result: 'success', destination: { source: 'fixed', folderId: 82 } },
    { endpointId: 'POST /unknown', result: 'uncertain', destination: { source: 'existing' } }] };
const folderCheck = { matched: 0, mismatch: 1, pending: 1, checkedAt: '2026-03-03T00:01:00.000Z' };

test('目录复查只读取目标记录，保留独立核实结果，阻止双击并刷新列表摘要', async () => {
  const response = Promise.withResolvers();
  const verify = { ...finished, verification: { checkedAt: folderCheck.checkedAt, status: 'still-unknown' } };
  const app = setup({ historyList: () => ({ ok: true, total: 1, rows: [finished] }),
    historyDetail: () => ({ ok: true, operation: finished }),
    changeList: () => ({ ok: true, scopeKey: target.scopeKey, remoteCheck: 'checked' }),
    historyVerify: () => ({ ok: true, operation: verify, checkIssues: [['POST /unknown', 'checkRequired']] }),
    historyCheckFolders: () => response.promise });
  await app.model.list();
  await app.model.detail(op.operationId);
  await app.model.detail(op.operationId, true);
  await app.model.checkFolders('other');
  const loading = app.model.checkFolders(op.operationId);
  assert.ok(app.view.busy && app.view.checkingFolders && !app.view.verifying);
  await app.model.checkFolders(op.operationId);
  await app.model.detail(op.operationId, true);
  response.resolve({ ok: true, operation: { ...verify, folderCheck } });
  await loading;
  assert.equal(app.view.checkingFolders, false);
  assert.equal(app.view.busy, false);
  assert.equal(app.view.checkIssues.get('POST /unknown'), 'checkRequired');
  assert.equal(app.view.operation.verification, verify.verification);
  assert.equal(app.view.operation.status, 'uncertain');
  assert.equal(app.view.operation.folderCheck, folderCheck);
  app.model.back();
  assert.equal(app.view.rows[0].folderCheck, folderCheck);
  assert.deepEqual(app.calls.slice(4), [{ method: 'historyCheckFolders', ...target, operationId: op.operationId }]);
});

test('运行中、没有成功项或非上传操作不能核对目录；错误和过期结果不替换当前详情', async () => {
  for (const operation of [{ ...finished, status: 'running' }, { ...finished, kind: 'delete' }, { ...finished, summary: { succeeded: 0 } }]) {
    const app = setup({ historyDetail: () => ({ ok: true, operation }), historyCheckFolders() {} });
    await app.model.detail(op.operationId);
    await app.model.checkFolders(op.operationId);
    assert.equal(app.calls.length, 1);
  }
  const replies = [{ ok: false, code: 'HISTORY_NOT_FOUND' }, { ok: true, operation: { ...finished, scopeKey: 'other' } },
    { ok: true, operation: { ...finished, folderCheck }, warning: 'HISTORY_WRITE_FAILED' }];
  const app = setup({ historyDetail: () => ({ ok: true, operation: finished }), historyCheckFolders: () => replies.shift() });
  await app.model.list();
  await app.model.detail(op.operationId);
  for (const code of ['HISTORY_NOT_FOUND', 'PLAN_CHANGED']) {
    await app.model.checkFolders(op.operationId);
    assert.equal(app.view.code, code);
    assert.equal(app.view.busy, false);
    assert.equal(app.view.checkingFolders, false);
    assert.equal(app.view.operation, finished);
  }
  await app.model.checkFolders(op.operationId);
  assert.equal(app.view.operation.folderCheck, folderCheck);
  assert.equal(app.view.folderUnsaved, true);
  assert.equal(app.view.rows[0].folderCheck, undefined);
});

test('历史详情分开呈现预期目录和实际路径，待核对不当作根目录，重查与核实操作可并存', () => {
  const operation = { ...finished, folderCheck, items: [
    { ...finished.items[0], folderCheck: { status: 'mismatch', path: 'observed' } },
    { ...finished.items[1], folderCheck: { status: 'pending' } }, finished.items[2]] };
  const React = {
    createElement: (tag, _, ...children) => tag === 'style' ? [] : children,
    useRef: current => ({ current: current ?? {} }), useEffect() {}, useLayoutEffect() {},
    useState: initial => [initial?.busy ? { operation, busy: false } : initial, () => {}],
  };
  const Panel = entry.factory().createHistoryPanel(React, {}, new Map());
  const render = language => Panel({ language, t: (key, params) => key === 'latestFolderCheck' ? `counts=${params.mismatch}/${params.pending}` : key }).flat(Infinity).join(' ');
  const zh = render(0);
  assert.match(zh, /核对 Apifox.*counts=1[/]1.*重新核对目录/);
  assert.match(zh, /预期目录.*planned.*实际目录.*observed.*目录不一致/);
  assert.match(zh, /指定目录 ID 82.*实际目录.*未能确认.*目录待核对.*导出未提供目录 ID/);
  const { filterItems } = entry.factory();
  assert.deepEqual([...filterItems(operation.items, '', 'folderMismatch')], [operation.items[0]]);
  assert.deepEqual([...filterItems(operation.items, '', 'folderPending')], [operation.items[1]]);
  assert.equal(filterItems(operation.items, '', 'folderMatched').length, 0);
  assert.doesNotMatch(zh, /根目录|目录仅表示/);
  assert.equal(zh.match(/实际目录/g).length, 2);
  assert.match(render(1), /Recheck folders.*Expected folder.*Actual folder.*Folder mismatch.*Folder check pending/);
});

test('verify preserves the original result, refreshes the matching row and cannot replay', async () => {
  const verification = { status: 'confirmed', checkedAt: new Date().toISOString() };
  const app = setup({ historyVerify: () => ({ ok: true, operation: { ...op, verification }, verification }) });
  await app.model.list();
  await app.model.detail(op.operationId, true);
  await app.model.detail(op.operationId);
  await app.model.detail('other', true);
  await app.model.detail(op.operationId, true);
  await app.model.detail(op.operationId, true);
  assert.equal(app.view.operation.status, 'uncertain');
  assert.equal(app.view.operation.verification, verification);
  app.model.back();
  assert.equal(app.view.rows[0].verification, verification);
  assert.deepEqual(app.calls.map((call) => call.method), ['historyList', 'historyDetail', 'historyVerify']);
  assert.deepEqual(app.calls.at(-1), { method: 'historyVerify', ...target, operationId: op.operationId });
});

test('clear needs a separate confirmation, cannot run twice and clears only the current session and project', async () => {
  const app = setup({ historyClear: () => ({ ok: true }) });
  await app.model.list();
  await app.model.clear();
  app.model.confirm(true);
  app.model.confirm(false);
  await app.model.clear();
  app.model.confirm(true);
  await Promise.all([app.model.clear(), app.model.clear()]);
  assert.equal(app.calls.length, 2);
  assert.deepEqual(app.calls[1], { ...target, method: 'historyClear', confirm: true });
  assert.equal(app.view.rows.length, 0);
  assert.equal(app.view.total, 0);
  assert.equal(app.view.cleared, true);
});

test('failed clear keeps rows, forgets consent and suppresses raw errors', async () => {
  const app = setup({ historyClear() { throw new Error('raw'); } });
  await app.model.list();
  app.model.confirm(true);
  await app.model.clear();
  assert.equal(app.view.code, 'HOST_FAILURE');
  assert.equal(app.view.confirming, false);
  assert.equal(app.view.rows.length, 1);
  assert.ok(!JSON.stringify(app.view).includes('raw'));
});

test('record link finds an exact id across catalog pages and loads the current contract only', async () => {
  const row = { id: endpointId, version: 'new' };
  const app = setup({ changeList: ({ cursor }) => ({ ok: true, scopeKey: target.scopeKey, version: 'view',
    items: cursor ? [row] : [{ id: endpointId + '-other' }], nextCursor: cursor ? null : 'more' }),
  changeDetail: () => ({ ok: true, ...row, currentContract: { method: 'GET' } }) });
  await app.model.detail(op.operationId);
  await app.model.current('other');
  await app.model.current(endpointId);
  assert.deepEqual(app.calls.map((call) => call.method), ['historyDetail', 'changeList', 'changeList', 'changeDetail']);
  assert.deepEqual(app.calls[3], { ...target, method: 'changeDetail', ...row, expectedVersion: 'view' });
  assert.equal(app.view.item.currentContract.method, 'GET');
  app.model.back();
  assert.equal(app.view.operation, op);
  await app.model.back();
  assert.equal(app.calls.at(-1).method, 'historyList');
});

test('stale, missing and removed records cannot open an unrelated current endpoint', async () => {
  for (const item of [null, { id: endpointId, underlyingKind: 'removed' }]) {
    const app = setup({ changeList: () => ({ ok: true, scopeKey: target.scopeKey, items: item ? [item] : [] }) });
    await app.model.detail(op.operationId);
    await app.model.current(endpointId);
    assert.equal(app.view.code, 'MISSING_ENDPOINT');
    assert.equal(app.calls.length, 2);
  }
  for (const patch of [{ scopeKey: 'different' }, { operationId: 'different' }, { target: { projectId: 8 } }]) {
    const app = setup({ historyDetail: () => ({ ok: true, operation: { ...op, ...patch } }) });
    await app.model.detail(op.operationId);
    assert.equal(app.view.code, 'PLAN_CHANGED');
    assert.ok(!app.view.operation);
  }
});

test('closing the panel stops pagination and discards late results', async () => {
  const app = setup({ changeList: () => ({ ok: true, scopeKey: target.scopeKey, items: [], nextCursor: 'next' }) });
  await app.model.detail(op.operationId);
  const pending = app.model.current(endpointId);
  const before = app.view;
  app.model.dispose();
  await pending;
  assert.equal(app.calls.length, 2);
  assert.equal(app.view, before);
});

test('relative dates and newest record stay anchored across direct jumps and detail returns; totals use the same read', async () => {
  const totals = { operations: 21, failedItems: 11, succeededItems: 18, uncertainItems: 0 };
  const to = new Date().toISOString();
  const app = setup({ historyList: () => ({ ok: true, rows: [{ ...op, startedAt: to }], total: 21, totals }) });
  const start = Date.now();
  await app.model.list({ kind: 'sync', status: 'partial', range: 'week' });
  const from = app.view.from;
  const anchor = Date.parse(from) + 7 * 86400000;
  assert.ok(anchor >= start && anchor <= Date.now());
  const args = { ...target, kind: ['sync'], status: ['partial'], from };
  assert.deepEqual(app.calls[0], { method: 'historyList', ...args, offset: 0, limit: 20 });
  assert.equal(app.view.totals.failedItems, 11);
  await app.model.list({ page: 2 });
  assert.deepEqual(app.calls[1], { method: 'historyList', ...args, to, offset: 20, limit: 20 });
  await app.model.detail(op.operationId);
  await app.model.back();
  assert.equal(app.view.page, 2);
  assert.equal(app.calls.length, 3);
  await app.model.list({ page: 1 });
  assert.deepEqual(app.calls[3], { method: 'historyList', ...args, to, offset: 0, limit: 20 });
  await app.model.list({ kind: '', status: '', range: '' });
  assert.deepEqual(app.calls[4], { method: 'historyList', ...target, kind: [], status: [], offset: 0, limit: 20 });
  assert.equal(app.view.page, 1);
});

test('single-page totals need no second read, and completed operations refresh their list once', async () => {
  const running = { ...op, status: 'running', summary: { selected: 1, succeeded: 0, failed: 0, uncertain: 0 } };
  const done = { ...running, status: 'success', summary: { ...running.summary, succeeded: 1 } };
  let row = running;
  const app = setup({ historyList: () => ({ ok: true, rows: [row], total: 1, totals: { operations: 1, succeededItems: row.summary.succeeded } }),
    historyDetail: () => ({ ok: true, operation: done }) });
  await app.model.list();
  assert.equal(app.view.totals.succeededItems, 0);
  row = done;
  await app.model.detail(op.operationId);
  await app.model.back();
  assert.equal(app.view.totals.succeededItems, 1);
  await app.model.detail(op.operationId);
  await app.model.back();
  assert.deepEqual(app.calls.map(call => call.method), ['historyList', 'historyDetail', 'historyList', 'historyDetail']);
});

test('a completed operation can remove the last filtered page while its details are open', async () => {
  let total = 81;
  const app = setup({
    historyList: ({ offset }) => ({ ok: true, rows: offset < total ? [{ ...op, status: 'running' }] : [], total }),
    historyDetail: () => ({ ok: true, operation: { ...op, status: 'success' } }),
  });
  await app.model.list({ status: 'running' });
  await app.model.list({ page: 5 });
  await app.model.detail(op.operationId);
  total = 80;
  await app.model.back();
  assert.deepEqual(app.calls.filter(call => call.method === 'historyList').map(call => call.offset), [0, 80, 80, 0]);
  assert.equal(app.view.page, 1);
  assert.equal(app.view.total, 80);
  assert.equal(app.view.status, 'running');
});

test('unavailable or out-of-date totals never replace a matching page with misleading counts', async () => {
  for (const totals of [undefined, { operations: 22, failedItems: 1 }]) {
    const app = setup({ historyList: () => ({ ok: true, rows: [op], total: 21, totals }) });
    await app.model.list();
    assert.equal(app.view.rows[0], op);
    assert.equal(app.view.total, 21);
    assert.equal(app.view.totals, undefined);
    assert.equal(app.view.busy, false);
  }
});

test('历史目录按上传来源选择文案，不把未知原目录或固定 ID 当作根目录', () => {
  const { destinationLabel } = entry.factory();
  const label = destination => destinationLabel(destination, key => key);
  assert.equal(label({ source: 'existing' }), 'keepFolder');
  assert.equal(label({ source: 'existing', path: '订单/列表' }), 'keepFolder · 订单/列表');
  assert.equal(label({ source: 'fixed', folderId: 1234 }), 'fixedFolder 1234');
  assert.equal(label({ source: 'root' }), 'confirmedRoot');
  assert.equal(label({ source: 'manual' }), 'manualRoot');
  assert.equal(label({ source: 'manual', path: '订单/列表' }), 'manualFolder · 订单/列表');
  for (const [source, reason] of [['sibling', 'samePath'], ['controller', 'sameController'], ['prefix', 'sharedPrefix'],
    ['hierarchy', 'folderHierarchy'], ['mapping', 'folderMapping'], ['previous', 'previousFolder']]) {
    assert.equal(label({ source, path: 'Shop/Users' }), `suggestedFolder · Shop/Users · ${reason}`);
  }
});

test('endpoint search includes rows beyond the display limit and composes with the original result', () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ endpointId: `GET /v1/items/${i}`, result: 'success' }));
  items.push({ endpointId: 'POST /商品', result: 'uncertain' });
  const { filterItems, itemPage } = entry.factory();
  assert.equal(filterItems(items, '  post /商品  ', 'uncertain')[0], items.at(-1));
  assert.equal(filterItems(items, '商品', 'success').length, 0);
  assert.equal(filterItems(items, 'items/99', '')[0], items[99]);
  assert.equal(filterItems(items, '', '').length, 101);
  const end = itemPage(items, '', '', 6, 20);
  assert.equal(end.total, 101);
  assert.equal(end.rows[0], items.at(-1));
  const filtered = itemPage(items, 'items', 'success', 2, 50);
  assert.equal(filtered.total, 100);
  assert.deepEqual(filtered.rows, items.slice(50, 100));
  assert.equal(itemPage(items, '商品', 'uncertain', 6, 20).page, 1);
});

test('clear resets dates, summary and consent even when applied from a filtered page', async () => {
  const app = setup({ historyClear: () => ({ ok: true }),
    historyList: () => ({ ok: true, rows: [op], total: 21, totals: { operations: 21, failedItems: 3 } }) });
  await app.model.list({ range: 'day', status: 'failed' });
  await app.model.list({ page: 2 });
  assert.equal(app.view.totals.failedItems, 3);
  app.model.confirm(true);
  await app.model.clear();
  assert.equal(app.view.page, 1);
  assert.equal(app.view.status, '');
  assert.equal(app.view.range, '');
  assert.equal(app.view.from, null);
  assert.equal(app.view.totals, null);
  assert.equal(app.view.confirming, false);
  assert.deepEqual(app.calls.at(-1), { method: 'historyClear', ...target, confirm: true });
});

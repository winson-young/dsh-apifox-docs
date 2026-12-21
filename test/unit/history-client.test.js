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

test('history filters, paging and refresh retain the session, scope and binding, without carrying stale cursors', async () => {
  const app = setup();
  await app.model.list({ status: 'partial', kind: 'delete' });
  assert.equal(app.view.corrupt, true);
  assert.equal(app.view.warning, 'HISTORY_WRITE_FAILED');
  assert.equal(app.view.total, 21);
  await app.model.list({ cursors: [app.view.nextCursor] });
  assert.deepEqual(app.calls[1], { method: 'historyList', ...target, status: ['partial'], kind: ['delete'], cursor: 'next' });
  await app.model.list({ status: '' });
  assert.deepEqual(app.calls[2], { method: 'historyList', ...target, status: [], kind: ['delete'] });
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

test('relative dates stay anchored across pages and all-page totals use the same filters without a cursor', async () => {
  const totals = { operations: 21, failedItems: 11, succeededItems: 18, uncertainItems: 0 };
  const app = setup({ historySummarize: () => ({ ok: true, ...totals }) });
  const start = Date.now();
  await app.model.list({ kind: 'sync', status: 'partial', range: 'week' });
  const from = app.view.from;
  const anchor = Date.parse(from) + 7 * 86400000;
  assert.ok(anchor >= start && anchor <= Date.now());
  const args = { ...target, kind: ['sync'], status: ['partial'], from };
  assert.deepEqual(app.calls[0], { method: 'historyList', ...args });
  assert.deepEqual(app.calls[1], { method: 'historySummarize', ...args });
  assert.equal(app.view.totals.failedItems, 11);
  await app.model.list({ cursors: [app.view.nextCursor] });
  assert.deepEqual(app.calls[2], { method: 'historyList', ...args, cursor: 'next' });
  assert.deepEqual(app.calls[3], app.calls[1]);
  await app.model.list({ kind: '', status: '', range: '' });
  assert.deepEqual(app.calls[4], { method: 'historyList', ...target, kind: [], status: [] });
  assert.equal(app.view.cursors.length, 0);
});

test('single-page totals need no second read, and completed operations refresh their list once', async () => {
  const running = { ...op, status: 'running', summary: { selected: 1, succeeded: 0, failed: 0, uncertain: 0 } };
  const done = { ...running, status: 'success', summary: { ...running.summary, succeeded: 1 } };
  let row = running;
  const app = setup({ historyList: () => ({ ok: true, rows: [row], total: 1 }), historyDetail: () => ({ ok: true, operation: done }) });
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

test('unavailable or out-of-date totals never replace a matching page with misleading counts', async () => {
  for (const summary of [{ ok: false, code: 'STORAGE_ERROR' }, { ok: true, operations: 22, failedItems: 1 }]) {
    const app = setup({ historySummarize: () => summary });
    await app.model.list();
    assert.equal(app.view.rows[0], op);
    assert.equal(app.view.total, 21);
    assert.equal(app.view.totals, undefined);
    assert.equal(app.view.busy, false);
  }
});

test('endpoint search includes rows beyond the display limit and composes with the original result', () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ endpointId: `GET /v1/items/${i}`, result: 'success' }));
  items.push({ endpointId: 'POST /商品', result: 'uncertain' });
  const { filterItems } = entry.factory();
  assert.equal(filterItems(items, '  post /商品  ', 'uncertain')[0], items.at(-1));
  assert.equal(filterItems(items, '商品', 'success').length, 0);
  assert.equal(filterItems(items, 'items/99', '')[0], items[99]);
  assert.equal(filterItems(items, '', '').length, 101);
});

test('clear resets dates, summary and consent even when applied from a filtered page', async () => {
  const app = setup({ historyClear: () => ({ ok: true }), historySummarize: () => ({ ok: true, operations: 21, failedItems: 3 }) });
  await app.model.list({ range: 'day', status: 'failed' });
  app.model.confirm(true);
  await app.model.clear();
  assert.equal(app.view.status, '');
  assert.equal(app.view.range, '');
  assert.equal(app.view.from, null);
  assert.equal(app.view.totals, null);
  assert.equal(app.view.confirming, false);
  assert.deepEqual(app.calls.at(-1), { method: 'historyClear', ...target, confirm: true });
});

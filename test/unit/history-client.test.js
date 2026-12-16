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

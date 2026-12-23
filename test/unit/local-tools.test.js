import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerTools } from '../../lib/tools.js';

function tool(localRequest) {
  const registered = new Map();
  const ctx = { tools: { register: (item) => registered.set(item.name, item) } };
  registerTools(ctx, null, null, null, null, null, assert.fail, assert.fail, { localRequest });
  return registered.get('apifox_docs_local_changes');
}

test('历史工具传递目标页偏移和每页条数，仍支持后续游标', async () => {
  const registered = new Map();
  const ctx = { tools: { register: (item) => registered.set(item.name, item) } };
  const historyRequest = (method, args) => ({ method, args });
  registerTools(ctx, null, null, null, null, null, assert.fail, assert.fail, { historyRequest });
  const history = registered.get('apifox_docs_history');
  for (const args of [{ action: 'list', offset: 780, limit: 20 }, { action: 'list', cursor: 'next' }]) {
    assert.deepEqual(await history.execute(args, {}), { method: 'historyList', args });
  }
});

const row = { id: 'GET /keys', version: 'a'.repeat(64) };
const version = 'b'.repeat(64);

test('工具默认只查列表；只有显式指定条目及其版本才能处理，过期不重试', async () => {
  const calls = [];
  const local = tool((...args) => { calls.push(args); return { ok: false, code: 'PLAN_CHANGED' }; });
  const exec = { agent: { session: { header: { id: 'one', cwd: process.cwd() } } } };
  const page = { query: '/keys', method: 'GET', kind: 'reviewRequired', issue: 'paramsUnknown', offset: 5, limit: 10, expectedVersion: version };
  for (const [args, method, params] of [[{}, 'localList', {}], [{ action: 'list', ...page }, 'localList', page],
    [{ action: 'detail', ...row }, 'localDetail', row], [{ action: 'dismiss', ...row }, 'localDismiss', row]]) {
    assert.deepEqual(await local.execute(args, exec), { ok: false, code: 'PLAN_CHANGED' });
    assert.deepEqual(calls.splice(0), [[method, params, exec]]);
  }
  for (const args of [{ query: 'x'.repeat(201) }, { method: 'Get' }, { root: '..' }, { offset: -1 }, { action: 'detail', id: row.id }, { action: 'dismiss', version },
    { action: 'dismiss', ...row, sessionId: 'other' }, { action: 'dismiss', ...row, projectId: 1 }, row]) {
    assert.equal((await local.execute(args, exec)).code, 'INVALID_TARGET');
  }
  await assert.rejects(local.execute({ action: 'delete', ...row }, exec), /action/);
  assert.equal(calls.length, 0);
});

test('列表按 UTF-8 字节分页，无丢失、重复或版本截断；完整详情不落盘', async () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ ...row, id: 'GET /' + i, reasons: ['核对'.repeat(50)] }));
  const details = Array.from({ length: 6 }, (_, i) => ({ path: 'query.field' + i, operation: 'added' }));
  const local = tool((method, { offset = 0 }) => method === 'localList'
    ? { ok: true, version, total: items.length, operations: items.length, items: items.slice(offset) }
    : { ok: true, ...row, details, currentContract: { description: '长'.repeat(2000) } });
  const received = [];
  while (received.length < items.length) {
    const page = await local.execute({ offset: received.length, expectedVersion: version });
    assert.ok(page.items.length > 0 && Buffer.byteLength(JSON.stringify(page)) <= 4096);
    received.push(...page.items);
    assert.equal(page.nextOffset, received.length < items.length ? received.length : undefined);
    assert.equal(page.version, version);
  }
  assert.deepEqual(received, items);
  const detail = await local.execute({ action: 'detail', ...row });
  assert.equal(detail.truncated, true);
  assert.deepEqual(detail.details, details);
  assert.equal(detail.currentContract, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(detail)) <= 4096);
});

test('单条数据超限时保留完整操作目标，否则明确省略，并能继续翻页', async () => {
  const items = [{ ...row, reasons: ['超'.repeat(1500)] }, { ...row, id: 'GET /' + '长'.repeat(1500) }, row];
  const local = tool((_, { offset = 0 }) => ({ ok: true, total: 3, operations: 7, version, items: items.slice(offset) }));
  const first = await local.execute({});
  assert.equal(first.items[0].id, row.id);
  assert.equal(first.items[0].version, row.version);
  assert.equal(first.nextOffset, 1);
  const second = await local.execute({ offset: first.nextOffset, expectedVersion: version });
  assert.deepEqual(second.items, []);
  assert.equal(second.omitted, 1);
  assert.equal(second.nextOffset, 2);
  assert.ok(Buffer.byteLength(JSON.stringify(second)) <= 4096);
  items[2] = items[0];
  const last = await local.execute({ offset: second.nextOffset, expectedVersion: version });
  assert.equal(last.nextOffset, undefined);
});

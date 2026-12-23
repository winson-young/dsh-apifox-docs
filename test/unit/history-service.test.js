import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';
import { makeOperation } from '../../lib/history/operation.js';
import { createHistory } from '../../lib/history/service.js';
import { createHistoryStore } from '../../lib/history/store.js';
import { withStore } from '../../lib/sqlite.js';

const sessionId = 'private-session';
const endpointId = 'POST /orders';
const input = { sessionId, kind: 'sync', scopeKey: 'a'.repeat(24), target: { projectId: 12, projectName: '订单', branchName: 'main' },
  items: [{ endpointId, action: 'create', destination: { source: 'root' }, fingerprintAfter: 'deadbeef', request: 'private-body' }] };

async function fixture(t) {
  const storageHome = await mkdtemp(join(tmpdir(), 'history-service-'));
  t.after(() => rm(storageHome, { recursive: true, force: true, maxRetries: 3 }));
  const store = createHistoryStore({ storageHome });
  const time = Date.now();
  const history = createHistory({ storageHome, store, now: () => time });
  const identity = { key: input.scopeKey, projectRoot: storageHome, projectId: 12, mode: 'path' };
  const query = (method, args = {}) => history.query(method, { sessionId, ...args }, identity);
  return { storageHome, identity, store, history, query };
}

test('每项保留上传前选定的目录及来源，结算、重启和核实均不改写', async t => {
  const { storageHome, history, identity } = await fixture(t);
  const destinations = [
    { source: 'existing' }, { source: 'existing', path: '订单/历史' },
    ...['sibling', 'controller', 'prefix', 'hierarchy', 'mapping', 'previous'].map(source => ({ source, path: `订单/${source}` })),
    { source: 'fixed', folderId: 42 }, { source: 'root' },
  ];
  const items = destinations.map((destination, i) => ({ endpointId: `GET /orders/${i}`, destination }));
  const op = await history.begin({ ...input, items });
  const changed = items.map(({ endpointId }) => ({ endpointId, result: 'uncertain', destination: { source: 'root' } }));
  await op.progress({ items: changed });
  assert.equal(await op.finish({ items: changed }), true);
  const peer = createHistory({ storageHome });
  for (const method of ['historyDetail', 'historyVerify']) {
    const result = await peer.query(method, { sessionId, operationId: op.operationId }, identity);
    assert.deepEqual(result.operation.items.map(item => item.destination), destinations);
    if (method === 'historyVerify') assert.equal(result.verification.status, 'still-unknown');
  }
});

test('仅上传操作要求目录；拒绝伪造来源、冲突参数及无效目录', () => {
  const build = (kind, destination) => makeOperation({ ...input, kind, items: [{ endpointId, destination }] });
  for (const kind of ['first-publish', 'sync', 'retry']) {
    assert.throws(() => build(kind), TypeError);
    assert.deepEqual(build(kind, { source: 'root' }).items[0].destination, { source: 'root' });
  }
  for (const kind of ['delete', 'ignore', 'unignore']) assert.equal(build(kind).items[0].destination, undefined);
  for (const destination of [
    { source: 'unknown', path: 'test' }, { source: 'root', path: 'test' }, { source: 'root', folderId: 42 },
    { source: 'existing', folderId: 42 }, { source: 'prefix', path: 'test', folderId: 42 },
    { source: 'mapping', folderId: 42 }, { source: 'hierarchy' }, { source: 'mapping', path: ' ' },
    { source: 'fixed', folderId: 42, path: 'test' }, { source: 'sibling' }, { source: 'previous', path: ' ' },
    { source: 'controller', path: 'a\x00b' }, { source: 'existing', path: 'a'.repeat(513) },
    ...[undefined, 0, 1.5, '42', Number.MAX_SAFE_INTEGER + 1].map(folderId => ({ source: 'fixed', folderId })),
  ]) assert.throws(() => build('sync', destination), TypeError);
});

test('相同时间的记录按编号稳定翻页，筛选统计与逐项结果相符', async (t) => {
  const { history, query } = await fixture(t);
  for (const result of ['success', 'uncertain', 'failed', 'success']) {
    const op = await history.begin(input);
    await op.finish({ items: [{ endpointId, result }] });
  }
  const page = await query('historyList', { limit: 2 });
  const rest = await query('historyList', { limit: 2, cursor: page.nextCursor });
  assert.equal(new Set([...page.rows, ...rest.rows].map((r) => r.operationId)).size, 4);
  assert.equal(rest.nextCursor, null);
  assert.equal(page.rows[0].items, undefined);
  assert.equal((await query('historyList', { kind: ['sync'], status: ['success'] })).total, 2);
  assert.equal((await query('historyList', { cursor: 'bad' })).ok, false);
  assert.equal((await query('historyList', { limit: 0 })).ok, false);
  assert.equal((await query('historyList', { status: ['foo'] })).ok, false);
  assert.equal((await query('historyList', { from: '3000-01-01' })).total, 0);
  const totals = await query('historySummarize');
  assert.equal(totals.succeededItems, 2);
  assert.equal(totals.failedItems, 1);
  assert.equal(totals.uncertainItems, 1);
});

test('历史偏移直达以筛选后的会话记录为准，汇总取同一快照并可续用游标', async (t) => {
  const { history, query } = await fixture(t);
  for (const result of ['success', 'failed', 'success', 'success', 'success']) {
    const op = await history.begin(input);
    await op.finish({ items: [{ endpointId, result }] });
  }
  const other = await history.begin({ ...input, sessionId: 'another' });
  await other.finish({ items: [{ endpointId, result: 'success' }] });
  const filters = { kind: ['sync'], status: ['success'] };
  const all = await query('historyList', filters);
  assert.equal(all.total, 4);
  assert.equal(all.totals, undefined);
  const jump = await query('historyList', { ...filters, offset: 2, limit: 1 });
  assert.equal(jump.total, 4);
  assert.deepEqual(jump.rows, all.rows.slice(2, 3));
  assert.deepEqual(jump.totals, { operations: 4, succeededItems: 4, failedItems: 0, uncertainItems: 0 });
  const last = await query('historyList', { ...filters, cursor: jump.nextCursor, limit: 1 });
  assert.deepEqual(last.rows, all.rows.slice(3));
  assert.equal(last.nextCursor, null);
  const end = await query('historyList', { ...filters, offset: 4, limit: 100 });
  assert.deepEqual(end.rows, []);
  assert.equal(end.nextCursor, null);
  for (const offset of [-1, 0.5, null, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await query('historyList', { offset })).code, 'INVALID_TARGET');
  }
  assert.equal((await query('historyList', { offset: 0, cursor: jump.nextCursor })).code, 'INVALID_TARGET');
  assert.equal((await query('historyList', { offset: 1, limit: 101 })).code, 'INVALID_TARGET');
});

test('核实只采信相同操作编号与指纹，保留原始结果且不改基线', async (t) => {
  const { history, identity, query, storageHome } = await fixture(t);
  for (const expected of ['confirmed', 'failed']) {
    const op = await history.begin(input);
    await op.finish({ items: [{ endpointId, result: 'uncertain' }] });
    const verify = () => query('historyVerify', { operationId: op.operationId });
    const baseline = createBaseline(identity);
    baseline.confirmations[endpointId] = { operationId: 'f'.repeat(8) + '-1234-1234-1234-123456789012',
      fingerprint: 'deadbeef', contract: {}, confirmedAt: baseline.createdAt };
    const persist = () => withBaseline(identity, { storageHome }, ({ save }) => save(baseline));
    await persist();
    assert.equal((await verify()).verification.status, 'still-unknown');
    if (expected === 'confirmed') baseline.confirmations[endpointId].operationId = op.operationId;
    else baseline.attempts[endpointId] = { fingerprint: 'deadbeef', operationId: op.operationId, at: baseline.createdAt, code: 'IMPORT_FAILED' };
    await persist();
    assert.equal((await verify()).verification.status, expected);
    const { operation } = await query('historyDetail', { operationId: op.operationId });
    assert.equal(operation.status, 'uncertain');
    assert.equal(operation.verification.status, expected);
    assert.deepEqual((await readBaseline(identity, { storageHome })).baseline, baseline);
  }
});

test('直传历史在其他宿主也显示运行中并拒绝清空，完成后解除保护', async t => {
  const { storageHome, history, identity } = await fixture(t);
  const peer = createHistory({ storageHome });
  const op = await history.begin(input);
  const args = { sessionId, operationId: op.operationId, confirm: true };
  const detail = async () => (await peer.query('historyDetail', args, identity)).operation;
  assert.equal((await detail()).status, 'running');
  assert.equal((await peer.query('historyClear', args, identity)).code, 'SYNC_BUSY');
  assert.equal((await detail()).status, 'running');
  await op.finish({ items: [{ endpointId, result: 'success' }] });
  assert.equal((await detail()).status, 'success');
  assert.equal((await peer.query('historyClear', args, identity)).ok, true);
});

test('历史写入故障可补录，敏感字段和异常信息不进入记录', async (t) => {
  const { storageHome, store, history, query } = await fixture(t);
  const original = store.put;
  store.put = async () => { throw new Error('disk full'); };
  const op = await history.begin({ ...input, token: 'example-private-key',
    items: [{ ...input.items[0], destination: { source: 'controller', path: '订单/example-private-key/af_private/token=private', extra: 'private-data' } }],
    target: { ...input.target, projectName: 'example-private-key', headers: 'private-headers' } });
  assert.equal(await op.finish({ code: 'private-details', items: [{ endpointId, result: 'failed', code: 'private-code' }] }), false);
  assert.ok((await query('historyList')).warning);
  store.put = original;
  const detail = await query('historyDetail', { operationId: op.operationId });
  assert.equal(detail.operation.status, 'failed');
  assert.deepEqual(detail.operation.items[0].destination, { source: 'controller', path: '订单/[redacted]/[redacted]/[redacted]' });
  assert.doesNotMatch(JSON.stringify(detail), /private/);
  const value = withStore(storageHome, false, db => db.get('history', db.list('history')[0].key).value);
  assert.doesNotMatch(value, /private|disk full/);
});

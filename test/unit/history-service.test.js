import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';
import { createHistory } from '../../lib/history/service.js';
import { createHistoryStore } from '../../lib/history/store.js';
import { withStore } from '../../lib/sqlite.js';

const sessionId = 'private-session';
const endpointId = 'POST /orders';
const input = { sessionId, kind: 'sync', scopeKey: 'a'.repeat(24), target: { projectId: 12, projectName: '订单', branchName: 'main' },
  items: [{ endpointId, action: 'create', fingerprintAfter: 'deadbeef', request: 'private-body' }] };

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

test('历史写入故障可补录，敏感字段和异常信息不进入记录', async (t) => {
  const { storageHome, store, history, query } = await fixture(t);
  const original = store.put;
  store.put = async () => { throw new Error('disk full'); };
  const op = await history.begin({ ...input, token: 'example-private-key',
    target: { ...input.target, projectName: 'example-private-key', headers: 'private-headers' } });
  assert.equal(await op.finish({ code: 'private-details', items: [{ endpointId, result: 'failed', code: 'private-code' }] }), false);
  assert.ok((await query('historyList')).warning);
  store.put = original;
  const detail = await query('historyDetail', { operationId: op.operationId });
  assert.equal(detail.operation.status, 'failed');
  assert.doesNotMatch(JSON.stringify(detail), /private/);
  const value = withStore(storageHome, false, db => db.get('history', db.list('history')[0].key).value);
  assert.doesNotMatch(value, /private|disk full/);
});

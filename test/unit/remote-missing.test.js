import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';
import { diffEndpoints } from '../../lib/diff.js';
import { project } from '../../lib/endpoint-state/projector.js';
import { fingerprintEndpoint, reviewDigest } from '../../lib/fingerprint.js';

const identity = { key: 'missing', projectRoot: '/sample', mode: 'path' };
const id = 'GET /books';
const endpoint = { id, path: '/books', method: 'GET', confidence: 'certain' };
const reason = 'Apifox 中已找不到此接口，可重新同步';

function ledger(item = endpoint) {
  const baseline = createBaseline(identity);
  const snapshot = fingerprintEndpoint(item);
  baseline.meta.initialIds = [id];
  baseline.endpoints[id] = { ...snapshot, confidence: item.confidence };
  baseline.confirmations[id] = { ...snapshot, confirmedAt: baseline.createdAt, remoteMissing: true,
    folderPath: '业务/图书', ...(item.reviewable && { reviewDigest: reviewDigest(item, snapshot.contract) }) };
  return baseline;
}

test('确认记录仅在远端缺失或有目录时写入对应字段，并校验标记和目录长度', async (t) => {
  const storageHome = await realpath(await mkdtemp(join(tmpdir(), 'apifox-missing-')));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const baseline = ledger();
  const save = () => withBaseline(identity, { storageHome }, (tx) => tx.save(baseline));
  const original = { ...fingerprintEndpoint(endpoint), confirmedAt: baseline.createdAt };
  for (const fields of [{}, { folderPath: '图'.repeat(512) }, { remoteMissing: true }, baseline.confirmations[id]]) {
    baseline.confirmations[id] = { ...original, ...fields };
    await save();
    assert.deepEqual(await readBaseline(identity, { storageHome }), { baseline });
  }
  for (const fields of [{ remoteMissing: false }, { remoteMissing: 'true' }, { folderPath: 1 },
    { folderPath: '' }, { folderPath: '  ' }, { folderPath: 'a'.repeat(513) }]) {
    baseline.confirmations[id] = { ...original, ...fields };
    await assert.rejects(save(), /基线接口记录无效/);
  }
});

test('远端缺失的初始接口按新增待处理，保留历史且不计入默认安全选择', () => {
  const baseline = ledger();
  const before = structuredClone(baseline);
  for (const item of [endpoint, { ...endpoint, summary: '已编辑' }]) {
    const { changes, projection, counts } = diffEndpoints([item], baseline);
    const row = projection.byId.get(id);
    assert.deepEqual([row.state, row.underlyingKind, row.reasonCode], ['added', 'added', 'REMOTE_MISSING']);
    assert.equal(row.previous.folderPath, '业务/图书');
    assert.equal(changes[0].previousFingerprint, before.confirmations[id].fingerprint);
    assert.deepEqual(changes[0].reasons, [reason]);
    for (const values of [counts, projection.operationCounts]) {
      assert.deepEqual([values.added, values.pending, values.safe], [1, 1, 0]);
    }
  }
  assert.deepEqual(baseline, before);
});

test('人工确认过的接口远端缺失时须再次人工确认，并保留诊断', () => {
  const item = { ...endpoint, confidence: 'uncertain', reviewable: true, notes: ['响应需确认'] };
  const baseline = ledger(item);
  const { changes, projection } = diffEndpoints([item], baseline, { includeUncertain: true });
  assert.equal(changes[0].kind, 'uncertain');
  assert.equal(projection.byId.get(id).reviewable, true);
  assert.deepEqual(changes[0].reasons, [reason, ...item.notes]);
  delete baseline.confirmations[id].remoteMissing;
  assert.equal(project({ baseline, currentScan: [item] }).byId.get(id).state, 'synced');
});

test('重复路由、忽略和失败优先于缺失提示', () => {
  const baseline = ledger();
  const { fingerprint } = baseline.confirmations[id];
  const row = (...currentScan) => project({ baseline, currentScan }).byId.get(id);
  baseline.attempts[id] = { fingerprint, code: 'SYNC_FAILED' };
  assert.equal(row(endpoint).state, 'failed');
  baseline.ignores[id] = { fingerprint };
  assert.equal(row(endpoint).state, 'ignored');
  assert.equal(row(endpoint, endpoint).reasonCode, 'DUPLICATE_ROUTE');
  baseline.attempts[id].code = 'REMOTE_MISMATCH';
  assert.equal(row(endpoint).reasonCode, 'REMOTE_MISMATCH');
});

test('本地与远端都不存在时无需再删除，部分扫描也不生成删除操作', () => {
  const baseline = ledger();
  assert.deepEqual(diffEndpoints([], baseline).changes, []);
  baseline.ignores[id] = { fingerprint: `removed:${baseline.confirmations[id].fingerprint}` };
  assert.equal(project({ baseline, currentScan: [] }).items.length, 0);
  assert.equal(project({ baseline, currentScan: [], completeness: false }).byId.get(id).state, 'uncertain');
  assert.ok(baseline.confirmations[id].remoteMissing);
});

test('远端最后一种方法消失后整条路径只计一次，所有方法都需要显式选择', () => {
  const baseline = ledger();
  const post = { ...endpoint, id: 'POST /books', method: 'POST' };
  const review = { ...endpoint, id: 'PATCH /books', method: 'PATCH', confidence: 'uncertain', reviewable: true, notes: ['需复核'] };
  const before = structuredClone(baseline);
  for (const scan of [[post, endpoint, review], [review, post]]) {
    const { projection, counts, changes, summary } = diffEndpoints(scan, baseline, { includeUncertain: true });
    assert.deepEqual([counts.total, counts.pending, counts.added, counts.safe, summary.total], [1, 1, 1, 0, 1]);
    assert.equal(projection.operationCounts.safe, 0);
    assert.equal(projection.items.length, scan.length);
    assert.ok(projection.items.every((item) => item.previous?.remoteMissing));
    assert.equal(projection.byId.get(review.id).reviewable, true);
    assert.deepEqual(changes.find((item) => item.id === review.id).reasons, [reason, ...review.notes]);
    assert.deepEqual(changes.find((item) => item.id === post.id).reasons, [reason]);
    assert.equal(projection.byId.get(post.id).previous.contract, undefined);
  }
  assert.deepEqual(baseline, before);
  baseline.confirmations[post.id] = { ...fingerprintEndpoint(post), confirmedAt: baseline.createdAt };
  const restored = diffEndpoints([endpoint, post, review], baseline, { includeUncertain: true });
  assert.deepEqual(restored.changes, []);
  assert.equal(restored.counts.synced, 1);
  assert.equal(restored.projection.items[0].id, post.id);
});

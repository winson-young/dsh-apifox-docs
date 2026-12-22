import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';
import { applyIgnore } from '../../lib/changes/ignore.js';
import { diffEndpoints } from '../../lib/diff.js';
import { snapshot } from '../../lib/ledger.js';

const endpoint = (path) => ({ id: `GET ${path}`, method: 'GET', path, confidence: 'certain' });
const added = endpoint('/新增');
const removed = endpoint('/gone');
const selected = [added, removed].map(({ id }) => ({ id, version: 'v1' }));
const stale = { code: 'PLAN_CHANGED' };

async function fixture(t) {
  const storageHome = await realpath(await mkdtemp(join(tmpdir(), 'apifox-ignore-')));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const identity = { key: 'ignore', mode: 'path', projectRoot: storageHome };
  const initial = createBaseline(identity);
  initial.meta.hasPublished = true;
  initial.endpoints[removed.id] = snapshot(removed);
  const { fingerprint, contract } = initial.endpoints[removed.id];
  initial.confirmations[removed.id] = { fingerprint, contract, confirmedAt: initial.createdAt };
  await withBaseline(identity, { storageHome }, ({ save }) => save(initial));
  const load = async () => (await readBaseline(identity, { storageHome })).baseline;
  const scan = { endpoints: [added], complete: true, sourceComplete: true };
  const args = { action: 'ignore', selected, storageHome, identity, scan, baseline: await load() };
  return { args, load };
}

test('混合忽略新增和删除，原样恢复时删除忽略过期，手动解除后重新提示', async (t) => {
  const { args, load } = await fixture(t);
  assert.deepEqual(await applyIgnore(args), { ok: true, changed: 2 });
  const baseline = await load();
  assert.equal(diffEndpoints([added], baseline).summary.total, 0);
  assert.deepEqual(baseline.endpoints, args.baseline.endpoints);
  assert.equal(baseline.ignores[removed.id].fingerprint, `removed:${snapshot(removed).fingerprint}`);
  assert.deepEqual(diffEndpoints([added, removed], baseline).expiredIgnores, [removed.id]);
  await applyIgnore({ ...args, baseline, action: 'unignore' });
  const next = await load();
  assert.deepEqual(next.attempts, {});
  const { summary } = diffEndpoints([added], next);
  assert.equal(summary.added, 1);
  assert.equal(summary.removed, 1);
});

test('忽略失败项不改写尝试记录，解除时恢复当前失败状态', async (t) => {
  const { args, load } = await fixture(t);
  await withBaseline(args.identity, args, async ({ baseline, save }) => {
    baseline.attempts[removed.id] = { fingerprint: `removed:${baseline.confirmations[removed.id].fingerprint}`,
      at: baseline.createdAt, code: 'DELETE_FAILED' };
    await save(baseline);
  });
  const before = await load();
  await applyIgnore({ ...args, baseline: before });
  const hidden = await load();
  assert.equal(diffEndpoints([added], hidden).counts.pending, 0);
  await applyIgnore({ ...args, baseline: hidden, action: 'unignore' });
  const restored = await load();
  assert.deepEqual(restored.attempts, before.attempts);
  const { counts } = diffEndpoints([added], restored);
  assert.equal(counts.failed, 1);
  assert.equal(counts.removed, 0);
  assert.equal(counts.pending, 2);
});

test('已选接口并发更新使整批失效，未选接口的新记录不被覆盖', async (t) => {
  const { args, load } = await fixture(t);
  await withBaseline(args.identity, args, async ({ baseline, save }) => {
    baseline.attempts[removed.id] = { fingerprint: 'abc', at: baseline.createdAt, code: 'FAILED' };
    await save(baseline);
  });
  const current = await load();
  await assert.rejects(applyIgnore(args), stale);
  assert.deepEqual(await load(), current);
  await applyIgnore({ ...args, selected: selected.slice(0, 1) });
  assert.deepEqual((await load()).attempts, current.attempts);
});

test('扫描不完整、绑定提交前失效或解除混入未忽略接口均不部分写入', async (t) => {
  const { args, load } = await fixture(t);
  await assert.rejects(applyIgnore({ ...args, scan: { ...args.scan, complete: false } }), stale);
  let checks = 0;
  await assert.rejects(applyIgnore({ ...args, isCurrent: () => ++checks < 2 }), stale);
  assert.deepEqual(await load(), args.baseline);
  await applyIgnore({ ...args, selected: selected.slice(0, 1) });
  const baseline = await load();
  await assert.rejects(applyIgnore({ ...args, baseline, action: 'unignore' }), stale);
  assert.deepEqual(await load(), baseline);
});

test('无效选择、重复选择及取消不会更新账本', async (t) => {
  const { args, load } = await fixture(t);
  for (const items of [[], [null], [selected[0], selected[0]]]) {
    await assert.rejects(applyIgnore({ ...args, selected: items }), stale);
  }
  await assert.rejects(applyIgnore({ ...args, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(await load(), args.baseline);
});

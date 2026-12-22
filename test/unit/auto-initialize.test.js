import assert from 'node:assert/strict';
import { withStore } from '../../lib/sqlite.js';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initialize } from '../../lib/auto/initialize.js';
import { runDiff } from '../../lib/baseline-tools.js';
import { resolvePreviewConfig } from '../../lib/config.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';
import { scanProject } from '../../lib/scan.js';

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'apifox-auto-init-'));
  t.after(() => rm(base, { force: true, recursive: true }));
  const workspace = join(base, 'workspace');
  const storageHome = join(base, 'home');
  const root = 'backend';
  const source = join(workspace, root);
  await mkdir(storageHome);
  await cp(fileURLToPath(new URL('../fixtures/laravel-basic', import.meta.url)), source, { recursive: true });
  const config = { ...resolvePreviewConfig(), projectId: 42 };
  const { key } = await resolveBaselineIdentity(source, config);
  const snapshot = () => withStore(storageHome, false, store => store.get('baselines', key));
  const exec = { agent: { session: { header: { cwd: workspace } } } };
  return { storageHome, workspace, root, config, key, snapshot, route: join(source, 'routes/api.php'),
    init: (opts = {}) => initialize({ workspace, root, config, storageHome, ...opts }),
    diff: () => runDiff({ root }, config, exec, { storageHome }),
  };
}

test('旧文件不会被导入，也不会参与首次基线或覆盖当前项目', async t => {
  const p = await fixture(t);
  const dir = join(p.storageHome, '.dsh', 'apifox-docs', 'baselines');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${p.key}.json`), 'broken');
  assert.equal((await p.init()).initialized, true);
  assert.deepEqual(JSON.parse(p.snapshot().value).confirmations, {});
});

test('仅有可靠路由的部分契约时允许初始化并纳入首次发布，扫描仍标记不确定', async (t) => {
  const p = await fixture(t);
  const scan = await scanProject({ workspace: p.workspace, root: p.root, withBaselineCoverage: true });
  scan.endpoints = scan.endpoints.filter((item) => item.reviewable);
  assert.deepEqual(scan.endpoints.map(item => item.id), ['GET /api/v1/reports/lookup']);
  const result = await p.init({ scanShared: async () => scan });
  assert.equal(scan.endpoints[0].confidence, 'uncertain');
  assert.equal(result.counts.uncertain, 0);
  assert.equal(result.counts.unpublished, 1);
  assert.deepEqual((await p.init()).counts, result.counts);
});

test('仅有可人工确认但缺少诊断码的扫描结果时允许初始化，不纳入首次发布', async (t) => {
  const p = await fixture(t);
  const scan = await scanProject({ workspace: p.workspace, root: p.root, withBaselineCoverage: true });
  scan.endpoints = scan.endpoints.filter(item => item.reviewable);
  delete scan.endpoints[0].diagnosticCodes;
  const result = await p.init({ scanShared: async () => scan });
  assert.equal(result.counts.uncertain, 1);
  assert.equal(result.counts.unpublished, 0);
});

test('共享快照用于首次初始化，已建基准不再请求解析，错目录或分支不落盘', async (t) => {
  const p = await fixture(t);
  const scan = await scanProject({ workspace: p.workspace, root: p.root, withBaselineCoverage: true });
  for (const invalid of [{ ...scan, branch: 'wrong' }, { ...scan, projectRoot: p.workspace }]) {
    await assert.rejects(p.init({ scanShared: async () => invalid }), { code: 'PROJECT_CHANGED' });
    assert.equal(p.snapshot(), undefined);
  }
  await writeFile(p.route, '<?php');
  const scanShared = t.mock.fn(async ({ projectRoot, config }) => {
    assert.equal(projectRoot, scan.projectRoot);
    assert.equal(config, p.config);
    return scan;
  });
  assert.equal((await p.init({ scanShared })).counts.unpublished, 5);
  assert.equal((await p.init({ scanShared })).initialized, false);
  assert.equal(scanShared.mock.callCount(), 1);
});

test('自动建库和手动差异并发时只提交一次，重开不刷新记录或依赖源码和网络', async (t) => {
  const p = await fixture(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request'); });
  const results = await Promise.all([p.init(), p.init(), p.diff()]);
  assert.equal(results.filter((item) => item.initialized).length, 1);
  assert.equal(results[2].ok, true);
  const { value: bytes, revision } = p.snapshot();
  const entries = Object.values(JSON.parse(bytes).endpoints);
  assert.equal(entries.length, 10);
  assert.ok(entries.every((entry) => !('status' in entry) && !('syncedAt' in entry)));
  assert.deepEqual(JSON.parse(bytes).confirmations, {});
  assert.equal(JSON.parse(bytes).meta.initialized, true);
  await writeFile(p.route, '<?php function broken( {');
  const reused = await p.init();
  assert.equal(reused.initialized, false);
  assert.equal(reused.counts.unpublished, 5);
  assert.equal(reused.counts.synced, 0);
  assert.equal(reused.counts.pending, 5);
  assert.equal(p.snapshot().value, bytes);
  assert.equal(p.snapshot().revision, revision);
  assert.equal(fetch.mock.callCount(), 0);
});

test('损坏基准不会被自动或手动首建覆盖', async (t) => {
  const p = await fixture(t);
  withStore(p.storageHome, true, store => store.put('baselines', p.key, 'broken'));
  await assert.rejects(p.init(), { code: 'BASELINE_INVALID' });
  assert.equal((await p.diff()).code, 'BASELINE_INVALID');
  assert.equal(p.snapshot().value, 'broken');
});

test('源码不完整、没有可确认接口及取消均不写入基准', async (t) => {
  const p = await fixture(t);
  await writeFile(p.route, '<?php function broken( {');
  await assert.rejects(p.init(), { code: 'SOURCE_INCOMPLETE' });
  await writeFile(p.route, '<?php');
  await assert.rejects(p.init(), { code: 'NO_ENDPOINTS' });
  const reason = new Error('cancelled');
  await assert.rejects(p.init({ signal: AbortSignal.abort(reason) }), (error) => error === reason);
  assert.equal(p.snapshot(), undefined);
});

test('提交前绑定已失效时释放写锁，重试可重新建立基准', async (t) => {
  const p = await fixture(t);
  const isCurrent = () => !withStore(p.storageHome, false, store => store.stat('baseline_locks', p.key));
  await assert.rejects(p.init({ isCurrent }), { code: 'PROJECT_CHANGED' });
  assert.equal(isCurrent(), true);
  assert.equal(p.snapshot(), undefined);
  const initial = await p.init();
  assert.equal(initial.initialized, true);
  assert.equal(initial.counts.unpublished, 5);
  assert.equal(initial.counts.synced, 0);
});

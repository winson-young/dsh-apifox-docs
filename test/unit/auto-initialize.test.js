import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initialize } from '../../lib/auto/initialize.js';
import { runDiff } from '../../lib/baseline-tools.js';
import { resolvePreviewConfig, resolveStoragePaths } from '../../lib/config.js';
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
  const directory = resolveStoragePaths(storageHome).baselinesDir;
  const exec = { agent: { session: { header: { cwd: workspace } } } };
  return { storageHome, workspace, root, config, directory, file: join(directory, key + '.json'), route: join(source, 'routes/api.php'),
    init: (opts = {}) => initialize({ workspace, root, config, storageHome, ...opts }),
    diff: () => runDiff({ root }, config, exec, { storageHome }),
  };
}

test('旧项目只补入升级前已观察的部分解析路径，不吞掉待办新增或升级后的新增', async t => {
  const { createLocalStore } = await import('../../lib/local-changes/store.js');
  const { compareLocal } = await import('../../lib/local-changes/compare.js');
  const { digest } = await import('../../lib/publish/plan.js');
  const { rootKeyOf } = await import('../../lib/project-bindings.js');
  const { project } = await import('../../lib/endpoint-state/projector.js');
  const p = await fixture(t);
  const scan = await scanProject({ workspace: p.workspace, root: p.root, withBaselineCoverage: true });
  const old = scan.endpoints.find(e => e.reviewable);
  const route = path => ({ ...old, id: 'GET ' + path, path });
  const pending = route('/pending'), added = route('/added');
  await p.init();
  const baseline = JSON.parse(await readFile(p.file));
  baseline.meta.hasPublished = true;
  delete baseline.endpoints[old.id];
  baseline.meta.initialIds = Object.keys(baseline.endpoints);
  await writeFile(p.file, JSON.stringify(baseline));
  const scopeKey = digest([rootKeyOf(scan.projectRoot), baseline.key, baseline.meta.scanScope]);
  const store = createLocalStore(p);
  const state = compareLocal(compareLocal(null, [old]), [old, pending], { epoch: 2 });
  for (const row of Object.values(state.observations)) delete row.reviewable;
  const record = { scopeKey, state, epoch: 2, legacy: {}, version: 1, parserVersion: 1, startedAt: baseline.createdAt };
  await store.write(scopeKey, record);
  await p.init();
  const restored = JSON.parse(await readFile(p.file));
  assert.deepEqual(restored.meta.initialIds, [...baseline.meta.initialIds, old.id]);
  assert.deepEqual(restored.confirmations, {});
  const byId = project({ baseline: restored, currentScan: [old, pending, added] }).byId;
  assert.equal(byId.get(old.id).state, 'unpublished');
  assert.equal(byId.get(pending.id).state, 'added');
  assert.equal(byId.get(added.id).state, 'added');
  await store.write(scopeKey, { ...record, epoch: 3, state: compareLocal(null, [old, pending, added]) });
  await p.init();
  assert.deepEqual(JSON.parse(await readFile(p.file)), restored);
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

test('仅有可人工确认但缺少诊断码的旧扫描结果时允许初始化，不纳入首次发布', async (t) => {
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
    assert.equal(existsSync(p.file), false);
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

test('自动建库和手动差异并发时只提交一次，重开不刷新文件或依赖源码和网络', async (t) => {
  const p = await fixture(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request'); });
  const results = await Promise.all([p.init(), p.init(), p.diff()]);
  assert.equal(results.filter((item) => item.initialized).length, 1);
  assert.equal(results[2].ok, true);
  const bytes = await readFile(p.file);
  const mtime = (await stat(p.file)).mtimeMs;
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
  assert.deepEqual(await readFile(p.file), bytes);
  assert.equal((await stat(p.file)).mtimeMs, mtime);
  assert.equal(fetch.mock.callCount(), 0);
});

test('损坏基准不会被自动或手动首建覆盖', async (t) => {
  const p = await fixture(t);
  await mkdir(p.directory, { recursive: true });
  await writeFile(p.file, 'broken');
  await assert.rejects(p.init(), { code: 'BASELINE_INVALID' });
  assert.equal((await p.diff()).code, 'BASELINE_INVALID');
  assert.equal(await readFile(p.file, 'utf8'), 'broken');
  assert.equal((await readdir(p.directory)).length, 1);
});

test('源码不完整、没有可确认接口及取消均不写入基准', async (t) => {
  const p = await fixture(t);
  await writeFile(p.route, '<?php function broken( {');
  await assert.rejects(p.init(), { code: 'SOURCE_INCOMPLETE' });
  await writeFile(p.route, '<?php');
  await assert.rejects(p.init(), { code: 'NO_ENDPOINTS' });
  const reason = new Error('cancelled');
  await assert.rejects(p.init({ signal: AbortSignal.abort(reason) }), (error) => error === reason);
  await assert.rejects(readFile(p.file), { code: 'ENOENT' });
});

test('提交前绑定已失效时移除暂存文件和锁，重试可重新建立基准', async (t) => {
  const p = await fixture(t);
  const isCurrent = () => !existsSync(p.directory)
    || !readdirSync(p.directory).some((name) => name.endsWith('.tmp'));
  await assert.rejects(p.init({ isCurrent }), { code: 'PROJECT_CHANGED' });
  assert.deepEqual(await readdir(p.directory), []);
  const initial = await p.init();
  assert.equal(initial.initialized, true);
  assert.equal(initial.counts.unpublished, 5);
  assert.equal(initial.counts.synced, 0);
});

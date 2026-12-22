import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readBaseline, withBaseline } from '../../lib/baseline.js';
import { databasePath, withStore } from '../../lib/sqlite.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';
import { inspectWatchDiff, readBaselineStatus, runBaseline, runDiff } from '../../lib/baseline-tools.js';
import { resolvePreviewConfig } from '../../lib/config.js';
import { scanProject } from '../../lib/scan.js';

const fixtures = fileURLToPath(new URL('../fixtures/', import.meta.url));
const routes = { thinkphp: 'route/app.php', laravel: 'routes/api.php', webman: 'config/route.php' };
const expectedUnpublished = { thinkphp: 4, laravel: 5, webman: 4 };
const examples = {
  thinkphp: "Route::get('extra', 'Catalog/summary');",
  laravel: "Route::get('extra', [ReportController::class, 'overview']);",
  webman: "Route::get('/extra', [AssetController::class, 'index']);",
};

async function fixture(t, framework, { staticOnly = false } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'apifox-baseline-tools-'));
  t.after(() => rm(base, { force: true, recursive: true }));
  const storageHome = join(base, 'home');
  const root = join(base, 'workspace', 'app');
  await mkdir(storageHome);
  await cp(join(fixtures, framework + '-basic'), root, { recursive: true });
  const route = join(root, routes[framework]);
  let source = await readFile(route, 'utf8');
  if (staticOnly) {
    source = source.split(/\r?\n/).filter((line) => !line.includes('fixture_route') && !line.includes('FIXTURE_FLEET_ROUTE')).join('\n');
    await writeFile(route, source);
  }
  const exec = { agent: { session: { header: { cwd: dirname(root) } } } };
  const config = resolvePreviewConfig();
  const opts = { storageHome };
  return {
    root, route, source, storageHome,
    async confirmAll(override = config) {
      const identity = await resolveBaselineIdentity(root, override);
      await withBaseline(identity, opts, async ({ baseline, save }) => {
        for (const [id, { fingerprint, contract }] of Object.entries(baseline.endpoints)) {
          baseline.confirmations[id] = { fingerprint, contract, confirmedAt: baseline.createdAt };
        }
        baseline.meta.hasPublished = true;
        await save(baseline);
      });
    },
    diff: (args = {}, override = config) => runDiff({ root: 'app', ...args }, override, exec, opts),
    baseline: (args, override = config) => runBaseline({ root: 'app', ...args }, override, exec, opts),
    status: (args = {}, override = config) => readBaselineStatus({ root: 'app', ...args }, override, exec, opts),
  };
}

for (const [framework, label] of Object.entries({ thinkphp: 'ThinkPHP', laravel: 'Laravel', webman: 'webman' })) {
  test(label + ' 在无 Git 项目中将可靠的部分契约纳入首发基线，确认后报告新增', async (t) => {
    const project = await fixture(t, framework);
    assert.equal((await project.status()).exists, false);
    const expectedUncertain = { thinkphp: 2, laravel: 1, webman: 2 };
    const scan = await scanProject({ workspace: project.root, withBaselineCoverage: true });
    assert.equal(scan.endpoints.filter(item => item.confidence === 'uncertain').length, expectedUncertain[framework]);
    const first = await project.diff({ includeUncertain: true });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.initialized, true);
    assert.equal(first.sourceComplete, true);
    assert.equal(first.complete, false);
    assert.equal(first.baseline.mode, 'path');
    assert.equal(first.baseline.counts.unpublished, expectedUnpublished[framework]);
    assert.equal(first.baseline.counts.synced, 0);
    assert.equal(first.summary.uncertain, 0);
    assert.deepEqual(first.changes, []);
    const repeated = await project.diff({ includeUncertain: true });
    assert.deepEqual(repeated.changes, first.changes);
    assert.deepEqual(repeated.counts, first.counts);
    assert.equal(first.counts.pending, expectedUnpublished[framework]);
    await project.confirmAll();
    assert.match(first.warnings.join(' '), /不判断删除/);
    await writeFile(project.route, project.source + '\n' + examples[framework] + '\n');
    const added = await project.diff();
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.equal(added.summary.added, 1);
    assert.equal(added.changes[0].kind, 'added');
    assert.match(added.changes[0].id, /\/extra$/);
    assert.deepEqual((await project.status()).counts, added.counts);
    assert.equal((await project.status({}, { ...resolvePreviewConfig(), projectId: 99 })).exists, false);
  });
}

test('重复路由按一个待确认接口展示，列出冲突的控制器方法且不依赖声明顺序', async (t) => {
  const p = await fixture(t, 'laravel', { staticOnly: true });
  await p.diff();
  await p.confirmAll();
  const routes = ['overview', 'status'].map((method) => `Route::get('conflict', [ReportController::class, '${method}']);`);
  const scan = async (lines) => {
    await writeFile(p.route, [p.source, ...lines].join('\n'));
    const result = await p.diff({ includeUncertain: true });
    const conflict = result.changes.find(({ id }) => id.endsWith('/conflict'));
    assert.equal(conflict.kind, 'uncertain');
    assert.equal(result.summary.uncertain, 1);
    assert.deepEqual(result.changes, [conflict]);
    assert.deepEqual((await p.diff()).changes, []);
    assert.equal(result.counts.pending, 0);
    assert.match(conflict.reasons[0], /ReportController::overview.*ReportController::status/);
    return conflict.reasons;
  };
  assert.deepEqual(await scan(routes), await scan(routes.reverse()));
});

test('手动差异与监听投影复用快照，按项目分别计算忽略和新增', async (t) => {
  const p = await fixture(t, 'laravel');
  const a = { ...resolvePreviewConfig(), projectId: 31 };
  const b = { ...resolvePreviewConfig(), projectId: 32 };
  const opts = { storageHome: p.storageHome };
  await p.diff({}, a);
  await p.diff({}, b);
  await p.confirmAll(a);
  await p.confirmAll(b);
  await writeFile(p.route, p.source + '\n' + examples.laravel);
  const scan = await scanProject({ workspace: p.root, withBaselineCoverage: true });
  const id = (await p.diff({}, a)).changes[0].id;
  assert.equal((await p.baseline({ action: 'ignore', endpointIds: [id] }, a)).ok, true);
  await writeFile(p.route, p.source);
  const inspect = (config, snapshot = scan) => inspectWatchDiff(p.root, config, { ...opts, scan: snapshot });
  assert.equal((await inspect(a)).counts.ignored, 1);
  assert.equal((await inspect(a)).summary.total, 0);
  assert.equal((await inspect(b)).summary.added, 1);
  const exec = { agent: { session: { header: { cwd: p.root } } } };
  const diff = (snapshot) => runDiff({}, b, exec, { ...opts, scanShared: async () => snapshot });
  assert.equal((await diff(scan)).summary.added, 1);
  for (const invalid of [{ ...scan, branch: 'other' }, { ...scan, projectRoot: dirname(p.root) }]) {
    await assert.rejects(inspect(a, invalid), { code: 'PROJECT_CHANGED' });
    assert.equal((await diff(invalid)).code, 'PROJECT_CHANGED');
  }
});

test('批量忽略失败不写入，修改后自动解除，手动解除后重新提示', async (t) => {
  const project = await fixture(t, 'laravel');
  assert.equal((await project.diff()).initialized, true);
  await project.confirmAll();
  await writeFile(project.route, project.source + '\n' + examples.laravel);
  const { changes: [{ id }] } = await project.diff();
  assert.equal((await project.baseline({ action: 'ignore', endpointIds: [id, 'GET /unknown'] })).code, 'UNKNOWN_ENDPOINT');
  assert.equal((await project.status()).counts.ignored, 0);
  assert.equal((await project.baseline({ action: 'ignore', endpointIds: [id, id] })).changed, 1);
  assert.equal((await project.diff()).summary.total, 0);
  assert.equal((await project.baseline({ action: 'unignore', endpointIds: [id] })).baseline.counts.pending, 1);
  assert.equal((await project.diff()).changes[0].id, id);
  assert.equal((await project.baseline({ action: 'ignore', endpointIds: [id] })).changed, 1);
  await writeFile(project.route, project.source + '\n' + examples.laravel.replace("'overview'", "'status'"));
  const modified = await project.diff();
  assert.equal(modified.ok, true, JSON.stringify(modified));
  assert.equal(modified.unignored, 1, JSON.stringify(modified));
  assert.equal(modified.changes.find((change) => change.id === id)?.kind, 'added');
  assert.equal(modified.baseline.counts.ignored, 0);
  assert.ok((await project.diff()).changes.some((change) => change.id === id));
  assert.equal((await project.baseline({ action: 'reset' })).baseline.exists, false);
  const rebuilt = await project.diff();
  assert.equal(rebuilt.initialized, true);
  assert.deepEqual(rebuilt.changes, []);
});

test('完整扫描才报告删除，范围变化或源码错误不会清空基线', async (t) => {
  const project = await fixture(t, 'laravel', { staticOnly: true });
  const initial = await project.diff();
  assert.equal(initial.initialized, true, JSON.stringify(initial));
  assert.equal(initial.complete, true);
  await project.confirmAll();
  await writeFile(project.route, project.source.split('\n').filter((line) => !line.includes("Route::get('overview'")).join('\n'));
  const removed = await project.diff();
  assert.equal(removed.summary.removed, 1);
  assert.equal(removed.counts.pending, 1);
  assert.deepEqual((await project.status()).counts, removed.counts);
  assert.deepEqual((await project.baseline({ action: 'show' })).baseline.counts, removed.counts);
  const endpointIds = [removed.changes[0].id];
  assert.equal((await project.baseline({ action: 'ignore', endpointIds })).baseline.counts.ignored, 1);
  assert.equal((await project.diff()).counts.pending, 0);
  assert.equal((await project.baseline({ action: 'unignore', endpointIds })).baseline.counts.removed, 1);
  const scope = await project.diff({}, resolvePreviewConfig({ exclude: ['routes/api.php'] }));
  assert.equal(scope.summary.removed, 0);
  assert.match(scope.warnings.join(' '), /扫描范围或框架/);
  await writeFile(project.route, project.source + '\nfunction broken( {\n');
  const incomplete = await project.diff();
  assert.equal(incomplete.sourceComplete, false);
  assert.equal(incomplete.summary.removed, 0);
  assert.deepEqual((await project.status()).counts, incomplete.counts);
  assert.ok(incomplete.counts.uncertain > 0);
  await project.baseline({ action: 'reset' });
  assert.equal((await project.diff()).baseline.exists, false);
});

test('切换 Git 分支时，初始快照和忽略状态分别保存', async (t) => {
  const project = await fixture(t, 'laravel');
  const exec = promisify(execFile);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const git = (...args) => exec('git', args, { cwd: project.root, env, timeout: 10000 });
  try {
    await git('--version');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    t.skip('没有可用的 Git 程序');
    return;
  }
  await git('init', '--initial-branch=main');
  await git('symbolic-ref', 'HEAD', 'refs/heads/main');
  const main = await project.diff();
  assert.equal(main.initialized, true, JSON.stringify(main));
  assert.equal(main.baseline.mode, 'git');
  await project.confirmAll();
  assert.equal(main.baseline.branch, 'main');
  await writeFile(project.route, project.source + '\n' + examples.laravel);
  const mainChange = await project.diff();
  const id = mainChange.changes[0].id;
  const ignored = await project.baseline({ action: 'ignore', endpointIds: [id] });
  assert.equal(ignored.baseline.counts.ignored, 1);

  // An unborn branch is enough to exercise identity without committing fixture files.
  await git('symbolic-ref', 'HEAD', 'refs/heads/feature/docs');
  const feature = await project.diff();
  assert.equal(feature.initialized, true, JSON.stringify(feature));
  assert.notEqual(main.baseline.key, feature.baseline.key);
  assert.equal(feature.baseline.branch, 'feature/docs');
  assert.equal(feature.baseline.counts.ignored, 0);
  assert.equal(feature.baseline.counts.unpublished, main.baseline.counts.unpublished + 1);
  await git('symbolic-ref', 'HEAD', 'refs/heads/main');
  const back = await project.diff();
  assert.equal(back.baseline.key, main.baseline.key);
  assert.equal(back.baseline.counts.ignored, 1);
  assert.equal(back.summary.total, 0);
});

test('超过摘要限制时导出完整差异，JSON 摘要不超过 4 KiB', async (t) => {
  const project = await fixture(t, 'laravel');
  await project.diff();
  await project.confirmAll();
  const addedRoutes = Array.from({ length: 60 }, (_, i) => examples.laravel.replace('extra', 'extra-' + i));
  await writeFile(project.route, project.source + '\n' + addedRoutes.join('\n'));
  const result = await project.diff();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.summary.added, 60);
  assert.ok(result.truncated);
  assert.ok(result.changes.length <= 50);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  assert.equal(result.report.database, databasePath(project.storageHome));
  assert.match(result.report.key, /^diff:/);
  const { value } = withStore(project.storageHome, false, db => db.get('reports', result.report.key));
  assert.equal(Buffer.byteLength(value), result.report.bytes);
  assert.equal(JSON.parse(value).changes.length, 60);
});

test('无法识别的基线记录阻止自动重建，显式重置后可建立当前版本', async (t) => {
  const project = await fixture(t, 'webman');
  const { baseline } = await project.diff();
  const read = () => withStore(project.storageHome, false, db => db.get('baselines', baseline.key));
  const invalid = JSON.stringify({ ...JSON.parse(read().value), version: -1 });
  const revision = withStore(project.storageHome, true, db => db.put('baselines', baseline.key, invalid));
  assert.equal((await project.diff()).code, 'BASELINE_INVALID');
  assert.equal(read().revision, revision);
  assert.equal(read().value, invalid);
  assert.equal((await project.baseline({ action: 'reset' })).ok, true);
  assert.equal((await project.status()).warning, undefined);
  const rebuilt = await project.diff();
  assert.equal(rebuilt.initialized, true);
  assert.equal(rebuilt.baseline.version, baseline.version);
});

test('重建观测保留确认与失败，已确认接口发生变化只走日常差异', async (t) => {
  const project = await fixture(t, 'laravel', { staticOnly: true });
  const config = resolvePreviewConfig();
  const identity = await resolveBaselineIdentity(project.root, config);
  const opts = { storageHome: project.storageHome };
  const first = await project.diff();
  assert.equal(first.baseline.counts.unpublished, 5);
  const ids = await withBaseline(identity, opts, async ({ baseline, save }) => {
    const keys = [...new Map(Object.entries(baseline.endpoints).map(([id, entry]) => [entry.contract.path, id])).values()];
    const confirmed = keys.find((id) => id.endsWith('/overview'));
    const partial = keys.find((id) => id.endsWith('/lookup'));
    const [unchanged, failed, ignored] = keys.filter((id) => id !== confirmed && id !== partial);
    for (const id of [confirmed, partial, unchanged]) {
      const { fingerprint, contract } = baseline.endpoints[id];
      baseline.confirmations[id] = { fingerprint, contract, confirmedAt: baseline.createdAt };
    }
    baseline.meta.hasPublished = true;
    baseline.attempts[failed] = { fingerprint: baseline.endpoints[failed].fingerprint, at: baseline.createdAt, code: 'REMOTE_ERROR' };
    await save(baseline);
    return { confirmed, failed, ignored };
  });
  await project.baseline({ action: 'ignore', endpointIds: [ids.ignored] });
  await project.baseline({ action: 'reset' });
  const { baseline } = await readBaseline(identity, opts);
  assert.equal(baseline.meta.initialized, false);
  assert.equal(baseline.meta.hasPublished, true);
  assert.deepEqual(baseline.endpoints, {});
  assert.equal(Object.keys(baseline.confirmations).length, 3);
  assert.ok(baseline.ignores[ids.ignored]);
  assert.ok(baseline.attempts[ids.failed]);
  await writeFile(project.route, project.source.replace("'overview']);", "'status']);"));
  const rebuilt = await project.diff();
  assert.equal(rebuilt.initialized, true);
  assert.equal(rebuilt.baseline.counts.synced, 2);
  assert.equal(rebuilt.baseline.counts.failed, 1);
  assert.equal(rebuilt.baseline.counts.ignored, 1);
  assert.equal(rebuilt.baseline.counts.pending, 2);
  assert.equal(rebuilt.baseline.counts.unpublished, 0);
  assert.deepEqual(rebuilt.changes.map(({ id }) => id), [ids.confirmed, ids.failed].sort());
  await writeFile(project.route, project.source + '\n' + examples.laravel);
  const watched = await inspectWatchDiff(project.root, config, opts);
  assert.equal(watched.counts.synced, 3);
  assert.equal(watched.counts.unpublished, 0);
  assert.equal(watched.summary.added, 1);
  assert.equal((await project.diff()).summary.added, 1);
});

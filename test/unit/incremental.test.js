import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';
import { clearScanCache, scanWithFragments } from '../../lib/incremental/index.js';
import { digest } from '../../lib/incremental/store.js';
import { scanProject } from '../../lib/scan.js';
import { databasePath, withStore } from '../../lib/sqlite.js';
import { createScanPool } from '../../lib/watch/scans.js';

async function sample(t, framework = 'laravel') {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-inc-'));
  t.after(() => rm(storageHome, { force: true, recursive: true }));
  const workspace = join(storageHome, '项目');
  await cp(resolve('test/fixtures/' + framework + '-basic'), workspace, { recursive: true });
  const key = digest(await realpath(workspace)).toString('hex');
  const cache = () => withStore(storageHome, false, store => store.get('scan_cache', key));
  const put = bytes => withStore(storageHome, true, store => store.put('scan_cache', key, bytes));
  const scan = (options = {}) => scanProject({ workspace, storageHome, incremental: true, withBaselineCoverage: true, ...options });
  return { storageHome, workspace, scan, cache, put };
}

for (const framework of ['laravel', 'thinkphp', 'webman']) {
  test(framework + ' 的冷启动、命中和影子扫描返回完整且相同的结果', async t => {
    const { scan } = await sample(t, framework);
    const full = await scan({ incremental: undefined });
    assert.equal('metrics' in full, false);
    const { metrics: baseline, ...explicit } = await scan({ incremental: false });
    assert.deepEqual(explicit, full);
    assert.ok(baseline.parsedFiles > 0 && baseline.durationMs >= 0);
    const { metrics: cold, ...initial } = await scan();
    assert.deepEqual(initial, full);
    assert.equal(cold.parsedFiles, baseline.parsedFiles);
    const { metrics: hot, ...cached } = await scan();
    assert.deepEqual(cached, full);
    assert.equal(hot.cacheHits, baseline.parsedFiles);
    assert.equal(hot.parsedFiles, 0);
    const { metrics: shadow, ...checked } = await scan({ incremental: 'shadow' });
    assert.deepEqual(checked, full);
    assert.equal(shadow.cacheHits, baseline.parsedFiles);
    assert.equal(shadow.shadowMatch, true);
    assert.equal(shadow.shadowParsedFiles, baseline.parsedFiles);
  });
}

test('同大小同时间戳内容修改、纯注释、依赖、重命名与增删均以全量为准', async t => {
  const { workspace, scan, cache } = await sample(t);
  const request = join(workspace, 'app/Http/Requests/StorePublicationRequest.php');
  const file = join(workspace, 'app/Http/Controllers/ReportController.php');
  const moved = file + '.moved.php';
  const before = await scan();
  const count = before.metrics.parsedFiles;
  const date = new Date('2024-01-01T00:00:00Z');
  await utimes(request, date, date);
  assert.equal((await scan()).metrics.parsedFiles, 0);
  async function compare(parsed, hits) {
    const { metrics, ...actual } = await scan();
    assert.equal(metrics.parsedFiles, parsed);
    assert.equal(metrics.cacheHits, hits);
    assert.deepEqual(actual, await scan({ incremental: undefined }));
    return actual.endpoints.map(fingerprintEndpoint);
  }
  const original = await readFile(request, 'utf8');
  await writeFile(request, original.replace('max:120', 'max:180'));
  await utimes(request, date, date);
  const edited = await compare(1, count - 1);
  assert.notDeepEqual(edited, before.endpoints.map(fingerprintEndpoint));
  const controller = await readFile(file, 'utf8');
  const secret = 'private-php-source-sentinel';
  await writeFile(file, controller + '\n// ' + secret);
  assert.deepEqual(await compare(1, count - 1), edited);
  const { value: bytes } = cache();
  assert.ok(Buffer.isBuffer(bytes));
  for (const text of [secret, 'ReportController', 'max:180', '<?php']) assert.ok(!bytes.includes(text));
  await rename(file, moved);
  await compare(1, count - 1);
  await rm(moved);
  await compare(0, count - 1);
  await writeFile(file, controller);
  await compare(1, count - 1);
  await writeFile(join(workspace, 'routes/api.php'), '<?php');
  assert.notDeepEqual(await compare(1, count - 1), edited);
});

test('过滤设置、Composer 和版本变化使整组缓存失效', async t => {
  const { workspace, scan, cache, put } = await sample(t);
  const count = (await scan()).metrics.parsedFiles;
  assert.equal((await scan({ exclude: ['vendor/**'] })).metrics.cacheHits, 0);
  assert.equal((await scan()).metrics.cacheHits, 0);
  await writeFile(join(workspace, 'composer.lock'), '{}');
  assert.equal((await scan()).metrics.parsedFiles, count);
  await mkdir(join(workspace, 'vendor/composer'), { recursive: true });
  await writeFile(join(workspace, 'vendor/composer/autoload_psr4.php'), '<?php return [];');
  assert.equal((await scan()).metrics.cacheHits, 0);
  assert.equal((await scan()).metrics.parsedFiles, 0);
  const { value: bytes } = cache();
  bytes[32] ^= 1;
  digest(bytes.subarray(32)).copy(bytes);
  put(bytes);
  assert.equal((await scan()).metrics.cacheHits, 0);
});

test('损坏和中断的写入可恢复，清除只影响当前目录，缓存大小有界', async t => {
  const { scan, workspace, storageHome, cache, put } = await sample(t);
  const { metrics, ...full } = await scan();
  const { value: bytes, key } = cache();
  put(bytes.subarray(0, bytes.length - 1));
  const { metrics: rebuilt, ...result } = await scan();
  assert.equal(rebuilt.cacheHits, 0);
  assert.deepEqual(result, full);
  assert.equal((await scan()).metrics.parsedFiles, 0);
  const restored = cache();
  assert.throws(() => withStore(storageHome, true, store => {
    store.put('scan_cache', key, Buffer.from('partial'));
    throw new Error('interrupted');
  }), /interrupted/);
  assert.deepEqual(cache(), restored);
  put('damaged'.repeat(10));
  const { metrics: failed, ...during } = await scan();
  assert.deepEqual(during, full);
  assert.equal(failed.cacheHits, 0);
  assert.equal((await scan()).metrics.cacheHits, metrics.parsedFiles);
  const cacheLimits = { maxEntries: 1 };
  await scan({ cacheLimits });
  const { metrics: limited, ...limitedResult } = await scan({ cacheLimits });
  assert.deepEqual(limitedResult, full);
  assert.equal(limited.cacheHits, 1);
  await scan({ cacheLimits: { maxBytes: 128 } });
  assert.ok(cache().value.length <= 128);
  withStore(storageHome, true, store => {
    store.put('baselines', key, 'preserve');
    store.put('scan_cache', 'other', bytes);
  });
  assert.equal(await clearScanCache(storageHome, workspace), true);
  assert.equal(await clearScanCache(storageHome, workspace), false);
  withStore(storageHome, false, store => {
    assert.equal(store.get('baselines', key).value, 'preserve');
    assert.deepEqual(store.get('scan_cache', 'other').value, bytes);
  });
  assert.equal((await scan()).metrics.cacheHits, 0);
  await scan({ cacheLimits: { maxBytes: 0 } });
  assert.equal(cache(), undefined);
});

test('旧文件即使含有效片段也不参与读取、迁移或清理', async t => {
  const { scan, workspace, storageHome, cache } = await sample(t);
  await scan();
  const { key, value } = cache();
  await clearScanCache(storageHome, workspace);
  const legacy = join(storageHome, '.dsh', 'apifox-docs', 'cache');
  await mkdir(legacy);
  const file = join(legacy, key + '.bin');
  await writeFile(file, value);
  assert.equal((await scan()).metrics.cacheHits, 0);
  assert.ok((await scan()).metrics.cacheHits > 0);
  assert.equal(await clearScanCache(storageHome, workspace), true);
  assert.deepEqual(await readFile(file), value);
});

test('其他连接替换同一快照后，旧扫描不覆盖相同内容的新修订', async t => {
  const { scan, workspace, cache, put } = await sample(t);
  await scan();
  const { value, revision } = cache();
  await writeFile(join(workspace, 'routes/api.php'), '<?php');
  let newer;
  await scan({ verifyScan() { newer = put(value); } });
  assert.notEqual(newer, revision);
  assert.equal(cache().revision, newer);
  assert.equal((await scan()).metrics.parsedFiles, 1);
});

test('源码读取不完整时回退全量，禁止替换原有快照', async t => {
  const { workspace, scan, cache } = await sample(t);
  await scan();
  const before = cache();
  await writeFile(join(workspace, 'app/broken.php'), '<?php class {');
  const { metrics, ...result } = await scan();
  assert.equal(result.sourceComplete, false);
  assert.equal(metrics.fallback, true);
  assert.deepEqual(result, await scan({ incremental: undefined }));
  assert.deepEqual(cache(), before);
});

test('存储缺失时清理不建库，数据库损坏时回退且不重建共享数据', async t => {
  const { scan, workspace, storageHome } = await sample(t);
  assert.equal(await clearScanCache(join(storageHome, 'missing'), workspace), false);
  const full = await scan({ incremental: undefined });
  await mkdir(join(storageHome, '.dsh', 'apifox-docs'), { recursive: true });
  const file = databasePath(storageHome);
  await writeFile(file, 'damaged database');
  const { metrics, ...result } = await scan();
  assert.equal(metrics.fallback, true);
  assert.deepEqual(result, full);
  assert.equal(await readFile(file, 'utf8'), 'damaged database');
});

test('遇到存储链接或仓库内缓存位置时全量扫描且不落盘', async t => {
  const { workspace, storageHome, scan } = await sample(t);
  const full = await scan({ incremental: undefined });
  const outside = join(storageHome, 'other');
  await mkdir(outside);
  await symlink(outside, join(storageHome, '.dsh'), 'junction');
  for (const home of [storageHome, workspace]) {
    const { metrics, ...result } = await scan({ storageHome: home });
    assert.deepEqual(result, full);
    assert.equal(metrics.cacheHits, 0);
  }
  assert.deepEqual(await readdir(outside), []);
  assert.ok(!(await readdir(workspace)).includes('.dsh'));
});

test('取消、失效、并发新扫描、并发清理均禁止旧扫描提交', async t => {
  const { workspace, storageHome, scan, cache } = await sample(t);
  const controller = new AbortController();
  await assert.rejects(scan({ signal: controller.signal, verifyScan: () => controller.abort() }), { name: 'AbortError' });
  await scan({ canWriteCache: () => false });
  assert.equal(await clearScanCache(storageHome, workspace), false);
  await assert.rejects(stat(databasePath(storageHome)), { code: 'ENOENT' });
  const start = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const old = scan({ verifyScan: () => { start.resolve(); return finish.promise; } });
  await start.promise;
  const file = join(workspace, 'routes/api.php');
  await writeFile(file, '<?php');
  const current = await scan();
  finish.resolve();
  assert.notDeepEqual((await old).endpoints, current.endpoints);
  assert.equal((await scan()).metrics.parsedFiles, 0);
  await writeFile(file, '<?php // edited');
  await scan({ verifyScan: () => clearScanCache(storageHome, workspace) });
  assert.equal(cache(), undefined);
});

test('影子发现差异只返回全量结果，诊断不含路径，丢弃有问题的片段', async t => {
  const { workspace, storageHome, scan } = await sample(t);
  await scan();
  const metrics = { parsedFiles: 0, cacheHits: 0 };
  const full = { sourceComplete: true, endpoints: [{ id: 'GET /private-path' }] };
  const result = await scanWithFragments({ projectRoot: workspace, storageHome, incremental: 'shadow' },
    cache => cache ? { ...full, endpoints: [] } : full, metrics);
  assert.deepEqual(result, full);
  assert.equal(metrics.shadowMatch, false);
  assert.equal(metrics.firstDifference.index, 0);
  assert.ok(metrics.firstDifference.endpointHash);
  assert.ok(!JSON.stringify(metrics).includes('private-path'));
  assert.equal((await scan()).metrics.cacheHits, 0);
});

test('共享池 on 在小项目复用缓存，off 不读取或更新已有缓存', async t => {
  const { workspace, storageHome, cache } = await sample(t);
  const pool = createScanPool({ storageHome, identity: async () => ({ branch: 'main' }) });
  t.after(() => pool.dispose());
  const request = incrementalScan => pool.request({ projectRoot: workspace, config: { incrementalScan } });
  const cold = await request('on');
  assert.ok(cold.metrics.parsedFiles > 0 && cold.metrics.parsedFiles < 100);
  const hot = await request('on');
  assert.equal(hot.metrics.cacheHits, cold.metrics.parsedFiles);
  const before = cache();
  await writeFile(join(workspace, 'routes/api.php'), '<?php');
  const full = await request('off');
  assert.equal(full.metrics, undefined);
  assert.notDeepEqual(full.endpoints, hot.endpoints);
  assert.deepEqual(cache(), before);
  const changed = await request('on');
  assert.equal(changed.metrics.parsedFiles, 1);
  assert.deepEqual(changed.endpoints, full.endpoints);
});

test('共享池自动模式以实际纳入的 PHP 文件数为准，99 个全量、100 个增量，关闭后强制全量', async t => {
  const { workspace, storageHome, scan, cache } = await sample(t);
  const pool = createScanPool({ storageHome, identity: async () => ({ branch: 'main' }) });
  t.after(() => pool.dispose());
  const request = (incrementalScan = 'auto') => pool.request({ projectRoot: workspace, config: { incrementalScan } });
  const baseline = await scan({ incremental: false });
  for (let i = baseline.metrics.parsedFiles; i < 99; i++) await writeFile(join(workspace, `app/F${i}.php`), '<?php');
  assert.equal((await request()).metrics.parsedFiles, 99);
  assert.equal((await request()).metrics.cacheHits, 0);
  await assert.rejects(stat(databasePath(storageHome)), { code: 'ENOENT' });
  const last = join(workspace, 'app/F99.php');
  await writeFile(last, '<?php');
  assert.equal((await request()).metrics.parsedFiles, 100);
  const hot = await request();
  assert.equal(hot.metrics.parsedFiles, 0);
  assert.equal(hot.metrics.cacheHits, 100);
  assert.deepEqual(hot.endpoints, baseline.endpoints);
  const before = cache();
  await writeFile(last, '<?php // edited');
  assert.deepEqual((await request(false)).endpoints, baseline.endpoints);
  assert.deepEqual(cache(), before);
  assert.equal((await request()).metrics.parsedFiles, 1);
  await rm(join(workspace, 'bootstrap/app.php'));
  assert.equal((await request()).metrics.parsedFiles, 99);
});

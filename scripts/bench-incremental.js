// node scripts/bench-incremental.js [每种操作的轮数，默认 20]。仅比较 scanProject，排除调度、项目写入和 IPC。
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanProject } from '../lib/scan.js';
import { compareScans, createSample } from '../test/helpers/incremental-sample.js';

const fixtures = [
  ['thinkphp-basic', 'app/controller/Book.php', 'search'],
  ['laravel-basic', 'app/Http/Controllers/PublicationController.php', 'topic'],
  ['webman-basic', 'app/controller/AssetController.php', 'kind'],
  ['laravel-1000'],
];

async function prepare(workspace, [name, controller, field]) {
  if (controller) {
    await cp(new URL(`../test/fixtures/${name}/`, import.meta.url), workspace, { recursive: true });
    const file = join(workspace, controller);
    const source = await readFile(file, 'utf8');
    return { controller: (i) => writeFile(file, source.replace(`'${field}'`, `'bench_${i}'`)) };
  }
  const sample = await createSample(workspace);
  return {
    controller: (i) => sample.controller(i % 300, i),
    base: sample.base,
    add: () => sample.routes(true),
    delete: () => sample.routes(false),
    checkout: sample.checkout,
  };
}

// 每个样本的两种模式分别使用常驻进程，独立统计整个样本的 RSS 峰值。
function scanner(workspace, storageHome, incremental) {
  const child = fork(new URL(import.meta.url), ['--worker'], { serialization: 'advanced' });
  return {
    async scan() {
      const failed = (code) => child.emit('error', new Error(`扫描进程异常退出 ${code}`));
      child.once('exit', failed);
      try {
        const reply = once(child, 'message');
        child.send({ workspace, storageHome, incremental, withBaselineCoverage: true, withProjectTitle: true });
        const [result] = await reply;
        return result;
      } finally {
        child.off('exit', failed);
      }
    },
    async close() {
      if (!child.connected) return;
      const exited = once(child, 'exit');
      child.disconnect();
      await exited;
    },
  };
}

const round = (n) => Number(n.toFixed(2));
function summarize(rows) {
  const stats = (values) => {
    values.sort((a, b) => a - b);
    const rank = (p) => round(values[Math.ceil(p * values.length) - 1]);
    return { p50: rank(0.5), p95: rank(0.95) };
  };
  const hits = rows.reduce((n, row) => n + row.cacheHits, 0);
  const parsed = rows.reduce((n, row) => n + row.parsedFiles, 0);
  return { ms: stats(rows.map((row) => row.ms)), parsedFiles: stats(rows.map((row) => row.parsedFiles)),
    hitPercent: round(100 * hits / (hits + parsed)) };
}

async function benchmark(fixture, rounds) {
  const dir = await mkdtemp(join(tmpdir(), 'apifox-incremental-'));
  const workspace = join(dir, 'api');
  const workers = {};
  try {
    const actions = await prepare(workspace, fixture);
    const phpFiles = (await readdir(workspace, { recursive: true })).filter((path) => path.endsWith('.php')).length;
    for (const mode of ['full', 'incremental']) {
      const storageHome = join(dir, mode);
      await mkdir(storageHome);
      workers[mode] = scanner(workspace, storageHome, mode === 'incremental');
    }
    const peakRssMiB = {};
    const measurements = {};
    let previous, contractDiffs = 0, fingerprintDiffs = 0, turn = 0;
    async function measure(action) {
      const pair = {};
      // 同一版文件顺序扫描，轮换先后以降低系统文件缓存带来的偏差。
      for (const mode of (++turn % 2 ? ['full', 'incremental'] : ['incremental', 'full'])) {
        const { scan, ms, maxRSS } = await workers[mode].scan();
        pair[mode] = scan;
        peakRssMiB[mode] = round(maxRSS / 1024);
        const { parsedFiles, cacheHits } = scan.metrics;
        assert(Number.isInteger(parsedFiles) && Number.isInteger(cacheHits) && parsedFiles + cacheHits > 0);
        if (mode === 'full') assert.equal(cacheHits, 0);
        if (action) measurements[action][mode].push({ ms, parsedFiles, cacheHits });
      }
      const diff = compareScans(pair.incremental, pair.full, previous);
      contractDiffs += diff.contractDiffs;
      fingerprintDiffs += diff.fingerprintDiffs;
      previous = pair.full;
      if (action) {
        // 批量替换 75 个控制器和 50 个请求类，13 个接口同时改了两份文件。
        const expected = { controller: 1, base: 100, add: 1, delete: 1, checkout: 75 + 50 - 13 };
        const kind = action === 'add' ? 'added' : action === 'delete' ? 'removed' : 'modified';
        assert.equal(diff.summary[kind], expected[action], `${fixture[0]} ${action} 变更未生效`);
      }
    }
    await measure(); // 冷启动只验证结果，计时从下一次保存开始。
    const endpoints = previous.endpoints.length;
    assert(endpoints > 0);
    if (!fixture[1]) {
      assert.equal(phpFiles, 1000);
      assert.equal(endpoints, 300);
      assert.equal(previous.complete, true);
      assert.equal(previous.metrics.parsedFiles, 1000);
      for (const endpoint of previous.endpoints) {
        assert.equal(endpoint.requestBody.schema.properties.title_0.type, 'string');
        const item = endpoint.responses[0].schema.properties.data.items;
        assert.equal(item.properties.details.properties.owner.properties.profile.properties.field_0.type, 'boolean');
      }
    }
    for (let i = 1; i <= rounds; i++) {
      for (const [action, change] of Object.entries(actions)) {
        measurements[action] ??= { full: [], incremental: [] };
        await change(i);
        await measure(action);
      }
    }
    const results = {};
    for (const [action, rows] of Object.entries(measurements)) {
      const full = summarize(rows.full);
      const incremental = summarize(rows.incremental);
      const saving = (p) => round(100 * (1 - incremental.ms[p] / full.ms[p]));
      results[action] = { full, incremental, savingPercent: { p50: saving('p50'), p95: saving('p95') } };
    }
    return { fixture: fixture[0], phpFiles, endpoints, peakRssMiB, contractDiffs, fingerprintDiffs, results };
  } finally {
    await Promise.all(Object.values(workers).map((worker) => worker.close()));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

delete process.env.APIFOX_ACCESS_TOKEN;
globalThis.fetch = async () => { throw new Error('基准测试禁止网络访问'); };
if (process.send && process.argv[2] === '--worker') {
  process.on('message', async (options) => {
    const start = performance.now();
    const scan = await scanProject(options);
    process.send({ scan, ms: performance.now() - start, maxRSS: process.resourceUsage().maxRSS });
  });
} else {
  const rounds = Number(process.argv[2] ?? 20);
  assert(process.argv.length <= 3 && Number.isSafeInteger(rounds) && rounds > 0,
    '用法：node scripts/bench-incremental.js [正整数]');
  console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, rounds }));
  for (const fixture of fixtures) console.log(JSON.stringify(await benchmark(fixture, rounds)));
}

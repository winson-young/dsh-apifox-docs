// node scripts/bench-watch.js [每组保存次数，默认 20]。--smoke 在绑定前改名，验证初始扫描及变更详情。
// 使用真实 fs.watch 和默认调度参数。测量进程内 RPC 可见性，不包含客户端轮询和渲染。
import assert from 'node:assert/strict';
import { appendFile, cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { registerHost } from '../lib/index.js';
import { initialize } from '../lib/auto/initialize.js';
import { withBaseline } from '../lib/baseline.js';
import { resolveWatchConfig } from '../lib/config.js';
import { resolveBaselineIdentity } from '../lib/project-identity.js';
import { WATCH_DEFAULTS } from '../lib/watch/debounce.js';

const smoke = process.argv[2] === '--smoke';
const rounds = smoke ? 0 : Number(process.argv[2] ?? 20);
assert(process.argv.length <= 3 && (smoke || (Number.isSafeInteger(rounds) && rounds > 0)),
  '用法：node scripts/bench-watch.js [正整数 | --smoke]');
const pollMs = 25;
const webman = { fixture: 'webman-basic', file: 'app/controller/AssetController.php', id: 'GET /v2/assets', field: 'kind' };
const samples = [
  { fixture: 'thinkphp-basic', file: 'app/controller/Book.php', id: 'GET /v1/books', field: 'search' },
  { fixture: 'laravel-basic', file: 'app/Http/Controllers/PublicationController.php', id: 'GET /api/v1/publications', field: 'topic' },
  webman,
  { ...webman, files: 300 },
];

async function prepare(cwd, { fixture, files }) {
  await cp(new URL(`../test/fixtures/${fixture}/`, import.meta.url), cwd, { recursive: true });
  const count = (await readdir(cwd, { recursive: true })).filter((file) => file.endsWith('.php')).length;
  if (!files) return count;
  const routes = [];
  for (let i = count; i < files; i++) {
    const name = `Bench${i}Controller`;
    await writeFile(join(cwd, 'app/controller', name + '.php'), [
      '<?php', 'namespace app\\controller;', `class ${name} {`,
      `    public function index() { return json(['id' => ${i}]); }`, '}',
    ].join('\n'));
    routes.push(`Route::get('/bench/${i}', [\\app\\controller\\${name}::class, 'index']);`);
  }
  await appendFile(join(cwd, 'config/route.php'), '\n' + routes.join('\n') + '\n');
  return files;
}

// 首次扫描的未发布接口不会进入变更列表。仅在临时基线中模拟一次确认。
async function seed(cwd, storageHome, { id, field }) {
  const config = resolveWatchConfig({ projectId: 1 });
  await initialize({ workspace: cwd, storageHome, config });
  const identity = await resolveBaselineIdentity(cwd, config);
  await withBaseline(identity, { storageHome }, async ({ baseline, save }) => {
    const { contract, fingerprint } = baseline.endpoints[id];
    assert(contract.params.some((param) => param.in === 'query' && param.name === field));
    baseline.confirmations[id] = { contract, fingerprint, confirmedAt: new Date().toISOString() };
    baseline.meta.hasPublished = true;
    await save(baseline);
  });
}

function host(cwd, storageHome, effects) {
  let dispatch;
  const ctx = {
    effect(fn) { effects.push(fn()); },
    inject(_, fn) { fn(ctx); },
    tools: { register() {} },
    connection: { rpc: { handle(_, fn) { dispatch = fn; return () => {}; } } },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } },
  };
  registerHost(ctx, { accessToken: 'offline-fixture' }, {
    storageHome, listProjects: async () => ({ projects: [{ id: 1, name: 'bench' }] }),
  });
  const signal = new AbortController().signal;
  return async (method, args = {}) => {
    const result = await dispatch(method, { sessionId: 'bench', projectId: 1, ...args }, signal, { principal: { kind: 'owner' } });
    assert(result.ok && result.value?.ok !== false, `${method}: ${result.value?.code}`);
    return result.value;
  };
}

// 不强制刷新。每轮计时结束后确认工作台快照真正包含刚写入的字段。
async function verify(call, revision, id, field) {
  const list = await call('changeList', { revision, query: id });
  const item = list.items.find((entry) => entry.id === id);
  assert.equal(item?.kind, 'modified', `${id} 未被标记为已修改`);
  const { details } = await call('changeDetail', { revision, id, version: item.version });
  assert(details.some((entry) => entry.path === `query.${field}`), `${id} 未反映字段 ${field}`);
}

// writeFile 完成后立即开始计时。若轮询错过中间态，稳定结果也算首次可见反馈。
async function observe(call, previous) {
  const start = performance.now();
  let state, activityMs;
  do {
    state = await call('autoStatus');
    const elapsed = performance.now() - start;
    const { phase, scan, lastCheckedAt } = state;
    if (phase === 'error' || scan?.phase === 'failed') throw new Error(JSON.stringify(state));
    if (phase === 'watching' && state.counts && lastCheckedAt && smoke) return { state };
    if (scan && (previous === undefined || scan.generation > previous)) {
      const stable = phase === 'watching' && state.counts && lastCheckedAt && scan.phase === 'idle' && scan.outdated === false
        && scan.lastCompletedAt && scan.lastResultGeneration === scan.generation;
      if (stable || ['dirty', 'queued', 'scanning', 'scanningDirty'].includes(scan.phase)) activityMs ??= elapsed;
      if (stable) return { state, activityMs, stableMs: elapsed };
    }
    await delay(pollMs);
  } while (performance.now() - start < 20_000);
  throw new Error(`等待扫描超时，上一代 ${previous}，最后状态 ${JSON.stringify(state)}`);
}

function percentiles(values) {
  values.sort((a, b) => a - b);
  const rank = (p) => Number(values[Math.ceil(p * values.length) - 1].toFixed(1));
  return { p50: rank(0.50), p95: rank(0.95) };
}

async function run(sample) {
  const home = await mkdtemp(join(tmpdir(), 'apifox-watch-bench-'));
  const cwd = join(home, 'api');
  const effects = [];
  try {
    const phpFiles = await prepare(cwd, sample);
    const file = join(cwd, sample.file);
    const source = await readFile(file, 'utf8');
    const save = (field) => writeFile(file, source.replace(`'${sample.field}'`, `'${field}'`));
    await seed(cwd, home, sample);
    if (smoke) await save('bench_smoke');
    const call = host(cwd, home, effects);
    assert.equal((await call('bind', { previousProjectId: null })).bindingSaved, true);
    let { state } = await observe(call);
    if (sample.files) assert(state.counts.total >= sample.files, '生成的路由未被完整扫描');
    const report = { fixture: sample.fixture, phpFiles, endpoints: state.counts.total };
    if (smoke) {
      await verify(call, state.revision, sample.id, 'bench_smoke');
      return report;
    }
    assert.equal(state.synced, 1, '初始状态未识别已确认接口');
    const activity = [], stable = [];
    for (let i = 1; i <= rounds; i++) {
      const field = `bench_${i}`;
      await save(field);
      const result = await observe(call, state.scan.generation);
      state = result.state;
      assert.equal(state.modified, 1);
      await verify(call, state.revision, sample.id, field);
      activity.push(result.activityMs);
      stable.push(result.stableMs);
    }
    return { ...report, activityMs: percentiles(activity), stableMs: percentiles(stable) };
  } finally {
    for (const dispose of effects.reverse()) await dispose?.();
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

delete process.env.APIFOX_ACCESS_TOKEN;
globalThis.fetch = async () => { throw new Error('基准测试禁止网络访问'); };
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
  rounds, pollMs, defaults: WATCH_DEFAULTS }));
for (const sample of samples) console.log(JSON.stringify(await run(sample)));

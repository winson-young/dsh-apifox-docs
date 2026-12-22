import assert from 'node:assert/strict';
import { basename, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { resolveConfig, resolvePreviewConfig, resolveSyncConfig, resolveWatchConfig } from '../../lib/config.js';
import { createScanPool } from '../../lib/watch/scans.js';

const identity = async () => ({ branch: 'main' });
function harness(limit) {
  const calls = [];
  const pool = createScanPool({ limit, identity, scan(options) {
    return new Promise((finish) => calls.push({ options, finish }));
  } });
  return { calls, ...pool };
}

test('同目录同过滤范围共享扫描，目标项目不参与键，订阅者可独立取消', async () => {
  const { request, calls } = harness();
  const controller = new AbortController();
  const first = request({ projectRoot: 'one', config: { projectId: 1 }, signal: controller.signal });
  const second = request({ projectRoot: './one/', config: { projectId: 2 } });
  const third = request({ projectRoot: 'one' });
  await setImmediate();
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(calls.length, 1);
  const { options, finish } = calls[0];
  assert.equal(options.signal.aborted, false);
  assert.equal(options.withBaselineCoverage, true);
  assert.equal(options.withProjectTitle, true);
  assert.equal('projectId' in options, false);
  finish({ endpoints: [] });
  assert.deepEqual(await second, { endpoints: [], branch: 'main' });
  assert.equal(await second, await third);
  const shared = await second;
  assert.throws(() => shared.endpoints.push({}), TypeError);
});

test('目录轮转优先于繁忙目录补扫，多次失效只排一次，过滤范围独立', async () => {
  const { request, invalidate, calls } = harness(1);
  const projectRoot = 'busy';
  const original = request({ projectRoot });
  const events = [];
  invalidate(projectRoot);
  const follow = request({ projectRoot, onQueued: value => events.push(value) });
  invalidate(projectRoot);
  const again = request({ projectRoot });
  const config = { include: ['app/**'] };
  const filtered = request({ projectRoot, config });
  config.include.push('other');
  const next = request({ projectRoot: 'next' });
  await setImmediate();
  assert.deepEqual(events, [true]);
  assert.equal(calls.length, 1);
  calls[0].finish({ version: 1 });
  assert.equal((await original).version, 1);
  assert.equal(basename(calls[1].options.workspace), 'next');
  calls[1].finish({});
  await next;
  assert.deepEqual(events, [true, false]);
  calls[2].finish({ version: 2 });
  assert.equal((await follow).version, 2);
  assert.equal(await follow, await again);
  assert.deepEqual(calls[3].options.include, ['app/**']);
  calls[3].finish({});
  await filtered;
  assert.equal(calls.length, 4);
});

test('并发上限与取消，已取消的扫描退出前同目录不能重入', async () => {
  const { request, calls } = harness();
  const a = new AbortController();
  const c = new AbortController();
  const first = request({ projectRoot: 'a', signal: a.signal });
  const other = request({ projectRoot: 'b' });
  const queued = request({ projectRoot: 'c', signal: c.signal });
  await setImmediate();
  assert.equal(calls.length, 2);
  a.abort();
  c.abort();
  await Promise.all([first, queued].map(p => assert.rejects(p, { name: 'AbortError' })));
  assert.ok(calls[0].options.signal.aborted);
  const fresh = request({ projectRoot: 'a' });
  calls[1].finish({});
  await other;
  assert.equal(calls.length, 2);
  calls[0].finish({});
  await setImmediate();
  assert.equal(basename(calls[2].options.workspace), 'a');
  calls[2].finish({});
  await fresh;
});

test('卸载会拒绝运行中、排队中和后续请求', async () => {
  const { request, calls, dispose } = harness(1);
  const pending = ['a', 'b'].map(projectRoot => request({ projectRoot }));
  await setImmediate();
  dispose();
  pending.push(request({ projectRoot: 'c' }));
  await Promise.all(pending.map(p => assert.rejects(p, { name: 'AbortError' })));
  assert.ok(calls[0].options.signal.aborted);
  calls[0].finish({});
  await setImmediate();
  assert.equal(calls.length, 1);
});

test('扫描中切分支会拒绝旧快照并释放名额', async () => {
  let branch = 'main';
  const { request } = createScanPool({ limit: 1, identity: async () => ({ branch }),
    scan() { branch = 'dev'; return {}; },
  });
  await assert.rejects(request({ projectRoot: 'a' }), /分支/);
  assert.equal((await request({ projectRoot: 'a' })).branch, 'dev');
});

test('真实 Laravel 样例返回覆盖情况、标题与项目目录', async () => {
  const projectRoot = resolve('test/fixtures/laravel-basic');
  const result = await createScanPool().request({ projectRoot });
  assert.equal(result.framework, 'laravel');
  assert.equal(result.projectRoot, projectRoot);
  assert.ok(result.projectTitle);
  assert.equal(result.sourceComplete, true);
  assert.ok(Object.hasOwn(result, 'branch'));
});

test('自动、监听和工具配置使用同一增量模式时共享扫描，不同模式互不合并', async () => {
  const { request } = createScanPool({ identity, scan: ({ incremental }) => ({ incremental }) });
  const modes = [['on', true], ['off', undefined], ['auto', 'auto'], ['shadow', 'shadow']];
  const results = await Promise.all(modes.map(async ([mode, expected]) => {
    const raw = { incrementalScan: { get: () => mode } };
    const configs = [resolvePreviewConfig(raw), resolveConfig(raw, {}), resolveSyncConfig(raw, {}), resolveWatchConfig(raw)];
    const scans = await Promise.all(configs.map(config => request({ projectRoot: 'one', config })));
    assert.equal(scans[0].incremental, expected, mode);
    for (const result of scans) assert.equal(result, scans[0], mode);
    return scans[0];
  }));
  assert.equal(new Set(results).size, modes.length);
});

test('共享池隔离增量模式并阻止失效代次发布缓存', async () => {
  const { request, invalidate, calls } = harness();
  const projectRoot = 'one';
  const active = request({ projectRoot, config: { incrementalScan: true } });
  const shadow = request({ projectRoot, config: { incrementalScan: 'shadow' } });
  const full = request({ projectRoot, config: { incrementalScan: false } });
  await setImmediate();
  assert.equal(calls[0].options.incremental, true);
  assert.equal(calls[0].options.canWriteCache(), true);
  invalidate(projectRoot);
  assert.equal(calls[0].options.canWriteCache(), false);
  calls[0].finish({});
  await active;
  assert.equal(calls[1].options.incremental, 'shadow');
  calls[1].finish({});
  await shadow;
  assert.equal(calls[2].options.incremental, undefined);
  calls[2].finish({});
  await full;
});

test('共享池在提交缓存之前校验分支身份', async () => {
  let branch = 'main';
  let published = false;
  const { request } = createScanPool({ storageHome: 'local-home', identity: async () => ({ branch }),
    async scan({ storageHome, verifyScan }) {
      assert.equal(storageHome, 'local-home');
      branch = 'dev';
      await verifyScan();
      published = true;
      return {};
    },
  });
  await assert.rejects(request({ projectRoot: 'one', config: { incrementalScan: true } }), /分支/);
  assert.equal(published, false);
});

test('缓存提交期间切分支同样禁止发布旧结果', async () => {
  let branch = 'main';
  const { request } = createScanPool({ identity: async () => ({ branch }),
    async scan({ verifyScan }) {
      await verifyScan();
      branch = 'dev';
      return {};
    },
  });
  await assert.rejects(request({ projectRoot: 'one', config: { incrementalScan: true } }), /分支/);
});

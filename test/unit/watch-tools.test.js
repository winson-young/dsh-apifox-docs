import assert from 'node:assert/strict';
import { appendFile, cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { runBaseline, runDiff } from '../../lib/baseline-tools.js';
import { resolveSyncConfig, resolveWatchConfig } from '../../lib/config.js';
import { runSync } from '../../lib/sync.js';
import { createWatchTools } from '../../lib/watch-tools.js';

async function until(check) {
  const deadline = Date.now() + 10_000;
  let value;
  while (Date.now() < deadline) {
    value = await check();
    if (value) return value;
    await delay(30);
  }
  throw new Error('监听在限定时间内未得到预期结果。');
}

function execution(cwd, id, metadata = {}) {
  return { agent: { session: { header: { cwd, id, ...metadata } } } };
}

test('外部 PHP 保存合并为一轮检测，忽略后清空待确认项，停用后释放监听', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-watch-test-'));
  const projectRoot = join(home, 'fixture');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), projectRoot, { recursive: true });
  const exec = execution(projectRoot, 'session-1');
  const storage = { storageHome: home };
  let enabled = true;
  const readConfig = () => resolveWatchConfig({ projectId: 5451, watch: enabled, watchDebounceMs: 300 });
  const delivered = [];
  const notifier = { available: true, async notify(owner, payload) { delivered.push({ owner, payload }); return true; } };
  const watcher = createWatchTools({}, readConfig, { ...storage, notifier, watcherOptions: { minIntervalMs: 20 } });
  const fetch = globalThis.fetch;
  let network = 0;
  globalThis.fetch = async () => { network++; throw new Error('后台扫描发起了请求'); };
  t.after(async () => {
    watcher.dispose();
    globalThis.fetch = fetch;
    await rm(home, { force: true, recursive: true });
  });

  const first = await runDiff({}, readConfig(), exec, storage);
  assert.equal(first.initialized, true);
  assert.equal((await watcher.call({ action: 'start' }, exec)).ok, true);
  await until(async () => (await watcher.status({}, exec)).lastScanAt);
  const wrongSession = execution(projectRoot, 'another-session');
  const child = execution(projectRoot, 'child-session', { origin: 'subagent' });
  assert.equal((await watcher.status({}, wrongSession)).phase, 'stopped');
  assert.equal((await watcher.status({ root: 'missing-subproject' }, exec)).phase, 'stopped');
  assert.equal(Object.hasOwn(await watcher.status({ root: '..' }, exec), 'projectRoot'), false);
  assert.equal((await watcher.call({ action: 'start' }, wrongSession)).code, 'WATCH_BUSY');
  assert.equal((await watcher.call({ action: 'start' }, child)).code, 'WATCH_SESSION_REQUIRED');

  const routes = join(projectRoot, 'config', 'route.php');
  const id = 'GET /m5-watch-test';
  await appendFile(routes, "\nRoute::get('/m5-watch-test', [AssetController::class, 'index']);\n");
  for (let index = 0; index < 4; index++) await appendFile(routes, '\n');
  const pending = await until(async () => {
    const status = await watcher.status({}, exec);
    return status.pending?.added.includes(id) && status;
  });
  assert.equal(pending.pendingCount, 1);
  assert.deepEqual(delivered.map(({ owner, payload }) => [owner, payload.ids.added, payload.strategy]), [
    ['session-1', [id], 'AUTO_MERGE'],
  ]);
  const epoch = pending.lastScanAt;
  await appendFile(routes, '\n');
  await until(async () => (await watcher.status({}, exec)).lastScanAt !== epoch);
  assert.equal(delivered.length, 1);
  assert.equal((await runBaseline({ action: 'show' }, readConfig(), exec, storage)).baseline.endpoints, first.baseline.endpoints);

  const ignored = await runBaseline({ action: 'ignore', endpointIds: [id] }, readConfig(), exec, storage);
  assert.equal(ignored.changed, 1);
  await watcher.refreshAfterChange({}, exec);
  await until(async () => (await watcher.status({}, exec)).pendingCount === 0);
  const second = 'GET /m5-watch-second';
  await appendFile(routes, "\nRoute::get('/m5-watch-second', [AssetController::class, 'index']);\n");
  await until(async () => (await watcher.status({}, exec)).pending?.added.includes(second));
  assert.equal(delivered.length, 1, '冷却期内只更新待确认状态');
  assert.equal((await watcher.call({ action: 'stop' }, exec)).ok, true);
  assert.equal((await watcher.schedule({}, exec, { automatic: true })).code, 'WATCH_MANUALLY_STOPPED');
  assert.equal((await watcher.call({ action: 'start' }, exec)).ok, true);
  await until(async () => (await watcher.status({}, exec)).pending?.added.includes(second));
  assert.equal(delivered.length, 1, '手动重启仍恢复之前的提示冷却');
  const synced = await runSync({ endpointIds: [second], confirm: true }, resolveSyncConfig({
    projectId: 5451, accessToken: 'test-watch-token',
  }, {}), exec, {
    ...storage,
    fetchImpl: async () => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ data: { counters: { endpointCreated: 1 }, errors: [] } }),
    }),
  });
  assert.equal(synced.ok, true);
  assert.equal(synced.baseline.updated, 1);
  await watcher.refreshAfterChange({}, exec);
  await until(async () => (await watcher.status({}, exec)).pendingCount === 0);
  const compared = await runDiff({}, readConfig(), exec, storage);
  assert.equal(compared.summary.total, 0);
  const reset = await runBaseline({ action: 'reset' }, readConfig(), exec, storage);
  assert.equal(reset.ok, true);
  await watcher.refreshAfterChange({}, exec);
  await until(async () => (await watcher.status({}, exec)).baselineExists === false);
  assert.equal((await runBaseline({ action: 'show' }, readConfig(), exec, storage)).baseline.exists, false);
  enabled = false;
  assert.equal((await watcher.status({}, exec)).phase, 'stopped');
  assert.equal((await watcher.call({ action: 'start' }, exec)).code, 'WATCH_DISABLED');
  assert.equal(network, 0);
});

test('监听配置忽略超出范围的值且不读取访问令牌', () => {
  const config = resolveWatchConfig({
    watchDebounceMs: 1, watchCooldownMs: '60000', watchMaxFiles: 5001,
    accessToken: { get() { throw new Error('监听读取了令牌'); } },
  });
  assert.equal(config.watchEnabled, true);
  assert.equal(config.watchDebounceMs, 1500);
  assert.equal(config.watchCooldownMs, 600_000);
  assert.equal(config.watchMaxFiles, 5000);
  assert.equal(Object.hasOwn(config, 'accessToken'), false);
});

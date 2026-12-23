import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { databasePath, withStore } from '../../lib/sqlite.js';
import { apply, Config, registerHost } from '../../lib/index.js';
import { describeConfig, resolveConfig, resolvePreviewConfig, resolveSyncConfig, resolveWatchConfig } from '../../lib/config.js';
import { TARGET_FIELDS } from '../../lib/project-identity.js';

const host = () => {
  const tools = new Map();
  return { tools, ctx: { tools: { register: (tool) => tools.set(tool.name, tool) } } };
};

async function isolatedHost(t, config = {}) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-plugin-'));
  t.after(() => rm(storageHome, { recursive: true, force: true, maxRetries: 3 }));
  const { ctx, tools } = host();
  registerHost(ctx, config, { storageHome });
  return { tools, storageHome };
}

test('配置默认值、路径和数组副本与文档一致', () => {
  const config = resolveConfig({}, {});
  assert.deepEqual(describeConfig(config), { enabled: true, configured: false, projectId: null, adapter: 'auto' });
  assert.deepEqual(config.include, ['app/**/*.php', 'route/**/*.php', 'routes/**/*.php', 'config/**/*.php']);
  assert.deepEqual(config.exclude, ['vendor/**', 'node_modules/**', 'runtime/**', 'storage/**', 'public/**', 'tests/**', '*.min.php']);
  assert.equal(config.watch, true);
  assert.equal(config.askOnChange, false);
  assert.equal(config.overwriteBehavior, 'AUTO_MERGE');
  config.include.push('local/**');
  assert.equal(resolveConfig({}, {}).include.length, 4);
  assert.equal(databasePath('example'), resolve('example', '.dsh', 'apifox-docs', 'state.sqlite'));
});

test('全局配置仅投影已声明字段，目录目标字段不会被读取', () => {
  const raw = Object.fromEntries(TARGET_FIELDS.map((key) => [key, { get() { assert.fail(key); } }]));
  const settings = [resolveConfig(raw, {}), resolvePreviewConfig(raw), resolveSyncConfig(raw, {}), resolveWatchConfig(raw)];
  for (const key of TARGET_FIELDS) {
    assert.equal(Object.hasOwn(Config.dict, key), false);
    for (const value of settings) assert.equal(Object.hasOwn(value, key), false);
  }
});

test('配置校验字段类型并按宿主环境变量优先读取令牌', () => {
  assert.throws(() => resolveConfig({ adapter: 'java' }, {}), /adapter/);
  const raw = { accessToken: 'local-test-token' };
  assert.equal(resolveConfig(raw, { APIFOX_ACCESS_TOKEN: ' env-test-token ' }).accessToken, 'env-test-token');
  assert.equal(resolveConfig(raw, { APIFOX_ACCESS_TOKEN: '   ' }).accessToken, 'local-test-token');
  assert.equal(Config.dict.accessToken.meta.role, 'secret');
});

test('运行状态读取当前配置，但未绑定会话不会使用旧全局项目或暴露令牌', async t => {
  let enabled = true;
  const { tools } = await isolatedHost(t, { enabled: { get: () => enabled }, projectId: 10, accessToken: { get: () => 'local-test-token' } });
  const status = tools.get('apifox_docs_status');
  const initial = await status.execute({});
  assert.equal(initial.projectId, null);
  assert.equal(initial.configured, false);
  assert.equal(initial.watcher, 'stopped');
  assert.equal(Object.hasOwn(initial, 'accessToken'), false);
  enabled = false;
  assert.equal((await status.execute({})).enabled, false);
});

test('插件工具可注册，未配置时拒绝同步，且要求确认', async t => {
  const { tools } = await isolatedHost(t);
  assert.deepEqual([...tools.keys()], ['status', 'scan', 'diff', 'preview', 'report', 'sync', 'baseline', 'history', 'folder_mappings', 'local_changes', 'watch'].map((suffix) => 'apifox_docs_' + suffix));
  const sync = tools.get('apifox_docs_sync');
  const result = await sync.execute({ endpointIds: ['GET /test'], confirm: true });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'CONFIG_MISSING');
  const baseline = await tools.get('apifox_docs_baseline').execute({ action: 'show' });
  assert.equal(baseline.ok, true);
  assert.equal(typeof baseline.baseline.counts.total, 'number');
  await assert.rejects(sync.execute({ endpointIds: ['GET /test'] }), /confirm/);
  await assert.rejects(sync.execute({ endpointIds: ['GET /test'], confirm: false }), /confirm/);
  assert.equal((await sync.execute({ endpointIds: [], confirm: true })).code, 'INVALID_ENDPOINT_IDS');
  assert.equal((await sync.execute({ endpointIds: ['   '], confirm: true })).code, 'INVALID_ENDPOINT_IDS');
  await assert.rejects(tools.get('apifox_docs_baseline').execute({ action: 'invalid' }), /action/);
});

test('基线工具遇到旧库时拒绝查看和重置，不将它当成空库或覆盖原数据', async t => {
  const { tools, storageHome } = await isolatedHost(t);
  withStore(storageHome, true, store => store.put('baselines', 'existing', 'preserve'));
  const path = databasePath(storageHome);
  const db = new DatabaseSync(path);
  try { db.exec('PRAGMA user_version = 1'); } finally { db.close(); }
  const before = await readFile(path);
  for (const action of ['show', 'reset']) {
    const result = await tools.get('apifox_docs_baseline').execute({ action });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'BASELINE_FAILED');
    assert.deepEqual(await readFile(path), before);
  }
});

test('本地变化与目录映射工具未取得主会话或工作目录时拒绝查询和处理', async () => {
  const { ctx, tools } = host();
  apply(ctx, {});
  const local = tools.get('apifox_docs_local_changes');
  const folders = tools.get('apifox_docs_folder_mappings');
  assert.equal((await local.execute({})).code, 'SESSION_UNAVAILABLE');
  assert.equal((await folders.execute({ action: 'list' })).code, 'SESSION_UNAVAILABLE');
  for (const header of [{ id: 'one' }, { id: 'two', cwd: process.cwd(), origin: 'subagent' }]) {
    const exec = { agent: { session: { header } } };
    assert.equal((await local.execute({ action: 'dismiss', id: 'GET /x', version: 'f'.repeat(64) }, exec)).code, 'SESSION_UNAVAILABLE');
    assert.equal((await folders.execute({ action: 'remove', prefix: '/items', mappingRevision: 'empty' }, exec)).code, 'SESSION_UNAVAILABLE');
  }
});

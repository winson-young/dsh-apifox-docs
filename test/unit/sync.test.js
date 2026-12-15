import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBaseline } from '../../lib/baseline.js';
import { runDiff } from '../../lib/baseline-tools.js';
import { resolveBaselineConfig, resolveSyncConfig } from '../../lib/config.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';
import { runSync } from '../../lib/sync.js';

const workspace = fileURLToPath(new URL('../fixtures/', import.meta.url));
const execution = { agent: { session: { header: { cwd: workspace } } } };
const config = resolveSyncConfig({ enabled: true, projectId: 424242, accessToken: 'sync-token' });
const baselineConfig = resolveBaselineConfig({ enabled: true, projectId: 424242 });
const root = 'webman-basic';
const readId = 'GET /v2/assets/{id}';
const listId = 'GET /v2/assets';

function respond(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

function success(created = 1) {
  return { data: { counters: { endpointCreated: created }, errors: [] } };
}

async function tempHome(t) {
  const directory = await mkdtemp(join(tmpdir(), 'apifox-sync-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

async function baselineOf(home) {
  const identity = await resolveBaselineIdentity(join(workspace, root), { projectId: 424242 });
  const { baseline } = await readBaseline(identity, { storageHome: home });
  return { identity, baseline };
}

test('dryRun 只生成与校验，不访问网络', async (t) => {
  const home = await tempHome(t);
  let calls = 0;
  const result = await runSync(
    { root, endpointIds: [readId], confirm: true, dryRun: true },
    config, execution,
    { storageHome: home, fetchImpl: async () => { calls++; throw new Error('不应访问网络'); } },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.dryRun, true);
  assert.equal(result.endpointCount, 1);
  assert.equal(result.batches.length, 1);
  assert.ok(result.byteSize > 0);
  assert.equal(calls, 0);
});

test('缺少确认或接口 ID 时在扫描前拒绝', async () => {
  for (const request of [
    { root, endpointIds: [readId] },
    { root, endpointIds: [readId], confirm: false },
  ]) {
    const result = await runSync(request, config, execution, { fetchImpl: async () => { throw new Error('不应访问网络'); } });
    assert.equal(result.code, 'CONFIRM_REQUIRED');
  }
  const invalid = await runSync({ root, endpointIds: [], confirm: true }, config, execution, {});
  assert.equal(invalid.code, 'INVALID_ENDPOINT_IDS');
  const unknown = await runSync({ root, endpointIds: ['GET /missing'], confirm: true }, config, execution, {
    fetchImpl: async () => { throw new Error('不应访问网络'); },
  });
  assert.equal(unknown.code, 'INVALID_ENDPOINT_IDS');
  assert.deepEqual(unknown.unknownEndpointIds, ['GET /missing']);
});

test('缺少项目 ID 或令牌时拒绝上传', async () => {
  const noProject = await runSync({ root, endpointIds: [readId], confirm: true }, { ...config, projectId: undefined }, execution, {});
  assert.equal(noProject.code, 'CONFIG_MISSING');
  const noToken = await runSync({ root, endpointIds: [readId], confirm: true }, { ...config, accessToken: undefined }, execution, {});
  assert.equal(noToken.code, 'CONFIG_MISSING');
});

test('成功上传后把所选接口标记为已同步', async (t) => {
  const home = await tempHome(t);
  const initial = await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  assert.equal(initial.ok, true, JSON.stringify(initial));
  const calls = [];
  const result = await runSync(
    { root, endpointIds: [readId, listId], confirm: true },
    config, execution,
    {
      storageHome: home,
      batchSize: 1,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return respond(200, success(1));
      },
    },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.counters.endpointCreated, 2);
  assert.equal(result.batches.length, 2);
  assert.equal(result.baseline.updated, 2);
  for (const call of calls) {
    assert.match(call.url, /\/v1\/projects\/424242\/import-openapi$/);
    const payload = JSON.parse(call.init.body);
    assert.equal(payload.options.deleteUnmatchedResources, false);
    assert.equal(payload.options.endpointOverwriteBehavior, 'AUTO_MERGE');
    assert.equal(payload.options.updateFolderOfChangedEndpoint, false);
    assert.equal(payload.options.prependBasePath, false);
    assert.equal(JSON.parse(payload.input).openapi, '3.0.3');
  }
  const { baseline } = await baselineOf(home);
  for (const id of [readId, listId]) {
    assert.equal(baseline.endpoints[id].status, 'synced');
    assert.ok(baseline.endpoints[id].syncedAt);
  }
});

test('部分失败保持 pending 且不谎报成功', async (t) => {
  const home = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  let call = 0;
  const result = await runSync(
    { root, endpointIds: [readId, listId], confirm: true },
    config, execution,
    {
      storageHome: home,
      batchSize: 1,
      fetchImpl: async () => {
        call++;
        return call === 1 ? respond(200, success(1))
          : respond(200, { data: { counters: { endpointFailed: 1 }, errors: [{ code: 'VALIDATION_ERROR', message: '参数缺失' }] } });
      },
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].code, 'VALIDATION_ERROR');
  assert.equal(result.batches[0].ok, true);
  assert.equal(result.batches[1].ok, false);
  const { baseline } = await baselineOf(home);
  assert.equal(baseline.endpoints[readId].status, 'synced');
  assert.equal(baseline.endpoints[listId].status, 'pending');
  assert.equal(result.baseline.pending, 1);
});

test('认证失败立即停止后续批次', async (t) => {
  const home = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  let calls = 0;
  const result = await runSync(
    { root, endpointIds: [readId, listId], confirm: true },
    config, execution,
    {
      storageHome: home,
      batchSize: 1,
      fetchImpl: async () => { calls++; return respond(401, { message: 'unauthorized' }); },
    },
  );
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, 'AUTH_FAILED');
  assert.ok(result.warnings.some((warning) => warning.includes('未上传')));
  assert.equal(result.baseline.updated, 0);
});

test('5xx 重试耗尽后继续下一批', async (t) => {
  const home = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  let calls = 0;
  const result = await runSync(
    { root, endpointIds: [readId, listId], confirm: true },
    config, execution,
    {
      storageHome: home,
      batchSize: 1,
      wait: async () => {},
      fetchImpl: async () => {
        calls++;
        if (calls <= 3) return respond(503, { message: 'busy' });
        return respond(200, success(1));
      },
    },
  );
  assert.equal(calls, 4);
  assert.equal(result.ok, false);
  assert.equal(result.batches.length, 2);
  assert.equal(result.batches[0].ok, false);
  assert.equal(result.batches[1].ok, true);
  const { baseline } = await baselineOf(home);
  assert.equal(baseline.endpoints[listId].status, 'synced');
  assert.equal(baseline.endpoints[readId].status, 'pending');
});

test('成功上传但没有本地基线时给出提示', async (t) => {
  const home = await tempHome(t);
  const result = await runSync(
    { root, endpointIds: [readId], confirm: true },
    config, execution,
    { storageHome: home, fetchImpl: async () => respond(200, success(1)) },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.baseline.missing, true);
  assert.ok(result.warnings.some((warning) => warning.includes('基线不存在')));
});

test('错误过多时导出完整报告并裁剪输出', async (t) => {
  const home = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  const errors = Array.from({ length: 50 }, (_, index) => ({ code: 'FIELD_ERROR', message: '第 ' + index + ' 个字段：' + '长'.repeat(200) }));
  const result = await runSync(
    { root, endpointIds: [readId], confirm: true },
    config, execution,
    {
      storageHome: home,
      fetchImpl: async () => respond(200, { data: { counters: { endpointFailed: 1 }, errors } }),
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.truncated, true);
  assert.ok(result.file);
  assert.match(result.file, /result-.*\.json$/);
  assert.ok(result.errors.length > 0);
  assert.ok(result.errors.length <= 20);
  assert.equal(result.baseline.updated, 0);
});

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readBaseline } from '../../lib/baseline.js';
import { createHistory } from '../../lib/history/service.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';
import { readReport } from '../../lib/reports.js';
import { runSync } from '../../lib/sync.js';

const config = { enabled: true, projectId: 42, accessToken: 'mock-private-value' };

async function setup(t, count) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-folder-batches-'));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const endpoints = Array.from({ length: count }, (_, i) => ({
    id: 'GET /r' + i, path: '/r' + i, method: 'GET', params: [], responses: [], tags: ['标签'], confidence: 'certain',
  }));
  const scan = { projectRoot: storageHome, framework: 'webman', adapter: 'php', sourceComplete: true, complete: true, endpoints };
  const ids = endpoints.map(e => e.id);
  const sent = [];
  const options = { storageHome, scan, async fetchImpl(_, init) {
    const paths = JSON.parse(JSON.parse(init.body).input).paths;
    sent.push(paths);
    return Response.json({ data: { counters: { endpointCreated: Object.keys(paths).length } } });
  } };
  const sync = extra => runSync({ confirm: true, endpointIds: ids, ...extra }, config, {}, options);
  return { ids, sent, options, sync, identity: await resolveBaselineIdentity(storageHome, config) };
}

test('工作台按完整目标合并不同来源，组内按大小分批，手选根与保留原位分开', async t => {
  const { ids, sent, options, sync, identity } = await setup(t, 6);
  const a = '东/订单', b = '西/订单';
  options.batchSize = 2;
  options.inventory = new Map([[ids[0], a], [ids[1], b], [ids[3], null]]);
  options.destinations = new Map([
    [ids[0], { source: 'existing', path: a }], [ids[1], { source: 'existing', path: b }],
    [ids[2], { source: 'manual', path: a }], [ids[3], { source: 'existing' }],
    [ids[4], { source: 'manual' }], [ids[5], { source: 'prefix', path: a }],
  ]);
  const events = [];
  options.beforeBatch = ({ index, batchCount }) => events.push([index, batchCount]);
  options.onCheckingFolders = () => events.push('checking');
  let checks;
  options.onFolderChecks = async result => { checks = result; };
  options.folderReader = t.mock.fn(async () => sent.length < 5 ? options.inventory : new Map([
    ...options.inventory, [ids[2], b], [ids[4], '意外目录'], [ids[5], a],
  ]));
  assert.equal((await sync({ dryRun: true })).ok, true);
  assert.equal((await sync()).code, 'ROOT_CONFIRM_REQUIRED');
  assert.equal(options.folderReader.mock.callCount(), 0);
  assert.deepEqual(sent, []);
  const result = await sync({ confirmRoot: true });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(events, [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5], 'checking']);
  assert.equal(options.folderReader.mock.callCount(), 5);
  assert.deepEqual(sent.map(Object.keys), [['/r0', '/r2'], ['/r5'], ['/r1'], ['/r3'], ['/r4']]);
  assert.deepEqual(result.batches.map(batch => batch.target), [
    { kind: 'path', path: a }, { kind: 'path', path: a }, { kind: 'path', path: b }, { kind: 'existing' }, { kind: 'root' },
  ]);
  for (const [i, paths] of sent.entries()) {
    for (const { get } of Object.values(paths)) {
      assert.equal(get['x-apifox-folder'], result.batches[i].target.path);
      if (i >= 3) assert.equal(get.tags, undefined);
    }
  }
  assert.deepEqual(result.folderCheck, { matched: 3, mismatch: 2, pending: 1, checkedAt: checks.summary.checkedAt });
  assert.equal(result.folderChecks, undefined);
  assert.doesNotMatch(JSON.stringify(result), /意外目录/);
  const { baseline } = await readBaseline(identity, options);
  assert.equal(Object.keys(baseline.confirmations).length, 6);
  assert.equal(baseline.confirmations[ids[2]].folderPath, a);
  assert.deepEqual(baseline.attempts, {});
});

test('后续目录已变化时停止发送；只核对已成功项，历史保留原始结果', async t => {
  const { ids, sent, options, sync, identity } = await setup(t, 3);
  options.sessionId = 'tool';
  options.history = createHistory(options);
  const original = new Map([[ids[0], '一'], [ids[1], '二'], [ids[2], '三']]);
  options.inventoryReader = t.mock.fn(async () => {
    const rows = new Map(original);
    if (sent.length) rows.set(ids[1], '二/已变');
    if (sent.length) rows.set(ids[0], '实际目录');
    return rows;
  });
  options.beforeBatch = t.mock.fn();
  const result = await sync();
  assert.equal(result.code, 'PLAN_CHANGED');
  assert.deepEqual([result.succeededCount, result.failedCount, result.skippedCount], [1, 0, 2]);
  assert.equal(sent.length, 1);
  assert.equal(options.beforeBatch.mock.callCount(), 1);
  assert.equal(options.inventoryReader.mock.callCount(), 3);
  assert.deepEqual(result.folderCheck, { matched: 0, mismatch: 1, pending: 0, checkedAt: result.folderCheck.checkedAt });
  const { operation } = await options.history.query('historyDetail', { sessionId: options.sessionId, operationId: result.operationId }, identity);
  assert.deepEqual(operation.folderCheck, result.folderCheck);
  assert.deepEqual(operation.items.map(item => item.result), ['success', 'skipped', 'skipped']);
  assert.deepEqual(operation.items.map(item => item.folderCheck), [{ status: 'mismatch', path: '实际目录' }, undefined, undefined]);
  const { baseline } = await readBaseline(identity, options);
  assert.deepEqual(Object.keys(baseline.confirmations), [ids[0]]);
  assert.deepEqual(baseline.attempts, {});
});

test('固定目录合批，核对读失败或保存回调失败不会影响上传状态或重发', async t => {
  const { ids, sent, options, sync } = await setup(t, 3);
  options.inventory = new Map([[ids[0], '一'], [ids[1], '二']]);
  options.folderReader = t.mock.fn(async () => { throw Error(config.accessToken); });
  options.onCheckingFolders = async () => { throw Error(config.accessToken); };
  options.onFolderChecks = t.mock.fn(async () => { throw Error(config.accessToken); });
  const result = await sync({ folderId: 83 });
  assert.ok(result.ok);
  assert.equal(sent.length, 1);
  assert.deepEqual(result.batches.map(b => b.target), [{ kind: 'fixed', folderId: 83 }]);
  assert.equal(result.folderCheck.pending, 3);
  assert.equal(options.folderReader.mock.callCount(), 1);
  assert.equal(options.onFolderChecks.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(result), /mock-private-value/);
});

test('长目录批次报告有界，完整报告只含净化后的目标和核对摘要', async t => {
  const { ids, options, sync } = await setup(t, 6);
  const rows = ids.map((id, i) => [id, i ? `${i}/${'目'.repeat(500)}` : config.accessToken]);
  options.inventoryReader = async () => new Map(rows);
  const result = await sync();
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  let text = '', offset = 0;
  do {
    const page = readReport({ key: result.report.key, offset }, options.storageHome);
    assert.ok(page.ok);
    text += page.text;
    offset = page.nextOffset;
  } while (offset !== undefined);
  assert.doesNotMatch(text, /mock-private-value/);
  const full = JSON.parse(text);
  assert.deepEqual(full.folderCheck, result.folderCheck);
  assert.deepEqual(full.batches[0].target, { kind: 'existing' });
  assert.deepEqual(full.batches.slice(1).map(b => b.target.path), rows.slice(1).map(([, path]) => path));
});

test('一批失败不参与核对，超长错误和目录不会挤掉成功摘要或超出工具限额', async t => {
  const { ids, options, sync } = await setup(t, 2);
  const path = '目'.repeat(512);
  options.inventory = new Map([[ids[0], path], [ids[1], '二']]);
  options.folderReader = async () => options.inventory;
  const send = options.fetchImpl;
  let attempts = 0;
  options.fetchImpl = async (...args) => ++attempts === 1
    ? Response.json({ data: { counters: { endpointFailed: 1 }, errors: [{ code: 'FAILED', message: '\u0000'.repeat(300) }] } })
    : send(...args);
  const result = await sync();
  assert.equal(result.code, 'IMPORT_FAILED');
  assert.equal(attempts, 2);
  assert.equal(result.failedCount, 1);
  assert.equal(result.succeededCount, 1);
  assert.equal(result.folderCheck.matched, 1);
  assert.equal(result.folderCheck.pending, 0);
  assert.equal(result.folderCheck.mismatch, 0);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
});

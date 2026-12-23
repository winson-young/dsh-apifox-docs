import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBaseline, withBaseline } from '../../lib/baseline.js';
import { runDiff } from '../../lib/baseline-tools.js';
import { resolvePreviewConfig, resolveSyncConfig } from '../../lib/config.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';
import { readMappings, saveMappings } from '../../lib/folder-index/mappings.js';
import { readReport } from '../../lib/reports.js';
import { runScan } from '../../lib/scan.js';
import { runSync } from '../../lib/sync.js';

const workspace = fileURLToPath(new URL('../fixtures/', import.meta.url));
const execution = { agent: { session: { header: { cwd: workspace } } } };
const config = { ...resolveSyncConfig({ accessToken: 'sync-token' }, {}), projectId: 424242 };
const baselineConfig = { ...resolvePreviewConfig(), projectId: 424242 };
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

test('直接同步按实际目标检查其他方法，预演不读远端', async t => {
  const storageHome = await tempHome(t);
  let reads = 0, uploads = 0;
  const destinations = [];
  const options = { storageHome, inventoryReader: async target => {
    reads++;
    destinations.push([target.branchId, target.moduleId]);
    return new Map([['PUT /v2/assets/{id}', null]]);
  }, fetchImpl: async () => { uploads++; return respond(200, success()); } };
  const args = { root, endpointIds: [readId], branchId: 17, moduleId: 18, confirm: true };
  assert.equal((await runSync({ ...args, dryRun: true }, config, execution, options)).ok, true);
  for (const extra of [{ previewFolders: true }, { folderChoices: [{ id: readId, path: '' }] }]) {
    const result = await runSync({ ...args, dryRun: true, ...extra }, config, execution, options);
    assert.equal(result.code, 'INVALID_SYNC_OPTIONS');
  }
  assert.equal(reads, 0);
  assert.equal((await runSync(args, config, execution, options)).code, 'PLAN_CHANGED');
  assert.deepEqual(destinations, [[17, 18]]);
  assert.equal(uploads, 0);
});

test('工具遇到目录确认提示时不通知，用户另行确认后才发送和刷新', async t => {
  const { registerTools } = await import('../../lib/tools.js');
  const storageHome = await tempHome(t);
  const registered = new Map();
  const afterTool = t.mock.fn();
  const refreshAfterChange = t.mock.fn();
  const upload = t.mock.method(globalThis, 'fetch', async () => respond(200, success()));
  registerTools({ tools: { register: tool => registered.set(tool.name, tool) } }, null, null, null, () => config,
    { refreshAfterChange }, assert.fail, afterTool, { storageHome, inventoryReader: async () => new Map() });
  const tool = registered.get('apifox_docs_sync');
  const args = { root, endpointIds: [listId], confirm: true };
  assert.equal(tool.parameters.properties.previewFolders.type, 'boolean');
  assert.equal(tool.parameters.properties.folderChoices.items.additionalProperties, false);
  assert.deepEqual(tool.parameters.properties.folderChoices.items.required, ['id', 'path']);
  const preview = await tool.execute({ ...args, previewFolders: true }, execution);
  assert.equal(preview.previewFolders, true);
  assert.deepEqual(preview.rootIds, [listId]);
  assert.deepEqual(preview.conflictIds, []);
  assert.equal(preview.folderEditor, undefined);
  assert.equal((await tool.execute(args, execution)).code, 'ROOT_CONFIRM_REQUIRED');
  for (const call of [upload, afterTool, refreshAfterChange]) assert.equal(call.mock.callCount(), 0);
  assert.ok((await tool.execute({ ...args, confirmRoot: true }, execution)).ok);
  for (const call of [upload, afterTool, refreshAfterChange]) assert.equal(call.mock.callCount(), 1);
});

test('工具预览和上传共用手动选择；手选根仍需确认，历史保留来源，成功后才记住', async t => {
  const { createHistory } = await import('../../lib/history/service.js');
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const a = route('/sales/orders/new'), b = route('/sales/orders/more'), existing = route('/stock/list');
  scan.endpoints = [a, b, existing];
  const sessionId = 'tool', history = createHistory({ storageHome });
  const sent = [];
  const rows = [[existing.id, '库存/清单'], ['GET /sales/orders/list', '旧目录'], ['GET /other', 'sales/orders']];
  const options = { storageHome, scan, sessionId, history, inventoryReader: async () => new Map(rows),
    fetchImpl: async (_, init) => {
      sent.push(JSON.parse(JSON.parse(init.body).input).paths);
      return respond(200, success());
    } };
  const args = { root, confirm: true, endpointIds: [a.id, b.id, existing.id] };
  const run = extra => runSync({ ...args, ...extra }, config, execution, options);
  const first = await run({ previewFolders: true });
  assert.deepEqual(first.rootIds, [a.id, b.id]);
  assert.deepEqual(first.conflictIds, first.rootIds);
  assert.deepEqual(first.folderEditor.items.map(item => item.id), [a.id, b.id]);
  assert.ok(first.folderEditor.paths.includes('库存'));
  const folderChoices = [{ id: a.id, path: '库存', remember: true }, { id: b.id, path: '' }];
  const preview = await run({ previewFolders: true, folderChoices });
  assert.deepEqual(preview.folderEditor.items, [{ id: a.id, source: 'manual', path: '库存', prefix: '/sales/orders', remember: true },
    { id: b.id, source: 'manual', prefix: '/sales/orders' }]);
  assert.deepEqual(preview.rootIds, [b.id]);
  assert.deepEqual(preview.conflictIds, []);
  assert.equal(preview.mappingUpdate, undefined);
  assert.equal((await run({ folderChoices })).code, 'ROOT_CONFIRM_REQUIRED');
  const invalid = [folderChoices[0], { id: b.id, path: '旧目录', remember: true }];
  assert.equal((await run({ folderChoices: invalid, confirmRoot: true })).code, 'INVALID_TARGET');
  for (const id of [existing.id, a.id]) {
    const choice = { id, path: id === a.id ? '已消失' : '库存' };
    assert.equal((await run({ folderChoices: [choice], confirmRoot: true })).code, 'PLAN_CHANGED');
  }
  assert.equal(sent.length, 0);
  assert.equal((await baselineOf(storageHome)).baseline, null);
  assert.deepEqual(readMappings(storageHome, config).mappings, []);
  const result = await run({ folderChoices, confirmRoot: true });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.batches.map(batch => batch.target), [
    { kind: 'path', path: '库存' }, { kind: 'root' }, { kind: 'path', path: '库存/清单' },
  ]);
  assert.deepEqual(sent.map(paths => Object.keys(paths)), [[a.path], [b.path], [existing.path]]);
  assert.equal(sent[0][a.path].get['x-apifox-folder'], '库存');
  assert.equal(sent[1][b.path].get['x-apifox-folder'], undefined);
  assert.equal(sent[2][existing.path].get['x-apifox-folder'], '库存/清单');
  const { baseline, identity } = await baselineOf(storageHome);
  assert.equal(baseline.confirmations[a.id].folderPath, '库存');
  assert.equal(baseline.confirmations[b.id].folderPath, undefined);
  const detail = await history.query('historyDetail', { sessionId, operationId: result.operationId }, identity);
  assert.deepEqual(detail.operation.items.map(item => item.destination), [
    { source: 'manual', path: '库存' }, { source: 'manual' }, { source: 'existing', path: '库存/清单' },
  ]);
  assert.deepEqual(readMappings(storageHome, config).mappings, [{ prefix: '/sales/orders', path: '库存' }]);
  const next = await run({ previewFolders: true });
  assert.equal(next.folderEditor.items[1].source, 'mapping');
  assert.equal(next.folderEditor.items[1].previousPath, '库存');
});

test('分批部分成功不记住；并发规则变更只告警且不会覆盖或触发重试', async t => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const a = route('/api/orders/a'), b = route('/api/orders/b');
  scan.endpoints = [a, b];
  const target = { ...config, branchId: 25, moduleId: 30 };
  const args = { root, confirm: true, branchId: 25, moduleId: 30, endpointIds: [a.id, b.id],
    folderChoices: [{ id: a.id, path: '订单', remember: true }] };
  let calls = 0;
  const options = { scan, storageHome, batchSize: 1, inventoryReader: async () => new Map([['GET /api/orders/c', '订单']]),
    fetchImpl: async () => ++calls === 2 ? respond(403, {}) : respond(200, success()) };
  const partial = await runSync(args, config, execution, options);
  assert.equal(partial.succeededCount, 1);
  assert.equal(partial.failedCount, 1);
  assert.deepEqual(readMappings(storageHome, target).mappings, []);
  const other = [{ prefix: '/api/orders', path: '其他' }];
  const result = await runSync(args, config, execution, { ...options, onBatch: () => {
    if (calls === 3) saveMappings(storageHome, target, other);
  } });
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(calls, 4);
  assert.equal(result.mappingWarning, true);
  assert.deepEqual(readMappings(storageHome, target).mappings, other);
  assert.deepEqual(readMappings(storageHome, config).mappings, []);
});

test('映射超限会在发送前停止，不改写原规则或上传记录', async t => {
  const storageHome = await tempHome(t);
  const mappings = Array.from({ length: 1000 }, (_, i) => ({ prefix: `/saved/${i}`, path: '其他' }));
  saveMappings(storageHome, config, mappings);
  const scan = await multiMethodScan();
  const added = route('/sales/orders/add');
  scan.endpoints = [added];
  const args = { root, confirm: true, endpointIds: [added.id], folderChoices: [{ id: added.id, path: '订单', remember: true }] };
  const result = await runSync(args, config, execution, { storageHome, scan,
    inventoryReader: async () => new Map([['GET /other', '订单']]), fetchImpl: assert.fail });
  assert.equal(result.code, 'STORAGE_ERROR');
  assert.equal((await baselineOf(storageHome)).baseline, null);
  assert.deepEqual(readMappings(storageHome, config).mappings, mappings);
});

test('超长目录预览只返回摘要，完整报告的接口和目录均已脱敏', async t => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const added = route('/private/sync-token/new');
  scan.endpoints = [added];
  const rows = Array.from({ length: 500 }, (_, i) => ['GET /unrelated/' + i, '目录/' + i]);
  rows.push(['GET /secret', 'sync-token']);
  const args = { root, endpointIds: [added.id], confirm: true, previewFolders: true };
  const result = await runSync(args, config, execution, { storageHome, scan,
    inventoryReader: async () => new Map(rows), fetchImpl: assert.fail });
  assert.equal(result.truncated, true);
  assert.equal(result.editableCount, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  let text = '', offset = 0;
  do {
    const page = readReport({ key: result.report.key, offset }, storageHome);
    assert.ok(page.ok);
    text += page.text;
    offset = page.nextOffset;
  } while (offset !== undefined);
  assert.doesNotMatch(text, /sync-token/);
  const { rootIds, folderEditor } = JSON.parse(text);
  assert.equal(folderEditor.paths.length, 501);
  assert.deepEqual(rootIds, [folderEditor.items[0].id]);
  assert.equal(folderEditor.items[0].prefix, undefined);
});

test('目录未匹配或远端不可用时整次拦截，显式确认才允许新接口放入根目录', async t => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const endpoint = scan.endpoints.find(item => item.id === readId);
  endpoint.tags = ['不应建目录'];
  const args = { root, endpointIds: [listId, readId], confirm: true };
  const inventory = new Map([[listId, null]]);
  const begin = t.mock.fn(assert.fail);
  const sent = [];
  const options = { scan, storageHome, batchSize: 1, fetchImpl: async (_, init) => {
    sent.push(JSON.parse(JSON.parse(init.body).input));
    return respond(200, success());
  } };
  const check = (overrides, extra) => runSync({ ...args, ...overrides }, config, execution, {
    ...options, ...extra, sessionId: 'tool', history: { begin },
  });
  for (const confirmRoot of [undefined, false, 1, 'true']) {
    const result = await check({ confirmRoot }, { inventory });
    assert.equal(result.code, 'ROOT_CONFIRM_REQUIRED');
    assert.equal(result.remoteCheck, 'checked');
    assert.equal(result.rootCount, 1);
    assert.deepEqual(result.rootIds, [readId]);
    assert.match(result.message, /folderId.*confirmRoot/);
  }
  const copied = new Map([[readId, { source: 'prefix', path: '不可复用' }]]);
  for (const extra of [{}, { folders: copied }, { inventory: {}, folders: copied },
    { inventoryReader: async () => { throw Error(config.accessToken); } }]) {
    const result = await check({}, extra);
    assert.equal(result.code, 'ROOT_CONFIRM_REQUIRED');
    assert.equal(result.remoteCheck, 'unavailable');
    assert.deepEqual(result.rootIds, args.endpointIds);
    assert.doesNotMatch(JSON.stringify(result), /sync-token/);
  }
  const create = await check({ overwriteBehavior: 'CREATE_NEW' }, { inventory });
  assert.deepEqual(create.rootIds, args.endpointIds);
  assert.equal(begin.mock.callCount(), 0);
  assert.deepEqual(sent, []);
  assert.equal((await baselineOf(storageHome)).baseline, null);
  const approved = await runSync({ ...args, confirmRoot: true }, config, execution, options);
  assert.ok(approved.ok);
  assert.equal(approved.remoteCheck, 'unavailable');
  const operation = sent[1].paths[endpoint.path].get;
  assert.equal(operation['x-apifox-folder'], undefined);
  assert.equal(operation.tags, undefined);
  assert.deepEqual(endpoint.tags, ['不应建目录']);
});

test('工具报告冲突数，目录层级仅在证据一致时写入最终请求', async t => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const added = route('/sales/orders/new');
  scan.endpoints = [added];
  const rows = new Map([['GET /sales/orders/list', '旧目录'], ['GET /other', 'sales/orders']]);
  const sent = [];
  const upload = () => runSync({ root, endpointIds: [added.id], confirm: true }, config, execution, {
    scan, storageHome, inventoryReader: async () => new Map(rows), fetchImpl: async (_, init) => {
      sent.push(JSON.parse(JSON.parse(init.body).input).paths);
      return respond(200, success());
    },
  });
  const denied = await upload();
  assert.equal(denied.code, 'ROOT_CONFIRM_REQUIRED');
  assert.equal(denied.conflictCount, 1);
  assert.equal(sent.length, 0);
  rows.delete('GET /sales/orders/list');
  const committed = await upload();
  assert.ok(committed.ok, JSON.stringify(committed));
  assert.equal(sent[0][added.path].get['x-apifox-folder'], 'sales/orders');
});

test('直接工具按完整扫描推荐、恢复上次目录，已有接口缺目录仍保留原位', async t => {
  const { createHistory } = await import('../../lib/history/service.js');
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const source = { ...route('/archive/reference'), controller: 'Assets' };
  const added = { ...route('/new'), controller: 'Assets' };
  const existing = route('/existing');
  scan.endpoints = [source, added, existing];
  const sessionId = 'tool';
  const history = createHistory({ storageHome });
  const inventory = new Map([[source.id, '资产/档案'], [existing.id, null]]);
  const sent = [];
  const options = { scan, storageHome, sessionId, history, inventoryReader: async () => inventory,
    fetchImpl: async (_, init) => {
      sent.push(JSON.parse(JSON.parse(init.body).input).paths);
      return respond(200, success());
    } };
  const args = { root, endpointIds: [added.id, existing.id], confirm: true };
  for (const from of ['controller', 'previous']) {
    const result = await runSync(args, config, execution, options);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.remoteCheck, 'checked');
    assert.deepEqual(result.batches.map(b => b.target), [{ kind: 'path', path: '资产/档案' }, { kind: 'existing' }]);
    assert.equal(sent.at(-2)[added.path].get['x-apifox-folder'], '资产/档案');
    assert.equal(sent.at(-1)[existing.path].get['x-apifox-folder'], undefined);
    const { identity, baseline } = await baselineOf(storageHome);
    assert.equal(baseline.confirmations[added.id].folderPath, '资产/档案');
    const detail = await history.query('historyDetail', { sessionId, operationId: result.operationId }, identity);
    assert.deepEqual(detail.operation.items.map(item => item.destination), [
      { source: from, path: '资产/档案' }, { source: 'existing' },
    ]);
    inventory.delete(source.id);
    inventory.set('GET /still-present', '资产/档案');
  }
});

test('指定目录 ID 时不带路径或标签，即使传入工作台推荐也不污染基线', async t => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const item = scan.endpoints.find(endpoint => endpoint.id === readId);
  item.tags = ['标签'];
  const folders = new Map([[readId, { source: 'prefix', path: '推荐/目录' }]]);
  const inventory = new Map([[listId, '推荐/目录']]);
  const args = { root, endpointIds: [readId], confirm: true };
  const sent = [];
  const options = { storageHome, scan, inventory, folders, fetchImpl: async (_, init) => {
    sent.push(JSON.parse(init.body));
    return respond(200, success());
  } };
  const blocked = await runSync(args, config, execution, { ...options, folders: new Map() });
  assert.equal(blocked.code, 'ROOT_CONFIRM_REQUIRED');
  for (const folderId of [undefined, 34]) {
    const fixed = { ...config, targetEndpointFolderId: 12 };
    const result = await runSync({ ...args, folderId }, fixed, execution, options);
    assert.ok(result.ok);
    assert.deepEqual(result.batches.map(b => b.target), [{ kind: 'fixed', folderId: folderId ?? 12 }]);
    const payload = sent.at(-1);
    assert.equal(payload.options.targetEndpointFolderId, folderId ?? 12);
    const operation = JSON.parse(payload.input).paths[item.path].get;
    assert.equal(operation['x-apifox-folder'], undefined);
    assert.equal(operation.tags, undefined);
    const identity = await resolveBaselineIdentity(scan.projectRoot, { ...fixed, targetEndpointFolderId: folderId ?? 12 });
    const { baseline } = await readBaseline(identity, { storageHome });
    assert.equal(baseline.confirmations[readId].folderPath, undefined);
  }
});

test('部分响应首发只留描述，更新完整沿用同方法远端响应，确认仅保存本地覆盖证据', async t => {
  const { readInventory } = await import('../../lib/changes/inventory.js');
  const storageHome = await tempHome(t);
  const path = '/v2/fleet/metadata';
  const args = { root, endpointIds: ['POST ' + path], confirm: true, confirmRoot: true };
  const doc = { openapi: '3.0.3', info: { title: 'test', version: '1' }, paths: {} };
  const sent = [];
  const read = t.mock.method(globalThis, 'fetch', async () => Response.json(doc));
  const options = { storageHome, inventoryReader: readInventory, fetchImpl: async (_, init) => {
    sent.push(JSON.parse(JSON.parse(init.body).input).paths[path].post);
    return respond(200, success());
  } };
  const dry = await runSync({ ...args, dryRun: true }, config, execution, options);
  assert.equal(dry.partialCount, 1);
  assert.equal(read.mock.callCount(), 0);
  assert.ok((await runSync(args, config, execution, options)).ok);
  assert.deepEqual(sent[0].responses, { default: { description: '默认响应' } });
  const responses = { 200: { description: 'remote-only', content: { 'application/json': { schema: { type: 'string' }, example: 'private-remote-value' } } }, 404: { description: 'not found' } };
  doc.paths[path] = { post: { responses, 'x-apifox-folder': '车队' } };
  const result = await runSync({ ...args, confirmRoot: false, overwriteBehavior: 'OVERWRITE_EXISTING' }, config, execution, options);
  assert.equal(result.ok, true);
  assert.equal(sent[1]['x-apifox-folder'], '车队');
  assert.deepEqual(sent[1].responses, responses);
  const { baseline } = await baselineOf(storageHome);
  assert.notEqual(baseline.confirmations[args.endpointIds[0]].completeness.responses, 'complete');
  assert.doesNotMatch(JSON.stringify([baseline, result]), /remote-only|private-remote-value/);
});

test('远端读取失败、只有目录、无效响应或不同方法均不能让前面批次先发送', async t => {
  const { readInventory } = await import('../../lib/changes/inventory.js');
  const storageHome = await tempHome(t);
  const path = '/v2/fleet/metadata';
  const args = { root, endpointIds: [listId, 'POST ' + path], confirm: true };
  const scan = await runScan({ root }, config, execution, { withBaselineCoverage: true });
  const malformed = { responses: { 200: { description: 'invalid', content: { 'application/json': { schema: { type: 'private-invalid-type' } } } } } };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ openapi: '3.0.3', info: { title: 'test', version: '1' }, paths: { [path]: { post: malformed } } }));
  const options = { scan, storageHome, batchSize: 1, fetchImpl: t.mock.fn() };
  for (const inventoryReader of [undefined, async () => { throw Error('offline'); }, async () => new Map([['POST ' + path, null]]), readInventory]) {
    const result = await runSync(args, config, execution, { ...options, inventoryReader });
    assert.equal(result.code, 'REMOTE_PRESERVE_FAILED');
    assert.doesNotMatch(JSON.stringify(result), /private-invalid-type/);
  }
  const other = { ...options, inventoryReader: async () => new Map([['GET ' + path, null]]) };
  assert.equal((await runSync(args, config, execution, other)).code, 'PLAN_CHANGED');
  assert.equal(options.fetchImpl.mock.callCount(), 0);
  assert.equal((await baselineOf(storageHome)).baseline, null);
});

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
  assert.equal(initial.baseline.counts.synced, 0);
  assert.ok(initial.baseline.counts.unpublished > 2);
  const calls = [];
  const result = await runSync(
    { root, endpointIds: [readId, listId], confirm: true, confirmRoot: true },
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
  assert.equal(Object.keys(baseline.endpoints).length, 8);
  assert.equal(initial.baseline.counts.unpublished, 4);
  for (const id of [readId, listId]) {
    assert.equal(baseline.confirmations[id].fingerprint, baseline.endpoints[id].fingerprint);
    assert.ok(baseline.confirmations[id].confirmedAt);
  }
});

function route(path) {
  return { method: 'GET', id: 'GET ' + path, path, confidence: 'certain', params: [], responses: [] };
}

test('首次只上传部分接口，首发前新建的未选项仍待首次发布，之后新增才算日常变更', async (t) => {
  const storageHome = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome });
  const scan = await runScan({ root }, config, execution, { withBaselineCoverage: true });
  const before = route('/before');
  scan.endpoints.push(before);
  const result = await runSync({ root, endpointIds: [readId], confirm: true, confirmRoot: true }, config, execution, {
    storageHome, scan, fetchImpl: async () => respond(200, success()),
  });
  assert.equal(result.counts.synced, 1);
  assert.equal(result.counts.unpublished, 4);
  assert.equal(result.counts.changed, 0);
  const after = route('/after');
  scan.endpoints.push(after);
  const diff = await runDiff({ root }, baselineConfig, execution, { storageHome, scanShared: async () => scan });
  assert.equal(diff.counts.unpublished, 4);
  assert.equal(diff.counts.pending, 5);
  assert.deepEqual(diff.changes.map((entry) => entry.id), [after.id]);
});

async function multiMethodScan() {
  const scan = await runScan({ root }, config, execution, { withBaselineCoverage: true });
  // Simulate a fully resolved sibling. Partial operations require a separate export preflight.
  const post = scan.endpoints.find(({ id }) => id === 'POST /v2/assets');
  post.confidence = 'certain';
  post.completeness = { params: 'complete', requestBody: 'complete', responses: 'complete' };
  delete post.diagnosticCodes;
  delete post.notes;
  delete post.reviewable;
  return scan;
}

test('51 个接口的等价路径模板无论同批或跨批，都在读写远端和记录发送前拒绝', async (t) => {
  const storageHome = await tempHome(t);
  const scan = await runScan({ root }, config, execution, { withBaselineCoverage: true });
  const first = route('/orders/{id}');
  const conflict = route('/orders/{number}');
  const distinct = route('/orders/{number}/items');
  const others = Array.from({ length: 49 }, (_, i) => route('/items/' + i));
  scan.endpoints = [first, ...others, conflict, distinct];
  const inventoryReader = t.mock.fn(async () => new Map());
  const sent = [];
  const fetchImpl = async (_, init) => {
    const count = Object.keys(JSON.parse(JSON.parse(init.body).input).paths).length;
    sent.push(count);
    return respond(200, success(count));
  };
  const sync = (endpoints, dryRun) => runSync({ root, endpointIds: endpoints.map(e => e.id), confirm: true, confirmRoot: true, dryRun },
    config, execution, { storageHome, scan, inventoryReader, fetchImpl });
  for (const endpoints of [[first, conflict, ...others], [first, ...others, conflict]]) {
    const dry = await sync(endpoints, true);
    const upload = await sync(endpoints, false);
    assert.deepEqual(sent, []);
    assert.equal(inventoryReader.mock.callCount(), 0);
    assert.equal((await baselineOf(storageHome)).baseline, null);
    for (const result of [dry, upload]) {
      assert.equal(result.code, 'INVALID_OPENAPI');
      assert.match(result.errors[0], /路径模板.*等价/);
    }
  }

  const valid = [conflict, ...others, distinct];
  assert.deepEqual((await sync(valid, true)).batches.map(b => b.endpointCount), [50, 1]);
  assert.equal((await sync(valid, false)).succeededCount, 51);
  assert.deepEqual(sent, [50, 1]);
});

test('同路径多方法整次拒绝，预演和拆批均不能绕过', async (t) => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const fetchImpl = t.mock.fn();
  const args = { root, endpointIds: [readId, listId, 'POST /v2/assets'], confirm: true };
  for (const dryRun of [true, false]) {
    const result = await runSync({ ...args, dryRun }, config, execution, { storageHome, scan, fetchImpl, batchSize: 1 });
    assert.equal(result.code, 'INVALID_ENDPOINT_IDS');
    assert.match(result.message, /同一路径/);
  }
  assert.equal(fetchImpl.mock.callCount(), 0);
  assert.equal((await baselineOf(storageHome)).baseline, null);
});

test('直接同步拒绝另一方法，保留已确认方法的契约更新', async (t) => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const fetchImpl = t.mock.fn(async () => respond(200, success()));
  const send = (endpointIds) => runSync({ root, endpointIds, confirm: true, confirmRoot: true }, config, execution, {
    storageHome, scan, fetchImpl, batchSize: 1,
  });
  assert.ok((await send([listId])).ok);
  const blocked = await send([readId, 'POST /v2/assets']);
  assert.equal(blocked.code, 'PLAN_CHANGED');
  assert.deepEqual(blocked.conflicts, ['POST /v2/assets']);
  assert.equal(fetchImpl.mock.callCount(), 1);
  scan.endpoints.find(({ id }) => id === listId).summary = '新说明';
  assert.ok((await send([listId])).ok);
  assert.equal(fetchImpl.mock.callCount(), 2);
  const { baseline } = await baselineOf(storageHome);
  assert.deepEqual(Object.keys(baseline.confirmations), [listId]);
  assert.deepEqual(baseline.attempts, {});
});

test('远端观察到其他方法时拦截直接上传，远端已确认缺失后可补同步', async (t) => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  await runDiff({ root }, baselineConfig, execution, { storageHome });
  const { identity } = await baselineOf(storageHome);
  const observe = (remoteMissing) => withBaseline(identity, { storageHome }, ({ baseline, save }) => {
    const { fingerprint, contract } = baseline.endpoints[listId];
    baseline.confirmations[listId] = { fingerprint, contract, confirmedAt: baseline.createdAt,
      observedRemote: true, remoteIdKey: 'POST /v2/assets', ...(remoteMissing && { remoteMissing }) };
    return save(baseline);
  });
  const fetchImpl = t.mock.fn(async () => respond(200, success()));
  const send = () => runSync({ root, endpointIds: [listId], confirm: true, confirmRoot: true }, config, execution, { storageHome, scan, fetchImpl });
  await observe(false);
  assert.equal((await send()).code, 'PLAN_CHANGED');
  assert.equal(fetchImpl.mock.callCount(), 0);
  await observe(true);
  assert.ok((await send()).ok);
  assert.equal(fetchImpl.mock.callCount(), 1);
  assert.equal((await baselineOf(storageHome)).baseline.confirmations[listId].remoteIdKey, undefined);
});

test('同路径另一方法的未知结果不能通过单项核实绕过', async (t) => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  const fetchImpl = t.mock.fn(async () => { throw new Error('timeout'); });
  await runSync({ root, endpointIds: [listId], confirm: true, confirmRoot: true }, config, execution, { storageHome, fetchImpl });
  const { baseline: expectedBaseline } = await baselineOf(storageHome);
  const args = { root, endpointIds: ['POST /v2/assets'], confirm: true };
  for (const options of [{}, { expectedBaseline, verifiedRemote: true }]) {
    const result = await runSync(args, config, execution, { storageHome, scan, fetchImpl, ...options });
    assert.equal(result.code, 'UNCONFIRMED_BATCH');
    assert.deepEqual(result.conflicts, args.endpointIds);
  }
  assert.equal(fetchImpl.mock.callCount(), 1);
});

test('发送前重查兄弟方法的确认，首批之后也不能创建第二个方法', async (t) => {
  const storageHome = await tempHome(t);
  const scan = await multiMethodScan();
  await runDiff({ root }, baselineConfig, execution, { storageHome });
  const { identity, baseline: expectedBaseline } = await baselineOf(storageHome);
  const fetchImpl = t.mock.fn(async () => respond(200, success()));
  const result = await runSync({ root, endpointIds: [readId, listId], confirm: true, confirmRoot: true }, config, execution, {
    storageHome, identity, expectedBaseline, fetchImpl, batchSize: 1,
    beforeBatch: ({ index }) => index === 2 && withBaseline(identity, { storageHome }, ({ baseline, save }) => {
      const id = 'POST /v2/assets';
      const { fingerprint, contract } = fingerprintEndpoint(scan.endpoints.find(item => item.id === id));
      baseline.confirmations[id] = { fingerprint, contract, confirmedAt: baseline.createdAt };
      return save(baseline);
    }),
  });
  assert.equal(result.code, 'PLAN_CHANGED');
  assert.deepEqual(result.conflicts, [listId]);
  assert.equal(fetchImpl.mock.callCount(), 1);
  assert.equal(result.succeededCount, 1);
  assert.deepEqual((await baselineOf(storageHome)).baseline.attempts, {});
});

test('重复路由不能通过显式工具确认绕过不确定状态', async (t) => {
  const storageHome = await tempHome(t);
  const scan = await runScan({ root }, config, execution, { withBaselineCoverage: true });
  scan.endpoints.push({ ...scan.endpoints.find((item) => item.id === readId), name: 'anotherHandler' });
  const fetchImpl = t.mock.fn();
  const result = await runSync({ root, endpointIds: [readId], confirm: true }, config, execution, { storageHome, scan, fetchImpl });
  assert.equal(result.code, 'UNCERTAIN_ENDPOINT');
  assert.equal(fetchImpl.mock.callCount(), 0);
  assert.equal((await baselineOf(storageHome)).baseline, null);
});

test('部分失败记录尝试且不谎报成功', async (t) => {
  const home = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  let call = 0;
  const result = await runSync(
    { root, endpointIds: [readId, listId], confirm: true, confirmRoot: true },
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
  assert.ok(baseline.confirmations[readId]);
  assert.equal(baseline.attempts[listId].code, 'IMPORT_FAILED');
  const diff = await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  assert.equal(result.failedCount, 1);
  assert.equal(result.counts.failed, 1);
  assert.equal(result.counts.unpublished, 2);
  assert.equal(result.counts.pending, 3);
  assert.deepEqual(result.counts, diff.counts);
});

test('未收到完整成功计数的响应不会误确认已同步', async (t) => {
  const home = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  const result = await runSync({ root, endpointIds: [readId, listId], confirm: true, confirmRoot: true }, config, execution, {
    storageHome: home, fetchImpl: async () => respond(200, success(1)),
  });
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, 'UNCONFIRMED_BATCH');
  const { baseline } = await baselineOf(home);
  for (const id of [readId, listId]) {
    assert.equal(baseline.attempts[id].code, 'UNCONFIRMED_BATCH');
    assert.equal(baseline.confirmations[id], undefined);
  }
});

test('认证失败立即停止后续批次', async (t) => {
  const home = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  let calls = 0;
  const result = await runSync(
    { root, endpointIds: [readId, listId], confirm: true, confirmRoot: true },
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

test('5xx 不重发且停止发送下一批', async (t) => {
  const home = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  let calls = 0;
  const result = await runSync(
    { root, endpointIds: [readId, listId], confirm: true, confirmRoot: true },
    config, execution,
    {
      storageHome: home,
      batchSize: 1,
      fetchImpl: async () => {
        calls++;
        if (calls <= 3) return respond(503, { message: 'busy' });
        return respond(200, success(1));
      },
    },
  );
  assert.equal(calls, 1);
  assert.equal(result.code, 'UNCONFIRMED_BATCH');
  assert.equal(result.skippedCount, 1);
  const { baseline } = await baselineOf(home);
  assert.equal(baseline.attempts[listId], undefined);
  assert.equal(baseline.attempts[readId].code, 'UNCONFIRMED_BATCH');
});

test('尚未初始化时单独保存确认账本', async (t) => {
  const home = await tempHome(t);
  const result = await runSync(
    { root, endpointIds: [readId], confirm: true, confirmRoot: true },
    config, execution,
    { storageHome: home, fetchImpl: async () => respond(200, success(1)) },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  const { baseline } = await baselineOf(home);
  assert.ok(baseline.confirmations[readId]);
  assert.equal(baseline.meta.initialized, false);
});

test('错误过多时导出完整报告并裁剪输出', async (t) => {
  const home = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome: home });
  const errors = Array.from({ length: 50 }, (_, index) => ({ code: 'FIELD_ERROR', message: '第 ' + index + ' 个字段：' + '长'.repeat(200) }));
  const result = await runSync(
    { root, endpointIds: [readId], confirm: true, confirmRoot: true },
    config, execution,
    {
      storageHome: home,
      fetchImpl: async () => respond(200, { data: { counters: { endpointFailed: 1 }, errors } }),
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.truncated, true);
  assert.match(result.report.key, /^sync:/);
  assert.ok(result.report.bytes > 4096);
  assert.ok(result.errors.length > 0);
  assert.ok(result.errors.length <= 20);
  assert.equal(result.baseline.updated, 0);
});

test('指定目标上传只记录到实际分支、模块与目录', async (t) => {
  const storageHome = await tempHome(t);
  const target = { branchId: 23, moduleId: 9, targetEndpointFolderId: 12, targetSchemaFolderId: 14 };
  const result = await runSync({ root, endpointIds: [readId], confirm: true, branchId: 23, moduleId: 9,
    folderId: 12, schemaFolderId: 14 }, config, execution, { storageHome, fetchImpl: async () => respond(200, success()) });
  assert.equal(result.ok, true);
  assert.equal(result.remoteCheck, 'unavailable');
  assert.equal((await baselineOf(storageHome)).baseline, null);
  const identity = await resolveBaselineIdentity(join(workspace, root), { projectId: config.projectId, ...target });
  assert.ok((await readBaseline(identity, { storageHome })).baseline.confirmations[readId]);
});

test('同一计划分批发送时冻结版本，保留旧观测基准，阻止同目标并发', async (t) => {
  const storageHome = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome });
  const { identity, baseline: expectedBaseline } = await baselineOf(storageHome);
  const scan = await runScan({ root }, config, execution, { withBaselineCoverage: true });
  const endpoint = scan.endpoints.find(({ id }) => id === listId);
  endpoint.summary = '确实发送的版本';
  const expected = fingerprintEndpoint(endpoint);
  const documents = [];
  const opts = { storageHome, identity, scan, expectedBaseline, batchSize: 1 };
  const batches = [];
  const args = { root, endpointIds: [readId, listId], confirm: true, confirmRoot: true };
  const result = await runSync(args, config, execution, { ...opts,
    beforeBatch: async ({ index }) => {
      if (index === 1) {
        endpoint.summary = '发送期间出现的新版本';
        assert.equal((await runSync(args, config, execution, opts)).code, 'SYNC_BUSY');
      } else {
        const current = await readBaseline(identity, { storageHome });
        assert.ok(current.baseline.confirmations[readId]);
      }
    },
    onBatch: ({ succeeded }) => batches.push(...succeeded),
    fetchImpl: async (url, init) => {
      documents.push(JSON.parse(JSON.parse(init.body).input));
      return respond(200, success());
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(batches, [readId, listId]);
  const { baseline } = await baselineOf(storageHome);
  assert.deepEqual(baseline.endpoints, expectedBaseline.endpoints);
  assert.equal(documents[1].paths['/v2/assets'].get.summary, '确实发送的版本');
  assert.equal(baseline.confirmations[listId].fingerprint, expected.fingerprint);
  assert.deepEqual(baseline.confirmations[listId].contract, expected.contract);
  assert.deepEqual(baseline.attempts, {});
});

test('发送前锁内校验能识别刚刚忽略的接口', async (t) => {
  const storageHome = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome });
  const { identity, baseline: expectedBaseline } = await baselineOf(storageHome);
  let calls = 0;
  const result = await runSync({ root, endpointIds: [readId], confirm: true, confirmRoot: true }, config, execution, {
    storageHome, identity, expectedBaseline,
    beforeBatch: () => withBaseline(identity, { storageHome }, ({ baseline, save }) => {
      baseline.ignores[readId] = { fingerprint: baseline.endpoints[readId].fingerprint, ignoredAt: baseline.createdAt };
      return save(baseline);
    }),
    fetchImpl: async () => { calls++; return respond(200, success()); },
  });
  assert.equal(result.code, 'PLAN_CHANGED');
  assert.equal(calls, 0);
});

test('后一批记录变化导致整组选项在第一次发送前失效', async (t) => {
  const storageHome = await tempHome(t);
  await runDiff({ root }, baselineConfig, execution, { storageHome });
  const { identity, baseline: expectedBaseline } = await baselineOf(storageHome);
  const fetchImpl = t.mock.fn();
  const result = await runSync({ root, endpointIds: [readId, listId], confirm: true, confirmRoot: true }, config, execution, {
    storageHome, identity, expectedBaseline, batchSize: 1, fetchImpl,
    beforeBatch: () => withBaseline(identity, { storageHome }, ({ baseline, save }) => {
      baseline.ignores[listId] = { fingerprint: baseline.endpoints[listId].fingerprint, ignoredAt: baseline.createdAt };
      return save(baseline);
    }),
  });
  assert.equal(result.code, 'PLAN_CHANGED');
  assert.deepEqual(result.conflicts, [listId]);
  assert.equal(fetchImpl.mock.callCount(), 0);
  assert.deepEqual((await baselineOf(storageHome)).baseline.attempts, {});
});

test('超时后直接工具和混合选择都无法重发，单项核实也要匹配服务端账本', async (t) => {
  const storageHome = await tempHome(t);
  const args = { root, endpointIds: [listId], confirm: true, confirmRoot: true };
  const timeout = t.mock.fn(async () => { throw new Error('timeout'); });
  const result = await runSync(args, config, execution, { storageHome, fetchImpl: timeout });
  assert.equal(result.code, 'UNCONFIRMED_BATCH');
  assert.equal(timeout.mock.callCount(), 1);
  const { baseline: expectedBaseline } = await baselineOf(storageHome);
  const fetchImpl = t.mock.fn(async () => respond(200, success()));
  const direct = await runSync({ ...args, verifiedRemote: true }, config, execution, { storageHome, fetchImpl });
  assert.equal(direct.code, 'UNCONFIRMED_BATCH');
  const unapproved = await runSync({ ...args, confirmRoot: false }, config, execution, { storageHome, fetchImpl });
  assert.equal(unapproved.code, 'UNCONFIRMED_BATCH');
  const options = { storageHome, expectedBaseline, fetchImpl, verifiedRemote: true, batchSize: 1 };
  const batch = await runSync({ ...args, endpointIds: [readId, listId] }, config, execution, options);
  assert.deepEqual(batch.conflicts, [listId]);
  const stale = structuredClone(expectedBaseline);
  stale.attempts[listId].at = '2020-01-01T00:00:00.000Z';
  const replaced = await runSync(args, config, execution, { ...options, expectedBaseline: stale });
  assert.equal(replaced.code, 'PLAN_CHANGED');
  assert.deepEqual(replaced.conflicts, [listId]);
  assert.equal(fetchImpl.mock.callCount(), 0);
  assert.equal((await runSync(args, config, execution, options)).ok, true);
  assert.equal(fetchImpl.mock.callCount(), 1);
  assert.deepEqual((await baselineOf(storageHome)).baseline.attempts, {});
});

test('第二批网络中断并取消后，保留第一批确认与第二批未知状态', async (t) => {
  const storageHome = await tempHome(t);
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(runSync({ root, endpointIds: [readId, listId], confirm: true, confirmRoot: true }, config,
    { ...execution, signal: controller.signal }, {
      storageHome, batchSize: 1, fetchImpl: async () => {
        if (++calls === 1) return respond(200, success());
        controller.abort();
        throw controller.signal.reason;
      },
    }), { name: 'AbortError' });
  const { baseline } = await baselineOf(storageHome);
  assert.ok(baseline.confirmations[readId]);
  assert.equal(baseline.attempts[listId].code, 'UNCONFIRMED_BATCH');
  assert.equal(baseline.confirmations[listId], undefined);
});

for (const mode of ['换绑', '结算提交前换绑', '普通取消']) {
  const settle = mode === '普通取消';
  test(`${mode}后${settle ? '确认本批成功' : '保留本批未知状态'}，不再发送下一批`, async (t) => {
    const storageHome = await tempHome(t);
    const binding = new AbortController();
    const session = new AbortController();
    const onBatch = t.mock.fn();
    let sent = 0;
    const args = { root, endpointIds: [readId, listId], confirm: true, confirmRoot: true };
    await assert.rejects(runSync(args, config, { ...execution, signal: session.signal }, {
      storageHome, batchSize: 1, bindingSignal: binding.signal, onBatch,
      checkBinding() {
        if (sent && mode === '结算提交前换绑') binding.abort();
      },
      async fetchImpl() {
        sent++;
        if (mode === '换绑') binding.abort();
        if (settle) session.abort();
        return respond(200, success());
      },
    }), { name: 'AbortError' });
    assert.equal(sent, 1);
    const { baseline } = await baselineOf(storageHome);
    assert.equal(baseline.attempts[listId], undefined);
    assert.equal(baseline.confirmations[listId], undefined);
    if (settle) {
      assert.ok(baseline.confirmations[readId]);
      assert.equal(onBatch.mock.callCount(), 1);
    } else {
      assert.deepEqual(baseline.confirmations, {});
      assert.equal(baseline.attempts[readId].code, 'UNCONFIRMED_BATCH');
      assert.equal(onBatch.mock.callCount(), 0);
    }
  });
}

test('第二批迟到的失败不覆盖未确认状态，也不撤销换绑前已成功的第一批', async (t) => {
  const storageHome = await tempHome(t);
  const binding = new AbortController();
  const onBatch = t.mock.fn();
  let sent = 0;
  const args = { root, endpointIds: [readId, listId], confirm: true, confirmRoot: true };
  await assert.rejects(runSync(args, config, execution, {
    storageHome, batchSize: 1, bindingSignal: binding.signal, onBatch,
    async fetchImpl() {
      if (++sent === 1) return respond(200, success());
      binding.abort();
      return respond(200, { data: { counters: { endpointFailed: 1 }, errors: [] } });
    },
  }), { name: 'AbortError' });
  assert.equal(sent, 2);
  assert.equal(onBatch.mock.callCount(), 1);
  const { baseline } = await baselineOf(storageHome);
  assert.ok(baseline.confirmations[readId]);
  assert.equal(baseline.attempts[listId].code, 'UNCONFIRMED_BATCH');
  assert.equal(baseline.confirmations[listId], undefined);
});

test('响应含错误计数或错误结构时拒绝确认', async (t) => {
  for (const data of [
    { counters: { endpointCreated: 1, endpointFailed: 'x' } },
    { counters: { endpointCreated: 1, schemaFailed: 1 } },
    { counters: { endpointUpdated: 1 }, errors: {} },
  ]) {
    const storageHome = await tempHome(t);
    const result = await runSync({ root, endpointIds: [readId], confirm: true, confirmRoot: true }, config, execution, {
      storageHome, fetchImpl: async () => respond(200, { data }),
    });
    assert.equal(result.code, 'UNCONFIRMED_BATCH');
    assert.deepEqual((await baselineOf(storageHome)).baseline.confirmations, {});
  }
});

test('冻结目标与实际导入参数不一致时，拒绝跨目标上传', async (t) => {
  const storageHome = await tempHome(t);
  const { identity } = await baselineOf(storageHome);
  let calls = 0;
  const result = await runSync({ root, branchId: 32, endpointIds: [readId], confirm: true }, config, execution, {
    storageHome, identity, fetchImpl: async () => { calls++; return respond(200, success()); },
  });
  assert.equal(result.code, 'PLAN_CHANGED');
  assert.equal(calls, 0);
});

test('批次开始前校验失败会停止后续发送，已成功的批次保留', async (t) => {
  const storageHome = await tempHome(t);
  let calls = 0;
  const result = await runSync({ root, endpointIds: [readId, listId], confirm: true, confirmRoot: true }, config, execution, {
    storageHome, batchSize: 1, fetchImpl: async () => { calls++; return respond(200, success()); },
    beforeBatch: async ({ index }) => { if (index === 2) throw new Error('绑定已变化'); },
  });
  assert.equal(result.code, 'PLAN_CHANGED');
  assert.equal(calls, 1);
  assert.equal(result.succeededCount, 1);
  assert.equal(result.skippedCount, 1);
  const { baseline } = await baselineOf(storageHome);
  assert.ok(baseline.confirmations[readId]);
  assert.deepEqual(baseline.attempts, {});
});

test('工具同步按实际批次写历史，预演无记录，断线后只核实不重发', async (t) => {
  const { createHistory } = await import('../../lib/history/service.js');
  const storageHome = await tempHome(t);
  const sessionId = 'tool';
  const history = createHistory({ storageHome });
  let calls = 0;
  const options = { storageHome, sessionId, history, batchSize: 1, fetchImpl: async () => {
    if (++calls > 1) throw new Error('offline');
    return respond(200, success());
  } };
  const args = { root, endpointIds: [listId, readId], confirm: true, confirmRoot: true };
  await runSync({ ...args, dryRun: true }, config, execution, options);
  const result = await runSync(args, config, execution, options);
  const { identity, baseline } = await baselineOf(storageHome);
  const { operationId } = result;
  assert.ok(operationId);
  assert.equal(baseline.confirmations[listId].operationId, operationId);
  assert.equal(baseline.attempts[readId].operationId, operationId);
  const list = await history.query('historyList', { sessionId }, identity);
  assert.equal(list.total, 1);
  assert.deepEqual(list.rows[0].summary, { selected: 2, succeeded: 1, failed: 0, skipped: 0, uncertain: 1 });
  const verified = await history.query('historyVerify', { sessionId, operationId }, identity);
  assert.equal(verified.verification.status, 'still-unknown');
  assert.equal(calls, 2);
});

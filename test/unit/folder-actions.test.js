import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFolderRequest } from '../../lib/folder-index/service.js';
import { readMappings, saveMappings } from '../../lib/folder-index/mappings.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';

const prefix = '/api/orders', path = '商城/订单';
const add = { action: 'add', prefix, path, mappingRevision: 'empty' };

async function setup(t, extra = {}) {
  const home = await mkdtemp(join(tmpdir(), 'folder-actions-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const config = { projectId: 7, branchId: 8, moduleId: 9, git: join(home, 'missing'), enabled: true, accessToken: 'fixture-only', ...extra };
  const { key } = await resolveBaselineIdentity(home, config);
  const binding = { workspaceRoot: home, localRoot: '.', id: 7, revision: 'fixture' };
  const params = { sessionId: 'one', projectId: 7, revision: binding.revision, scopeKey: key };
  const scope = { signal: new AbortController().signal, key, projectId: 7, root: '.' };
  const entries = new Map([['GET /api/orders/list', path], ['POST /api/orders/create', path],
    ['GET /api/mixed/show', path], ['GET /api/mixed/another', '商品'], ['GET /api/fixture-only/filter', '商品'],
    ['GET /api/invisible/a', 'fixture-only'], ['GET /api/invisible/b', '商品']]);
  const reader = t.mock.fn(async () => new Map(entries));
  const busy = t.mock.fn(() => false);
  const invoke = createFolderRequest({ auto: () => ({ scopeFor: () => scope, autoStatus: () => params }),
    projects: { getBinding: async () => binding }, localConfig: () => config, readConfig: () => ({ ...config }),
    publisher: { busy }, inventory: { readFolders: reader }, storageHome: home });
  const call = input => invoke('folderMappings', { ...params, ...input }, home);
  return { call, reader, busy, home, config, binding, entries };
}

test('本地读取不联网，刷新只显示一致、无敏感信息的静态父路径，不自动保存', async t => {
  const { call, reader } = await setup(t, { targetEndpointFolderId: 10 });
  assert.equal((await call({ action: 'list' })).mappingRevision, 'empty');
  assert.equal(reader.mock.callCount(), 0);
  const result = await call({ action: 'refresh' });
  assert.equal(result.fixedFolderId, 10);
  assert.equal(result.remoteCheck, 'checked');
  assert.deepEqual(result.learned, [{ prefix, path }]);
  assert.deepEqual(result.directories, ['商品', '商城', path]);
  assert.deepEqual(result.mappings, []);
  assert.doesNotMatch(JSON.stringify(result), /fixture-only/);
});

test('管理使用与同步相同的规则，支持改名、删除、失效目录、离线及版本冲突保护', async t => {
  const { call, reader, config, home, entries } = await setup(t);
  const first = await call(add);
  const mappingRevision = first.mappingRevision;
  assert.ok(first.ok && mappingRevision);
  assert.equal((await call(add)).code, 'PLAN_CHANGED');
  assert.equal((await call({ ...add, mappingRevision })).code, 'MAPPING_EXISTS');
  entries.clear();
  const edit = { action: 'edit', originalPrefix: prefix, prefix: '/v2/orders', path, mappingRevision };
  assert.equal((await call(edit)).code, 'FOLDER_NOT_FOUND');
  entries.set('GET /v2/orders/status', path);
  const result = await call({ ...edit, path: '商城' });
  assert.deepEqual(result.mappings, [{ prefix: edit.prefix, path: '商城' }]);
  assert.deepEqual(readMappings(home, config).mappings, result.mappings);
  assert.deepEqual(readMappings(home, { ...config, moduleId: 10 }).mappings, []);
  reader.mock.mockImplementation(async () => { throw new Error('offline'); });
  assert.equal((await call({ ...add, mappingRevision: result.mappingRevision })).code, 'REMOTE_UNAVAILABLE');
  const offline = await call({ action: 'refresh' });
  assert.equal(offline.remoteCheck, 'unavailable');
  assert.deepEqual(offline.mappings, result.mappings);
  const before = reader.mock.callCount();
  const removed = await call({ action: 'remove', prefix: edit.prefix, mappingRevision: offline.mappingRevision });
  assert.deepEqual(removed.mappings, []);
  assert.notEqual(removed.mappingRevision, 'empty');
  assert.equal(reader.mock.callCount(), before);
});

test('超过条数限制与数据库故障区分，不改写已有规则', async t => {
  const { call, config, home } = await setup(t);
  const saved = Array.from({ length: 1000 }, (_, i) => ({ prefix: '/api/' + i, path }));
  const mappingRevision = saveMappings(home, config, saved);
  assert.equal((await call({ ...add, mappingRevision })).code, 'MAPPING_LIMIT');
  assert.deepEqual(readMappings(home, config).mappings, saved);
});

test('导出期间换绑、配置变化或其他会话更新规则，不可覆盖', async t => {
  const { call, reader, binding, config, home, entries, busy } = await setup(t);
  assert.equal((await call({ ...add, prefix: '/fixture-only' })).code, 'INVALID_TARGET');
  busy.mock.mockImplementationOnce(() => true);
  assert.equal((await call(add)).code, 'SYNC_BUSY');
  assert.equal(reader.mock.callCount(), 0);
  reader.mock.mockImplementationOnce(async () => { saveMappings(home, config, [{ prefix, path: '商品' }]); return new Map(entries); });
  assert.equal((await call(add)).code, 'PLAN_CHANGED');
  assert.deepEqual(readMappings(home, config).mappings, [{ prefix, path: '商品' }]);
  reader.mock.mockImplementationOnce(async () => { config.moduleId++; return new Map(entries); });
  assert.equal((await call({ action: 'refresh' })).code, 'PLAN_CHANGED');
  config.moduleId--;
  reader.mock.mockImplementationOnce(async () => { binding.paused = true; return new Map(entries); });
  assert.equal((await call({ action: 'refresh' })).code, 'PLAN_CHANGED');
});

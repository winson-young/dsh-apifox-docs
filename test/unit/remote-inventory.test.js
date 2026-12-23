import test from 'node:test';
import assert from 'node:assert/strict';
import { readInventory } from '../../lib/changes/inventory.js';
import { recommendForUpload } from '../../lib/folder-policy.js';

const recommendFolders = (inventory, endpoints) => recommendForUpload(inventory, { endpoints }, undefined, {}).folders;

const config = { projectId: 17, accessToken: 'mock-test-secret' };
const doc = { openapi: '3.0.1', info: { title: 'Example', version: '1' }, paths: {} };
const escaped = '用户/账号\\/资料';
const unavailable = { code: 'INVENTORY_UNAVAILABLE' };

test('导出当前分支和模块的全部接口，保留目录转义、路径大小写和尾斜杠', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...doc, paths: {
    '/API/{userId}/': { parameters: [], description: 'text', 'x-extra': {},
      get: { 'x-apifox-folder': escaped }, patch: { tags: ['忽略标签'] } },
    '/': { head: { 'x-apifox-folder': '' } },
  } }));
  const inventory = await readInventory({ ...config, branchId: 23, moduleId: 29, targetEndpointFolderId: 99 });
  assert.deepEqual(inventory, new Map([['GET /API/{userId}/', escaped], ['PATCH /API/{userId}/', null], ['HEAD /', null]]));
  assert.equal(mock.mock.callCount(), 1);
  const [url, request] = mock.mock.calls[0].arguments;
  assert.equal(url, 'https://api.apifox.com/v1/projects/17/export-openapi');
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert.equal(request.headers.Authorization, `Bearer ${config.accessToken}`);
  assert.equal(request.headers['X-Apifox-Api-Version'], '2024-03-28');
  assert.deepEqual(JSON.parse(request.body), { branchId: 23, moduleId: 29, scope: { type: 'ALL' },
    oasVersion: '3.0', exportFormat: 'JSON', options: { includeApifoxExtensionProperties: true, addFoldersToTags: false } });
});

test('空项目允许空 paths，缺省分支与模块不传', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json(doc));
  assert.deepEqual(await readInventory(config), new Map());
  const body = JSON.parse(mock.mock.calls[0].arguments[1].body);
  assert.ok(!('branchId' in body) && !('moduleId' in body));
});

test('无效目标和已取消请求不访问网络', async t => {
  const mock = t.mock.method(globalThis, 'fetch', assert.fail);
  for (const patch of [{ projectId: 0 }, { branchId: '2' }, { moduleId: -1 }, { accessToken: 'a\nb' }, { accessToken: '' }]) {
    await assert.rejects(readInventory({ ...config, ...patch }), unavailable);
  }
  await assert.rejects(readInventory(config, AbortSignal.abort()), unavailable);
  assert.equal(mock.mock.callCount(), 0);
});

test('错误、截断、非直接文档或不完整操作均不能证明远端缺失', async t => {
  let result;
  t.mock.method(globalThis, 'fetch', async () => result());
  const invalid = [{ data: doc }, { ...doc, success: false }, { ...doc, truncated: true }, { ...doc, error: 'failed' },
    { ...doc, openapi: '2.0' }, { ...doc, info: null }, { ...doc, paths: undefined }, { ...doc, paths: [] },
    ...[{}, { parameters: [] }, { get: null }, { get: [] }, { get: {}, other: {} }, { $ref: '#/paths/foo' },
      { post: { 'x-apifox-folder': 1 } }, { get: { 'x-apifox-folder': 'a'.repeat(513) } },
      { get: { 'x-apifox-folder': config.accessToken } }].map(item => ({ ...doc, paths: { '/ok': { post: {} }, '/bad': item } }))];
  for (result of [...invalid.map(value => () => Response.json(value)), () => Response.json(doc, { status: 206 }),
    () => Response.json(doc, { status: 403 }), () => new Response(config.accessToken),
    () => { throw new Error(config.accessToken); }]) {
    await assert.rejects(readInventory(config), error => {
      assert.ok(!String(error).includes(config.accessToken) && !JSON.stringify(error).includes(config.accessToken));
      return error.code === unavailable.code;
    });
  }
});

test('限制声明长度和实际传输体积，并中止不完整的流', async t => {
  let result = Response.json(doc, { headers: { 'content-length': '999999999' } });
  t.mock.method(globalThis, 'fetch', async () => result);
  await assert.rejects(readInventory(config), unavailable);
  let cancelled = false;
  result = new Response(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(32 * 1024 * 1024 + 1)); },
    cancel() { cancelled = true; },
  }));
  await assert.rejects(readInventory(config), unavailable);
  assert.ok(cancelled);
});

test('取消与超时都覆盖响应体读取', async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const caller = new AbortController();
  let abort;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start() { queueMicrotask(() => abort.abort()); },
  })));
  for (abort of [caller, deadline]) {
    await assert.rejects(readInventory(config, abort === caller ? caller.signal : undefined), unavailable);
  }
});

function endpoint(id, extra) {
  return { id, path: id.split(' ')[1], ...extra };
}

test('优先保留原目录，再参考同路径、同控制器、最长一致前缀，推荐不会反向传播', () => {
  const inventory = new Map([['GET /v1/users', escaped], ['GET /v1/orders/all', '订单'], ['GET /v1/users/private', null]]);
  const controller = { name: 'show', source: { file: 'admin/User.php' } };
  const endpoints = [endpoint('GET /v1/users', controller), endpoint('POST /v1/users'),
    endpoint('GET /v1/users/private', controller), endpoint('GET /v1/orders/new'),
    endpoint('POST /new/profile', { controller: 'Orders' }), endpoint('GET /v1/orders/all', { controller: 'Orders' }),
    endpoint('GET /other/profile', { ...controller, source: { file: 'shop/User.php' } }), endpoint('GET /new/sibling')];
  assert.deepEqual(recommendFolders(inventory, endpoints), new Map([
    ['GET /v1/users', { path: escaped, source: 'existing' }], ['POST /v1/users', { path: escaped, source: 'sibling' }],
    ['GET /v1/orders/new', { path: '订单', source: 'prefix' }], ['POST /new/profile', { path: '订单', source: 'controller' }],
    ['GET /v1/orders/all', { path: '订单', source: 'existing' }],
  ]));
});

test('使用控制器文件全路径，拒绝目录冲突、单段前缀和部分段相似的建议', () => {
  const inventory = new Map([['GET /v1/users/all', '用户'], ['GET /v1/cards', '卡片'], ['POST /v1/cards', '其他']]);
  const source = { file: 'admin/User.php' };
  const endpoints = [endpoint('POST /v1/unknown', { source, name: 'save' }), endpoint('GET /v1/users/all', { source, name: 'list' }),
    endpoint('GET /v1/user'), endpoint('DELETE /v1/cards'), endpoint('GET /v1/cards/new'), endpoint('GET /v1'),
    endpoint('GET /v1/other', { source: { file: 'shop/User.php' }, name: 'save' })];
  assert.deepEqual(recommendFolders(inventory, endpoints), new Map([
    ['GET /v1/users/all', { path: '用户', source: 'existing' }], ['POST /v1/unknown', { path: '用户', source: 'controller' }],
  ]));
});

test('只选最长的一致前缀，控制器与前缀推荐冲突时留空', () => {
  const inventory = new Map([['GET /api/v1/users/all', '用户'], ['GET /api/v1/orders', '订单']]);
  const endpoints = [endpoint('GET /api/v1/orders', { controller: 'Orders' }),
    endpoint('POST /api/v1/users/new'), endpoint('PATCH /api/v1/users/{id}', { controller: 'Orders' })];
  assert.deepEqual(recommendFolders(inventory, endpoints), new Map([
    ['GET /api/v1/orders', { path: '订单', source: 'existing' }], ['POST /api/v1/users/new', { path: '用户', source: 'prefix' }],
  ]));
});

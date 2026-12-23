import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkFolders, recheckBatch } from '../../lib/folder-check.js';
import { readInventory } from '../../lib/changes/inventory.js';

const config = { projectId: 3, accessToken: 'private-credential' };

test('目录核对仅接受完全相同的方法和安全路径，缺字段、固定 ID、异常时不推断根目录', async () => {
  const path = '甲/子目录';
  const rows = new Map([['POST /one', path], ['GET /two', null], ['GET /three', path], ['GET /four', path],
    ['GET /five', config.accessToken], ['GET /six', '乙/子目录'], ['GET /seven', path]]);
  const items = [
    ['GET /one', { path }], ['GET /two', { source: 'root' }], ['GET /three', { source: 'fixed', folderId: 2 }],
    ['GET /four', { source: 'manual' }], ['GET /five', { path }], ['GET /six', { path }], ['GET /seven', { path }],
  ].map(([endpointId, destination]) => ({ endpointId, destination, result: 'success' }));
  items.push({ endpointId: 'POST /one', result: 'failed', destination: { path } });
  const checked = await checkFolders(items, config, undefined, async () => rows);
  assert.deepEqual(checked.items.map(row => row.status), ['pending', 'pending', 'pending', 'mismatch', 'pending', 'mismatch', 'matched']);
  assert.equal(checked.items[2].path, path);
  assert.ok(!JSON.stringify(checked).includes(config.accessToken));
  const offline = await checkFolders(items, config, undefined, async () => { throw Error('offline'); });
  assert.equal(offline.summary.pending, 7);
  assert.equal(offline.items.some(row => row.path), false);
});

test('批间核对保留父目录边界，不把名称中的转义斜杠当作层级；清单丢失或同路径被占用时停止', async () => {
  const id = 'GET /next';
  const batch = [{ id, method: 'GET', path: '/next' }];
  const inventory = new Map([['GET /ref', '一级/二级']]);
  const options = { inventory, destinations: new Map([[id, { path: '一级' }]]) };
  const run = rows => recheckBatch(batch, { ...options, folderReader: async () => rows }, config);
  await run(inventory);
  for (const rows of [undefined, new Map([['GET /ref', '一级\\/二级']]), new Map([...inventory, ['POST /next', null]])]) {
    await assert.rejects(run(rows), { code: 'PLAN_CHANGED' });
  }
});

test('已生成的文档即使只有保留的远端段变化也必须停止', async t => {
  const id = 'GET /same';
  const batch = [{ id, path: '/same', method: 'GET', confidence: 'uncertain', reviewable: true,
    completeness: { params: 'complete', requestBody: 'complete', responses: 'unknown' }, diagnosticCodes: ['response_schema_unknown'] }];
  let description = 'before';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ openapi: '3.0.3', info: { title: 'test', version: '1' },
    paths: { '/same': { get: { 'x-apifox-folder': 'A', responses: { 200: { description } } } } } }));
  const inventory = await readInventory(config);
  const options = { inventory, destinations: new Map([[id, { path: 'A' }]]), folderReader: readInventory };
  await recheckBatch(batch, options, config);
  description = 'after';
  await assert.rejects(recheckBatch(batch, options, config), { code: 'PLAN_CHANGED' });
});

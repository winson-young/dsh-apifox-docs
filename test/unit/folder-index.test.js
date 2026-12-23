import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFolderIndex, readIndexedInventory } from '../../lib/folder-index/index.js';
import { readFolderIndex, saveFolderIndex } from '../../lib/folder-index/store.js';
import { recommendForUpload } from '../../lib/folder-policy.js';

const target = { projectId: 12, branchId: 5, moduleId: 13, accessToken: 'private-value' };
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'apifox-directory-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  return { read: (reader, signal) => readIndexedInventory(reader, target, home, signal),
    stored: () => readFolderIndex(home, target), home };
}

test('目录索引从完整导出学习最长分段前缀，保留转义、中文和重复叶名，不按单段或子串归类', () => {
  const index = createFolderIndex(new Map([['GET /v1/sales/orders/list', 'sales/orders'],
    ['POST /v1/sales/quotes/add', 'sales/quotes'], ['GET /other', '售后/账号\\/资料/订单'],
    ['GET /store', '商城/订单'], ['GET /a/b/{id}/q', '会员/明细']]));
  assert.deepEqual([...index.paths], ['sales', 'sales/orders', 'sales/quotes', '售后', '售后/账号\\/资料',
    '售后/账号\\/资料/订单', '商城', '商城/订单', '会员', '会员/明细']);
  assert.equal(index.prefix('/v1/sales/orders/get'), 'sales/orders');
  assert.equal(index.prefix('/v1/sales/unknown'), null);
  assert.equal(index.prefix('/v1/sale'), undefined);
  assert.equal(index.prefix('/v1'), undefined);
  assert.equal(index.prefix('/a/b/{other}'), '会员/明细');
  assert.equal(index.hierarchy('/sales/orders/export'), 'sales/orders');
  assert.equal(index.hierarchy('/sales/ord'), undefined);
  assert.equal(index.hierarchy('/商城/订单/detail'), '商城/订单');
  assert.equal(index.hierarchy('/售后/账号/资料'), undefined);
});

test('重复完整导出复用安全索引，不保留操作、URL、敏感目录或凭据；空导出替换旧证据', async t => {
  const { stored, read } = await fixture(t);
  const rows = () => new Map([['GET /private/api/secret', '营销/客户'], ['POST /private/api/detail', '营销/客户'],
    ['GET /sensitive', 'X/private-value'], ['GET /secret', '订单/token=secret']]);
  const first = await read(rows);
  const record = stored();
  assert.equal(first.index.prefix('/private/api/new'), '营销/客户');
  assert.deepEqual([...first.index.paths], ['营销', '营销/客户']);
  assert.doesNotMatch(record.value, /private|secret|token=|GET |POST |accessToken/);
  const second = await read(rows);
  assert.equal(second.index.prefix('/private/api/new'), '营销/客户');
  assert.equal(stored().revision, record.revision);
  await assert.rejects(read(async () => { throw Error('no export'); }));
  assert.equal(stored().revision, record.revision);
  const empty = await read(() => new Map());
  assert.equal(empty.index.paths.size, 0);
  assert.notEqual(stored().revision, record.revision);
  assert.equal(empty.index.prefix('/private/api/new'), undefined);
});

test('旧请求晚到不能覆盖新目录；中止与损坏快照不向上传提供陈旧证据', async t => {
  const { stored, read, home } = await fixture(t);
  const slow = Promise.withResolvers();
  const older = read(() => slow.promise);
  const current = () => new Map([['GET /one/two/action', '新目录']]);
  await read(current);
  const latest = stored();
  slow.resolve(new Map([['GET /one/two/action', '旧目录']]));
  await older;
  assert.deepEqual(stored(), latest);
  const ctrl = new AbortController();
  await assert.rejects(read(() => { ctrl.abort(); return new Map(); }, ctrl.signal), { name: 'AbortError' });
  assert.deepEqual(stored(), latest);
  assert.ok(saveFolderIndex(home, target, latest.value.replace('新目录', '旧目录'), latest.revision));
  const { index } = await read(current);
  assert.equal(index.prefix('/one/two/new'), '新目录');
  assert.doesNotMatch(stored().value, /旧目录/);
});

test('新路径可复用已证实的目录层级；名称变化或冲突后禁止按本地旧路径自动重建', () => {
  const id = 'GET /sales/orders/export';
  const scan = { endpoints: [{ id, path: '/sales/orders/export' }] };
  const inventory = new Map([['GET /unrelated', 'sales/orders']]);
  assert.deepEqual(recommendForUpload(inventory, scan, {}, {}).folders.get(id), { source: 'hierarchy', path: 'sales/orders' });
  const previous = { confirmations: { [id]: { folderPath: '旧目录' } } };
  const clash = recommendForUpload(inventory, scan, previous, {});
  assert.ok(clash.conflicts.has(id));
  assert.equal(clash.folders.size, 0);
  assert.equal(recommendForUpload(new Map(), scan, previous, {}).folders.size, 0);
});

test('同前缀、同控制器或同路径全部缺少目录时只显示未匹配，不误报为冲突', () => {
  const id = 'GET /shop/orders/new';
  const existing = 'GET /shop/orders/list';
  const endpoint = { id, path: '/shop/orders/new' };
  const sample = { id: existing, path: '/shop/orders/list', controller: 'Orders' };
  const rows = new Map([[existing, null]]);
  for (const endpoints of [[endpoint], [sample, { ...endpoint, controller: 'Orders' }]]) {
    const result = recommendForUpload(rows, { endpoints }, {}, {});
    assert.equal(result.conflicts.size, 0);
    assert.equal(result.folders.size, 0);
  }
  rows.set('POST /shop/orders/new', null);
  assert.equal(recommendForUpload(rows, { endpoints: [endpoint] }, {}, {}).conflicts.size, 0);
  rows.set('GET /shop/orders/old', '业务');
  rows.set('GET /shop/orders/older', '归档');
  rows.delete('POST /shop/orders/new');
  assert.ok(recommendForUpload(rows, { endpoints: [endpoint] }, {}, {}).conflicts.has(id));
});

test('索引超出预算时保留已有接口，但不用部分样本或单独层级为新接口猜目录', () => {
  const rows = new Map([['GET /sales/orders/list', 'sales/orders']]);
  for (let i = 0; i < 350; i++) rows.set('GET /bulk/' + i, `root/${i}/` + 'a/'.repeat(200) + 'b');
  const endpoints = ['list', 'new'].map(name => ({ id: `GET /sales/orders/${name}`, path: `/sales/orders/${name}`, controller: 'Orders' }));
  const result = recommendForUpload(rows, { endpoints }, {}, {});
  assert.deepEqual(result.folders.get(endpoints[0].id), { source: 'existing', path: 'sales/orders' });
  assert.equal(result.folders.has(endpoints[1].id), false);
  assert.equal(result.conflicts.size, 0);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readMappings, saveMappings } from '../../lib/folder-index/mappings.js';
import { readIndexedInventory } from '../../lib/folder-index/index.js';
import { recommendForUpload, resolveDestinations } from '../../lib/folder-policy.js';
import { persistMappingUpdate } from '../../lib/folder-index/choices.js';
import { withStore } from '../../lib/sqlite.js';

const target = { projectId: 12, branchId: 3, moduleId: 5, accessToken: 'private-value' };
const rules = [{ prefix: '/sales/orders', path: '业务/归档' }];
async function temp(t) {
  const home = await mkdtemp(join(tmpdir(), 'apifox-mapping-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  return home;
}

test('显式规则按目标隔离，拒绝过期修改、不规范路径与敏感字段，写入只保留必要字段', async t => {
  const home = await temp(t);
  const invalid = [null, '', '/', '/a/', 'a/b', '/a//b', '/a/*', '/a/../b', '/a?q', '/private-value', '/a/{id}'];
  for (const prefix of invalid) assert.throws(() => saveMappings(home, target, [{ prefix, path: '业务' }]));
  for (const path of [null, 'a//b', 'token=value', 'private-value']) {
    assert.throws(() => saveMappings(home, target, [{ prefix: '/a', path }]));
  }
  assert.throws(() => saveMappings(home, target, [...rules, ...rules]));
  const revision = saveMappings(home, target, [{ ...rules[0], accessToken: target.accessToken }]);
  assert.ok(revision);
  assert.deepEqual(readMappings(home, target), { revision, mappings: rules });
  for (const field of ['projectId', 'moduleId', 'branchId']) {
    assert.deepEqual(readMappings(home, { ...target, [field]: 21 }), { mappings: [] });
  }
  assert.equal(saveMappings(home, target, []), false);
  assert.ok(saveMappings(home, target, [], revision));
  assert.equal(saveMappings(home, target, rules, revision), false);
});

test('规则在重新导出后仍优先，已存在的方法保持目录；失效或损坏时不向弱依据降级', async t => {
  const home = await temp(t);
  const path = '/sales/orders/new';
  const id = 'GET ' + path;
  const scan = { endpoints: [{ id, path }] };
  const rows = new Map([['GET /sales/orders/list', 'sales/orders'], ['GET /other', '业务/归档']]);
  const match = async () => {
    const { inventory, index } = await readIndexedInventory(() => new Map(rows), target, home);
    return recommendForUpload(inventory, scan, {}, target, index);
  };
  assert.equal((await match()).folders.get(id).source, 'prefix');
  saveMappings(home, target, rules);
  assert.deepEqual((await match()).folders.get(id), { path: '业务/归档', source: 'mapping' });
  rows.set(id, '原目录');
  assert.deepEqual((await match()).folders.get(id), { path: '原目录', source: 'existing' });
  rows.delete(id);
  rows.delete('GET /other');
  assert.ok((await match()).conflicts.has(id));
  assert.deepEqual(readMappings(home, target).mappings, rules);
  withStore(home, true, store => store.put('folder_mappings', store.list('folder_mappings')[0].key, '{'));
  assert.ok((await match()).conflicts.has(id));
});

test('整组选择只记一次相同前缀，拒绝冲突记忆；旧计划不能跨目标或覆盖新规则', async t => {
  const home = await temp(t);
  const ids = ['GET /sales/orders/new', 'POST /sales/orders/add'];
  const read = () => new Map([['GET /other', '业务/归档']]);
  saveMappings(home, target, rules);
  const snapshot = await readIndexedInventory(read, target, home);
  const choose = paths => resolveDestinations(ids, { ...snapshot, config: target,
    folderChoices: paths.map((path, i) => ({ id: ids[i], path, remember: true })) });
  assert.throws(() => choose(['业务', '业务/归档']), { code: 'INVALID_TARGET' });
  const { mappingUpdate, folderEditor } = choose(['业务', '业务']);
  assert.ok(folderEditor.items.every(row => row.remember && row.previousPath === '业务/归档'));
  assert.deepEqual(readMappings(home, target).mappings, rules);
  assert.equal(persistMappingUpdate(home, { ...target, branchId: 9 }, mappingUpdate), false);
  assert.equal(persistMappingUpdate(home, target, mappingUpdate), true);
  assert.deepEqual(readMappings(home, target).mappings, [{ prefix: '/sales/orders', path: '业务' }]);
  assert.equal(persistMappingUpdate(home, target, mappingUpdate), false);
});

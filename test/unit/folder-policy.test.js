import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeDestinations, recommendForUpload, resolveDestinations } from '../../lib/folder-policy.js';

const endpoint = (path, controller) => ({ id: 'GET ' + path, path, controller });
const dealer = '/marketing/dealer/';
const added = endpoint(dealer + 'getrebatepointchangedlist', 'Dealer');
const existing = ['all', 'create', 'detail', 'list', 'update'].map(name => endpoint(dealer + name, 'Dealer'));
const dir = 'marketing/dealer';

test('经销商接口从同控制器匹配多级目录；指定 ID 不叠加路径，远端不可用不复用旧建议', () => {
  const inventory = new Map(existing.map(({ id }) => [id, dir]));
  const scan = { endpoints: [...existing, added] };
  const { folders } = recommendForUpload(inventory, scan, undefined, {});
  const ids = [added.id];
  const auto = resolveDestinations(ids, { folders, inventory });
  assert.deepEqual(auto.rootIds, []);
  assert.deepEqual(auto.destinations.get(added.id), { source: 'controller', path: dir });
  assert.deepEqual(auto.folders, auto.destinations);
  const fixed = resolveDestinations(ids, { inventory, folders, targetEndpointFolderId: 15 });
  assert.equal(fixed.folders.size, 0);
  assert.deepEqual(fixed.destinations.get(added.id), { source: 'fixed', folderId: 15 });
  assert.deepEqual(resolveDestinations(ids, { folders }).rootIds, ids);
});

test('无路径的已存在接口保留原位；同批未匹配接口与 CREATE_NEW 不得借用保留许可', () => {
  const [old] = existing;
  const inventory = new Map([[old.id, null]]);
  const ids = [old.id, added.id];
  const result = resolveDestinations(ids, { inventory });
  const plan = {};
  describeDestinations(plan, result);
  assert.deepEqual(plan, { keptCount: 1, rootIds: [added.id] });
  assert.deepEqual(result.destinations.get(old.id), { source: 'existing' });
  assert.deepEqual(result.destinations.get(added.id), { source: 'root' });
  assert.deepEqual(resolveDestinations(ids, { inventory, overwriteBehavior: 'CREATE_NEW' }).rootIds, ids);
});

test('恢复目录保留斜线转义，空层级、控制字符和敏感目录均不出现在推荐中', () => {
  const scan = { endpoints: [added] };
  const path = '用户/账号\\/资料';
  const recommend = folderPath => recommendForUpload(new Map([['GET /other', path]]), scan,
    { confirmations: { [added.id]: { folderPath } } }, { accessToken: 'testSensitive' }).folders;
  assert.deepEqual(recommend(path).get(added.id), { path, source: 'previous' });
  for (const bad of ['/', ' / ', '业务//子目录', '业务/  ', '业务/\n', '业务/testSensitive', '业务/token=abc']) {
    assert.equal(recommend(bad).size, 0);
  }
});

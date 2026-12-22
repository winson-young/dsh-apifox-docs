import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { createProjectBindingStore, rootKeyOf } from '../../lib/project-bindings.js';
import { databasePath, withStore } from '../../lib/sqlite.js';

const first = { projectId: 11, projectName: '商城' };
const second = { projectId: 22, projectName: '库存' };
const changed = { code: 'BINDING_CHANGED' };
const corrupt = { code: 'BINDING_CORRUPT' };
const invalid = { code: 'PROJECT_ROOT_INVALID' };
const windows = process.platform === 'win32';
const linkDirectory = (target, path) => symlink(target, path, windows ? 'junction' : 'dir');

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'apifox-directory-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const workspace = join(home, '工作区');
  await mkdir(join(workspace, 'Shop'), { recursive: true });
  await mkdir(join(workspace, 'Inventory'));
  const file = databasePath(home);
  const shop = await realpath(join(workspace, 'Shop'));
  const key = createHash('sha256').update(windows ? shop.toLowerCase() : shop).digest('hex');
  const row = () => withStore(home, false, db => db.get('project_bindings', key));
  const replace = (data, at) => withStore(home, true, db => db.put('project_bindings', key, data, at));
  const list = (table = 'project_bindings') => withStore(home, false, db => db.list(table));
  return { home, workspace, dir: dirname(file), shop, key, file, row, replace, list, store: createProjectBindingStore(home) };
}

test('按真实目录复用绑定，隔离不同子目录，读取不创建文件', async (t) => {
  const { store, workspace, home, shop, key, dir, file, row, list } = await fixture(t);
  assert.equal(await store.read(workspace, 'Shop'), null);
  await assert.rejects(stat(dir), { code: 'ENOENT' });
  const target = { branchId: 3, targetSchemaFolderId: 9 };
  const record = await store.write(workspace, 'Shop', { ...first, sessionId: 'secret', accessToken: 'secret',
    target: { ...target, moduleId: null } }, null);
  assert.deepEqual(record, { version: 1, rootKey: key, projectRoot: shop, workspaceRoot: await realpath(workspace),
    ...first, target, revision: record.revision, createdAt: record.createdAt, updatedAt: record.createdAt });
  assert.match(record.revision, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(new Date(record.createdAt).toISOString(), record.createdAt);
  const { value, updatedAt, revision } = row();
  assert.deepEqual({ ...JSON.parse(value), revision, updatedAt: new Date(updatedAt).toISOString() }, record);
  if (!windows) {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
  }
  assert.equal(rootKeyOf(shop), key);
  assert.equal(rootKeyOf(shop.toUpperCase()) === key, windows);
  if (windows) assert.deepEqual(await store.read(workspace.toUpperCase(), 'SHOP'), record);
  const inventory = await store.write(workspace, 'Inventory', second, null);
  assert.equal(inventory.target, null);
  assert.notEqual(inventory.rootKey, key);
  const reopened = createProjectBindingStore(home);
  assert.deepEqual(await reopened.read(shop, '.'), record);
  assert.deepEqual(await reopened.read(workspace, 'Inventory'), inventory);
  assert.equal(await reopened.read(workspace, '.'), null);
  assert.equal(list().length, 2);
  assert.deepEqual(await readdir(dir), [basename(file)]);
});

test('链接解析到同一项目，越界、文件和不存在的路径均拒绝', async (t) => {
  const { store, workspace, home, shop } = await fixture(t);
  await linkDirectory(shop, join(workspace, 'alias'));
  await linkDirectory(home, join(workspace, 'outside'));
  const record = await store.write(workspace, 'alias', first, null);
  assert.deepEqual(await store.read(workspace, 'Shop'), record);
  await writeFile(join(workspace, 'file'), 'x');
  for (const root of ['outside', '..', home, 'file', 'missing', '', 'bad\0path']) {
    await assert.rejects(store.read(workspace, root), invalid);
    await assert.rejects(store.write(workspace, root, second, null), invalid);
  }
  assert.throws(() => rootKeyOf('relative'), invalid);
  await assert.rejects(store.read('.', '.'), invalid);
});

test('并发更新只提交一次，过期写入与过期清除都不能执行取消回调', async (t) => {
  const { store, home, workspace, shop, key, list } = await fixture(t);
  const previous = await store.write(workspace, 'Shop', first, null);
  const other = createProjectBindingStore(home);
  let calls = 0;
  async function beforeCommit() {
    calls++;
    assert.deepEqual(await other.read(shop, '.'), previous);
  }
  const results = await Promise.allSettled([
    store.write(workspace, 'Shop', second, previous.revision, beforeCommit, key),
    other.write(shop, '.', { ...first, target: { overwriteBehavior: 'OVERWRITE_EXISTING' } }, previous.revision, beforeCommit),
  ]);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(results.find((item) => item.status === 'rejected').reason.code, changed.code);
  const saved = results.find((item) => item.status === 'fulfilled').value;
  assert.notEqual(saved.revision, previous.revision);
  assert.equal(saved.createdAt, previous.createdAt);
  assert.deepEqual(await other.read(shop, '.'), saved);
  await assert.rejects(store.write(shop, '.', first, null, beforeCommit), changed);
  await assert.rejects(store.write(shop, '.', null, previous.revision, beforeCommit), changed);
  assert.equal(calls, 1);
  assert.equal(await store.write(shop, '.', null, saved.revision, async () => {
    assert.deepEqual(await other.read(shop, '.'), saved);
    calls++;
  }), null);
  assert.equal(calls, 2);
  assert.equal(await other.read(shop, '.'), null);
  assert.deepEqual(list(), []);
  assert.deepEqual(list('binding_locks'), []);
});

test('回调失败或提交时项目目录切换均保留旧记录并释放写锁', async (t) => {
  const { store, workspace, shop, key, list } = await fixture(t);
  const previous = await store.write(workspace, 'Shop', first, null);
  await assert.rejects(store.write(workspace, 'Inventory', second, null, assert.fail, key), changed);
  for (const project of [second, null]) {
    await assert.rejects(store.write(shop, '.', project, previous.revision, async () => { throw new Error('取消失败'); }), /取消失败/);
  }
  const alias = join(workspace, 'alias');
  await linkDirectory(shop, alias);
  await assert.rejects(store.write(workspace, 'alias', second, previous.revision, async () => {
    await unlink(alias);
    await linkDirectory(join(workspace, 'Inventory'), alias);
  }, key), changed);
  assert.deepEqual(list().map(item => item.key), [key]);
  assert.deepEqual(list('binding_locks'), []);
  assert.deepEqual(await store.read(shop, '.'), previous);
  assert.equal(await store.read(workspace, 'alias'), null);
  assert.equal((await store.write(shop, '.', second, previous.revision)).projectId, second.projectId);
});

test('异步回调期间外部修改记录后不覆盖其他版本，也不删除损坏记录', async (t) => {
  const { store, shop, row, replace } = await fixture(t);
  const old = await store.write(shop, '.', first, null);
  const { value, updatedAt } = row();
  const replacement = await store.write(shop, '.', second, old.revision);
  await assert.rejects(store.write(shop, '.', first, replacement.revision, () => replace(value, updatedAt)), changed);
  const { revision } = row();
  assert.deepEqual(await store.read(shop, '.'), { ...old, revision });
  await assert.rejects(store.write(shop, '.', null, revision, () => replace('{')), corrupt);
  assert.equal(row().value, '{');
});

test('取消期间锁被替换，不能提交或删除后续写者的锁', async (t) => {
  const { store, home, shop, key, list } = await fixture(t);
  const previous = await store.write(shop, '.', first, null);
  let revision;
  await assert.rejects(store.write(shop, '.', second, previous.revision, () => {
    revision = withStore(home, true, db => db.put('binding_locks', key, String(process.pid)));
  }), changed);
  assert.equal(list('binding_locks')[0].revision, revision);
  assert.deepEqual(await store.read(shop, '.'), previous);
});

test('项目与目标值只接受正整数 ID 和明确支持的配置项', async (t) => {
  const { store, shop } = await fixture(t);
  for (const fields of [{ projectId: '1' }, { projectId: 0 }, { projectId: Number.MAX_SAFE_INTEGER + 1 },
    { projectName: ' ' }, { target: [] }, { target: { moduleId: -1 } }, { target: { branchId: 1.5 } },
    { target: { overwriteBehavior: 'unknown' } }, { target: { accessToken: 'secret' } }]) {
    await assert.rejects(store.write(shop, '.', { ...first, ...fields }, null, assert.fail), TypeError);
  }
  const target = { branchId: 1, moduleId: 2, targetEndpointFolderId: 3, targetSchemaFolderId: 4, overwriteBehavior: 'AUTO_MERGE' };
  await store.write(shop, '.', { ...first, target }, null);
  assert.deepEqual((await store.read(shop, '.')).target, target);
});

test('损坏、未知版本、身份不符与超限记录不会被覆盖或删除', async (t) => {
  const { store, workspace, file, shop, row, replace } = await fixture(t);
  const good = await store.write(workspace, 'Shop', first, null);
  const { value: json, updatedAt } = row();
  const limit = json + ' '.repeat(65536 - Buffer.byteLength(json));
  const revision = replace(limit, updatedAt);
  assert.deepEqual(await store.read(shop, '.'), { ...good, revision });
  const broken = [{ version: 2 }, { projectRoot: workspace }, { rootKey: '0'.repeat(64) }, { revision: 1 },
    { projectId: 0 }, { target: { moduleId: '3' } }, { createdAt: 'invalid' }, { sessionId: 'test' }];
  for (const data of ['{', 'null', limit + ' ', Buffer.from([255]), ...broken.map(item => JSON.stringify({ ...JSON.parse(json), ...item }))]) {
    const brokenRevision = replace(data);
    await assert.rejects(store.read(shop, '.'), corrupt);
    await assert.rejects(store.write(shop, '.', second, null, assert.fail), corrupt);
    await assert.rejects(store.write(shop, '.', null, brokenRevision, assert.fail), corrupt);
    assert.deepEqual(row().value, data);
  }
  const restored = replace(json, updatedAt);
  assert.deepEqual(await store.read(shop, '.'), { ...good, revision: restored });
  await link(file, join(workspace, 'hard-link'));
  await assert.rejects(store.write(shop, '.', second, restored), corrupt);
});

test('拒绝通过存储目录链接把绑定写到工作区', async (t) => {
  const { store, home, workspace, shop } = await fixture(t);
  await linkDirectory(workspace, join(home, '.dsh'));
  await assert.rejects(store.read(shop, '.'), corrupt);
  await assert.rejects(store.write(shop, '.', first, null), corrupt);
  await assert.rejects(stat(join(workspace, 'apifox-docs')), { code: 'ENOENT' });
});

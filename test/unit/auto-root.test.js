import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { discoverRoots } from '../../lib/auto/project-root.js';

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'auto-root-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const workspace = join(base, 'work');
  await mkdir(workspace);
  async function add(file, content = '') {
    const path = join(workspace, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  const composer = (root, name) => add(join(root, 'composer.json'), JSON.stringify({ require: { [name]: '*' } }));
  return { workspace, composer, add };
}

test('根目录及多个嵌套项目按工作区相对路径稳定返回，候选 ID 不含路径', async (t) => {
  const { workspace, composer } = await fixture(t);
  assert.deepEqual(await discoverRoots(workspace), []);
  await composer('.', 'laravel/framework');
  await composer('服务 甲/backend', 'topthink/framework');
  await composer('api', 'workerman/webman-framework');
  const projects = await discoverRoots(workspace);
  assert.deepEqual(projects.map(({ root, framework }) => [root, framework]), [
    ['.', 'laravel'], ['api', 'webman'], ['服务 甲/backend', 'thinkphp'],
  ]);
  assert.equal(new Set(projects.map(({ id }) => id)).size, 3);
  for (const { id } of projects) assert.match(id, /^[a-f0-9]{24}$/);
  assert.deepEqual(await discoverRoots(workspace), projects);
});

test('无 Composer 项目复用目录推断，损坏或不明确的清单不能触发自动选择', async (t) => {
  const { workspace, add } = await fixture(t);
  await add('legacy/app/api/controller/User.php');
  await add('chat/config/route.php');
  await add('chat/start.php', '<?php support\\App::run();');
  await add('chat/app/controller/User.php');
  await add('broken/composer.json', '{');
  await add('broken/app/api/controller/User.php');
  await add('conflict/composer.json', JSON.stringify({ require: { 'topthink/framework': '*', 'laravel/framework': '*' } }));
  assert.deepEqual((await discoverRoots(workspace)).map(({ root, framework }) => [root, framework]), [
    ['chat', 'webman'], ['legacy', 'thinkphp'],
  ]);
});

test('跳过工作区外链接、循环链接、隐藏目录与依赖目录', async (t) => {
  const { workspace, composer } = await fixture(t);
  for (const root of ['../outside', 'vendor/pkg', 'node_modules/pkg', '.git/pkg', 'runtime/cache']) {
    await composer(root, 'laravel/framework');
  }
  await symlink(join(workspace, '..', 'outside'), join(workspace, 'alias'), 'junction');
  await symlink(workspace, join(workspace, 'cycle'), 'junction');
  assert.deepEqual(await discoverRoots(workspace), []);
});

test('发现超限时不返回部分候选，取消时传播原始原因', async (t) => {
  const { workspace, composer } = await fixture(t);
  await composer('.', 'laravel/framework');
  await mkdir(join(workspace, ...Array(25).fill('x')), { recursive: true });
  await assert.rejects(discoverRoots(workspace), { code: 'DISCOVERY_LIMIT' });
  const reason = new Error('cancel');
  await assert.rejects(discoverRoots(workspace, { signal: AbortSignal.abort(reason) }), (error) => error === reason);
  await assert.rejects(discoverRoots(''), /工作区目录/);
  await assert.rejects(discoverRoots(join(workspace, 'composer.json')), /必须是目录/);
});

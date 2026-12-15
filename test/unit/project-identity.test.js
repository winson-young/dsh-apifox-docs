import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';
import { resolveBaselineConfig, resolveWatchConfig } from '../../lib/config.js';

const exec = promisify(execFile);
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
const gitOptions = {
  env: { ...gitEnv, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file' },
  timeout: 10_000,
};

async function git(root, ...args) {
  const { stdout } = await exec('git', ['-c', 'user.name=Baseline Test', '-c', 'user.email=baseline@example.test',
    '-c', 'commit.gpgSign=false', ...args], { ...gitOptions, cwd: root });
  return stdout.trim();
}

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-baseline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function repo(root, name) {
  const directory = await mkdir(join(root, name), { recursive: true });
  await git(directory, 'init', '--initial-branch=main');
  return directory;
}

async function commit(root) {
  await git(root, 'commit', '--allow-empty', '-m', 'test');
  return git(root, 'rev-parse', 'HEAD');
}

function withoutGit(root, options) {
  return resolveBaselineIdentity(root, { ...options, git: join(root, 'missing-baseline-git') });
}

test('模块与两类目录参与身份隔离，配置投影保留实际目标', async (t) => {
  const root = await workspace(t);
  const defaults = { projectId: 11, branchId: 22 };
  const keys = new Set([(await withoutGit(root, defaults)).key]);
  for (const field of ['moduleId', 'targetEndpointFolderId', 'targetSchemaFolderId']) {
    const config = { ...defaults, [field]: 42 };
    const target = await withoutGit(root, config);
    assert.equal(target[field], 42);
    keys.add(target.key);
    for (const project of [resolveBaselineConfig(config), resolveWatchConfig(config)]) {
      assert.deepEqual(await withoutGit(root, project), target);
    }
  }
  assert.equal(keys.size, 4);
});

test('识别空仓库、普通分支和使用完整提交标识的 detached HEAD', async (t) => {
  const root = await workspace(t);
  const repository = await repo(root, '目录 含空格');
  const empty = await resolveBaselineIdentity(repository);
  assert.equal(empty.mode, 'git');
  assert.equal(empty.branch, 'main');
  assert.match(empty.key, /^[0-9a-f]{24}$/);
  assert.equal(empty.projectRoot, await realpath(repository));
  const firstCommit = await commit(repository);
  assert.equal((await resolveBaselineIdentity(repository)).key, empty.key);
  await git(repository, 'checkout', '-b', 'topic/修复');
  const branch = await resolveBaselineIdentity(repository);
  assert.equal(branch.branch, 'topic/修复');
  assert.notEqual(branch.key, empty.key);
  const secondCommit = await commit(repository);
  assert.equal((await resolveBaselineIdentity(repository)).key, branch.key);

  await git(repository, 'checkout', '--detach', firstCommit);
  const detached = await resolveBaselineIdentity(repository);
  assert.equal(detached.branch, 'detached:' + firstCommit);
  assert.notEqual(detached.key, empty.key);
  assert.equal((await resolveBaselineIdentity(repository)).key, detached.key);
  await git(repository, 'checkout', '--detach', secondCommit);
  const changed = await resolveBaselineIdentity(repository);
  assert.equal(changed.branch, 'detached:' + secondCommit);
  assert.notEqual(changed.key, detached.key);
});

test('无 origin 的 worktree 以 common dir 共享同一分支或提交，隔离相对项目目录', async (t) => {
  const root = await workspace(t);
  const repository = await repo(root, 'main-repo');
  const head = await commit(repository);
  const detachedWorktree = join(root, 'detached-worktree');
  await git(repository, 'worktree', 'add', '--detach', detachedWorktree, head);
  await git(repository, 'checkout', '--detach', head);
  const firstProject = await mkdir(join(repository, 'packages', '产品'), { recursive: true });
  const secondProject = await mkdir(join(detachedWorktree, 'packages', '产品'), { recursive: true });
  const otherProject = await mkdir(join(detachedWorktree, 'packages', '另一个'), { recursive: true });
  const [a, b, c, d] = await Promise.all([
    resolveBaselineIdentity(firstProject), resolveBaselineIdentity(secondProject),
    resolveBaselineIdentity(otherProject), resolveBaselineIdentity(detachedWorktree),
  ]);
  assert.equal(a.mode, 'git');
  assert.equal(b.mode, 'git');
  assert.equal(a.key, b.key);
  assert.notEqual(a.projectRoot, b.projectRoot);
  assert.notEqual(c.key, a.key);
  assert.notEqual(d.key, b.key);
  const unrelated = await repo(root, 'unrelated');
  assert.notEqual((await resolveBaselineIdentity(unrelated)).key, d.key);
});

test('同 origin 的本地 clone 归一身份且可区分不同端口、主机和仓库路径', async (t) => {
  const root = await workspace(t);
  const first = await repo(root, 'first');
  await commit(first);
  const second = join(root, 'second');
  await git(root, 'clone', '--local', './first', 'second');
  const aProject = await mkdir(join(first, 'services', 'api'), { recursive: true });
  const bProject = await mkdir(join(second, 'services', 'api'), { recursive: true });
  await git(first, 'remote', 'add', 'origin', 'HTTPS://sensitive-user:fake-token@EXAMPLE.test:443/org/repo.git?secret=alpha#secret-fragment');
  await git(second, 'remote', 'set-url', 'origin', 'https://other-user@example.test/org/repo.git?secret=beta');
  const a = await resolveBaselineIdentity(aProject, { projectId: 12, branchId: 4 });
  const b = await resolveBaselineIdentity(bProject, { projectId: 12, branchId: 4 });
  assert.equal(a.mode, 'git');
  assert.equal(a.key, b.key);
  assert.deepEqual(Object.keys(a).sort(), ['branch', 'branchId', 'key', 'mode', 'projectId', 'projectRoot']);
  for (const sensitive of ['sensitive-user', 'fake-token', 'secret-fragment', 'example.test', '/org/repo.git']) {
    assert.ok(!JSON.stringify(a).includes(sensitive));
  }
  assert.notEqual((await resolveBaselineIdentity(aProject, { projectId: 13, branchId: 4 })).key, a.key);
  assert.notEqual((await resolveBaselineIdentity(aProject, { projectId: 12, branchId: 9 })).key, a.key);
  for (const origin of [
    'https://example.test:8443/org/repo.git', 'https://another.test/org/repo.git',
    'https://example.test/other/repo.git', 'https://example.test/org/Repo.git',
    'https://example.test/org//repo.git', 'https://example.test/org/repo',
  ]) {
    await git(second, 'remote', 'set-url', 'origin', origin);
    assert.notEqual((await resolveBaselineIdentity(bProject, { projectId: 12, branchId: 4 })).key, a.key, origin);
  }
});

test('本地文件远端仅用文本识别，保留路径并隔离相对 origin', async (t) => {
  const root = await workspace(t);
  const first = await repo(root, 'first');
  const second = await repo(root, 'second');
  for (const directory of [first, second]) {
    await git(directory, 'remote', 'add', 'origin', 'file://share.example.test/path/not-available.git');
  }
  const shared = await resolveBaselineIdentity(first);
  assert.equal(shared.mode, 'git');
  assert.equal((await resolveBaselineIdentity(second)).key, shared.key);
  await git(second, 'remote', 'set-url', 'origin', 'file://share.example.test/path/different.git');
  assert.notEqual((await resolveBaselineIdentity(second)).key, shared.key);
  for (const directory of [first, second]) {
    await git(directory, 'remote', 'set-url', 'origin', './sibling.git');
  }
  assert.notEqual((await resolveBaselineIdentity(first)).key, (await resolveBaselineIdentity(second)).key);
});

test('SSH 保留端口，以及 SCP 相对路径和绝对路径的区别', async (t) => {
  const root = await workspace(t);
  const repository = await repo(root, 'repo');
  await git(repository, 'remote', 'add', 'origin', 'a@Example.test:/org/repo.git');
  const absolute = await resolveBaselineIdentity(repository);
  await git(repository, 'remote', 'set-url', 'origin', 'ssh://b@example.test:22/org/repo.git');
  assert.equal((await resolveBaselineIdentity(repository)).key, absolute.key);
  await git(repository, 'remote', 'set-url', 'origin', 'ssh://b@example.test:122/org/repo.git');
  assert.notEqual((await resolveBaselineIdentity(repository)).key, absolute.key);
  await git(repository, 'remote', 'set-url', 'origin', 'b@example.test:org/repo.git');
  assert.notEqual((await resolveBaselineIdentity(repository)).key, absolute.key);
});

test('采用 Git 的首个 origin URL，并忽略仓库外的 Git 环境覆盖', async (t) => {
  const root = await workspace(t);
  const repository = await repo(root, 'repository');
  const other = await repo(root, 'other');
  const outside = await mkdir(join(root, 'outside'), { recursive: true });
  await git(repository, 'remote', 'add', 'origin', 'ssh://example.test/first.git');
  const expected = await resolveBaselineIdentity(repository);
  await git(repository, 'config', '--add', 'remote.origin.url', 'ssh://example.test/second.git');
  const overrides = {
    GIT_DIR: join(other, '.git'), GIT_WORK_TREE: outside, GIT_COMMON_DIR: join(other, '.git'),
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: 'ssh://example.test/forged.git',
    GIT_CEILING_DIRECTORIES: root,
  };
  const old = Object.fromEntries(Object.keys(overrides).map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  Object.assign(process.env, overrides);
  assert.equal((await resolveBaselineIdentity(repository)).key, expected.key);
  assert.equal((await resolveBaselineIdentity(outside)).mode, 'path');
  assert.equal((await resolveBaselineIdentity(join(repository, '.git'))).mode, 'path');
});

test('非仓库、Git 缺失及 Git 失败降级至真实路径，并隔离 Apifox 项目和分支', async (t) => {
  const root = await workspace(t);
  const outside = await mkdir(join(root, 'outside'), { recursive: true });
  const repository = await repo(root, 'repository');
  const original = await resolveBaselineIdentity(outside, { projectId: 7, branchId: 3 });
  assert.deepEqual(original, {
    key: original.key, projectRoot: await realpath(outside), mode: 'path', projectId: 7, branchId: 3,
  });
  assert.deepEqual(await withoutGit(outside, { projectId: 7, branchId: 3 }), original);
  assert.notEqual((await withoutGit(outside, { projectId: 8, branchId: 3 })).key, original.key);
  assert.notEqual((await withoutGit(outside, { projectId: 7, branchId: 2 })).key, original.key);
  assert.equal((await withoutGit(repository)).mode, 'path');
  assert.equal((await resolveBaselineIdentity(repository, { git: process.execPath })).mode, 'path');
  await assert.rejects(resolveBaselineIdentity(join(repository, '.git', 'HEAD')), /基线项目路径必须是目录/);
  const alias = join(root, 'alias');
  await symlink(outside, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(await withoutGit(alias, { projectId: 7, branchId: 3 }), original);
});

test('调用前和运行中的取消会保留原始原因', async (t) => {
  const root = await workspace(t);
  const repository = await repo(root, 'repository');
  const reason = new Error('取消解析');
  const already = AbortSignal.abort(reason);
  await assert.rejects(resolveBaselineIdentity(repository, { signal: already }), (error) => error === reason);
  const controller = new AbortController();
  const result = resolveBaselineIdentity(repository, { signal: controller.signal });
  setImmediate(() => controller.abort(reason));
  await assert.rejects(result, (error) => error === reason);
});

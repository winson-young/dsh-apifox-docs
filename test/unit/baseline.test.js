import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';

const identity = { key: 'local-key', projectRoot: '/work/project', mode: 'path', projectId: 10, branchId: 20 };
const endpointId = 'GET /books/{id}';
const endpoint = {
  fingerprint: 'f0f1f2f3',
  contract: { params: [{ name: 'token', schema: { example: 'c'.repeat(32) } }] },
  status: 'synced',
  source: { file: 'src/Books.php', line: 4, framework: 'thinkphp' },
  confidence: 'certain',
};

async function fixture(t, key = identity.key) {
  const storageHome = await realpath(await mkdtemp(join(tmpdir(), 'apifox-baseline-test-')));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const directory = join(storageHome, '.dsh', 'apifox-docs', 'baselines');
  const file = join(directory, key + '.json');
  return { storageHome, directory, file };
}

function sample(project = identity) {
  const baseline = createBaseline(project, { adapter: 'php', framework: 'thinkphp' });
  baseline.meta.lastFullScanAt = baseline.createdAt;
  baseline.meta.scanScope = 'a'.repeat(64);
  baseline.endpoints[endpointId] = structuredClone(endpoint);
  return baseline;
}

function setStatus(baseline, status) {
  baseline.endpoints[endpointId].status = status;
  return baseline;
}

function store(project, options, baseline = sample(project)) {
  return withBaseline(project, options, ({ save }) => save(baseline));
}

async function backupNames(directory, name = identity.key + '.json') {
  return (await readdir(directory)).filter((file) => file.startsWith(name + '.corrupt-'));
}

test('读取缺失的基线不会创建目录，正常写入仅生成有效基线', async (t) => {
  const options = await fixture(t);
  assert.deepEqual(await readBaseline(identity, options), { baseline: null });
  assert.deepEqual(await readdir(options.storageHome), []);
  const baseline = sample();
  assert.equal(baseline.version, 1);
  assert.equal(baseline.createdAt, baseline.updatedAt);
  assert.equal('syncedAt' in baseline.endpoints[endpointId], false);
  await store(identity, options, baseline);
  assert.deepEqual(await readBaseline(identity, options), { baseline });
  assert.deepEqual(await readdir(options.directory), [identity.key + '.json']);
  if (process.platform !== 'win32') assert.equal((await stat(options.file)).mode & 0o777, 0o600);
});

test('同一 Git 身份跨克隆复用，项目和分支隔离', async (t) => {
  const git = { ...identity, key: 'git-key', mode: 'git', branch: 'main' };
  const options = await fixture(t, git.key);
  await store(git, options);
  const clone = { ...git, projectRoot: '/clone/project', projectId: '10' };
  assert.equal((await readBaseline(clone, options)).baseline.projectRoot, git.projectRoot);
  for (const different of [{ projectId: 11 }, { branchId: 21 }, { branch: 'topic' }]) {
    assert.deepEqual(await readBaseline({ ...git, ...different, key: 'other-key' }, options), { baseline: null });
    const mismatch = await readBaseline({ ...git, ...different }, options);
    assert.equal(mismatch.baseline, null);
    assert.match(mismatch.warning, /身份无效/);
  }
  await store(identity, options);
  const pathMismatch = await readBaseline({ ...identity, projectRoot: '/work/other' }, options);
  assert.equal(pathMismatch.baseline, null);
  assert.match(pathMismatch.warning, /身份无效/);
});

test('损坏、旧版、错误结构均只读取警告，修复先原样保护旧文件', async (t) => {
  const options = await fixture(t);
  await mkdir(options.directory, { recursive: true });
  const cases = [
    [Buffer.from([0xff, 0x7b, 0x7d]), /损坏/],
    [Buffer.from('truncated JSON'), /损坏/],
    [Buffer.from(JSON.stringify({ ...sample(), version: 0 })), /版本/],
    [Buffer.from(JSON.stringify({ ...sample(), projectId: { toString: 'invalid' } })), /结构/],
    [Buffer.from(JSON.stringify({ ...sample(), endpoints: { [endpointId]: { ...endpoint, status: 'unknown' } } })), /记录/],
  ];
  for (const [bytes, warningPattern] of cases) {
    await writeFile(options.file, bytes);
    if (process.platform !== 'win32') await chmod(options.file, 0o644);
    const previous = await backupNames(options.directory);
    const reported = await readBaseline(identity, options);
    assert.equal(reported.baseline, null);
    assert.match(reported.warning, warningPattern);
    assert.deepEqual(await backupNames(options.directory), previous);
    await withBaseline(identity, options, async ({ baseline, warning, save }) => {
      assert.equal(baseline, null);
      assert.match(warning, warningPattern);
      await save(sample());
    });
    const newBackups = (await backupNames(options.directory)).filter((name) => !previous.includes(name));
    assert.equal(newBackups.length, 1);
    const backup = join(options.directory, newBackups[0]);
    assert.deepEqual(await readFile(backup), bytes);
    if (process.platform !== 'win32') assert.equal((await stat(backup)).mode & 0o777, 0o600);
    assert.ok((await readBaseline(identity, options)).baseline);
  }
});

test('超限文件可保护后重置，无文件的重复清理结果一致', async (t) => {
  const options = await fixture(t);
  await mkdir(options.directory, { recursive: true });
  const size = 1024 * 1024 + 1;
  await writeFile(options.file, Buffer.alloc(size, 46));
  assert.match((await readBaseline(identity, options)).warning, /大小上限/);
  await withBaseline(identity, options, async ({ baseline, warning, clear }) => {
    assert.equal(baseline, null);
    assert.match(warning, /大小上限/);
    await clear();
    await clear();
  });
  const backups = await backupNames(options.directory);
  assert.equal(backups.length, 1);
  assert.equal((await stat(join(options.directory, backups[0]))).size, size);
  assert.deepEqual(await readBaseline(identity, options), { baseline: null });
  await store(identity, options);
  await withBaseline(identity, options, ({ clear }) => clear());
  assert.deepEqual(await readBaseline(identity, options), { baseline: null });
});

test('拒绝过大或含敏感值的候选并保留提交前的文件', async (t) => {
  const options = await fixture(t);
  await store(identity, options);
  const before = await readFile(options.file);
  const invalid = [
    (b) => { b.accessToken = 'private'; },
    (b) => { b.endpoints[endpointId].contract.raw = 'rawSource'; },
    (b) => { b.endpoints[endpointId].contract.params[0].schema.example = { fullBody: 'sample' }; },
    (b) => { b.endpoints[endpointId].contract.params[0].schema.EXAMPLE = 'visible sample'; },
    (b) => { b.endpoints[endpointId].contract.params[0].schema.description = 'x'.repeat(1024 * 1024); },
    (b) => { b.endpoints = Object.fromEntries(Array.from({ length: 5001 }, (_, i) => ['GET /' + i, endpoint])); },
  ];
  for (const mutate of invalid) {
    const next = sample();
    mutate(next);
    await assert.rejects(store(identity, options, next), /无效|超过/);
    assert.deepEqual(await readFile(options.file), before);
  }
  assert.deepEqual(await readdir(options.directory), [identity.key + '.json']);
});

test('支持 5000 个简短端点以及实际指纹索引的嵌套形状', async (t) => {
  const options = await fixture(t);
  const baseline = sample();
  const entry = { fingerprint: '01', contract: {}, status: 'pending' };
  baseline.endpoints = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => ['GET /' + i, entry]));
  let schema = { type: 'string' };
  for (let i = 0; i < 50; i++) schema = { properties: [['field', schema]] };
  baseline.endpoints['GET /0'] = { ...entry, contract: { responses: [{ status: '200', schema }] } };
  await store(identity, options, baseline);
  assert.deepEqual(await readBaseline(identity, options), { baseline });
});

test('拒绝路径注入、链接目录及链接目标文件', async (t) => {
  const options = await fixture(t);
  for (const key of ['../outside', 'relative\\path', 'file.json:alternate', 'nul', 'com1', 'a\n', 'normal.']) {
    await assert.rejects(readBaseline({ ...identity, key }, options), /身份无效/);
    await assert.rejects(store({ ...identity, key }, options, sample()), /身份无效/);
  }
  assert.deepEqual(await readdir(options.storageHome), []);
  const outside = await fixture(t);
  await symlink(outside.storageHome, join(options.storageHome, '.dsh'), 'junction');
  await assert.rejects(readBaseline(identity, options), /目录包含链接/);
  await assert.rejects(store(identity, options), /目录包含链接/);
  assert.deepEqual(await readdir(outside.storageHome), []);
  await rm(join(options.storageHome, '.dsh'));
  await mkdir(options.directory, { recursive: true });
  const externalFile = join(outside.storageHome, 'unchanged.json');
  await writeFile(externalFile, 'unchanged');
  await link(externalFile, options.file);
  await assert.rejects(readBaseline(identity, options), /文件包含链接/);
  await assert.rejects(store(identity, options), /文件包含链接/);
  assert.equal(await readFile(externalFile, 'utf8'), 'unchanged');
  if (process.platform !== 'win32') {
    await rm(options.file);
    await symlink(externalFile, options.file);
    await assert.rejects(readBaseline(identity, options), /文件包含链接/);
    await assert.rejects(store(identity, options), /文件包含链接/);
    assert.equal(await readFile(externalFile, 'utf8'), 'unchanged');
  }
});

test('取消在开始前和等待锁时生效，事务结束后的保存会被拒绝', async (t) => {
  const options = await fixture(t);
  const initial = AbortSignal.abort(new Error('before start'));
  await assert.rejects(readBaseline(identity, { ...options, signal: initial }), /before start/);
  await assert.rejects(store(identity, { ...options, signal: initial }), /before start/);
  assert.deepEqual(await readdir(options.storageHome), []);

  const locked = Promise.withResolvers();
  const release = Promise.withResolvers();
  let lateSave;
  const first = withBaseline(identity, options, async ({ save }) => {
    lateSave = save;
    await save(sample());
    locked.resolve();
    await release.promise;
  });
  await locked.promise;
  try {
    const controller = new AbortController();
    let called = false;
    const second = withBaseline(identity, { ...options, signal: controller.signal }, () => { called = true; });
    setTimeout(() => controller.abort(new Error('while waiting')), 70);
    await assert.rejects(second, (error) => error.message === 'while waiting' || error.cause?.message === 'while waiting');
    assert.equal(called, false);
    assert.ok((await readBaseline(identity, options)).baseline);
  } finally {
    release.resolve();
    await first;
  }
  await assert.rejects(lateSave(sample()), /事务已结束/);

  const controller = new AbortController();
  await assert.rejects(withBaseline(identity, { ...options, signal: controller.signal }, ({ save }) => {
    controller.abort(new Error('before save'));
    return save(setStatus(sample(), 'pending'));
  }), /before save/);
  assert.equal((await readBaseline(identity, options)).baseline.endpoints[endpointId].status, 'synced');
  assert.deepEqual(await readdir(options.directory), [identity.key + '.json']);
});

test('等待孤立的锁会超时，原基线与锁均保留', { timeout: 8000 }, async (t) => {
  const options = await fixture(t);
  const baseline = sample();
  await store(identity, options, baseline);
  const lock = options.file + '.lock';
  await writeFile(lock, 'another process', { flag: 'wx', mode: 0o600 });
  await assert.rejects(withBaseline(identity, options, () => assert.fail('不应取得锁')), /等待基线写锁超时/);
  assert.deepEqual(await readBaseline(identity, options), { baseline });
  assert.equal(await readFile(lock, 'utf8'), 'another process');
});

test('跨进程事务读取最新快照并顺序原子替换', { timeout: 10000 }, async (t) => {
  const options = await fixture(t);
  await store(identity, options);
  const moduleUrl = new URL('../../lib/baseline.js', import.meta.url).href;
  const context = JSON.stringify({ moduleUrl, identity, endpointId, storageHome: options.storageHome });
  const source = [
    'const { moduleUrl, identity, endpointId, storageHome } = JSON.parse(process.argv[1]);',
    'const { withBaseline } = await import(moduleUrl);',
    'console.log("ready");',
    'await withBaseline(identity, { storageHome }, async ({ baseline, save }) => {',
    '  if (baseline.endpoints[endpointId].status !== "pending") throw new Error("stale snapshot");',
    '  baseline.endpoints[endpointId].status = "ignored";',
    '  baseline.endpoints[endpointId].previousStatus = "pending";',
    '  baseline.endpoints[endpointId].ignoredAt = new Date().toISOString();',
    '  baseline.endpoints[endpointId].ignoredBy = "user";',
    '  await save(baseline);',
    '});',
  ].join('\n');
  let exit;
  let stderr = '';
  await withBaseline(identity, options, async ({ baseline, save }) => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', source, context], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    exit = once(child, 'close');
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const firstOutput = await Promise.race([once(child.stdout, 'data'), exit.then(([code]) => { throw new Error('child exit ' + code + ': ' + stderr); })]);
    assert.match(firstOutput[0].toString(), /ready/);
    assert.equal((await readBaseline(identity, options)).baseline.endpoints[endpointId].status, 'synced');
    await save(setStatus(baseline, 'pending'));
  });
  assert.equal((await exit)[0], 0, stderr);
  const final = (await readBaseline(identity, options)).baseline.endpoints[endpointId];
  assert.equal(final.status, 'ignored');
  assert.equal(final.previousStatus, 'pending');
  assert.deepEqual(await readdir(options.directory), [identity.key + '.json']);
});

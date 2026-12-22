import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';
import { contractFingerprint } from '../../lib/fingerprint.js';
import { databasePath, withStore } from '../../lib/sqlite.js';

const identity = { key: 'local-key', projectRoot: '/work/project', mode: 'path', projectId: 10, branchId: 20 };
const endpointId = 'GET /books/{id}';
const endpoint = {
  fingerprint: 'f0f1f2f3',
  contract: { params: [{ name: 'token', schema: { example: 'c'.repeat(32) } }] },
  source: { file: 'src/Books.php', line: 4, framework: 'thinkphp' },
  confidence: 'certain',
};

async function fixture(t) {
  const storageHome = await realpath(await mkdtemp(join(tmpdir(), 'apifox-baseline-test-')));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const file = databasePath(storageHome);
  return {
    storageHome, file, directory: dirname(file),
    get: (table = 'baselines') => withStore(storageHome, false, db => db.get(table, identity.key)),
    put: (value, table = 'baselines') => withStore(storageHome, true, db => db.put(table, identity.key, value)),
    keys: (table = 'baselines') => withStore(storageHome, false, db => db.list(table).map(row => row.key)),
  };
}

function sample(project = identity) {
  const baseline = createBaseline(project, { adapter: 'php', framework: 'thinkphp' });
  baseline.meta.lastFullScanAt = baseline.createdAt;
  baseline.meta.scanScope = 'a'.repeat(64);
  baseline.endpoints[endpointId] = structuredClone(endpoint);
  return baseline;
}

function failedAttempt(baseline) {
  baseline.attempts[endpointId] = { at: baseline.updatedAt, code: 'IMPORT_FAILED', fingerprint: endpoint.fingerprint };
  return baseline;
}

function store(project, options, baseline = sample(project)) {
  return withBaseline(project, options, ({ save }) => save(baseline));
}

test('读取缺失的基线不会创建目录，正常写入仅生成有效基线', async (t) => {
  const options = await fixture(t);
  assert.deepEqual(await readBaseline(identity, options), { baseline: null });
  assert.deepEqual(await readdir(options.storageHome), []);
  const baseline = sample();
  assert.equal(baseline.version, 2);
  assert.equal(baseline.meta.initialized, true);
  assert.equal(baseline.createdAt, baseline.updatedAt);
  assert.equal('syncedAt' in baseline.endpoints[endpointId], false);
  await store(identity, options, baseline);
  assert.deepEqual(await readBaseline(identity, options), { baseline });
  assert.deepEqual(options.keys(), [identity.key]);
  assert.deepEqual(options.keys('baseline_locks'), []);
  if (process.platform !== 'win32') assert.equal((await stat(options.file)).mode & 0o777, 0o600);
});

test('旧目录的文件和写锁不参与读取、写入或重置', async t => {
  const options = await fixture(t);
  const path = join(options.directory, 'baselines', identity.key + '.json');
  await mkdir(dirname(path), { recursive: true });
  const old = JSON.stringify(failedAttempt(sample()));
  await writeFile(path, old);
  await writeFile(path + '.lock', String(process.pid));
  assert.deepEqual(await readBaseline(identity, options), { baseline: null });
  assert.deepEqual(await readdir(options.directory), ['baselines']);
  await store(identity, options);
  assert.deepEqual((await readBaseline(identity, options)).baseline.attempts, {});
  await withBaseline(identity, options, ({ clear }) => clear());
  assert.deepEqual(await readBaseline(identity, options), { baseline: null });
  assert.equal(await readFile(path, 'utf8'), old);
  assert.equal(await readFile(path + '.lock', 'utf8'), String(process.pid));
});

test('远端核对与人工复核证据直接保存在确认记录，不参与契约指纹或沿用到其他版本', async t => {
  const options = await fixture(t);
  const baseline = sample();
  const { contract } = endpoint;
  const confirmation = { fingerprint: contractFingerprint(contract), contract, confirmedAt: baseline.createdAt };
  const observed = { ...confirmation, observedRemote: true };
  const reviewed = { ...confirmation, reviewDigest: 'b'.repeat(32),
    completeness: { params: 'complete', requestBody: 'partial', responses: 'unknown' } };
  for (const entry of [observed, { ...observed, remoteVerified: true }, { ...observed, remoteSections: ['params', 'responses'] }, reviewed]) {
    baseline.confirmations[endpointId] = entry;
    await store(identity, options, baseline);
    assert.deepEqual(await readBaseline(identity, options), { baseline });
    const raw = JSON.parse(options.get().value);
    assert.deepEqual(raw.confirmations[endpointId], entry);
    if (entry === observed) continue;
    raw.confirmations[endpointId].fingerprint = 'ffff0000';
    options.put(JSON.stringify(raw));
    assert.match((await readBaseline(identity, options)).warning, /记录无效/);
  }
  for (const invalid of [{ remoteVerified: 'yes' }, { remoteSections: ['params', 'params'] }, { remoteSections: ['other'] },
    { remoteVerified: true, remoteSections: ['params'] }, { remoteVerified: true, remoteMissing: true },
    { remoteVerified: true, observedRemote: undefined }, { completeness: reviewed.completeness },
    { contract: { ...contract, 'x-dsh-remote-check': { remoteVerified: true } } }]) {
    baseline.confirmations[endpointId] = { ...observed, ...invalid };
    await assert.rejects(store(identity, options, baseline), /基线接口记录无效/);
  }
});

test('同一 Git 身份跨克隆复用，项目和分支隔离', async (t) => {
  const git = { ...identity, key: 'git-key', mode: 'git', branch: 'main' };
  const options = await fixture(t);
  await store(git, options);
  const clone = { ...git, projectRoot: '/clone/project', projectId: '10' };
  assert.equal((await readBaseline(clone, options)).baseline.projectRoot, git.projectRoot);
  for (const different of [{ projectId: 11 }, { branchId: 21 }, { branch: 'topic' },
    { moduleId: 31 }, { targetEndpointFolderId: 41 }, { targetSchemaFolderId: 51 }]) {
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

test('不支持的基线版本发出警告，取消重建不破坏原记录', async (t) => {
  const options = await fixture(t);
  const v1 = JSON.stringify({ ...sample(), version: 1 });
  const revision = options.put(v1);
  const unsupported = '基线版本不受支持。';
  assert.deepEqual(await readBaseline(identity, options), { baseline: null, warning: unsupported });
  await assert.rejects(withBaseline(identity, options, ({ baseline, warning, save }) => {
    assert.equal(baseline, null);
    assert.equal(warning, unsupported);
    return save(sample(), () => { throw new Error('cancelled'); });
  }), /cancelled/);
  assert.equal(options.get().revision, revision);
  assert.equal(options.get().value, v1);
  await store(identity, options);
  const result = await readBaseline(identity, options);
  assert.equal(result.baseline.version, 2);
  assert.deepEqual(result.baseline.confirmations, {});
  assert.deepEqual(options.keys(), [identity.key]);
  assert.deepEqual(options.keys('baseline_locks'), []);
});

test('重置观测后，读取和事务保留所有独立记录', async (t) => {
  const options = await fixture(t);
  const b = failedAttempt(sample());
  const { fingerprint, contract } = endpoint;
  b.confirmations[endpointId] = { fingerprint, contract, confirmedAt: b.createdAt };
  b.ignores[endpointId] = { fingerprint, ignoredAt: b.createdAt };
  b.endpoints = {};
  b.meta.initialized = false;
  await store(identity, options, b);
  assert.deepEqual((await readBaseline(identity, options)).baseline, b);
  await withBaseline(identity, options, ({ baseline }) => assert.deepEqual(baseline, b));
});

test('损坏、未知版本、错误结构读取警告，明确重建时不备份', async (t) => {
  const options = await fixture(t);
  const cases = [
    [Buffer.from([0xff, 0x7b, 0x7d]), /损坏/],
    ['truncated JSON', /损坏/],
    [Buffer.from(JSON.stringify(sample())), /损坏/],
    [JSON.stringify({ ...sample(), version: 0 }), /版本/],
    [JSON.stringify({ ...sample(), projectId: { toString: 'invalid' } }), /结构/],
    [JSON.stringify({ ...sample(), endpoints: { [endpointId]: { ...endpoint, status: 'unknown' } } }), /记录/],
  ];
  for (const [bytes, warningPattern] of cases) {
    const revision = options.put(bytes);
    const reported = await readBaseline(identity, options);
    assert.equal(reported.baseline, null);
    assert.match(reported.warning, warningPattern);
    assert.equal(options.get().revision, revision);
    assert.deepEqual(options.get().value, bytes);
    await withBaseline(identity, options, async ({ baseline, warning, save }) => {
      assert.equal(baseline, null);
      assert.match(warning, warningPattern);
      await save(sample());
    });
    assert.deepEqual(options.keys(), [identity.key]);
    assert.notEqual(options.get().revision, revision);
    assert.ok((await readBaseline(identity, options)).baseline);
  }
});

test('超限记录可显式重置，无记录的重复清理结果一致', async (t) => {
  const options = await fixture(t);
  const size = 16 * 1024 * 1024 + 1;
  options.put(Buffer.alloc(size, 46));
  assert.match((await readBaseline(identity, options)).warning, /大小上限/);
  await withBaseline(identity, options, async ({ baseline, warning, clear }) => {
    assert.equal(baseline, null);
    assert.match(warning, /大小上限/);
    await clear();
    await clear();
  });
  assert.deepEqual(options.keys(), []);
  assert.deepEqual(await readBaseline(identity, options), { baseline: null });
  await store(identity, options);
  await withBaseline(identity, options, ({ clear }) => clear());
  assert.deepEqual(await readBaseline(identity, options), { baseline: null });
});

test('拒绝过大或含敏感值的候选并保留提交前的记录', async (t) => {
  const options = await fixture(t);
  await store(identity, options);
  const before = options.get();
  const invalid = [
    (b) => { b.accessToken = 'private'; },
    (b) => { b.endpoints[endpointId].contract.raw = 'rawSource'; },
    (b) => { b.endpoints[endpointId].contract.params[0].schema.example = { fullBody: 'sample' }; },
    (b) => { b.endpoints[endpointId].contract.params[0].schema.EXAMPLE = 'visible sample'; },
    (b) => { b.endpoints[endpointId].contract.params[0].schema.description = 'x'.repeat(16 * 1024 * 1024); },
    (b) => { b.meta.initialized = 'yes'; },
    (b) => { b.meta.hasPublished = 'no'; },
    (b) => { delete b.meta.hasPublished; },
    (b) => { b.meta.initialIds = [endpointId, endpointId]; },
    (b) => { b.meta.initialIds = [null]; },
    (b) => { b.confirmations[endpointId] = { fingerprint: 'abc', contract: { token: 'raw' }, confirmedAt: b.createdAt }; },
    (b) => { b.ignores[endpointId] = { fingerprint: 'abc', ignoredAt: 'yesterday' }; },
    (b) => { b.attempts[endpointId] = { fingerprint: 'abc', at: b.createdAt, code: 'raw error details' }; },
    (b) => { delete b.ignores; },
    (b) => { b.endpoints = Object.fromEntries(Array.from({ length: 10001 }, (_, i) => ['GET /' + i, endpoint])); },
  ];
  for (const mutate of invalid) {
    const next = sample();
    mutate(next);
    await assert.rejects(store(identity, options, next), /无效|超过/);
    assert.deepEqual(options.get(), before);
  }
  assert.deepEqual(options.keys(), [identity.key]);
  assert.deepEqual(options.keys('baseline_locks'), []);
});

test('支持 10000 个简短端点以及实际指纹索引的嵌套形状', async (t) => {
  const options = await fixture(t);
  const baseline = sample();
  const entry = { fingerprint: '01', contract: {} };
  baseline.endpoints = Object.fromEntries(Array.from({ length: 10000 }, (_, i) => ['GET /' + i, entry]));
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
  await assert.rejects(readBaseline(identity, options), { code: 'STORAGE_UNSAFE' });
  await assert.rejects(store(identity, options), { code: 'STORAGE_UNSAFE' });
  assert.deepEqual(await readdir(outside.storageHome), []);
  await rm(join(options.storageHome, '.dsh'));
  await mkdir(options.directory, { recursive: true });
  const externalFile = join(outside.storageHome, 'unchanged.json');
  await writeFile(externalFile, 'unchanged');
  await link(externalFile, options.file);
  await assert.rejects(readBaseline(identity, options), { code: 'STORAGE_UNSAFE' });
  await assert.rejects(store(identity, options), { code: 'STORAGE_UNSAFE' });
  assert.equal(await readFile(externalFile, 'utf8'), 'unchanged');
  if (process.platform !== 'win32') {
    await rm(options.file);
    await symlink(externalFile, options.file);
    await assert.rejects(readBaseline(identity, options), { code: 'STORAGE_UNSAFE' });
    await assert.rejects(store(identity, options), { code: 'STORAGE_UNSAFE' });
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
    return save(failedAttempt(sample()));
  }), /before save/);
  assert.deepEqual((await readBaseline(identity, options)).baseline.attempts, {});
  assert.deepEqual(options.keys(), [identity.key]);
  assert.deepEqual(options.keys('baseline_locks'), []);
});

test('保存前检查不能重入写操作，检查期间取消不提交且会释放锁', async t => {
  const options = await fixture(t);
  await store(identity, options);
  const before = options.get();
  const controller = new AbortController();
  await assert.rejects(withBaseline(identity, { ...options, signal: controller.signal }, ({ save, clear }) =>
    save(failedAttempt(sample()), async () => {
      await assert.rejects(clear(), /请先等待/);
      controller.abort(new Error('cancel commit'));
    })), /cancel commit/);
  assert.deepEqual(options.get(), before);
  assert.deepEqual(options.keys('baseline_locks'), []);
});

test('等待在用写锁超时，原基线与锁均保留', { timeout: 8000 }, async (t) => {
  const options = await fixture(t);
  const baseline = sample();
  await store(identity, options, baseline);
  const owner = options.put(String(process.pid), 'baseline_locks');
  await assert.rejects(withBaseline(identity, options, () => assert.fail('不应取得锁')), /等待基线写锁超时/);
  assert.deepEqual(await readBaseline(identity, options), { baseline });
  assert.equal(options.get('baseline_locks').revision, owner);
});

test('进程中断后可重新取得锁，锁被接管后原事务不能提交或误删新锁', async t => {
  const options = await fixture(t);
  const child = spawn(process.execPath, ['--eval', 'process.exit(0)'], { stdio: 'ignore' });
  assert.equal((await once(child, 'close'))[0], 0);
  options.put(String(child.pid), 'baseline_locks');
  await store(identity, options);
  assert.deepEqual(options.keys('baseline_locks'), []);
  const before = options.get();
  let owner;
  await assert.rejects(withBaseline(identity, options, async ({ save, clear }) => {
    owner = options.put(String(process.pid), 'baseline_locks');
    await assert.rejects(save(failedAttempt(sample())), /写锁在操作期间发生变化/);
    await assert.rejects(clear(), /写锁在操作期间发生变化/);
  }), /写锁在操作期间发生变化/);
  assert.equal(options.get('baseline_locks').revision, owner);
  assert.deepEqual(options.get(), before);
});

test('异步提交前允许其他项目写入，同键记录被等值替换后拒绝覆盖或删除', async t => {
  const options = await fixture(t);
  const other = { ...identity, key: 'other-project' };
  await store(identity, options);
  const before = options.get();
  let latest;
  await withBaseline(identity, options, async ({ save, clear }) => {
    await assert.rejects(save(failedAttempt(sample()), async () => {
      await store(other, options);
      latest = options.put(before.value);
    }), { code: 'BASELINE_CHANGED' });
    await assert.rejects(clear(), { code: 'BASELINE_CHANGED' });
  });
  assert.notEqual(latest, before.revision);
  assert.equal(options.get().revision, latest);
  assert.ok((await readBaseline(other, options)).baseline);
  assert.deepEqual(options.keys('baseline_locks'), []);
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
    '  const { fingerprint, code } = baseline.attempts[endpointId];',
    '  if (code !== "IMPORT_FAILED") throw new Error("stale snapshot");',
    '  baseline.ignores[endpointId] = { fingerprint, ignoredAt: new Date().toISOString() };',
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
    assert.deepEqual((await readBaseline(identity, options)).baseline.attempts, {});
    await save(failedAttempt(baseline));
  });
  assert.equal((await exit)[0], 0, stderr);
  const final = (await readBaseline(identity, options)).baseline;
  assert.equal(final.attempts[endpointId].code, 'IMPORT_FAILED');
  assert.equal(final.ignores[endpointId].fingerprint, endpoint.fingerprint);
  assert.deepEqual(options.keys(), [identity.key]);
  assert.deepEqual(options.keys('baseline_locks'), []);
});

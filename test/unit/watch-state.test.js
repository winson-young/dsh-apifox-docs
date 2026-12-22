import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { databasePath, withStore } from '../../lib/sqlite.js';
import { readWatchState, writeWatchState } from '../../lib/watch/state.js';

const identity = { key: 'ab01'.repeat(6), projectRoot: '/work/project' };
const time = '2026-12-15T05:41:00.000Z';
const digest = '1b'.repeat(32);

function sample(project = identity) {
  return {
    version: 2,
    projectRoot: project.projectRoot,
    projectKey: project.key,
    lastEventAt: time,
    lastScanAt: time,
    lastError: '扫描失败。',
    pending: {
      signature: digest,
      added: ['GET /书籍'],
      modified: ['PATCH /book/{id}'],
      removed: ['DELETE /book/{id}'],
      failed: [],
      summary: { added: 1, modified: 1, removed: 1, failed: 0, changed: 3 },
      detectedAt: time,
    },
    cooldownUntil: time,
    notifiedSignature: digest,
  };
}

async function fixture(t) {
  const storageHome = await realpath(await mkdtemp(join(tmpdir(), 'apifox-watch-state-')));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const file = databasePath(storageHome);
  const get = () => withStore(storageHome, false, (db) => db.get('watch_state', identity.key));
  const put = (value) => withStore(storageHome, true, (db) => db.put('watch_state', identity.key, value));
  return { storageHome, directory: dirname(file), file, get, put };
}

test('持久化监听状态并恢复冷却，读取缺失状态不创建目录', async (t) => {
  const options = await fixture(t);
  const state = sample();
  assert.deepEqual(await readWatchState(identity, options), { state: null });
  assert.deepEqual(await readdir(options.storageHome), []);
  assert.deepEqual(await writeWatchState(identity, state, options), {});
  assert.deepEqual(JSON.parse(options.get().value), state);
  assert.deepEqual(await readWatchState(identity, options), { state });
  if (process.platform !== 'win32') assert.equal((await stat(options.file)).mode & 0o777, 0o600);

  const next = { version: 2, projectRoot: identity.projectRoot, projectKey: identity.key, pending: null };
  assert.deepEqual(await writeWatchState(identity, next, options), {});
  assert.deepEqual(await readWatchState(identity, options), { state: next });
  assert.deepEqual(await readdir(options.directory), [basename(options.file)]);
});

test('忽略旧监听文件，首次保存时既不迁移也不改写', async (t) => {
  const options = await fixture(t);
  const old = join(options.directory, 'watch', identity.key + '.json');
  await mkdir(dirname(old), { recursive: true });
  await writeFile(old, JSON.stringify(sample()));
  assert.deepEqual(await readWatchState(identity, options), { state: null });
  assert.deepEqual(await readdir(options.directory), ['watch']);
  const state = { ...sample(), pending: null };
  assert.deepEqual(await writeWatchState(identity, state, options), {});
  assert.deepEqual(await readWatchState(identity, options), { state });
  assert.equal(await readFile(old, 'utf8'), JSON.stringify(sample()));
});

test('日常变更保留失败分组，失败 ID 与其他分组共用 50 条上限', async (t) => {
  const options = await fixture(t);
  const state = sample();
  state.pending.failed = ['GET /failed'];
  state.pending.summary = { added: 1, modified: 1, removed: 1, failed: 1, changed: 4 };
  assert.deepEqual(await writeWatchState(identity, state, options), {});
  assert.deepEqual(await readWatchState(identity, options), { state });
  state.pending.summary.failed = -1;
  assert.match((await writeWatchState(identity, state, options)).warning, /结构/);
  state.pending.summary.failed = 48;
  state.pending.summary.changed = 51;
  state.pending.failed = Array(48).fill('GET /failed');
  assert.match((await writeWatchState(identity, state, options)).warning, /结构/);
});

test('项目状态按 key 隔离并核对项目根目录和落盘 key', async (t) => {
  const options = await fixture(t);
  const other = { key: 'cb10'.repeat(6), projectRoot: '/work/other' };
  assert.deepEqual(await writeWatchState(identity, sample(), options), {});
  assert.deepEqual(await readWatchState(other, options), { state: null });
  assert.deepEqual(await writeWatchState(other, sample(other), options), {});
  assert.deepEqual(await readWatchState(other, options), { state: sample(other) });
  const moved = await readWatchState({ ...identity, projectRoot: other.projectRoot }, options);
  assert.equal(moved.state, null);
  assert.match(moved.warning, /身份无效/);
  options.put(JSON.stringify({ ...sample(), projectKey: other.key }));
  const mismatch = await readWatchState(identity, options);
  assert.equal(mismatch.state, null);
  assert.match(mismatch.warning, /身份无效/);
});

test('损坏、旧版、无效 UTF-8 和超限内容均返回静态警告', async (t) => {
  const options = await fixture(t);
  const cases = [
    ['private unfinished JSON', /损坏/],
    [Buffer.from([0xff]), /损坏/],
    [JSON.stringify({ ...sample(), version: 1, pending: null }), /版本/],
    [JSON.stringify({ ...sample(), version: 3 }), /版本/],
    [' '.repeat(64 * 1024 + 1), /大小上限/],
  ];
  for (const [data, pattern] of cases) {
    options.put(data);
    const result = await readWatchState(identity, options);
    assert.equal(result.state, null);
    assert.match(result.warning, pattern);
    assert.doesNotMatch(result.warning, /private|apifox-watch-state/);
    assert.deepEqual(options.get().value, data);
  }
  assert.deepEqual(await writeWatchState(identity, sample(), options), {});
  assert.deepEqual(await readWatchState(identity, options), { state: sample() });
});

test('校验白名单、ISO 时间、签名、摘要、ID 和 UTF-8 字节数', async (t) => {
  const options = await fixture(t);
  const accepted = sample();
  accepted.pending.added = Array.from({ length: 48 }, (_, i) => 'GET /item/' + i);
  accepted.pending.summary.added = 100;
  accepted.pending.summary.changed = 102;
  assert.deepEqual(await writeWatchState(identity, accepted, options), {});
  assert.deepEqual(await readWatchState(identity, options), { state: accepted });
  const previous = options.get();
  const invalid = [
    (value) => { value.config = { token: 'secret-token' }; },
    (value) => { value.pending.source = 'raw-source'; },
    (value) => { value.pending.summary.extra = 1; },
    (value) => { delete value.pending.failed; },
    (value) => { value.pending.summary.changed = 4; },
    (value) => { value.pending.summary.modified = 0; value.pending.summary.changed = 2; },
    (value) => {
      delete value.pending.failed;
      value.pending.summary = { added: 1, modified: 1, removed: 1, uncertain: 2, total: 5 };
    },
    (value) => { value.lastEventAt = '2026-02-30T00:00:00.000Z'; },
    (value) => { value.lastScanAt = 1786700069000; },
    (value) => { value.cooldownUntil = 'tomorrow'; },
    (value) => { value.pending.detectedAt = null; },
    (value) => { value.lastError = { message: 'secret-token' }; },
    (value) => { value.notifiedSignature = digest.toUpperCase(); },
    (value) => { value.pending.signature = '0'.repeat(63); },
    (value) => { value.pending.added = Array(49).fill('GET /x'); },
    (value) => { value.pending.modified = ['']; },
    (value) => { value.pending.modified = [1]; },
    (value) => { value.pending.modified = Array(1); },
    (value) => { value.pending.summary.added = -1; },
    (value) => { value.pending.summary.changed = Number.MAX_SAFE_INTEGER + 1; },
    (value) => { value.lastError = '大'.repeat(23_000); },
    (value) => { value.lastError = '\u0001'.repeat(11_000); },
  ];
  for (const mutate of invalid) {
    const candidate = sample();
    mutate(candidate);
    const result = await writeWatchState(identity, candidate, options);
    assert.match(result.warning, /结构|大小上限/);
    assert.doesNotMatch(result.warning, /secret-token|raw-source/);
    assert.deepEqual(options.get(), previous);
  }
  assert.deepEqual(await readdir(options.directory), [basename(options.file)]);
  for (const mutate of invalid) {
    const candidate = sample();
    mutate(candidate);
    options.put(JSON.stringify(candidate));
    const result = await readWatchState(identity, options);
    assert.equal(result.state, null);
    assert.match(result.warning, /结构|大小上限/);
  }
});

test('允许恰好 64 KiB 的有效 JSON 并拒绝多一个字节', async (t) => {
  const options = await fixture(t);
  const state = { ...sample(), lastError: '' };
  const overhead = Buffer.byteLength(JSON.stringify(state));
  state.lastError = 'x'.repeat(64 * 1024 - overhead);
  assert.deepEqual(await writeWatchState(identity, state, options), {});
  assert.equal(Buffer.byteLength(options.get().value), 64 * 1024);
  assert.deepEqual(await readWatchState(identity, options), { state });
  const tooLarge = { ...state, lastError: state.lastError + 'x' };
  assert.match((await writeWatchState(identity, tooLarge, options)).warning, /大小上限/);
  assert.deepEqual(await readWatchState(identity, options), { state });
});

test('拒绝路径注入、目录链接、硬链接和目标目录', async (t) => {
  const options = await fixture(t);
  for (const key of ['../outside', 'relative\\path', 'file.json:stream', 'g'.repeat(24), identity.key + '\n']) {
    const project = { ...identity, key };
    const read = await readWatchState(project, options);
    assert.equal(read.state, null);
    assert.match(read.warning, /身份无效/);
    assert.match((await writeWatchState(project, sample(project), options)).warning, /身份无效/);
  }
  assert.deepEqual(await readdir(options.storageHome), []);

  const outside = await fixture(t);
  const linkedDirectory = join(options.storageHome, '.dsh');
  await symlink(outside.storageHome, linkedDirectory, 'junction');
  async function assertBlocked() {
    const result = await readWatchState(identity, options);
    assert.equal(result.state, null);
    assert.match(result.warning, /无法读取/);
    assert.match((await writeWatchState(identity, sample(), options)).warning, /无法保存/);
  }
  await assertBlocked();
  assert.deepEqual(await readdir(outside.storageHome), []);
  await rm(linkedDirectory);

  await mkdir(options.directory, { recursive: true });
  const target = join(outside.storageHome, 'untouched');
  await writeFile(target, 'unchanged');
  await link(target, options.file);
  await assertBlocked();
  assert.equal(await readFile(target, 'utf8'), 'unchanged');
  await rm(options.file);
  if (process.platform !== 'win32') {
    await symlink(target, options.file);
    await assertBlocked();
    assert.equal(await readFile(target, 'utf8'), 'unchanged');
    await rm(options.file);
  }
  await mkdir(options.file);
  await assertBlocked();
  assert.deepEqual(await readdir(options.directory), [basename(options.file)]);
});

test('取消沿用调用方原因且保留已提交状态', async (t) => {
  const options = await fixture(t);
  assert.deepEqual(await writeWatchState(identity, sample(), options), {});
  const reason = new Error('caller cancelled');
  const signal = AbortSignal.abort(reason);
  await assert.rejects(readWatchState(identity, { ...options, signal }), (error) => error === reason);
  await assert.rejects(writeWatchState(identity, { ...sample(), pending: null }, { ...options, signal }),
    (error) => error === reason);
  const controller = new AbortController();
  const reading = readWatchState(identity, { ...options, signal: controller.signal });
  const pending = writeWatchState(identity, { ...sample(), pending: null }, { ...options, signal: controller.signal });
  controller.abort(reason);
  await assert.rejects(reading, (error) => error === reason);
  await assert.rejects(pending, (error) => error === reason);
  assert.deepEqual(await readWatchState(identity, options), { state: sample() });
  assert.deepEqual(await readdir(options.directory), [basename(options.file)]);
});

test('替换期间读取方只看到完整快照，写后没有暂存文件', async (t) => {
  const options = await fixture(t);
  const before = { ...sample(), lastError: '旧'.repeat(8_000) };
  const after = { ...sample(), pending: null, lastError: '新'.repeat(6_000) };
  assert.deepEqual(await writeWatchState(identity, before, options), {});
  const reader = new DatabaseSync(options.file, { readOnly: true });
  try {
    const select = reader.prepare('SELECT value FROM watch_state WHERE key = ?');
    withStore(options.storageHome, true, (db) => {
      db.put('watch_state', identity.key, JSON.stringify(after));
      assert.deepEqual(JSON.parse(select.get(identity.key).value), before);
    });
    assert.deepEqual(JSON.parse(select.get(identity.key).value), after);
  } finally { reader.close(); }
  assert.deepEqual(await writeWatchState(identity, before, options), {});
  const writing = writeWatchState(identity, after, { ...options, signal: new AbortController().signal });
  for (let i = 0; i < 8; i++) {
    const result = await readWatchState(identity, options);
    assert.ok(result.state, result.warning);
    assert.deepEqual(result.state, result.state.pending === null ? after : before);
  }
  assert.deepEqual(await writing, {});
  assert.deepEqual(await readWatchState(identity, options), { state: after });
  assert.deepEqual(await readdir(options.directory), [basename(options.file)]);
});

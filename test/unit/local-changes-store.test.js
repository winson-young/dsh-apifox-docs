import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { createLocalStore } from '../../lib/local-changes/store.js';
import { databasePath, withStore } from '../../lib/sqlite.js';

const table = 'local_observations';
const key = 'a'.repeat(64);
const other = 'b'.repeat(64);
const failure = { code: 'LOCAL_STORAGE' };
const limit = { code: 'LOCAL_LIMIT' };

function sample(scopeKey = key, epoch = 1) {
  return {
    version: 1, scopeKey, parserVersion: 2, epoch, startedAt: '2026-12-21T10:00:00.000Z',
    state: { observations: { 'GET /items': { version: epoch } }, pending: { 'GET /items': { category: 'localModified' } } },
  };
}

async function fixture(t) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-local-'));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const file = databasePath(storageHome);
  const put = value => withStore(storageHome, true, db => db.put(table, key, value));
  const get = () => withStore(storageHome, false, db => db.get(table, key));
  return { storageHome, dir: dirname(file), file, put, get, store: createLocalStore({ storageHome }) };
}

test('local observations are read-only on misses and survive restart per scope, independently of baselines', async (t) => {
  const { storageHome, dir, file, store } = await fixture(t);
  assert.equal(await store.read(key), null);
  assert.deepEqual(await readdir(storageHome), []);
  const record = sample();
  const write = store.write(key, record);
  record.state.pending = {};
  assert.equal(await write, true);
  assert.equal(await store.read(other), null);
  assert.equal(await store.write(other, sample(other, 3)), true);
  const restarted = createLocalStore({ storageHome });
  assert.deepEqual(await restarted.read(key), sample());
  assert.deepEqual(await restarted.read(other), sample(other, 3));
  assert.deepEqual(await readdir(dir), [basename(file)]);
  assert.deepEqual(withStore(storageHome, false, db => db.list('baselines')), []);
  if (process.platform !== 'win32') {
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  }
});

test('standalone observations are not read, imported or modified', async t => {
  const { dir, file, store } = await fixture(t);
  const old = join(dir, 'local-observations', key + '.json');
  const contents = JSON.stringify({ ...sample(), legacy: {} });
  await mkdir(dirname(old), { recursive: true });
  await writeFile(old, contents);
  assert.equal(await store.read(key), null);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  await store.write(key, sample(key, 2));
  assert.deepEqual(await store.read(key), sample(key, 2));
  assert.equal(await readFile(old, 'utf8'), contents);
});

test('invalid keys, unknown versions, malformed envelopes and serialization changes cannot replace valid state', async (t) => {
  const { store } = await fixture(t);
  await store.write(key, sample());
  for (const invalid of ['../escape', key.slice(1), key + 'a', key.toUpperCase(), [key]]) {
    await assert.rejects(store.read(invalid), failure);
    await assert.rejects(store.write(invalid, sample(invalid)), failure);
  }
  for (const patch of [
    { version: 2 }, { scopeKey: other }, { parserVersion: 0 }, { parserVersion: 1.5 }, { epoch: -1 },
    { epoch: Number.MAX_SAFE_INTEGER + 1 }, { startedAt: 'yesterday' }, { startedAt: '2026-02-30T00:00:00.000Z' },
    { state: {} }, { state: { observations: [], pending: {} } }, { state: { observations: {}, pending: null } },
    { state: { ...sample().state, raw: 'request' } }, { legacy: {} }, { apiKey: 'secret' },
    { state: { ...sample().state, toJSON: () => null } },
  ]) await assert.rejects(store.write(key, { ...sample(), ...patch }), failure);
  assert.deepEqual(await store.read(key), sample());
});

test('corrupt, incompatible and wrong-scope rows are never treated as fresh baselines or overwritten', async (t) => {
  const { get, put, store } = await fixture(t);
  const badUtf8 = Buffer.from(JSON.stringify(sample()));
  badUtf8[badUtf8.indexOf('localModified')] = 0xff;
  for (const broken of ['', '{', badUtf8, JSON.stringify(sample(other)), JSON.stringify({ ...sample(), legacy: {} }),
    JSON.stringify({ ...sample(), version: 9 }), JSON.stringify({ ...sample(), state: null })]) {
    const revision = put(broken);
    await assert.rejects(store.read(key), failure);
    await assert.rejects(store.write(key, sample()), failure);
    assert.equal(get().revision, revision);
    assert.deepEqual(get().value, broken);
  }
});

test('32 MiB limit counts UTF-8 bytes and rejects oversized SQLite values before reading or replacing', async (t) => {
  const { storageHome, put, store } = await fixture(t);
  await store.write(key, sample());
  const large = sample();
  large.state.observations['GET /items'].text = '例'.repeat(11 * 1024 * 1024);
  await assert.rejects(store.write(key, large), limit);
  assert.deepEqual(await store.read(key), sample());
  const size = 32 * 1024 * 1024 + 1;
  const revision = put(Buffer.alloc(size));
  await assert.rejects(store.read(key), limit);
  await assert.rejects(store.write(key, sample()), limit);
  const metadata = withStore(storageHome, false, db => db.stat(table, key));
  assert.equal(metadata.size, size);
  assert.equal(metadata.revision, revision);
});

test('cancellation and interruption before commit preserve the old row and revision', async (t) => {
  const { storageHome, get, store } = await fixture(t);
  assert.equal(await store.write(key, sample(), () => false), false);
  assert.deepEqual(await readdir(storageHome), []);
  await store.write(key, sample());
  const original = get();
  const next = sample(key, 2);
  for (const interrupt of [false, true]) {
    let calls = 0;
    const pending = store.write(key, next, async () => {
      if (++calls === 1) return true;
      if (interrupt) throw new Error('interrupted');
      return false;
    });
    if (interrupt) await assert.rejects(pending, failure);
    else assert.equal(await pending, false);
    assert.equal(calls, 2);
    assert.deepEqual(get(), original);
  }
  assert.equal(await store.write(key, next, () => true), true);
  assert.deepEqual(await store.read(key), next);
});

test('even identical row rewrites during the final scope check prevent a stale commit', async (t) => {
  const { get, put, store } = await fixture(t);
  await store.write(key, sample());
  let calls = 0;
  let revision;
  await assert.rejects(store.write(key, sample(key, 2), async () => {
    if (++calls === 2) revision = put(JSON.stringify(sample()));
    return true;
  }), failure);
  assert.equal(get().revision, revision);
  assert.deepEqual(await store.read(key), sample());
});

test('two hosts cannot overwrite a newer observation after a scan or create a duplicate first snapshot', async t => {
  const { storageHome, store } = await fixture(t);
  const second = createLocalStore({ storageHome });
  const missing = await second.read(key);
  await store.write(key, sample());
  await assert.rejects(second.write(key, sample(), () => true, missing), failure);
  const previous = await second.read(key);
  await store.write(key, sample(key, 2));
  await assert.rejects(second.write(key, sample(key, 3), () => true, previous), failure);
  assert.deepEqual(await store.read(key), sample(key, 2));
});

test('readers of the observation table see complete snapshots during replacement', async (t) => {
  const { storageHome, store } = await fixture(t);
  const second = createLocalStore({ storageHome });
  await store.write(key, sample());
  const replace = async () => {
    for (let epoch = 2; epoch <= 6; epoch++) await store.write(key, sample(key, epoch));
  };
  const observe = async () => {
    for (let i = 0; i < 30; i++) {
      const record = await second.read(key);
      assert.deepEqual(record, sample(key, record.epoch));
    }
  };
  await Promise.all([replace(), observe()]);
  assert.deepEqual(await store.read(key), sample(key, 6));
});

test('directory links, hard-linked databases and non-files cannot redirect local storage', async (t) => {
  const { storageHome, dir, file, store } = await fixture(t);
  const outside = join(storageHome, 'elsewhere');
  await mkdir(outside);
  await mkdir(join(dir, '..'), { recursive: true });
  await symlink(outside, dir, process.platform === 'win32' ? 'junction' : 'dir');
  async function rejected() {
    await assert.rejects(store.read(key), failure);
    await assert.rejects(store.write(key, sample(key, 2)), failure);
  }
  await rejected();
  assert.deepEqual(await readdir(outside), []);
  await rm(dir);
  await mkdir(dir);
  const original = join(outside, 'original');
  await writeFile(original, JSON.stringify(sample()));
  await link(original, file);
  await rejected();
  assert.deepEqual(JSON.parse(await readFile(original, 'utf8')), sample());
  await rm(file);
  await mkdir(file);
  await rejected();
});

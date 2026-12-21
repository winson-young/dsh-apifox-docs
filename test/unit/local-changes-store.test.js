import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalStore } from '../../lib/local-changes/store.js';

const key = 'a'.repeat(64);
const other = 'b'.repeat(64);
const failure = { code: 'LOCAL_STORAGE' };
const limit = { code: 'LOCAL_LIMIT' };

function sample(scopeKey = key, epoch = 1) {
  return {
    version: 1, scopeKey, parserVersion: 2, epoch, startedAt: '2026-12-21T10:00:00.000Z',
    state: { observations: { 'GET /items': { version: epoch } }, pending: { 'GET /items': { category: 'localModified' } } },
    legacy: { 'GET /old': { category: 'reviewRequired' } },
  };
}

async function fixture(t) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-local-'));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const dir = join(storageHome, '.dsh', 'apifox-docs', 'local-observations');
  return { storageHome, dir, file: join(dir, key + '.json'), store: createLocalStore({ storageHome }) };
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
  assert.deepEqual(await readdir(join(dir, '..')), ['local-observations']);
  if (process.platform !== 'win32') {
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  }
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
    { state: { ...sample().state, raw: 'request' } }, { legacy: [] }, { apiKey: 'secret' },
    { legacy: { toJSON: () => null } },
  ]) await assert.rejects(store.write(key, { ...sample(), ...patch }), failure);
  assert.deepEqual(await store.read(key), sample());
});

test('corrupt, incompatible and wrong-scope files are never treated as fresh baselines or overwritten', async (t) => {
  const { dir, file, store } = await fixture(t);
  await mkdir(dir, { recursive: true });
  const badUtf8 = Buffer.from(JSON.stringify(sample()));
  badUtf8[badUtf8.indexOf('localModified')] = 0xff;
  for (const broken of [Buffer.alloc(0), Buffer.from('{'), badUtf8, Buffer.from(JSON.stringify(sample(other))),
    Buffer.from(JSON.stringify({ ...sample(), version: 9 })), Buffer.from(JSON.stringify({ ...sample(), state: null }))]) {
    await writeFile(file, broken);
    await assert.rejects(store.read(key), failure);
    await assert.rejects(store.write(key, sample()), failure);
    assert.deepEqual(await readFile(file), broken);
  }
});

test('32 MiB limit counts UTF-8 bytes on writes and rejects oversized files before reading or replacing', async (t) => {
  const { file, store } = await fixture(t);
  await store.write(key, sample());
  const large = { ...sample(), legacy: { text: '例'.repeat(11 * 1024 * 1024) } };
  await assert.rejects(store.write(key, large), limit);
  assert.deepEqual(await store.read(key), sample());
  const size = 32 * 1024 * 1024 + 1;
  await truncate(file, size);
  await assert.rejects(store.read(key), limit);
  await assert.rejects(store.write(key, sample()), limit);
  assert.equal((await stat(file)).size, size);
});

test('cancellation and interruption just before replacement preserve the old record and clean up temporary files', async (t) => {
  const { storageHome, dir, file, store } = await fixture(t);
  assert.equal(await store.write(key, sample(), () => false), false);
  assert.deepEqual(await readdir(storageHome), []);
  await store.write(key, sample());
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
    assert.deepEqual(await readdir(dir), [key + '.json']);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), sample());
  }
  assert.equal(await store.write(key, next, () => true), true);
  assert.deepEqual(await store.read(key), next);
});

test('changes to the destination during the final scope check stop the replacement', async (t) => {
  const { dir, file, store } = await fixture(t);
  await store.write(key, sample());
  let calls = 0;
  await assert.rejects(store.write(key, sample(key, 2), async () => {
    if (++calls === 2) await writeFile(file, '{');
    return true;
  }), failure);
  assert.equal(await readFile(file, 'utf8'), '{');
  assert.deepEqual(await readdir(dir), [key + '.json']);
});

test('readers of the observation file see complete snapshots during replacement', async (t) => {
  const { file, store } = await fixture(t);
  await store.write(key, sample());
  const replace = async () => {
    for (let epoch = 2; epoch <= 6; epoch++) await store.write(key, sample(key, epoch));
  };
  const observe = async () => {
    for (let i = 0; i < 30; i++) {
      const record = JSON.parse(await readFile(file, 'utf8'));
      assert.deepEqual(record, sample(key, record.epoch));
    }
  };
  await Promise.all([replace(), observe()]);
  assert.deepEqual(await store.read(key), sample(key, 6));
});

test('directory links, hard-linked records and non-files cannot redirect local storage', async (t) => {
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

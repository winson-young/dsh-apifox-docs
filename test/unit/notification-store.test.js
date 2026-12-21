import assert from 'node:assert/strict';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createNoticeStore } from '../../lib/notifications/store.js';

const hash = (i) => i.toString(16).padStart(64, '0');
const key = hash(42);
function sample(i = 1) {
  return {
    version: 1, sessionKey: hash(10), scopeKey: hash(20), lastSignature: hash(i),
    lastSummary: { added: i, modified: 2, removed: 0, failed: 1 },
    lastNotifiedAt: 1000, cooldownUntil: 46000, tokens: [hash(i)], unread: true,
  };
}

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'apifox-notices-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, '.dsh', 'apifox-docs', 'notification-state');
  return { home, dir, file: join(dir, key + '.json'), store: createNoticeStore(home) };
}

test('notification state survives restart with only whitelisted hashes, counters and flags', async (t) => {
  const { home, dir, file, store } = await fixture(t);
  assert.equal(await store.read(key), null);
  assert.deepEqual(await readdir(home), []);
  const record = { ...sample(), sessionId: '私有会话', apiKey: 'secret', projectRoot: '/private/path' };
  record.lastSummary.source = 'PHP source';
  record.tokens.toJSON = () => ['secret'];
  const pending = store.write(key, record);
  record.tokens[0] = 'mutated';
  record.lastSummary.added = 0;
  await pending;
  assert.deepEqual(await readdir(dir), [key + '.json']);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), sample());
  assert.deepEqual(await createNoticeStore(home).read(key), sample());
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
  }
  const reset = { ...sample(0), lastSignature: null, lastNotifiedAt: 0, cooldownUntil: 0, tokens: [], unread: false };
  await store.write(key, reset);
  assert.deepEqual(await store.read(key), reset);
});

test('invalid notification identities and fields cannot replace the last valid snapshot', async (t) => {
  const { file, store } = await fixture(t);
  for (const bad of ['', key.slice(1), key + 'f', 'A'.repeat(64), '../escape', [key]]) {
    await assert.rejects(store.write(bad, sample()), TypeError);
    await assert.rejects(store.read(bad), TypeError);
  }
  const full = { ...sample(), tokens: Array.from({ length: 10_000 }, (_, i) => hash(i)) };
  await store.write(key, full);
  assert.deepEqual(await store.read(key), full);
  for (const patch of [
    { version: 2 }, { scopeKey: 'scope' }, { sessionKey: 'session' }, { lastSignature: 'raw content' },
    { lastSummary: { ...sample().lastSummary, added: -1 } }, { lastSummary: {} }, { lastNotifiedAt: 1.5 },
    { cooldownUntil: Number.MAX_SAFE_INTEGER + 1 }, { unread: 1 }, { tokens: ['GET /private'] },
    { tokens: [hash(1), , hash(2)] }, { tokens: [...full.tokens, hash(10_000)] },
  ]) await assert.rejects(store.write(key, { ...sample(), ...patch }), TypeError);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), full);
});

test('新版回执只存分类数和摘要，最大重叠集合仍在旧版 1 MiB 上限内', async t => {
  const { store, file } = await fixture(t);
  const tokens = Array.from({ length: 10000 }, (_, i) => hash(i));
  const covered = tokens.map(value => value.slice(-32));
  const lastSummary = { ...sample().lastSummary, localAdded: 0, localModified: 3, localRemoved: 1, reviewRequired: 4 };
  const full = { ...sample(), tokens, covered, lastSummary };
  await store.write(key, full);
  assert.ok((await stat(file)).size < 1024 * 1024);
  assert.deepEqual(await store.read(key), full);
  for (const bad of [-1, 0.5, null, 'source']) {
    await assert.rejects(store.write(key, { ...sample(), lastSummary: { ...lastSummary, reviewRequired: bad } }), TypeError);
  }
  for (const bad of [['POST /private'], Array(1), covered]) {
    await assert.rejects(store.write(key, { ...sample(), covered: bad }), TypeError);
  }
  assert.deepEqual(await store.read(key), full);
});

test('read-only notification records still restore cooldown state', async (t) => {
  const { file, store } = await fixture(t);
  await store.write(key, sample());
  await chmod(file, 0o400);
  try {
    assert.deepEqual(await store.read(key), sample());
  } finally {
    await chmod(file, 0o600);
  }
});

test('corrupt, oversized and malformed records are cache misses and can be replaced', async (t) => {
  const { dir, file, store } = await fixture(t);
  await mkdir(dir, { recursive: true });
  for (const data of ['{', 'null', JSON.stringify({ ...sample(), tokens: ['project path'] }),
    JSON.stringify({ ...sample(), version: 2 }), JSON.stringify(sample()) + ' '.repeat(1024 * 1024)]) {
    await writeFile(file, data);
    assert.equal(await store.read(key), null);
  }
  await store.write(key, sample());
  assert.deepEqual(await store.read(key), sample());
});

test('concurrent instances serialize replacements and reads, recovering after a failed write', async (t) => {
  const { home, dir, file, store } = await fixture(t);
  const other = createNoticeStore(home);
  await mkdir(file, { recursive: true });
  await assert.rejects(store.write(key, sample()), { message: '无法保存通知状态。' });
  await rm(file, { recursive: true });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => {
    const writer = i % 2 ? store : other;
    return Promise.all([writer.write(key, sample(i)), other.read(key)]);
  }));
  results.forEach(([, record], i) => assert.deepEqual(record, sample(i)));
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), sample(19));
  assert.deepEqual(await readdir(dir), [key + '.json']);
});

test('external readers only see complete records during atomic replacement', async (t) => {
  const { file, store } = await fixture(t);
  await store.write(key, sample(0));
  const writes = Array.from({ length: 10 }, (_, i) => store.write(key, sample(i + 1)));
  const observe = async () => {
    for (let i = 0; i < 40; i++) {
      const current = JSON.parse(await readFile(file, 'utf8'));
      assert.deepEqual(current, sample(current.lastSummary.added));
    }
  };
  await Promise.all([...writes, observe()]);
});

test('eviction keeps the 200 most recently used records and ignores unrelated files', async (t) => {
  const { home, dir, store } = await fixture(t);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'other.json'), 'preserve');
  for (let i = 0; i < 200; i++) {
    const file = join(dir, hash(i) + '.json');
    await writeFile(file, JSON.stringify(sample(i)));
    await utimes(file, 1000 + i, 1000 + i);
  }
  assert.deepEqual(await store.read(hash(0)), sample(0));
  await Promise.all([store.write(hash(200), sample(200)), createNoticeStore(home).write(hash(201), sample(201))]);
  const files = await readdir(dir);
  assert.equal(files.length, 201);
  assert.equal(await readFile(join(dir, 'other.json'), 'utf8'), 'preserve');
  assert.equal(await store.read(hash(1)), null);
  assert.equal(await store.read(hash(2)), null);
  for (const i of [0, 3, 199, 200, 201]) assert.deepEqual(await store.read(hash(i)), sample(i));
});

test('notification storage refuses directory links and hard-linked records', async (t) => {
  const { home, dir, file, store } = await fixture(t);
  const elsewhere = join(home, 'elsewhere');
  await mkdir(elsewhere);
  await mkdir(join(dir, '..'), { recursive: true });
  await symlink(elsewhere, dir, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(store.write(key, sample()));
  assert.deepEqual(await readdir(elsewhere), []);
  await rm(dir);
  await mkdir(dir);
  const original = join(elsewhere, 'original');
  await writeFile(original, JSON.stringify(sample()));
  await link(original, file);
  assert.equal(await store.read(key), null);
  await assert.rejects(store.write(key, sample(2)));
  assert.equal(await readFile(original, 'utf8'), JSON.stringify(sample()));
});

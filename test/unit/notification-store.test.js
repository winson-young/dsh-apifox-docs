import assert from 'node:assert/strict';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { databasePath, withStore } from '../../lib/sqlite.js';
import { createNoticeStore } from '../../lib/notifications/store.js';

const hash = (i) => i.toString(16).padStart(64, '0');
const key = hash(42);
function sample(i = 1) {
  return {
    version: 1, sessionKey: hash(10), scopeKey: hash(20), covered: [], queued: '',
    lastSummary: { added: i, modified: 2, removed: 0, failed: 1 },
    lastNotifiedAt: 1000, cooldownUntil: 46000, tokens: [hash(i)], unread: true,
  };
}

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'apifox-notices-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = databasePath(home);
  const get = () => withStore(home, false, (db) => db.get('notifications', key));
  return { home, dir: dirname(file), file, get, store: createNoticeStore(home) };
}

test('notification state survives restart with only whitelisted hashes, counters and flags', async (t) => {
  const { home, dir, file, get, store } = await fixture(t);
  assert.equal(await store.read(key), null);
  assert.deepEqual(await readdir(home), []);
  const record = { ...sample(), sessionId: '私有会话', apiKey: 'secret', projectRoot: '/private/path' };
  record.lastSummary.source = 'PHP source';
  record.tokens.toJSON = () => ['secret'];
  const pending = store.write(key, record);
  record.tokens[0] = 'mutated';
  record.lastSummary.added = 0;
  await pending;
  assert.deepEqual(await readdir(dir), [basename(file)]);
  assert.deepEqual(JSON.parse(get().value), sample());
  assert.deepEqual(await createNoticeStore(home).read(key), sample());
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
  }
  const reset = { ...sample(0), lastNotifiedAt: 0, cooldownUntil: 0, tokens: [], unread: false };
  await store.write(key, reset);
  assert.deepEqual(await store.read(key), reset);
});

test('existing notification files are ignored and left untouched', async (t) => {
  const { dir, store } = await fixture(t);
  const old = join(dir, 'notification-state', key + '.json');
  await mkdir(dirname(old), { recursive: true });
  await writeFile(old, JSON.stringify(sample()));
  assert.equal(await store.read(key), null);
  assert.deepEqual(await readdir(dir), ['notification-state']);
  await store.write(key, sample(2));
  assert.deepEqual(await store.read(key), sample(2));
  assert.equal(await readFile(old, 'utf8'), JSON.stringify(sample()));
});

test('invalid notification identities and fields cannot replace the last valid snapshot', async (t) => {
  const { get, store } = await fixture(t);
  for (const bad of ['', key.slice(1), key + 'f', 'A'.repeat(64), '../escape', [key]]) {
    await assert.rejects(store.write(bad, sample()), TypeError);
    await assert.rejects(store.read(bad), TypeError);
  }
  const full = { ...sample(), tokens: Array.from({ length: 10_000 }, (_, i) => hash(i)) };
  await store.write(key, full);
  assert.deepEqual(await store.read(key), full);
  for (const patch of [
    { version: 2 }, { scopeKey: 'scope' }, { sessionKey: 'session' },
    { covered: undefined }, { queued: undefined }, { unread: false, queued: '1' },
    { lastSummary: { ...sample().lastSummary, added: -1 } }, { lastSummary: {} }, { lastNotifiedAt: 1.5 },
    { cooldownUntil: Number.MAX_SAFE_INTEGER + 1 }, { unread: 1 }, { tokens: ['GET /private'] },
    { tokens: [hash(1), , hash(2)] }, { tokens: [...full.tokens, hash(10_000)] },
  ]) await assert.rejects(store.write(key, { ...sample(), ...patch }), TypeError);
  assert.deepEqual(JSON.parse(get().value), full);
});

test('回执只存分类数和摘要，最大重叠集合仍在 1 MiB 上限内', async t => {
  const { store, get } = await fixture(t);
  const tokens = Array.from({ length: 10000 }, (_, i) => hash(i));
  const covered = tokens.map(value => value.slice(-32));
  const lastSummary = { ...sample().lastSummary, localAdded: 0, localModified: 3, localRemoved: 1, reviewRequired: 4 };
  const full = { ...sample(), tokens, covered, lastSummary };
  await store.write(key, full);
  assert.ok(Buffer.byteLength(get().value) < 1024 * 1024);
  assert.deepEqual(await store.read(key), full);
  const queued = { ...full, queued: '1'.repeat(20_000) };
  await store.write(key, queued);
  assert.ok(Buffer.byteLength(get().value) < 1024 * 1024);
  assert.deepEqual(await store.read(key), queued);
  for (const invalid of ['1', '00', '1x', null, [1, 0], '011']) {
    await assert.rejects(store.write(key, { ...sample(), covered: [covered[0]], queued: invalid }), TypeError);
  }
  assert.deepEqual(await store.read(key), queued);
  await store.write(key, full);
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
  const { home, get, store } = await fixture(t);
  for (const data of [Buffer.from([0xff]), '{', 'null', JSON.stringify({ ...sample(), tokens: ['project path'] }),
    JSON.stringify({ ...sample(), queued: undefined }), JSON.stringify({ ...sample(), covered: undefined }),
    JSON.stringify({ ...sample(), version: 2 }), JSON.stringify(sample()) + ' '.repeat(1024 * 1024)]) {
    const revision = withStore(home, true, (db) => db.put('notifications', key, data));
    assert.equal(await store.read(key), null);
    assert.equal(get().revision, revision);
  }
  await store.write(key, sample());
  assert.deepEqual(await store.read(key), sample());
});

test('concurrent instances serialize replacements and reads, recovering after a failed write', async (t) => {
  const { home, dir, file, get, store } = await fixture(t);
  const other = createNoticeStore(home);
  await mkdir(file, { recursive: true });
  await assert.rejects(store.write(key, sample()), { message: '无法保存通知状态。' });
  await rm(file, { recursive: true });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => {
    const writer = i % 2 ? store : other;
    return Promise.all([writer.write(key, sample(i)), other.read(key)]);
  }));
  results.forEach(([, record], i) => assert.deepEqual(record, sample(i)));
  assert.deepEqual(JSON.parse(get().value), sample(19));
  assert.deepEqual(await readdir(dir), [basename(file)]);
});

test('external readers only see complete records during atomic replacement', async (t) => {
  const { home, file, store } = await fixture(t);
  await store.write(key, sample(0));
  const reader = new DatabaseSync(file, { readOnly: true });
  try {
    const select = reader.prepare('SELECT value FROM notifications WHERE key = ?');
    for (let i = 1; i <= 10; i++) {
      withStore(home, true, (db) => {
        db.put('notifications', key, JSON.stringify(sample(i)));
        assert.deepEqual(JSON.parse(select.get(key).value), sample(i - 1));
      });
      assert.deepEqual(JSON.parse(select.get(key).value), sample(i));
    }
  } finally { reader.close(); }
});

test('eviction keeps 200 most recently used receipts, leaving other tables untouched', async (t) => {
  const { home, store } = await fixture(t);
  withStore(home, true, (db) => {
    db.put('reports', key, 'preserve');
    for (let i = 0; i < 200; i++) {
      db.put('notifications', hash(i), JSON.stringify(sample(i)), 1000 + i);
    }
  });
  const previous = withStore(home, false, (db) => db.get('notifications', hash(0)));
  assert.deepEqual(await store.read(hash(0)), sample(0));
  const current = withStore(home, false, (db) => db.get('notifications', hash(0)));
  assert.equal(current.revision, previous.revision);
  assert.equal(current.value, previous.value);
  assert.ok(current.updatedAt > previous.updatedAt);
  await Promise.all([store.write(hash(200), sample(200)), createNoticeStore(home).write(hash(201), sample(201))]);
  withStore(home, false, (db) => {
    assert.equal(db.list('notifications').length, 200);
    assert.equal(db.get('reports', key).value, 'preserve');
  });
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

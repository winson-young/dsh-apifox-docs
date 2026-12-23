import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createHistoryStore } from '../../lib/history/store.js';
import { databasePath, withStore } from '../../lib/sqlite.js';

const day = 86_400_000;
const epoch = Date.UTC(2026, 0, 1);
const hash = text => createHash('sha256').update(text).digest('hex');
const operation = (id, scopeKey = 'a', time = epoch) => ({
  version: 1, summary: { succeeded: 1 },
  operationId: id, scopeKey, startedAt: new Date(time).toISOString(), sessionIdHash: 'one', status: 'success',
});

async function setup(t, options = {}) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-history-'));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const create = () => createHistoryStore({ storageHome, now: () => epoch, ...options });
  const mutate = fn => withStore(storageHome, true, fn);
  const rows = () => withStore(storageHome, false, db => db.list('history'));
  return { store: create(), create, mutate, rows, storageHome };
}

test('concurrent writers preserve all IDs, stable ordering and terminal state after replay', async t => {
  const { store, create } = await setup(t);
  const items = Array.from({ length: 12 }, (_, i) => operation(String(i).padStart(2, '0')));
  await Promise.all(items.map(item => create().put({ ...item, status: 'running' })));
  await Promise.all(items.map(item => store.put(item)));
  await create().put(items[0]);
  await store.put({ ...items[1], status: 'running' });
  await assert.rejects(store.put({ ...items[1], sessionIdHash: 'two' }));
  assert.deepEqual(await create().read('a'), { operations: items.reverse(), corrupt: false, truncatedRange: false });
});

test('terminal snapshots only accept verification and replays preserve the original facts', async t => {
  const { store, create } = await setup(t);
  const initial = { ...operation('attempt'), status: 'uncertain', summary: { uncertain: 1 } };
  const unknown = { status: 'still-unknown', checkedAt: new Date(epoch).toISOString() };
  const confirmed = { status: 'confirmed', checkedAt: new Date(epoch + 1).toISOString() };
  await store.put(initial);
  await store.put({ ...initial, status: 'success', verification: confirmed });
  assert.deepEqual((await store.read('a')).operations, [initial]);
  await store.put({ ...initial, summary: {}, verification: unknown });
  assert.deepEqual((await store.read('a')).operations, [{ ...initial, verification: unknown }]);
  await create().put({ ...initial, verification: confirmed });
  await store.put(initial);
  await store.put({ ...initial, status: 'failed' });
  await store.put({ ...initial, verification: unknown });
  assert.deepEqual((await create().read('a')).operations, [{ ...initial, verification: confirmed }]);
});

test('复查在事务内合并并发核实，不覆盖新目录或复活已清除的记录', async t => {
  const { store, create } = await setup(t);
  const endpointId = 'GET /orders';
  const initial = { ...operation('attempt'), status: 'uncertain', kind: 'sync', items: [
    { endpointId, result: 'success', destination: { source: 'manual', path: '订单' } },
    { endpointId: 'POST /orders', result: 'uncertain', destination: { source: 'root' } },
  ] };
  const checkedAt = new Date(epoch).toISOString();
  const verification = { status: 'confirmed', checkedAt };
  const checks = { summary: { matched: 1, mismatch: 0, pending: 0, checkedAt },
    items: [{ endpointId, status: 'matched', path: '订单' }] };
  await store.put(initial);
  await create().put({ ...initial, verification });
  const saved = await store.saveFolderChecks(initial, checks);
  assert.deepEqual(saved.verification, verification);
  assert.deepEqual(saved.folderCheck, checks.summary);
  assert.equal(await create().saveFolderChecks(initial, checks), null);
  await create().put(initial);
  assert.deepEqual((await store.read('a')).operations, [saved]);
  await create().clear('a', initial.sessionIdHash);
  assert.equal(await store.saveFolderChecks(saved, checks), null);
  assert.deepEqual((await store.read('a')).operations, []);
});

test('有效校验和不能让不一致的目录状态、路径或计数进入历史', async t => {
  const { store, mutate } = await setup(t);
  const summary = { matched: 1, mismatch: 0, pending: 0, checkedAt: new Date(epoch).toISOString() };
  const item = { result: 'success', destination: { source: 'manual', path: '订单' }, folderCheck: { status: 'matched', path: '订单' } };
  const invalid = [{ ...item, result: 'failed' }, { ...item, destination: { source: 'fixed', folderId: 1 } },
    { ...item, folderCheck: { status: 'matched', path: '其他' } }, { ...item, folderCheck: { status: 'matched' } },
    { ...item, folderCheck: { ...item.folderCheck, body: 'private' } }, { ...item, folderCheck: { status: 'pending' } }];
  mutate(db => invalid.forEach((row, index) => insert(db, { ...operation(String(index)), kind: 'sync', items: [row], folderCheck: summary })));
  assert.deepEqual(await store.read('a'), { operations: [], corrupt: true, truncatedRange: false });
});

test('clear is ordered with writes and isolated by scope and session, even for path-like keys', async t => {
  const { store, create, rows } = await setup(t);
  const key = '../其他/..';
  const other = { ...operation('second', key), sessionIdHash: 'two' };
  const separate = operation('first', 'b');
  await Promise.all([store.put(operation('first', key)), create().put(other), store.clear(key, 'one'), store.put(separate)]);
  assert.deepEqual((await store.read(key)).operations, [other]);
  assert.deepEqual(rows().map(row => row.key).sort(), [`${hash(key)}:second`, `${hash('b')}:first`].sort());
  await assert.rejects(store.clear(key));
  assert.deepEqual((await store.read(key)).operations, [other]);
  await store.clear(key, 'two');
  assert.deepEqual((await store.read(key)).operations, []);
  assert.deepEqual((await store.read('b')).operations, [separate]);
});

test('rows at 90 days survive, older records expire even on read, count limit removes the oldest', async t => {
  let clock = epoch;
  const { store, create } = await setup(t, { now: () => clock, maxDays: 365, maxOperations: 2 });
  const edge = operation('edge', 'a', epoch - 90 * day);
  await store.put(edge);
  await store.put(operation('late'));
  assert.equal((await store.read('a')).truncatedRange, false);
  clock++;
  assert.deepEqual(await create().read('a'), { operations: [operation('late')], truncatedRange: true, corrupt: false });
  await store.put(operation('older', 'a', epoch - 10));
  await store.put(operation('mid', 'a', epoch - 5));
  assert.deepEqual((await store.read('a')).operations.map(row => row.operationId), ['late', 'mid']);
});

function insert(db, op) {
  const value = JSON.stringify({ checksum: hash(JSON.stringify(op)), operation: op });
  db.put('history', `${hash(op.scopeKey)}:${op.operationId}`, value, Date.parse(op.startedAt));
}

test('default 1000 row ceiling applies to reloaded history even if configured higher', async t => {
  const { store, mutate } = await setup(t, { maxOperations: 5000 });
  await store.put(operation('last'));
  mutate(db => {
    for (let i = 0; i < 1000; i++) insert(db, operation(String(i), 'a', epoch - 1000 + i));
  });
  const result = await store.read('a');
  assert.equal(result.operations.length, 1000);
  assert.equal(result.operations.at(-1).operationId, '1');
  assert.equal(result.truncatedRange, true);
});

test('scope and global quotas evict individual oldest operations, oversized writes preserve existing rows', async t => {
  const maxGlobalBytes = 850;
  const { store, rows } = await setup(t, { maxScopeBytes: 500, maxGlobalBytes });
  for (let i = 0; i < 3; i++) await store.put(operation(String(i), 'a', epoch + i));
  assert.deepEqual((await store.read('a')).operations.map(op => op.operationId), ['2', '1']);
  await store.put(operation('3', 'b', epoch + 3));
  await store.put(operation('4', 'b', epoch + 4));
  assert.ok(rows().reduce((sum, row) => sum + row.size, 0) <= maxGlobalBytes);
  assert.deepEqual((await store.read('a')).operations.map(op => op.operationId), ['2']);
  await assert.rejects(store.put(operation('大'.repeat(200), 'b')), RangeError);
  assert.deepEqual((await store.read('b')).operations.map(op => op.operationId), ['4', '3']);
});

test('global pressure prunes excess rows in other scopes before an older recovered operation', async t => {
  const { store, storageHome } = await setup(t);
  await store.put(operation('a', 'a', epoch + 1));
  await store.put(operation('b', 'a', epoch + 2));
  const limited = createHistoryStore({ storageHome, now: () => epoch, maxOperations: 1, maxGlobalBytes: 550 });
  await limited.put(operation('c', 'b', epoch));
  assert.deepEqual((await store.read('b')).operations, [operation('c', 'b', epoch)]);
  assert.deepEqual((await store.read('a')).operations, [operation('b', 'a', epoch + 2)]);
});

test('unsupported or incomplete rows are isolated even with a valid checksum', async t => {
  const { store, mutate } = await setup(t);
  const current = operation('current');
  await store.put(current);
  const rows = [{ ...operation('unknown'), version: 2 }, { ...operation('incomplete'), summary: undefined },
    { ...operation('missing-destination'), kind: 'sync', items: [{}] },
    { ...operation('conflict'), kind: 'retry', items: [{ destination: { source: 'root', path: 'other' } }] },
    { ...operation('unsafe'), kind: 'sync', items: [{ destination: { source: 'previous', path: 'token=private' } }] },
    { ...operation('manual-secret'), kind: 'sync', items: [{ destination: { source: 'manual', path: 'token=private' } }] },
    { ...operation('manual-empty'), kind: 'sync', items: [{ destination: { source: 'manual', path: '' } }] },
    { ...operation('manual-id'), kind: 'sync', items: [{ destination: { source: 'manual', folderId: 42 } }] },
    { ...operation('extra'), kind: 'first-publish', items: [{ destination: { source: 'fixed', folderId: 42, secret: 'private' } }] }];
  for (const row of rows) await assert.rejects(store.put(row));
  mutate(db => { for (const row of rows) insert(db, row); });
  assert.deepEqual(await store.read('a'), { operations: [current], corrupt: true, truncatedRange: false });
});

test('a broken marker and a damaged row leave other operations readable after the next write', async t => {
  const { store, mutate, create } = await setup(t);
  await store.put(operation('bad'));
  await store.put(operation('ok'));
  const scope = hash('a') + ':';
  mutate(db => {
    const row = db.get('history', scope + 'bad');
    db.put('history', scope, 'broken');
    db.put('history', row.key, row.value.replace('success', 'failed'), row.updatedAt);
  });
  await assert.rejects(store.put(operation('bad')));
  assert.deepEqual((await store.read('a')).operations, [operation('ok')]);
  await store.put(operation('new'));
  assert.deepEqual(await create().read('a'), { operations: [operation('ok'), operation('new')], corrupt: true, truncatedRange: false });
  mutate(db => {
    db.put('history', scope + 'ok', '', epoch);
    db.put('history', scope + 'new', '{', epoch);
  });
  assert.deepEqual(await create().read('a'), { operations: [], corrupt: true, truncatedRange: false });
});

test('hard-linked databases cannot be read, replaced or deleted by the store', async t => {
  const { store, storageHome } = await setup(t);
  await store.put(operation('safe'));
  const file = databasePath(storageHome);
  const original = await readFile(file);
  await link(file, join(storageHome, 'other'));
  await assert.rejects(store.read('a'));
  await assert.rejects(store.put(operation('write')));
  await assert.rejects(store.clear('a', 'one'));
  assert.deepEqual(await readFile(file), original);
});

test('global eviction and the triggering write roll back together on failure', async t => {
  const { store, rows, storageHome } = await setup(t, { maxGlobalBytes: 400 });
  await store.put(operation('a'));
  const db = new DatabaseSync(databasePath(storageHome));
  try {
    db.exec("CREATE TRIGGER block_eviction AFTER DELETE ON history BEGIN SELECT RAISE(ABORT, 'blocked'); END");
  } finally { db.close(); }
  const before = rows();
  await assert.rejects(store.put(operation('b', 'b', epoch + 1)));
  assert.deepEqual(rows(), before);
});

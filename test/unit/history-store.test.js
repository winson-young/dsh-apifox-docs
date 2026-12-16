import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHistoryStore } from '../../lib/history/store.js';

const day = 86_400_000;
const epoch = Date.UTC(2026, 0, 1);
const hash = text => createHash('sha256').update(text).digest('hex');
const operation = (id, scopeKey = 'a', time = epoch) => ({
  operationId: id, scopeKey, startedAt: new Date(time).toISOString(), sessionIdHash: 'one', status: 'success',
});

async function setup(t, options = {}) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-history-'));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const dir = join(storageHome, '.dsh', 'apifox-docs', 'history');
  const file = key => join(dir, hash(key) + '.jsonl');
  const create = () => createHistoryStore({ storageHome, now: () => epoch, ...options });
  return { store: create(), create, dir, file };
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
  const initial = { ...operation('attempt'), status: 'uncertain', version: 1, summary: { uncertain: 1 } };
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

test('clear is ordered with writes and isolated by scope and session, even for path-like keys', async t => {
  const { store, create, dir } = await setup(t);
  const key = '../其他/..';
  const other = { ...operation('second', key), sessionIdHash: 'two' };
  const separate = operation('first', 'b');
  await Promise.all([store.put(operation('first', key)), create().put(other), store.clear(key, 'one'), store.put(separate)]);
  assert.deepEqual((await store.read(key)).operations, [other]);
  assert.ok((await readdir(dir)).every(name => /^[0-9a-f]{64}\.jsonl$/.test(name)));
  await store.clear(key);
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

test('default 1000 row ceiling applies to a reloaded shard even if configured higher', async t => {
  const { store, file } = await setup(t, { maxOperations: 5000 });
  await store.put(operation('last'));
  const lines = Array.from({ length: 1000 }, (_, i) => {
    const op = operation(String(i), 'a', epoch - 1000 + i);
    return JSON.stringify([hash(JSON.stringify(op)), op]);
  });
  await writeFile(file('a'), await readFile(file('a'), 'utf8') + lines.join('\n') + '\n');
  const result = await store.read('a');
  assert.equal(result.operations.length, 1000);
  assert.equal(result.operations.at(-1).operationId, '1');
  assert.equal(result.truncatedRange, true);
});

test('scope and global quotas evict individual oldest operations, oversized writes preserve existing rows', async t => {
  const { store, file } = await setup(t, { maxScopeBytes: 500, maxGlobalBytes: 730 });
  for (let i = 0; i < 3; i++) await store.put(operation(String(i), 'a', epoch + i));
  assert.deepEqual((await store.read('a')).operations.map(op => op.operationId), ['2', '1']);
  await store.put(operation('3', 'b', epoch + 3));
  await store.put(operation('4', 'b', epoch + 4));
  assert.ok((await stat(file('a'))).size + (await stat(file('b'))).size <= 730);
  assert.deepEqual((await store.read('a')).operations.map(op => op.operationId), ['2']);
  await assert.rejects(store.put(operation('大'.repeat(200), 'b')), RangeError);
  assert.deepEqual((await store.read('b')).operations.map(op => op.operationId), ['4', '3']);
});

test('a broken header and a damaged row leave other operations readable after the next write', async t => {
  const { store, file, create } = await setup(t);
  await store.put(operation('bad'));
  await store.put(operation('ok'));
  const text = await readFile(file('a'), 'utf8');
  await writeFile(file('a'), text.replace(/^.*?\n/, 'broken\n').replace('bad', 'BAD'));
  assert.deepEqual((await store.read('a')).operations, [operation('ok')]);
  await store.put(operation('new'));
  assert.deepEqual(await create().read('a'), { operations: [operation('ok'), operation('new')], corrupt: true, truncatedRange: false });
  await writeFile(file('a'), '');
  assert.deepEqual(await create().read('a'), { operations: [], corrupt: true, truncatedRange: false });
  await store.clear('a');
  assert.equal((await store.read('a')).corrupt, false);
});

test('hard-linked history files cannot be read, replaced or deleted by the store', async t => {
  const { store, file, dir } = await setup(t);
  await store.put(operation('safe'));
  const text = await readFile(file('a'), 'utf8');
  await link(file('a'), join(dir, 'other'));
  await assert.rejects(store.read('a'));
  await assert.rejects(store.put(operation('write')));
  await assert.rejects(store.clear('a'));
  assert.equal(await readFile(file('a'), 'utf8'), text);
});

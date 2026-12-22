import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createJournal } from '../../lib/publish/journal.js';
import { trackOperation } from '../../lib/publish/ownership.js';
import { databasePath, withStore } from '../../lib/sqlite.js';

const key = '0123456789abcdef01234567';
const other = 'b'.repeat(24);
const job = () => ({ jobId: randomUUID(), phase: 'running', total: 3, succeeded: 1, failed: 0, failures: [] });
const invalid = { code: 'JOURNAL_INVALID' };

async function fixture(t) {
  const storageHome = await mkdtemp(join(tmpdir(), 'publish-journal-'));
  t.after(() => rm(storageHome, { recursive: true, force: true, maxRetries: 3 }));
  const dir = join(storageHome, '.dsh', 'apifox-docs');
  const mutate = fn => withStore(storageHome, true, fn);
  return { dir, file: databasePath(storageHome), mutate, storageHome, journal: createJournal({ storageHome }) };
}

test('缺失日志只读，重启恢复未完成的任务并保留各作用域进度', async (t) => {
  const { journal, storageHome } = await fixture(t);
  assert.equal(await journal.read(key), null);
  assert.deepEqual(await readdir(storageHome), []);
  const running = job();
  const completed = { ...job(), phase: 'completed', succeeded: 3 };
  await Promise.all([journal.write(key, running), journal.write(other, completed)]);
  const restored = createJournal({ storageHome });
  assert.deepEqual(await restored.read(key), { ...running, phase: 'interrupted', code: 'INTERRUPTED' });
  assert.deepEqual(await restored.read(other), completed);
});

test('跨进程独占按作用域和任务编号区分，进程退出后可恢复并重新发布', async t => {
  const { storageHome, journal } = await fixture(t);
  const running = job();
  const id = running.jobId;
  await journal.write(key, running);
  await journal.writePending({ version: 1, scopeKey: key, operationId: id });
  const module = new URL('../../lib/publish/ownership.js', import.meta.url).href;
  const claim = expected => {
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval',
      `import { trackOperation } from ${JSON.stringify(module)};
       const claimed = trackOperation(...process.argv.slice(1), true);
       process.exitCode = Boolean(claimed) === ${expected} ? 0 : 1;`,
      storageHome, key, id], { stdio: 'inherit', timeout: 5000 });
    assert.equal(child.status, 0);
  };
  const release = trackOperation(storageHome, key, id, true);
  claim(false);
  assert.equal((await journal.read(key)).phase, 'running');
  assert.deepEqual(await journal.pendingIds(key, { recoverableOnly: true }), []);
  release();
  claim(true);
  assert.equal((await journal.read(key)).phase, 'interrupted');
  const next = trackOperation(storageHome, key, randomUUID(), true);
  assert.deepEqual(await journal.pendingIds(key, { recoverableOnly: true }), [id]);
  assert.equal(trackOperation(storageHome, key, id, true), null);
  trackOperation(storageHome, other, id, true)();
  next();
});

test('失败快照只保存接口标识和错误码，排队后修改对象不会污染落盘值', async (t) => {
  const { storageHome, journal } = await fixture(t);
  const partial = { ...job(), phase: 'partial', failed: 1, code: 'UNCONFIRMED_BATCH',
    failures: [{ id: 'GET /订单/{id}', code: 'TIMEOUT' }] };
  const input = structuredClone(partial);
  input.accessToken = 'private-value';
  input.failures[0].message = 'private-value';
  const pending = journal.write(key, input);
  input.failures[0].code = 'OTHER';
  await pending;
  assert.deepEqual(await journal.read(key), partial);
  assert.doesNotMatch(withStore(storageHome, false, db => db.get('publish', key).value), /private-value/);
});

test('同键按顺序持久化，成功收尾只留下完整的最终快照', async (t) => {
  const { journal, storageHome } = await fixture(t);
  const running = job();
  const cancelled = { ...running, phase: 'cancelled', succeeded: 2 };
  await Promise.all([journal.write(key, running), journal.write(key, cancelled)]);
  assert.deepEqual(await journal.read(key), cancelled);
  assert.deepEqual(withStore(storageHome, false, db => db.list('publish').map(row => row.key)), [key]);
});

test('非法作用域、伪成功、无效计数和损坏的记录均不可作为有效结果', async (t) => {
  const { journal, mutate } = await fixture(t);
  for (const bad of ['../bad', '', key + 'a', 'g'.repeat(24), null]) {
    await assert.rejects(journal.write(bad, job()), invalid);
    await assert.rejects(journal.read(bad), invalid);
  }
  for (const bad of [{ phase: 'completed' }, { succeeded: 3, failed: 1 }, { total: -1 }, { total: 1.5 },
    { jobId: 'unknown' }, { code: 'raw error' }, { failures: undefined }, { failures: [{ id: '', code: 'TIMEOUT' }] }]) {
    await assert.rejects(journal.write(key, { ...job(), ...bad }), invalid);
  }
  await journal.write(key, job());
  for (const bytes of ['{', 'null', Buffer.from([0xff]), JSON.stringify({ scopeKey: other, job: job() }), Buffer.alloc(4194305)]) {
    mutate(db => db.put('publish', key, bytes));
    await assert.rejects(journal.read(key), invalid);
  }
});

test('待补录操作的版本独立校验，拒绝读写不支持的记录', async (t) => {
  const { journal, mutate } = await fixture(t);
  const operationId = randomUUID();
  const operation = { version: 2, scopeKey: key, operationId };
  await assert.rejects(journal.writePending(operation), invalid);
  await journal.write(key, job());
  mutate(db => db.put('publish_pending', `${key}:${operationId}`, JSON.stringify(operation)));
  await assert.rejects(journal.readPending(key, operationId), invalid);
});

test('拒绝硬链接和重定向目录，不覆写其目标', async (t) => {
  const { dir, file, journal, storageHome } = await fixture(t);
  await mkdir(dir, { recursive: true });
  const original = join(storageHome, 'original');
  await writeFile(original, 'original');
  await link(original, file);
  await assert.rejects(journal.write(key, job()), invalid);
  await assert.rejects(journal.read(key), invalid);
  assert.equal(await readFile(original, 'utf8'), 'original');
  await rm(dir, { recursive: true });
  const outside = join(storageHome, 'elsewhere');
  await mkdir(outside);
  await symlink(outside, dir, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(journal.write(key, job()), invalid);
  await assert.rejects(journal.read(key), invalid);
  assert.deepEqual(await readdir(outside), []);
});

test('待补录按作用域独立限额，超额拒绝新任务，不丢失已写快照', async t => {
  const { journal } = await fixture(t);
  const operation = { version: 1, scopeKey: key, operationId: randomUUID(), data: 'x'.repeat(3 * 1024 * 1024) };
  const second = { ...operation, operationId: randomUUID() };
  const third = { ...operation, operationId: randomUUID() };
  await Promise.all([journal.writePending(operation), journal.writePending(second)]);
  await assert.rejects(journal.writePending(third), invalid);
  await journal.writePending({ ...third, scopeKey: other });
  assert.deepEqual(await journal.pendingIds(other), [third.operationId]);
  assert.equal((await journal.readPending(key, operation.operationId)).data.length, operation.data.length);
  await journal.writePending({ ...second, data: 'finished' });
  await journal.writePending(third);
  await journal.removePending(key, operation.operationId);
  assert.deepEqual(new Set(await journal.pendingIds(key)), new Set([second.operationId, third.operationId]));
  assert.equal((await journal.readPending(key, second.operationId)).data, 'finished');
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createJournal } from '../../lib/publish/journal.js';

const key = '0123456789abcdef01234567';
const other = 'b'.repeat(24);
const job = () => ({ jobId: randomUUID(), phase: 'running', total: 3, succeeded: 1, failed: 0, failures: [] });
const invalid = { code: 'JOURNAL_INVALID' };

async function fixture(t) {
  const storageHome = await mkdtemp(join(tmpdir(), 'publish-journal-'));
  t.after(() => rm(storageHome, { recursive: true, force: true, maxRetries: 3 }));
  const dir = join(storageHome, '.dsh', 'apifox-docs', 'publish');
  return { dir, file: join(dir, key + '.json'), storageHome, journal: createJournal({ storageHome }) };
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

test('失败快照只保存接口标识和错误码，排队后修改对象不会污染落盘值', async (t) => {
  const { file, journal } = await fixture(t);
  const partial = { ...job(), phase: 'partial', failed: 1, code: 'UNCONFIRMED_BATCH',
    failures: [{ id: 'GET /订单/{id}', code: 'TIMEOUT' }] };
  const input = structuredClone(partial);
  input.accessToken = 'private-value';
  input.failures[0].message = 'private-value';
  const pending = journal.write(key, input);
  input.failures[0].code = 'OTHER';
  await pending;
  assert.deepEqual(await journal.read(key), partial);
  assert.ok(!(await readFile(file, 'utf8')).includes('private-value'));
});

test('同键按顺序持久化，成功收尾只留下完整的最终快照', async (t) => {
  const { dir, journal } = await fixture(t);
  const running = job();
  const cancelled = { ...running, phase: 'cancelled', succeeded: 2 };
  await Promise.all([journal.write(key, running), journal.write(key, cancelled)]);
  assert.deepEqual(await journal.read(key), cancelled);
  assert.deepEqual(await readdir(dir), [key + '.json']);
});

test('非法作用域、伪成功、无效计数和损坏的记录均不可作为有效结果', async (t) => {
  const { journal, file } = await fixture(t);
  for (const bad of ['../bad', '', key + 'a', 'g'.repeat(24), null]) {
    await assert.rejects(journal.write(bad, job()), invalid);
    await assert.rejects(journal.read(bad), invalid);
  }
  for (const bad of [{ phase: 'completed' }, { succeeded: 3, failed: 1 }, { total: -1 }, { total: 1.5 },
    { jobId: 'unknown' }, { code: 'raw error' }, { failures: undefined }, { failures: [{ id: '', code: 'TIMEOUT' }] }]) {
    await assert.rejects(journal.write(key, { ...job(), ...bad }), invalid);
  }
  await journal.write(key, job());
  for (const bytes of ['{', Buffer.from([0xff]), JSON.stringify({ version: 1, key: other, job: job() }), Buffer.alloc(4194305)]) {
    await writeFile(file, bytes);
    await assert.rejects(journal.read(key), invalid);
  }
});

test('待补录操作的版本独立校验，拒绝读写不支持的记录', async (t) => {
  const { journal, dir } = await fixture(t);
  const operationId = randomUUID();
  const operation = { version: 2, scopeKey: key, operationId };
  await assert.rejects(journal.writePending(operation), invalid);
  await journal.write(key, job());
  await writeFile(join(dir, `${key}.${operationId}.pending.json`), JSON.stringify({ version: 1, key, operation }));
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

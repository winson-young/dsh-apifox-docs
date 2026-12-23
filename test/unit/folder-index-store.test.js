import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readFolderIndex, saveFolderIndex } from '../../lib/folder-index/store.js';
import { databasePath, withStore } from '../../lib/sqlite.js';

const table = 'folder_index';
const target = { projectId: 21 };

async function temporary(t) {
  const home = await mkdtemp(join(tmpdir(), 'apifox-folder-index-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  return home;
}

test('只读缺库不建文件；按项目、分支、模块隔离，不保存目标的其他字段', async t => {
  const home = await temporary(t);
  assert.equal(readFolderIndex(home, target), undefined);
  assert.deepEqual(await readdir(home), []);
  const targets = [target, { projectId: 22 }, { ...target, branchId: 2 }, { ...target, moduleId: 2 },
    { ...target, branchId: 2, moduleId: 3 }, { ...target, branchId: 3, moduleId: 2 }];
  for (const [i, scope] of targets.entries()) {
    assert.equal(saveFolderIndex(home, { ...scope, accessToken: 'do-not-store', folderId: 23 }, String(i)), true);
  }
  for (const [i, scope] of targets.entries()) {
    assert.equal(readFolderIndex(home, { ...scope, folderId: 42 }).value, String(i));
  }
  assert.equal((await readFile(databasePath(home))).includes('do-not-store'), false);
  assert.equal(readFolderIndex(await temporary(t), target), undefined);
});

test('目标字段必须是安全正整数，非法字段不得退回默认分支或模块', async t => {
  const home = await temporary(t);
  for (const field of ['projectId', 'branchId', 'moduleId']) {
    for (const invalid of [null, false, '1', 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      const scope = { ...target, [field]: invalid };
      assert.throws(() => readFolderIndex(home, scope), TypeError);
      assert.throws(() => saveFolderIndex(home, scope, 'x'), TypeError);
    }
  }
  assert.throws(() => saveFolderIndex(home, {}, 'x'), TypeError);
  assert.deepEqual(await readdir(home), []);
});

test('严格比较修订号：交错的初始化和更新只允许一个成功，原始文本不重写', async t => {
  const home = await temporary(t);
  const value = '\uFEFF 目录🧭\n\0not-json';
  assert.equal(saveFolderIndex(home, target, value, 'stale'), false);
  assert.equal(saveFolderIndex(home, target, value, null), false);
  assert.equal(saveFolderIndex(home, target, value, undefined), true);
  const first = readFolderIndex(home, target);
  const second = readFolderIndex(home, target);
  assert.deepEqual(first, { value, updatedAt: first.updatedAt, revision: first.revision });
  assert.ok(Number.isSafeInteger(first.updatedAt) && first.updatedAt > 0);
  assert.equal(typeof first.revision, 'string');
  assert.equal(saveFolderIndex(home, target, 'loser', undefined), false);
  assert.equal(saveFolderIndex(home, target, value, first.revision), true);
  assert.equal(saveFolderIndex(home, target, 'loser', second.revision), false);
  const latest = readFolderIndex(home, target);
  assert.notEqual(latest.revision, first.revision);
  assert.equal(latest.value, value);
});

test('按 UTF-8 字节限制单目标 8 MiB，拒绝损坏或过大的存量记录', async t => {
  const home = await temporary(t);
  const limit = '🧭'.repeat(2 * 1024 * 1024);
  const tooLarge = limit + 1;
  const failure = { code: 'STORAGE_LIMIT' };
  for (const value of [Buffer.from('x'), {}, '\ud800']) {
    assert.throws(() => saveFolderIndex(home, target, value), TypeError);
  }
  assert.throws(() => saveFolderIndex(home, target, tooLarge), failure);
  assert.equal(saveFolderIndex(home, target, limit), true);
  const { value, revision } = readFolderIndex(home, target);
  assert.equal(value, limit);
  assert.throws(() => saveFolderIndex(home, target, tooLarge, revision), failure);
  const [row] = withStore(home, false, s => s.list(table));
  assert.equal(row.revision, revision);
  const oversized = withStore(home, true, s => s.put(table, row.key, tooLarge));
  assert.throws(() => readFolderIndex(home, target), failure);
  assert.throws(() => saveFolderIndex(home, target, 'x', oversized), failure);
  withStore(home, true, s => s.put(table, row.key, Buffer.from([255])));
  assert.throws(() => readFolderIndex(home, target), /文本/);
  const db = new DatabaseSync(databasePath(home));
  try { db.exec("UPDATE folder_index SET value='x', revision=''"); } finally { db.close(); }
  assert.throws(() => readFolderIndex(home, target), /元数据/);
  assert.throws(() => saveFolderIndex(home, target, 'replace', ''), /元数据/);
});

test('按更新时间淘汰最旧目标，替换同一目标或修订冲突不误删其他记录', async t => {
  const home = await temporary(t);
  assert.equal(saveFolderIndex(home, target, 'x'), true);
  const revision = readFolderIndex(home, target).revision;
  withStore(home, true, s => {
    s.put('history', 'oldest', 'preserve', 1);
    for (let i = 1; i <= 127; i++) s.put(table, `other-${i}`, 'x', i);
  });
  assert.equal(saveFolderIndex(home, target, 'new', revision), true);
  const other = { projectId: 22 };
  assert.equal(saveFolderIndex(home, other, 'x', revision), false);
  assert.equal(withStore(home, false, s => s.list(table)).length, 128);
  assert.equal(saveFolderIndex(home, other, 'x'), true);
  withStore(home, false, s => {
    assert.equal(s.list(table).length, 128);
    assert.equal(s.stat(table, 'other-1'), undefined);
    assert.equal(s.get(table, 'other-2').value, 'x');
    assert.equal(s.get('history', 'oldest').value, 'preserve');
  });
});

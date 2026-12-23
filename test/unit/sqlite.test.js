import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { databasePath, withStore } from '../../lib/sqlite.js';
import { readReport, saveReport } from '../../lib/reports.js';

async function temporary(t) {
  const home = await mkdtemp(join(tmpdir(), 'apifox-sqlite-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  return home;
}

test('缺库时读取不建目录；各类状态只使用同一数据库，事务抛错全部回滚', async t => {
  const home = await temporary(t);
  assert.deepEqual(withStore(home, false, s => s.list('history')), []);
  assert.deepEqual(await readdir(home), []);
  const key = 'shared';
  const binary = Buffer.from([0, 1, 255]);
  withStore(home, true, s => {
    s.put('baselines', key, '测试');
    s.put('scan_cache', key, binary);
  });
  assert.throws(() => withStore(home, true, s => {
    s.remove('baselines', key);
    s.put('scan_cache', key, Buffer.alloc(0));
    throw new Error('rollback');
  }), /rollback/);
  withStore(home, false, s => {
    assert.equal(s.get('baselines', key).value, '测试');
    assert.deepEqual(s.get('scan_cache', key).value, binary);
    assert.throws(() => s.get('baselines', key, 5), { code: 'STORAGE_LIMIT' });
    assert.throws(() => s.list('sqlite_schema'));
    assert.throws(() => s.remove('baselines', key));
  });
  assert.deepEqual(await readdir(dirname(databasePath(home))), ['state.sqlite']);
  const db = new DatabaseSync(databasePath(home), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table'").get().n, 16);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='folder_index'").get());
  } finally { db.close(); }
});

test('已有格式 3 的目录索引只在首次写入时建表，建表随同事务提交或回滚', async t => {
  const home = await temporary(t);
  withStore(home, true, s => s.put('baselines', 'project', 'preserve'));
  const path = databasePath(home);
  const db = new DatabaseSync(path);
  try { db.exec('DROP TABLE IF EXISTS folder_index'); } finally { db.close(); }
  const before = await readFile(path);
  const table = 'folder_index';
  withStore(home, false, s => {
    assert.equal(s.stat(table, 'a'), undefined);
    assert.equal(s.get(table, 'a', 10), undefined);
    assert.deepEqual(s.list(table), []);
  });
  assert.deepEqual(await readFile(path), before);
  withStore(home, true, s => {
    assert.equal(s.touch(table, 'a'), false);
    assert.equal(s.remove(table, 'a'), false);
    s.put('history', 'item', 'unrelated');
  });
  assert.throws(() => withStore(home, true, s => {
    s.put(table, 'a', 'temp');
    assert.equal(s.get(table, 'a').value, 'temp');
    throw new Error('rollback');
  }), /rollback/);
  const check = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(check.prepare("SELECT 1 FROM sqlite_schema WHERE name='folder_index'").get(), undefined);
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, 3);
  } finally { check.close(); }
  withStore(home, true, s => {
    assert.equal(s.get(table, 'a'), undefined);
    s.put(table, 'a', 'first');
    s.put(table, 'b', 'second');
    assert.equal(s.list(table).length, 2);
  });
  withStore(home, false, s => {
    assert.equal(s.get(table, 'a').value, 'first');
    assert.equal(s.get('baselines', 'project').value, 'preserve');
    assert.equal(s.get('history', 'item').value, 'unrelated');
  });
});

test('不同版本的插件数据库拒绝读写，不进行迁移或重置', async t => {
  const home = await temporary(t);
  withStore(home, true, s => s.put('baselines', 'project', 'preserve'));
  const path = databasePath(home);
  for (const version of [1, 2, 4]) {
    const db = new DatabaseSync(path);
    try { db.exec(`PRAGMA user_version = ${version}`); } finally { db.close(); }
    const before = await readFile(path);
    assert.throws(() => withStore(home, false, s => s.list('baselines')), /无法识别/);
    assert.throws(() => withStore(home, true, s => s.remove('baselines', 'project')), /无法识别/);
    assert.deepEqual(await readFile(path), before);
  }
});

test('不接管其他 SQLite 数据库，不接受数据库或日志的硬链接', async t => {
  const home = await temporary(t);
  const path = databasePath(home);
  await mkdir(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try { db.exec('CREATE TABLE other(id INTEGER)'); } finally { db.close(); }
  const before = await readFile(path);
  assert.throws(() => withStore(home, true, s => s.put('history', 'a', 'x')), /无法识别/);
  assert.deepEqual(await readFile(path), before);
  const target = join(home, 'unrelated');
  await writeFile(target, 'private');
  for (const suffix of ['-journal', '-wal', '-shm', '']) {
    if (!suffix) await rm(path);
    await link(target, path + suffix);
    assert.throws(() => withStore(home, true, () => {}), { code: 'STORAGE_UNSAFE' });
    await rm(path + suffix);
  }
  assert.equal(await readFile(target, 'utf8'), 'private');
});

test('报告分页按 UTF-8 字节续读，保留多字节字符、换行和转义，不接受任意键或非法偏移', async t => {
  const storageHome = await temporary(t);
  const json = JSON.stringify({ text: '表单🧭\n"\uFEFF'.repeat(1500) });
  const { key, bytes } = saveReport('preview', json, { storageHome });
  assert.equal(bytes, Buffer.byteLength(json));
  let offset = 0, body = '';
  do {
    const page = readReport({ key, offset }, storageHome);
    assert.ok(page.ok && page.text);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    body += page.text;
    offset = page.nextOffset;
    if (offset) assert.equal(offset, Buffer.byteLength(body));
  } while (offset);
  assert.equal(body, json);
  for (const params of [{ key: 'baselines' }, { key, offset: -1 }, { key, offset: bytes }, { key, offset: 10 + 1 }]) {
    assert.equal(readReport(params, storageHome).code, 'INVALID_REPORT');
  }
});

test('报告按时间淘汰，事务取消不丢旧报告，缺失的同步报告不引导再次上传', async t => {
  const storageHome = await temporary(t);
  const { key } = saveReport('sync', '{}', { storageHome });
  for (let i = 0; i < 99; i++) saveReport('scan', String(i), { storageHome });
  assert.throws(() => saveReport('diff', '{}', { storageHome, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(readReport({ key }, storageHome).text, '{}');
  saveReport('diff', '{}', { storageHome });
  assert.equal(withStore(storageHome, false, s => s.list('reports')).length, 100);
  const result = readReport({ key }, storageHome);
  assert.equal(result.code, 'REPORT_NOT_FOUND');
  assert.match(result.message, /勿.*重复上传/);
});

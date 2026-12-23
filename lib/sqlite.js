import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const tables = new Set([
  'baselines', 'baseline_locks', 'binding_locks', 'project_bindings', 'session_projects', 'match_history',
  'history', 'publish', 'publish_pending', 'watch_state', 'notifications',
  'local_observations', 'scan_cache', 'reports', 'folder_index', 'folder_mappings',
]);
const appId = 0x41504658; // APFX
const schemaVersion = 3;

export function databasePath(home = homedir()) {
  return resolve(home, '.dsh', 'apifox-docs', 'state.sqlite');
}

function checked(path, directory = false) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)) {
    throw Object.assign(new Error('插件存储路径无效或包含链接。'), { code: 'STORAGE_UNSAFE' });
  }
  return info;
}

function locate(home, write) {
  if (!checked(home, true) && !write) return;
  let current = realpathSync(home);
  for (const name of ['.dsh', 'apifox-docs']) {
    current = join(current, name);
    if (!checked(current, true)) {
      if (!write) return;
      try { mkdirSync(current, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      checked(current, true);
    }
  }
  const file = join(current, 'state.sqlite');
  for (const suffix of ['-journal', '-wal', '-shm']) checked(file + suffix);
  if (!checked(file)) {
    if (!write) return;
    try { closeSync(openSync(file, 'wx', 0o600)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  return { file, parent: checked(current, true), info: checked(file) };
}

function verify({ file, parent, info }) {
  const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;
  if (!same(parent, checked(dirname(file), true)) || !same(info, checked(file))) throw new Error('插件存储位置已变化。');
}

function createTable(db, table) {
  db.exec(`CREATE TABLE ${table} (
    key TEXT PRIMARY KEY, value ANY NOT NULL CHECK(typeof(value) IN ('text','blob')),
    updated_at INTEGER NOT NULL, revision TEXT NOT NULL
  ) STRICT, WITHOUT ROWID`);
}

function initialize(db, write) {
  const { application_id: id } = db.prepare('PRAGMA application_id').get();
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (id === appId && version === schemaVersion) return true;
  if (id || version || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
    throw new Error('无法识别插件数据库，未修改数据。');
  }
  if (!write) return false;
  for (const table of tables) createTable(db, table);
  db.exec(`PRAGMA application_id = ${appId}; PRAGMA user_version = ${schemaVersion}`);
  return true;
}

function check(table, key) {
  if (!tables.has(table) || typeof key !== 'string' || !key || key.length > 1024 || key.includes('\0')) {
    throw new TypeError('无效的插件存储键。');
  }
}

function records(db, write) {
  const metadata = `key, updated_at AS updatedAt, revision, octet_length(value) AS size`;
  // Format 3 permits optional directory tables. Never create them during a read.
  const present = new Map();
  function missing(table) {
    if (table !== 'folder_index' && table !== 'folder_mappings') return false;
    if (!present.has(table)) {
      present.set(table, !!db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table));
    }
    return !present.get(table);
  }
  function stat(table, key) {
    check(table, key);
    if (missing(table)) return;
    return db?.prepare(`SELECT ${metadata} FROM ${table} WHERE key = ?`).get(key);
  }
  return {
    stat,
    get(table, key, maxBytes) {
      if (maxBytes !== undefined && stat(table, key)?.size > maxBytes) {
        throw Object.assign(new RangeError('本地记录超过大小上限。'), { code: 'STORAGE_LIMIT' });
      }
      check(table, key);
      if (missing(table)) return;
      const row = db?.prepare(`SELECT key, value, updated_at AS updatedAt, revision FROM ${table} WHERE key = ?`).get(key);
      if (row && typeof row.value !== 'string') row.value = Buffer.from(row.value.buffer, row.value.byteOffset, row.value.byteLength);
      return row;
    },
    list(table, prefix) {
      check(table, '*');
      if (missing(table)) return [];
      const filter = prefix === undefined ? '' : 'WHERE instr(key, ?) = 1';
      return db?.prepare(`SELECT ${metadata} FROM ${table} ${filter} ORDER BY updated_at DESC, key`)
        .all(...(prefix === undefined ? [] : [prefix])) ?? [];
    },
    reportChunk(key, offset) {
      check('reports', key);
      const row = db?.prepare(`SELECT substr(CAST(value AS BLOB), ?, 4096) AS data, octet_length(value) AS size
        FROM reports WHERE key = ?`).get(offset + 1, key);
      return row;
    },
    put(table, key, value, updatedAt = Date.now()) {
      check(table, key);
      if (!write || !(typeof value === 'string' || Buffer.isBuffer(value)) || !Number.isSafeInteger(updatedAt)) {
        throw new TypeError('无效的插件存储写入。');
      }
      if (missing(table)) {
        createTable(db, table);
        present.set(table, true);
      }
      const revision = randomUUID();
      db.prepare(`INSERT INTO ${table} (key, value, updated_at, revision) VALUES (?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, revision=excluded.revision`)
        .run(key, value, updatedAt, revision);
      return revision;
    },
    touch(table, key, updatedAt = Date.now()) {
      check(table, key);
      if (!write || !Number.isSafeInteger(updatedAt)) throw new TypeError('无法更新插件记录时间。');
      if (missing(table)) return false;
      return db.prepare(`UPDATE ${table} SET updated_at = ? WHERE key = ?`).run(updatedAt, key).changes !== 0;
    },
    remove(table, key) {
      check(table, key);
      if (!write) throw new Error('只读事务不允许删除。');
      if (missing(table)) return false;
      return db.prepare(`DELETE FROM ${table} WHERE key = ?`).run(key).changes !== 0;
    },
  };
}

export function lockHeld(row) {
  if (!row) return false;
  const pid = Number(row.value);
  if (!Number.isInteger(pid) || pid < 1 || pid > 0x7fffffff) throw new Error('插件写锁损坏。');
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

// A separate lease row protects asynchronous work without blocking unrelated writers.
export function claimLock(store, table, key) {
  if (table !== 'baseline_locks' && table !== 'binding_locks') throw new TypeError('无效的锁类型。');
  if (lockHeld(store.get(table, key, 32))) return null;
  return store.put(table, key, String(process.pid));
}

// Never hold the SQLite writer lock across a scan, a network request or any await.
export function withStore(home = homedir(), write, fn) {
  const location = locate(home, write);
  const db = location && new DatabaseSync(location.file, { readOnly: !write });
  try {
    if (db) {
      verify(location);
      db.exec('PRAGMA busy_timeout = 2000; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY');
      db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    }
    const result = fn(records(db && initialize(db, write) ? db : undefined, write));
    if (typeof result?.then === 'function') throw new TypeError('SQLite 事务回调必须同步完成。');
    if (db) {
      verify(location);
      db.exec('COMMIT');
    }
    return result;
  } finally {
    // Closing an uncommitted connection rolls back the entire transaction.
    db?.close();
  }
}

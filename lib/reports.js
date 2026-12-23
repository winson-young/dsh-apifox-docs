import { randomUUID } from 'node:crypto';
import { databasePath, withStore } from './sqlite.js';

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_REPORTS = 100;
const reportKey = /^(scan|diff|preview|sync|folders):[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function saveReport(kind, json, { storageHome, signal } = {}) {
  signal?.throwIfAborted();
  const key = `${kind}:${randomUUID()}`;
  const bytes = Buffer.byteLength(json);
  if (!reportKey.test(key) || bytes > MAX_BYTES) throw new RangeError('报告类型无效或超过 128 MiB。');
  return withStore(storageHome, true, store => {
    let total = bytes, count = 1;
    const rows = store.list('reports');
    for (const row of rows) {
      total += row.size;
      if (++count > MAX_REPORTS || total > MAX_BYTES) store.remove('reports', row.key);
    }
    store.put('reports', key, json, Math.max(Date.now(), (rows[0]?.updatedAt ?? 0) + 1));
    signal?.throwIfAborted();
    return { key, database: databasePath(storageHome), bytes };
  });
}

// Offsets count UTF-8 bytes, not UTF-16 code units. Never split a character between pages.
export function readReport({ key, offset = 0 }, storageHome) {
  const invalid = { ok: false, code: 'INVALID_REPORT', message: '请使用报告的 key 和返回的 nextOffset。' };
  if (typeof key !== 'string' || !reportKey.test(key) || !Number.isSafeInteger(offset) || offset < 0 || offset >= MAX_BYTES) return invalid;
  try {
    const row = withStore(storageHome, false, store => store.reportChunk(key, offset));
    if (!row) return { ok: false, code: 'REPORT_NOT_FOUND', message: key.startsWith('sync:')
      ? '本地同步报告已清理或不存在。请查看同步历史并核对 Apifox，勿为恢复报告重复上传。'
      : '本地报告已清理或不存在。' };
    if (offset >= row.size || (row.data[0] & 0xc0) === 0x80) return invalid;
    const chunk = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(row.data, { stream: offset + row.data.length < row.size });
    let text = '', budget = 4000;
    for (const ch of chunk) {
      budget -= Buffer.byteLength(JSON.stringify(ch)) - 2;
      if (budget < 0) break;
      text += ch;
    }
    const end = offset + Buffer.byteLength(text);
    return { ok: true, text, ...(end < row.size && { nextOffset: end }) };
  } catch {
    return { ok: false, code: 'REPORT_READ_FAILED', message: '无法读取本地报告，请检查数据库、磁盘空间和权限。' };
  }
}

import { cleanText } from '../changes/contract.js';
import { withStore } from '../sqlite.js';
import { targetKey } from './store.js';
import { safeFolderPath } from './path.js';

// Explicit rules are user data: exporting a project or evicting a cache must never replace them.
const table = 'folder_mappings';
const limit = 1024 * 1024;

export function validPrefix(prefix, token) {
  return typeof prefix === 'string' && prefix.length <= 512 && prefix.startsWith('/') && !prefix.endsWith('/')
    && !prefix.includes('//') && !/[\p{Cc}\s?#{}:*\\]/u.test(prefix) && prefix.isWellFormed()
    && !prefix.split('/').some(segment => segment === '.' || segment === '..') && cleanText(prefix, token) === prefix;
}

function validate(rows, token) {
  if (!Array.isArray(rows)) throw new TypeError('无效的路径映射列表。');
  if (rows.length > 1000) throw new RangeError('目录映射超过条数上限。');
  const seen = new Set();
  return rows.map(({ prefix, path }) => {
    if (!validPrefix(prefix, token) || seen.has(prefix) || !safeFolderPath(path, token)) {
      throw new TypeError('无效或重复的目录映射。');
    }
    seen.add(prefix);
    return { prefix, path };
  });
}

export function mappingRevision(home, target) {
  return withStore(home, false, store => store.stat(table, targetKey(target))?.revision);
}

export function readMappings(home, target) {
  const key = targetKey(target);
  const row = withStore(home, false, store => store.get(table, key, limit));
  if (!row) return { mappings: [] };
  if (typeof row.value !== 'string') throw new Error('无法读取目录映射。');
  return { mappings: validate(JSON.parse(row.value), target.accessToken), revision: row.revision };
}

export function encodeMappings(mappings, token) {
  const value = JSON.stringify(validate(mappings, token));
  if (Buffer.byteLength(value) > limit) throw new RangeError('目录映射超过大小上限。');
  return value;
}

export function saveMappings(home, target, mappings, expectedRevision) {
  const key = targetKey(target);
  const value = encodeMappings(mappings, target.accessToken);
  return withStore(home, true, store => {
    if (store.stat(table, key)?.revision !== expectedRevision) return false;
    return store.put(table, key, value);
  });
}

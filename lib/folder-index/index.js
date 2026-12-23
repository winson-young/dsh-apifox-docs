import { createHash } from 'node:crypto';
import { safeFolderPath } from './path.js';
import { readMappings } from './mappings.js';
import { pathFromId } from '../endpoint-state/methods.js';
import { readFolderIndex, saveFolderIndex } from './store.js';

const digest = text => createHash('sha256').update(text).digest('base64url');
const MAX_ENTRIES = 65_536;

// Keep Apifox's escaped spelling on the wire. A literal slash in a name isn't a parent edge.
export function directoryPaths(inventory, token) {
  const paths = new Set();
  for (const path of inventory.values()) {
    if (!path || paths.has(path) || !safeFolderPath(path, token)) continue;
    for (let i = 0; i < path.length; i++) {
      if (path[i] === '/' && path[i - 1] !== '\\') paths.add(path.slice(0, i));
    }
    paths.add(path);
    if (paths.size > MAX_ENTRIES) return;
  }
  return [...paths];
}

// Do not learn from controller guesses, dynamic segments, single segments or partial words.
export function segments(path) {
  const parts = [];
  for (const part of path.slice(1).split('/', 33)) {
    if (!part || parts.length === 32 || /[{}:*?\\]/.test(part)) break;
    parts.push(part);
  }
  return parts;
}

function learn(inventory) {
  // Persist only the hierarchy and hashed prefix evidence, never URLs or operation bodies.
  const directories = directoryPaths(inventory);
  if (!directories) return { directories: [], rules: [], incomplete: true };
  const positions = new Map(directories.map((path, i) => [path, i]));
  const rules = new Map();
  for (const [id, folder] of inventory) {
    const parts = segments(pathFromId(id));
    let prefix = '';
    for (const [i, part] of parts.entries()) {
      prefix += '/' + part;
      if (prefix.length > 2048) break;
      if (!i) continue;
      const key = digest(prefix);
      // -1 = no directory was exported; null = contradictory observations.
      const value = positions.get(folder) ?? -1;
      rules.set(key, rules.has(key) && rules.get(key) !== value ? null : value);
      // Never learn from a partial sample if the export exceeds the index budget.
      if (rules.size > MAX_ENTRIES) return { directories, rules: [], incomplete: true };
    }
  }
  return { directories, rules: [...rules] };
}

function lookup({ directories, rules, incomplete }) {
  const paths = new Set(directories);
  const prefixes = new Map(rules);
  const matches = new Map();
  function match(path) {
    if (matches.has(path)) return matches.get(path);
    let prefix, hierarchy, current = '';
    const parts = segments(path);
    for (const [i, part] of parts.entries()) {
      current += '/' + part;
      if (current.length > 2048) break;
      if (!i) continue;
      const position = prefixes.get(digest(current));
      if (position !== undefined) prefix = position === null ? null : position === -1 ? false : directories[position];
      const directory = current.slice(1);
      if (paths.has(directory)) hierarchy = directory;
    }
    const result = { prefix, hierarchy };
    matches.set(path, result);
    return result;
  }
  return { paths, incomplete, prefix: path => match(path).prefix, hierarchy: path => match(path).hierarchy };
}

export function createFolderIndex(inventory) {
  return lookup(learn(inventory));
}

// This is a derived cache, not evidence of remote presence. Check the fresh export even on a hit.
function refresh(inventory, saved, store) {
  const hash = createHash('sha256').update('folder-index:1');
  for (const entry of inventory) hash.update(JSON.stringify(entry));
  const signature = hash.digest('base64url');
  if (saved) {
    try {
      const cache = JSON.parse(saved.value);
      if (signature === cache.signature && cache.checksum === digest(signature + JSON.stringify(cache.data))) {
        return lookup(cache.data);
      }
    } catch { /* Replace a damaged index from this complete export only. */ }
  }
  const data = learn(inventory);
  const checksum = digest(signature + JSON.stringify(data));
  try { store(JSON.stringify({ signature, data, checksum })); }
  catch { /* Storage pressure must not downgrade a checked export to a root fallback. */ }
  return lookup(data);
}

export async function readIndexedInventory(reader, config, storageHome, signal) {
  // Snapshot the revision before I/O: a slow request must not replace a newer snapshot.
  signal?.throwIfAborted();
  let saved;
  try { saved = readFolderIndex(storageHome, config); } catch { /* cache miss */ }
  const inventory = await reader(config, signal);
  signal?.throwIfAborted();
  if (!(inventory instanceof Map)) throw new TypeError('Invalid inventory');
  for (const [id, path] of inventory) {
    if (!safeFolderPath(path, config.accessToken)) inventory.set(id, null);
  }
  const index = refresh(inventory, saved, value => saveFolderIndex(storageHome, config, value, saved?.revision));
  if (!config.targetEndpointFolderId) {
    try {
      const { mappings, revision } = readMappings(storageHome, config);
      index.mappings = mappings;
      index.mappingRevision = revision;
    } catch { index.mappings = null; }
  }
  return { inventory, index };
}

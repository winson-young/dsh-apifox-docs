import { pathFromId } from '../endpoint-state/methods.js';
import { encodeMappings, saveMappings, validPrefix } from './mappings.js';
import { safeFolderPath } from './path.js';
import { targetKey } from './store.js';

export function validFolderChoices(rows) {
  if (!Array.isArray(rows) || rows.length > 5000) return false;
  const ids = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || Object.keys(row).some(key => !['id', 'path', 'remember'].includes(key))
      || typeof row.id !== 'string' || !row.id.trim() || row.id.length > 4096 || ids.has(row.id)
      || (row.path !== '' && !safeFolderPath(row.path))
      || (row.remember !== undefined && typeof row.remember !== 'boolean') || (row.remember && !row.path)) return false;
    ids.add(row.id);
  }
  return true;
}

function reject(code) { throw Object.assign(new Error(code), { code }); }

// Only offer the exact static parent. Never widen a dynamic parent to an entire API namespace.
function parentPrefix(id, token) {
  const path = pathFromId(id);
  const parent = path.slice(0, path.lastIndexOf('/'));
  return validPrefix(parent, token) ? parent : undefined;
}

// Mutate only the per-plan maps, never the shared recommendations or remote inventory.
export function applyFolderChoices(ids, { folderChoices = [], inventory, index, config, targetEndpointFolderId }, destinations, folders) {
  if (!validFolderChoices(folderChoices)) reject('INVALID_TARGET');
  if (targetEndpointFolderId || !inventory || !index?.paths.size) {
    if (folderChoices.length) reject('PLAN_CHANGED');
    return {};
  }
  const requested = new Map(folderChoices.map(row => [row.id, row]));
  const existing = new Map(index.mappings?.map(row => [row.prefix, row.path]));
  const changes = new Map();
  const items = [];
  for (const id of ids) {
    if (inventory.has(id)) continue;
    const choice = requested.get(id);
    const prefix = index.mappings === null ? undefined : parentPrefix(id, config.accessToken);
    if (choice) {
      requested.delete(id);
      const { path, remember } = choice;
      if (path && (!index.paths.has(path) || !safeFolderPath(path, config.accessToken))) reject('PLAN_CHANGED');
      if (remember) {
        if (index.mappings === null) reject('STORAGE_ERROR');
        if (!prefix || (changes.has(prefix) && changes.get(prefix) !== path)) reject('INVALID_TARGET');
        changes.set(prefix, path);
      }
      const destination = { source: 'manual', ...(path && { path }) };
      destinations.set(id, destination);
      if (path) folders.set(id, destination);
      else folders.delete(id);
    }
    items.push({ id, ...destinations.get(id), ...(prefix && { prefix }),
      ...(existing.has(prefix) && { previousPath: existing.get(prefix) }), ...(choice?.remember && { remember: true }) });
  }
  if (requested.size) reject('PLAN_CHANGED');
  if (!items.length) return {};
  const folderEditor = { items, paths: [...index.paths].sort() };
  if (!changes.size) return { folderEditor };
  const mappings = Array.from(new Map([...existing, ...changes]), ([prefix, path]) => ({ prefix, path }));
  try { encodeMappings(mappings, config.accessToken); }
  catch { reject('STORAGE_ERROR'); }
  return { folderEditor, mappingUpdate: { key: targetKey(config), revision: index.mappingRevision, mappings } };
}

// The operation already succeeded remotely. A concurrent edit is a warning, never a reason to retry the upload.
export function persistMappingUpdate(home, target, update) {
  if (!update) return true;
  try {
    return targetKey(target) === update.key && Boolean(saveMappings(home, target, update.mappings, update.revision));
  } catch { return false; }
}

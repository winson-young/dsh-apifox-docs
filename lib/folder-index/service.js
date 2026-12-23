import { pathFromId } from '../endpoint-state/methods.js';
import { resolveProjectRoot } from '../project-files.js';
import { resolveIdentityForTarget } from '../project-identity.js';
import { isRevision } from '../session-preferences.js';
import { isSyncBusy } from '../sync.js';
import { readIndexedInventory, segments } from './index.js';
import { readMappings, saveMappings, validPrefix } from './mappings.js';
import { safeFolderPath } from './path.js';

const fail = code => ({ ok: false, code });
const stale = fail('PLAN_CHANGED');
const invalid = fail('INVALID_TARGET');
const params = new Map([['list', []], ['refresh', []],
  ['add', ['mappingRevision', 'prefix', 'path']], ['edit', ['mappingRevision', 'originalPrefix', 'prefix', 'path']],
  ['remove', ['mappingRevision', 'prefix']]]);

export function validMappingParams(args, token) {
  const keys = params.get(args?.action);
  return !!keys && Object.keys(args).length === keys.length + 1 && Object.hasOwn(args, 'action')
    && keys.every(key => {
      if (!Object.hasOwn(args, key)) return false;
      if (key === 'mappingRevision') return args[key] === 'empty' || isRevision(args[key]);
      if (key === 'path') return safeFolderPath(args[key], token);
      return validPrefix(args[key], token);
    });
}

// Show only static parent prefixes with unanimous evidence in this export. Never persist raw URLs.
function suggestions({ inventory, index }, token) {
  const learned = [];
  if (index.incomplete) return { learned, truncated: true };
  const seen = new Set();
  for (const id of inventory.keys()) {
    const url = pathFromId(id);
    let prefix = '';
    for (const part of segments(url)) {
      prefix += '/' + part;
      if (prefix.length > 512 || prefix === url) break;
      if (prefix.indexOf('/', 1) < 0 || seen.has(prefix) || !validPrefix(prefix, token)) continue;
      seen.add(prefix);
      const path = index.prefix(prefix);
      if (!path) continue;
      if (learned.length >= 1000) return { learned, truncated: true };
      learned.push({ prefix, path });
    }
  }
  return { learned };
}

export function createFolderRequest({ auto, projects, localConfig, readConfig, inventory, publisher, storageHome }) {
  return async (method, args, workspace, requestSignal) => {
    const { sessionId, projectId, scopeKey, revision, ...input } = args;
    if (method !== 'folderMappings' || !validMappingParams(input)) return invalid;
    const { action, prefix, originalPrefix, path, mappingRevision } = input;
    const scope = auto()?.scopeFor(sessionId);
    const current = () => scope && !scope.signal.aborted && scope.key === scopeKey && scope.projectId === projectId
      && auto()?.scopeFor(sessionId) === scope && auto().autoStatus(sessionId).revision === revision;
    if (!current()) return stale;
    const signal = requestSignal ? AbortSignal.any([requestSignal, scope.signal]) : scope.signal;
    const busy = () => publisher.busy(scopeKey) || isSyncBusy(scope);
    async function bound() {
      const binding = await projects.getBinding(sessionId);
      if (!current() || !binding || binding.paused || binding.id !== projectId || binding.revision !== revision
        || binding.workspaceRoot !== workspace || binding.localRoot !== scope.root) return false;
      const root = await resolveProjectRoot(workspace, scope.root, signal);
      const identify = await resolveIdentityForTarget(root, { git: localConfig(sessionId).git, signal });
      const config = readConfig(sessionId);
      signal.throwIfAborted();
      return current() && identify(config).key === scopeKey && config;
    }
    try {
      const config = await bound();
      if (!config) return stale;
      if (!validMappingParams(input, config.accessToken)) return invalid;
      if (mappingRevision && busy()) return fail('SYNC_BUSY');
      let snapshot;
      if (action !== 'remove' && action !== 'list') {
        try {
          if (config.enabled && config.accessToken && inventory?.readFolders) {
            snapshot = await readIndexedInventory(inventory.readFolders, config, storageHome, signal);
          }
        }
        catch { signal.throwIfAborted(); }
        const active = await bound();
        if (!active || active.accessToken !== config.accessToken || active.enabled !== config.enabled) return stale;
        if (!snapshot && mappingRevision) return fail('REMOTE_UNAVAILABLE');
      }
      // Re-read after network I/O. The SQLite write checks the same revision under its write lock.
      const saved = readMappings(storageHome, config);
      let version = saved.revision ?? 'empty';
      const rows = saved.mappings;
      if (mappingRevision) {
        if (mappingRevision !== version) return stale;
        if (busy()) return fail('SYNC_BUSY');
        const at = rows.findIndex(row => row.prefix === (originalPrefix ?? prefix));
        if (action !== 'add' && at < 0) return stale;
        if (action === 'remove') rows.splice(at, 1);
        else {
          if (!snapshot.index.paths.has(path)) return fail('FOLDER_NOT_FOUND');
          if (rows.some((row, i) => row.prefix === prefix && (action === 'add' || i !== at))) return fail('MAPPING_EXISTS');
          if (action === 'add') rows.push({ prefix, path });
          else rows[at] = { prefix, path };
        }
        try { version = saveMappings(storageHome, config, rows, saved.revision); }
        catch (error) {
          if (error instanceof RangeError) return fail('MAPPING_LIMIT');
          throw error;
        }
        if (!version) return stale;
      }
      return { ok: true, scopeKey, projectId, mappings: rows, mappingRevision: version,
        remoteCheck: snapshot ? 'checked' : action === 'refresh' ? 'unavailable' : 'unchecked',
        ...(config.targetEndpointFolderId && { fixedFolderId: config.targetEndpointFolderId }),
        directories: snapshot ? [...snapshot.index.paths].sort() : [],
        ...(snapshot ? suggestions(snapshot, config.accessToken) : { learned: [] }) };
    } catch {
      requestSignal?.throwIfAborted();
      return current() ? fail('STORAGE_ERROR') : stale;
    }
  };
}

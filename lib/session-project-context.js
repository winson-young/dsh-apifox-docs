import { createHash, randomUUID } from 'node:crypto';
import { discoverRoots } from './auto/project-root.js';
import { resolveProjectRoot } from './project-files.js';
import { rootKeyOf } from './project-bindings.js';
import { isSessionId } from './session-preferences.js';

function fail(code) { throw Object.assign(new Error(code), { code }); }

// A pause or root choice must invalidate old UI actions without changing the shared directory revision.
function revisionOf(record, preference) {
  if (!preference) return record.revision;
  const hash = createHash('sha256').update(record.revision + preference.revision).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
}

export function createSessionProjectContext({ store, preferences, invalidate, activate, notify, signal }) {
  const sessions = new Map();
  const roots = new Map();
  // Serialize local preference changes and directory fan-out. Network requests happen outside this queue.
  let tail = Promise.resolve();
  function enqueue(work) {
    const result = tail.then(() => { signal.throwIfAborted(); return work(); });
    tail = result.catch(() => {});
    return result;
  }

  function stop(row) {
    row.epoch.abort(Object.assign(new Error('目录绑定已变化。'), { code: 'BINDING_CHANGED' }));
    invalidate(row.id);
    row.epoch = new AbortController();
  }

  function update(row, directory, override, force = false) {
    signal.throwIfAborted();
    const record = override ?? directory;
    const revision = record ? revisionOf(record, row.preference) : undefined;
    const changed = force || revision !== row.binding?.revision;
    const defaultChanged = row.directory?.revision !== directory?.revision;
    row.directory = directory;
    row.override = override;
    if (!changed) {
      if (defaultChanged) notify(row.id);
      return;
    }
    if (!force) stop(row);
    row.binding = record ? { id: record.projectId, name: record.projectName, target: record.target,
      workspaceRoot: row.workspaceRoot, localRoot: row.choice.root, canonicalRoot: row.canonicalRoot,
      rootKey: row.key, source: override ? 'session-override' : 'directory', revision, paused: row.preference?.paused ?? false } : null;
    if (row.binding) activate(row.id);
    notify(row.id);
  }

  function broadcast(key, directory, stopped = new Set()) {
    for (const row of sessions.values()) {
      if (row.key === key) update(row, directory, row.override, stopped.has(row));
    }
  }

  async function load(id, workspaceRoot, { discover = false, candidateId } = {}) {
    if (!isSessionId(id) || !workspaceRoot) fail('SESSION_UNAVAILABLE');
    let row = sessions.get(id);
    if (row?.workspaceRoot !== workspaceRoot) {
      if (row) { stop(row); sessions.delete(id); }
      const pref = await preferences.read(id);
      row = { id, workspaceRoot, preference: pref?.workspaceRoot === workspaceRoot ? pref : null,
        epoch: new AbortController(), binding: null, candidates: [] };
      sessions.set(id, row);
      discover = true;
    }
    if (discover || !row.candidates.length) row.candidates = await discoverRoots(workspaceRoot, { signal });
    const preferred = row.choice?.root ?? row.preference?.localRoot;
    const choice = candidateId ? row.candidates.find((item) => item.id === candidateId)
      : preferred ? row.candidates.find((item) => item.root === preferred)
        : row.candidates.length === 1 ? row.candidates[0] : undefined;
    if (!choice && candidateId) fail('PROJECT_ROOT_INVALID');
    if (!choice) {
      if (row.binding) stop(row);
      Object.assign(row, { choice: null, key: null, binding: null, override: null, directory: null });
      return row;
    }
    try {
      const canonicalRoot = await resolveProjectRoot(workspaceRoot, choice.root, signal);
      const key = rootKeyOf(canonicalRoot);
      const switching = row.key !== key;
      if (candidateId && (switching || preferred !== choice.root)) {
        const preference = { workspaceRoot, localRoot: choice.root, paused: false, revision: randomUUID() };
        await preferences.write(id, preference);
        row.preference = preference;
      }
      if (switching) {
        stop(row);
        Object.assign(row, { canonicalRoot, key, choice, binding: null, override: null, directory: null });
      }
      const directory = await store.read(workspaceRoot, choice.root);
      if (directory && directory.rootKey !== key) fail('PROJECT_ROOT_INVALID');
      broadcast(key, directory);
      return row;
    } catch (error) {
      if (row.binding && !row.override) { stop(row); row.binding = null; row.directory = null; }
      throw error;
    }
  }

  async function bind(id, workspace, project, previousId, { mode, revision, candidateId }) {
    const row = await load(id, workspace, { discover: true });
    if (!row.choice) fail(row.candidates.length ? 'ROOT_REQUIRED' : 'PROJECT_ROOT_INVALID');
    if ((candidateId && candidateId !== row.choice.id) || (row.binding?.id ?? null) !== previousId
      || (row.binding?.revision ?? null) !== revision) fail('BINDING_CHANGED');
    if (mode === 'restore') {
      if (!row.override || project) fail('BINDING_CHANGED');
      update(row, row.directory, null);
    } else if (mode === 'session-override') {
      if (!project) fail('INVALID_TARGET');
      update(row, row.directory, { ...project, revision: randomUUID() });
    } else if (mode === 'directory') {
      if (row.override) fail('BINDING_CHANGED');
      const stopped = new Set();
      try {
        const directory = await store.write(workspace, row.choice.root, project, row.directory?.revision ?? null, () => {
          signal.throwIfAborted();
          roots.get(row.key)?.abort(Object.assign(new Error('目录绑定已变化。'), { code: 'BINDING_CHANGED' }));
          roots.delete(row.key);
          for (const follower of sessions.values()) {
            if (follower.key !== row.key || follower.override) continue;
            stop(follower);
            stopped.add(follower);
          }
        }, row.key);
        broadcast(row.key, directory, stopped);
      } catch (error) {
        if (!signal.aborted) {
          const directory = await store.read(workspace, row.choice.root);
          if (directory && directory.rootKey !== row.key) fail('BINDING_CHANGED');
          broadcast(row.key, directory, stopped);
        }
        throw error;
      }
    } else {
      fail('INVALID_TARGET');
    }
    return row;
  }

  async function setPaused(id, projectId, revision, paused) {
    const row = sessions.get(id);
    if (!row || typeof paused !== 'boolean') return false;
    await load(id, row.workspaceRoot);
    if (row.binding?.id !== projectId || row.binding.revision !== revision) return false;
    const preference = { workspaceRoot: row.workspaceRoot, localRoot: row.choice.root, paused, revision: randomUUID() };
    await preferences.write(id, preference);
    row.preference = preference;
    row.binding = { ...row.binding, paused, revision: revisionOf(row.override ?? row.directory, preference) };
    return true;
  }

  async function toolContext(id, workspace, root) {
    const row = await load(id, workspace);
    const canonical = await resolveProjectRoot(workspace, root ?? row.choice?.root ?? '.', signal);
    const key = rootKeyOf(canonical);
    if (key === row.key) return { binding: row.binding, bindingSignal: row.epoch.signal, selected: true };
    const record = await store.read(workspace, root ?? '.');
    if (record && record.rootKey !== key) fail('PROJECT_ROOT_INVALID');
    if (!roots.has(key)) roots.set(key, new AbortController());
    return { binding: record && { id: record.projectId, name: record.projectName, target: record.target },
      bindingSignal: roots.get(key).signal, selected: false };
  }

  return {
    get: (id) => sessions.get(id),
    resolve: (...args) => enqueue(() => load(...args)),
    bind: (...args) => enqueue(() => bind(...args)),
    setPaused: (...args) => enqueue(() => setPaused(...args)),
    toolContext: (...args) => enqueue(() => toolContext(...args)),
    release: (id) => enqueue(() => {
      const row = sessions.get(id);
      if (row) { stop(row); sessions.delete(id); }
    }),
    dispose() {
      for (const row of sessions.values()) row.epoch.abort();
      for (const controller of roots.values()) controller.abort();
      sessions.clear(); roots.clear();
    },
  };
}

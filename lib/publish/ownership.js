import { lockHeld, withStore } from '../sqlite.js';

// Owner rows share the publish table, but never the bare scope key used for progress.
// Match the operation too: a new job must not hide an older interrupted batch.
const prefix = key => `owner:${key}:`;

export function operationLive(store, key, id) {
  return lockHeld(store.get('publish', prefix(key) + id, 32));
}

export function trackOperation(storageHome, key, id, exclusive = false) {
  const name = prefix(key) + id;
  const revision = withStore(storageHome, true, store => {
    for (const row of store.list('publish', prefix(key))) {
      if (!lockHeld(store.get('publish', row.key, 32))) store.remove('publish', row.key);
      else if (exclusive || row.key === name) return null;
    }
    return store.put('publish', name, String(process.pid));
  });
  if (!revision) return null;
  return () => withStore(storageHome, true, store => {
    if (store.stat('publish', name)?.revision === revision) store.remove('publish', name);
  });
}

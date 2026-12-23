import { safeFolderPath } from './folder-index/path.js';
import { directoryPaths } from './folder-index/index.js';
import { pathFromId } from './endpoint-state/methods.js';
import { remotePlanDigest, requireState } from './publish/plan.js';

// A missing extension is not proof of root. The export does not map folder IDs to paths.
export function observation(destination, path, token) {
  if (!safeFolderPath(path, token)) return { status: 'pending' };
  if (destination.path) {
    return { status: destination.path === path ? 'matched' : 'mismatch', path };
  }
  const root = destination.source === 'root' || destination.source === 'manual';
  return { status: root ? 'mismatch' : 'pending', path };
}

// A failed observation must never turn a successful import into a retryable failure.
export async function checkFolders(items, config, signal, reader) {
  const selected = items.filter(item => item.result === 'success' && item.destination);
  if (!selected.length) return;
  let inventory;
  try {
    signal?.throwIfAborted();
    inventory = await reader?.(config, signal);
  } catch { /* Keep the import receipt when the subsequent export is unavailable. */ }
  const known = !signal?.aborted && inventory instanceof Map;
  const summary = { matched: 0, mismatch: 0, pending: 0, checkedAt: new Date().toISOString() };
  const facts = selected.map(({ endpointId, destination }) => {
    const fact = observation(destination, known ? inventory.get(endpointId) : null, config.accessToken);
    summary[fact.status]++;
    return { endpointId, ...fact };
  });
  return { summary, items: facts };
}

// Check only the next batch: imports from earlier batches legitimately change the export.
export async function recheckBatch(batch, options, config, signal) {
  const { inventory, destinations, folderReader, inventoryReader } = options;
  const reader = folderReader ?? inventoryReader;
  if (!reader || !inventory) return;
  let current;
  try { current = await reader(config, signal); }
  catch { signal?.throwIfAborted(); }
  signal?.throwIfAborted();
  requireState(current instanceof Map, 'PLAN_CHANGED');
  const paths = new Set(Array.from(current.keys(), pathFromId));
  const folders = new Set(directoryPaths(current, config.accessToken));
  for (const { id, path } of batch) {
    const target = destinations.get(id);
    if (target.path) requireState(folders.has(target.path), 'PLAN_CHANGED');
    if (inventory.has(id)) {
      requireState(current.has(id) && current.get(id) === inventory.get(id), 'PLAN_CHANGED');
    } else {
      requireState(!paths.has(path), 'PLAN_CHANGED');
    }
  }
  // Documents are already generated; even a change to a preserved section now invalidates them.
  const full = batch.map(({ id, path, method }) => ({ id, path, method }));
  requireState(remotePlanDigest(current, full) === remotePlanDigest(inventory, full), 'PLAN_CHANGED');
}

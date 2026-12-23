import { createFolderIndex } from './folder-index/index.js';
import { safeFolderPath } from './folder-index/path.js';
import { matchFolders } from './folder-index/match.js';
import { applyFolderChoices } from './folder-index/choices.js';

// A stored path is only a candidate if this export still proves that directory exists.
export function recommendForUpload(inventory, scan, baseline, config, index) {
  if (!inventory || config.targetEndpointFolderId) return { folders: new Map(), conflicts: new Set() };
  const confirmations = Object.create(null);
  for (const [id, entry] of Object.entries(baseline?.confirmations ?? {})) {
    if (safeFolderPath(entry.folderPath, config.accessToken)) confirmations[id] = entry;
  }
  return matchFolders(inventory, scan.endpoints, index ?? createFolderIndex(inventory), { confirmations, mappings: index?.mappings });
}

// Keep the wire paths separate from the audit: a fixed ID and an explicit root send no path.
export function resolveDestinations(ids, options) {
  const { folders, conflicts, inventory, targetEndpointFolderId, overwriteBehavior } = options;
  const destinations = new Map();
  const paths = new Map();
  let keptCount = 0;
  for (const id of ids) {
    if (Number.isSafeInteger(targetEndpointFolderId) && targetEndpointFolderId > 0) {
      destinations.set(id, { source: 'fixed', folderId: targetEndpointFolderId });
      continue;
    }
    const folder = inventory && folders?.get(id);
    if (folder && safeFolderPath(folder.path)) {
      paths.set(id, folder);
      destinations.set(id, folder);
    } else if (inventory?.has(id) && overwriteBehavior !== 'CREATE_NEW') {
      // A method that already exists is not a new import even when the export omits its folder.
      destinations.set(id, { source: 'existing' });
      keptCount++;
    } else {
      destinations.set(id, { source: 'root' });
    }
  }
  const edits = applyFolderChoices(ids, options, destinations, paths);
  const rootIds = ids.filter(id => !paths.has(id) && ['root', 'manual'].includes(destinations.get(id).source));
  const conflictIds = rootIds.filter(id => conflicts?.has(id) && destinations.get(id).source !== 'manual');
  return { destinations, folders: paths, rootIds, conflictIds, keptCount, ...edits };
}

export function describeDestinations(plan, { rootIds, conflictIds, keptCount }) {
  if (conflictIds.length) plan.conflictIds = conflictIds;
  if (rootIds.length) plan.rootIds = rootIds;
  if (keptCount) plan.keptCount = keptCount;
}

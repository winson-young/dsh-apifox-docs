import { cleanText } from './changes/contract.js';
import { recommendFolders } from './changes/inventory.js';
import { pathFromId } from './endpoint-state/methods.js';

function safePath(path, token) {
  return typeof path === 'string' && path.length <= 512 && !/\p{Cc}/u.test(path)
    && cleanText(path, token) === path && path.replaceAll('\\/', '_').split('/').every(part => part.trim());
}

// Only a complete export can justify a recommendation, including restoration from local history.
export function recommendForUpload(inventory, scan, baseline, config) {
  if (!inventory || config.targetEndpointFolderId) return new Map();
  const folders = recommendFolders(inventory, scan.endpoints);
  const confirmations = baseline?.confirmations ?? {};
  const previous = new Map();
  for (const [id, entry] of Object.entries(confirmations)) {
    if (entry.folderPath) previous.set(pathFromId(id), entry.folderPath);
  }
  for (const { id } of scan.endpoints) {
    const path = confirmations[id]?.folderPath ?? previous.get(pathFromId(id));
    if (!inventory.has(id) && safePath(path, config.accessToken)) folders.set(id, { path, source: 'previous' });
    if (folders.has(id) && !safePath(folders.get(id).path, config.accessToken)) folders.delete(id);
  }
  return folders;
}

// Keep the wire paths separate from the audit: a fixed ID and an explicit root send no path.
export function resolveDestinations(ids, { folders, inventory, targetEndpointFolderId, overwriteBehavior }) {
  const destinations = new Map();
  const paths = new Map();
  const rootIds = [];
  let keptCount = 0;
  for (const id of ids) {
    if (Number.isSafeInteger(targetEndpointFolderId) && targetEndpointFolderId > 0) {
      destinations.set(id, { source: 'fixed', folderId: targetEndpointFolderId });
      continue;
    }
    const folder = inventory && folders?.get(id);
    if (folder && safePath(folder.path)) {
      paths.set(id, folder);
      destinations.set(id, folder);
    } else if (inventory?.has(id) && overwriteBehavior !== 'CREATE_NEW') {
      // A method that already exists is not a new import even when the export omits its folder.
      destinations.set(id, { source: 'existing' });
      keptCount++;
    } else {
      destinations.set(id, { source: 'root' });
      rootIds.push(id);
    }
  }
  return { destinations, folders: paths, rootIds, keptCount };
}

export function describeDestinations(plan, { rootIds, keptCount }) {
  if (rootIds.length) plan.rootIds = rootIds;
  if (keptCount) plan.keptCount = keptCount;
}

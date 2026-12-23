import { pathFromId } from '../endpoint-state/methods.js';

// undefined: no observation; false: no exported directory; null: inconsistent observations.
function collect(map, key, folder) {
  const previous = map.get(key);
  map.set(key, previous === undefined || previous === folder ? folder : null);
}

function controllerKey({ controller, name, source }) {
  // PHP exposes the action name and its declaring file, but no name for route closures.
  if (source?.file && (controller || name)) return `file:${source.file}\0${controller ?? ''}`;
  if (controller) return `controller:${controller}`;
}

function longestRule(rules, path) {
  if (!rules.size) return;
  for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1)) {
    const rule = rules.get(path.slice(0, end));
    if (rule !== undefined) return rule;
  }
}

export function matchFolders(inventory, endpoints, index, { confirmations = {}, mappings = [] } = {}) {
  const siblings = new Map();
  const previous = new Map();
  const controllers = new Map();
  const rules = new Map();
  for (const [id, folder] of inventory) collect(siblings, pathFromId(id), folder ?? false);
  for (const [id, entry] of Object.entries(confirmations)) {
    if (entry.folderPath) collect(previous, pathFromId(id), entry.folderPath);
  }
  // Only remote observations can teach the controller lookup, never our own suggestions.
  for (const endpoint of endpoints) {
    const key = controllerKey(endpoint);
    if (key && inventory.has(endpoint.id)) collect(controllers, key, inventory.get(endpoint.id) ?? false);
  }
  for (const { prefix, path } of mappings ?? []) {
    collect(rules, prefix, index.paths.has(path) ? path : null);
  }

  const folders = new Map();
  const conflicts = new Set();
  for (const endpoint of endpoints) {
    const { id, path } = endpoint;
    if (inventory.has(id)) {
      const folder = inventory.get(id);
      if (folder) folders.set(id, { path: folder, source: 'existing' });
      continue;
    }
    if (index.incomplete) continue;
    // An unreadable rule set cannot authorize an inferred destination over a user's explicit rule.
    if (mappings === null) {
      conflicts.add(id);
      continue;
    }
    const rule = longestRule(rules, path);
    if (rule !== undefined) {
      if (rule) folders.set(id, { path: rule, source: 'mapping' });
      else conflicts.add(id);
      continue;
    }

    const sibling = siblings.get(path);
    const prefix = index.prefix(path);
    const hierarchy = index.hierarchy(path);
    // A mixed broader group alone does not contradict a unanimous exact URL.
    const evidence = [
      ['sibling', sibling],
      ['previous', previous.get(path)],
      ['controller', controllers.get(controllerKey(endpoint))],
      ['prefix', sibling && prefix === null ? undefined : prefix],
      ['hierarchy', sibling && hierarchy === null ? undefined : hierarchy],
    ].filter(([, folder]) => folder !== undefined);
    if (!evidence.length || evidence.every(([, folder]) => folder === false)) continue;
    const [source, folder] = evidence[0];
    if (!folder || evidence.some(([, other]) => other !== folder)) {
      conflicts.add(id);
    } else if (source !== 'previous' || index.paths.has(folder)) {
      folders.set(id, { path: folder, source });
    }
  }
  return { folders, conflicts };
}

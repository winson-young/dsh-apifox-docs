import { API_VERSION, DEFAULT_BASE_URL } from '../apifox-client.js';

const MAX_BYTES = 32 * 1024 * 1024;
const documentFields = new Set(['openapi', 'info', 'servers', 'paths', 'components', 'security', 'tags', 'externalDocs']);
const methods = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const metadata = new Set(['parameters', 'servers', 'summary', 'description']);
const positive = id => Number.isSafeInteger(id) && id > 0;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function check(condition) {
  if (!condition) throw new Error('Invalid inventory');
}

async function readDocument(response, signal) {
  if (response.status !== 200 || response.headers.has('content-range')
      || Number(response.headers.get('content-length')) > MAX_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Invalid export');
  }
  // Count decoded response bytes as well: compressed and chunked exports can omit the true size.
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  const chunks = [];
  await response.body.pipeTo(new WritableStream({
    write(chunk) {
      size += chunk.byteLength;
      check(size <= MAX_BYTES);
      chunks.push(decoder.decode(chunk, { stream: true }));
    },
  }), { signal });
  chunks.push(decoder.decode());
  return JSON.parse(chunks.join(''));
}

// Keep the export local to this inventory. Folder callers still see only a Map of paths.
const exportsByInventory = new WeakMap();

export function exportedOperation(inventory, endpoint) {
  const doc = exportsByInventory.get(inventory);
  const item = doc?.paths[endpoint.path];
  const operation = item?.[endpoint.method.toLowerCase()];
  if (operation) return { operation, parameters: item.parameters, components: doc.components };
}

function inventoryOf(document, token) {
  check(object(document) && typeof document.openapi === 'string' && /^3\.0\.\d+$/.test(document.openapi));
  // Only a direct OpenAPI 3.0 document can establish absence, never an error or pagination envelope.
  check(object(document.paths) && Object.keys(document).every(key => documentFields.has(key) || key.startsWith('x-')));
  check(object(document.info) && typeof document.info.title === 'string' && typeof document.info.version === 'string');
  const inventory = new Map();
  for (const [path, item] of Object.entries(document.paths)) {
    if (path.startsWith('x-')) continue;
    check(path.startsWith('/') && !/[\s\p{Cc}]/u.test(path) && !path.includes(token) && object(item));
    const before = inventory.size;
    for (const [method, operation] of Object.entries(item)) {
      if (metadata.has(method) || method.startsWith('x-')) continue;
      // Unknown verbs and unresolved path references could hide real operations.
      check(methods.has(method) && object(operation) && !Object.hasOwn(operation, '$ref')
        && (operation.responses === undefined || object(operation.responses)));
      const folder = operation['x-apifox-folder'];
      check(folder == null || (typeof folder === 'string' && folder.length <= 512
        && !/\p{Cc}/u.test(folder) && !folder.includes(token)));
      inventory.set(`${method.toUpperCase()} ${path}`, folder || null);
    }
    check(inventory.size > before);
  }
  exportsByInventory.set(inventory, document);
  return inventory;
}

export async function readInventory(config, signal) {
  let reason = 'checkConfig';
  let timeout;
  try {
    const { projectId, branchId, moduleId, accessToken } = config;
    check(positive(projectId) && [branchId, moduleId].every(id => id === undefined || positive(id)));
    check(typeof accessToken === 'string' && /^[!-~]+$/.test(accessToken));
    reason = 'checkNetwork';
    timeout = AbortSignal.timeout(30_000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    requestSignal.throwIfAborted();
    const response = await fetch(`${DEFAULT_BASE_URL}/v1/projects/${projectId}/export-openapi`, {
      method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: {
        Authorization: `Bearer ${accessToken}`, 'X-Apifox-Api-Version': API_VERSION,
        'Content-Type': 'application/json', Accept: 'application/json',
      },
      body: JSON.stringify({
        oasVersion: '3.0', exportFormat: 'JSON', branchId, moduleId, scope: { type: 'ALL' },
        options: { includeApifoxExtensionProperties: true, addFoldersToTags: false },
      }),
      signal: requestSignal,
    });
    reason = [401, 403].includes(response.status) ? 'checkAccess' : response.status === 429 ? 'checkLimit'
      : response.status === 200 ? 'checkExport' : 'checkService';
    const document = await readDocument(response, requestSignal);
    requestSignal.throwIfAborted();
    return inventoryOf(document, accessToken);
  } catch {
    // Neither transport exceptions nor exported project content belong in the UI.
    throw Object.assign(new Error('无法读取完整的 Apifox 接口清单。'), { code: 'INVENTORY_UNAVAILABLE',
      reason: timeout?.aborted ? 'checkTimeout' : reason });
  }
}

// Undefined is no evidence. Null is a missing directory or conflicting evidence.
function merge(previous, folder) {
  return previous === undefined || previous === folder ? folder : null;
}

function controllerKey({ controller, name, source }) {
  if (controller) return `controller:${controller}`;
  // PHP scans provide the method name and controller file. Route closures have no name.
  if (name && source?.file) return `file:${source.file}`;
}

export function recommendFolders(inventory, endpoints) {
  const siblings = new Map();
  const controllers = new Map();
  const root = {};
  // Index whole segments once so each lookup only walks the candidate's path.
  for (const [id, folder] of inventory) {
    const path = id.slice(id.indexOf(' ') + 1);
    siblings.set(path, merge(siblings.get(path), folder));
    let node = root;
    for (const segment of path.slice(1).split('/')) {
      if (!segment) break;
      node.children ??= new Map();
      if (!node.children.has(segment)) node.children.set(segment, {});
      node = node.children.get(segment);
      node.folder = merge(node.folder, folder);
    }
  }
  for (const endpoint of endpoints) {
    const key = controllerKey(endpoint);
    if (key && inventory.has(endpoint.id)) {
      controllers.set(key, merge(controllers.get(key), inventory.get(endpoint.id)));
    }
  }
  const recommendations = new Map();
  for (const endpoint of endpoints) {
    const { id, path } = endpoint;
    let source, folder;
    if (inventory.has(id)) {
      source = 'existing';
      folder = inventory.get(id);
    } else if (siblings.has(path)) {
      source = 'sibling';
      folder = siblings.get(path);
    } else {
      const controller = controllers.get(controllerKey(endpoint));
      let node = root, depth = 0;
      for (const segment of path.slice(1).split('/')) {
        node = node.children?.get(segment);
        if (!node) break;
        if (++depth >= 2) folder = node.folder;
      }
      if (controller && folder && controller !== folder) continue;
      source = controller ? 'controller' : 'prefix';
      folder = controller || folder;
    }
    if (folder) recommendations.set(id, { path: folder, source });
  }
  return recommendations;
}

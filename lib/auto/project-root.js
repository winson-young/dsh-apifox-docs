import { createHash } from 'node:crypto';
import { opendir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { detectPhp } from '../adapters/php/detect.js';
import { resolveProjectRoot } from '../project-files.js';

const SKIP = new Set(['vendor', 'node_modules', 'runtime', 'storage', 'tests']);
const MAX_DEPTH = 24;
const MAX_DIRECTORIES = 4096;
const MAX_ENTRIES = 50_000;
const MAX_CANDIDATES = 256;

function limit() {
  // A partial list must never be mistaken for a unique project.
  throw Object.assign(new Error('项目发现超出范围，请缩小工作区后重试。'), { code: 'DISCOVERY_LIMIT' });
}

async function checkedDirectory(base, root) {
  const folder = join(base, root);
  if (relative(folder, await realpath(folder))) throw new Error('项目发现期间目录位置发生变化。');
  return folder;
}

export async function discoverRoots(workspace, { signal } = {}) {
  signal?.throwIfAborted();
  if (typeof workspace !== 'string' || !workspace) throw new TypeError('缺少工作区目录。');
  const base = await resolveProjectRoot(workspace, '.', signal);
  const queue = [{ root: '.', depth: 0 }];
  const markers = new Map();
  let entries = 0;

  // Collect only the filenames needed by detectPhp's Composer-free fallback.
  // Walking each possible project's entire tree separately would repeat work.
  for (const { root, depth } of queue) {
    signal?.throwIfAborted();
    const directory = await opendir(await checkedDirectory(base, root));
    for await (const child of directory) {
      signal?.throwIfAborted();
      if (++entries > MAX_ENTRIES) limit();
      if (child.name.startsWith('.') || child.isSymbolicLink()) continue;
      const path = root === '.' ? child.name : root + '/' + child.name;
      if (child.isDirectory()) {
        if (SKIP.has(child.name.toLowerCase())) continue;
        if (depth >= MAX_DEPTH || queue.length >= MAX_DIRECTORIES) limit();
        queue.push({ root: path, depth: depth + 1 });
      } else if (child.isFile()) {
        const match = /(?:^|\/)(composer\.json|config\/route\.php|app\/(?:[^/]+\/)?controller\/[^/]+\.php)$/i.exec(path);
        if (!match) continue;
        const project = path.slice(0, match.index) || '.';
        if (!markers.has(project)) {
          if (markers.size >= MAX_CANDIDATES) limit();
          markers.set(project, []);
        }
        markers.get(project).push(match[1]);
      }
    }
  }

  const candidates = [];
  for (const root of [...markers.keys()].sort()) {
    signal?.throwIfAborted();
    const folder = await checkedDirectory(base, root);
    const result = await detectPhp(folder, markers.get(root), signal);
    if (result.applicable) {
      const id = createHash('sha256').update(folder).digest('hex').slice(0, 24);
      candidates.push({ id, root, framework: result.framework });
    }
  }
  signal?.throwIfAborted();
  return candidates;
}

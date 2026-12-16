import { lstat, opendir, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import picomatch from 'picomatch';
import { readProjectFile } from '../project-files.js';

export const MAX_WATCH_DIRECTORIES = 512;
const MAX_WATCH_ENTRIES = 50_000;
const DEFAULT_INCLUDE = ['app/**/*.php', 'route/**/*.php', 'routes/**/*.php', 'config/**/*.php'];
const DEFAULT_EXCLUDE = ['vendor/**', 'node_modules/**', 'runtime/**', 'storage/**', 'public/**', 'tests/**', '*.min.php'];
const bootstrap = 'bootstrap/app.php';

function nativeCase(path) {
  return sep === '\\' ? path.toLowerCase() : path;
}

// Framework detection reads these root files independently of the PHP globs.
export function isWatchConfigFile(path) {
  const name = nativeCase(path);
  return name === 'composer.json' || name === 'start.php';
}

export function createWatchFilter({ include = DEFAULT_INCLUDE, exclude = DEFAULT_EXCLUDE, watchMaxFiles } = {}) {
  const included = picomatch(include);
  const excluded = picomatch(exclude);
  const fileLimit = Number.isSafeInteger(watchMaxFiles) && watchMaxFiles > 0
    ? Math.min(MAX_WATCH_ENTRIES, watchMaxFiles)
    : MAX_WATCH_ENTRIES;

  function acceptsDirectory(path) {
    if (!path) return true;
    let prefix = '';
    for (const part of path.split('/')) {
      if (part.startsWith('.')) return false;
      prefix = prefix ? prefix + '/' + part : part;
      if (excluded(prefix)) return false;
    }
    return true;
  }

  function acceptsFile(path, framework) {
    const parts = path.split('/');
    if (framework === 'laravel' && nativeCase(path) === bootstrap && !excluded(bootstrap)) return true;
    if (parts.some((part) => part.startsWith('.')) || !/\.php$/i.test(path) || excluded(path)) return false;
    return acceptsDirectory(parts.slice(0, -1).join('/')) && included(path);
  }

  function watchesDirectory(path, framework) {
    if (acceptsDirectory(path)) return true;
    return nativeCase(path) === 'bootstrap' && (framework === undefined || framework === 'laravel')
      && !excluded(bootstrap);
  }

  return { acceptsDirectory, acceptsFile, watchesDirectory, fileLimit };
}

export function eventPath(directory, filename) {
  if (filename == null || filename.length === 0) return undefined;
  const name = Buffer.isBuffer(filename) ? filename.toString('utf8') : filename;
  if (typeof name !== 'string' || /[\0/]/.test(name) || (sep === '\\' && /[\\:]/.test(name))) return null;
  if (name === '.' || name === '..') return null;
  return directory ? directory + '/' + name : name;
}

export async function collectWatchDirectories(root, filter, visit, signal, framework) {
  // Each path is native when opened and slash-normalized when matched.
  const pending = [''];
  let entries = 0;
  let directories = 0;
  let unreadable = false;
  let limited = false;
  let sourceFiles = 0;
  const fileLimit = filter.fileLimit;

  while (pending.length) {
    signal.throwIfAborted();
    const folder = pending.pop();
    const directory = join(root, folder);
    try {
      const stat = await lstat(directory);
      if (stat.isSymbolicLink() || !stat.isDirectory() || relative(directory, await realpath(directory))) continue;
      signal.throwIfAborted();
      directories++;
      visit(folder, directory, stat);
      if (!filter.acceptsDirectory(folder)) continue;
      const children = await opendir(directory);
      for await (const child of children) {
        signal.throwIfAborted();
        if (++entries > MAX_WATCH_ENTRIES) return { limited: true, unreadable };
        const path = folder ? folder + '/' + child.name : child.name;
        if (child.isFile() && filter.acceptsFile(path, framework) && ++sourceFiles > fileLimit) {
          return { limited: true, unreadable };
        }
        if (!child.isDirectory() || child.isSymbolicLink()) continue;
        if (filter.watchesDirectory(path, framework)) {
          if (pending.length + directories >= MAX_WATCH_DIRECTORIES) limited = true;
          else pending.push(path);
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      if (!folder || !['ENOENT', 'ENOTDIR'].includes(error.code)) unreadable = true;
    }
  }
  return { limited, unreadable };
}

export async function readGitHead(root, signal) {
  let directory = root;
  // The metadata probe reads conventional Git HEAD files without ever running Git.
  // The tool's project identity also handles linked worktrees and submodules.
  for (let depth = 0; depth < 64; depth++) {
    signal.throwIfAborted();
    try {
      const entry = await lstat(join(directory, '.git'));
      if (!entry.isDirectory()) return null;
      const head = (await readProjectFile(directory, '.git/HEAD', signal)).trimEnd();
      return /^(?:ref: refs\/heads\/[^\s\0]+|[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) ? head : null;
    } catch (error) {
      signal.throwIfAborted();
      if (error.code !== 'ENOENT') return null;
    }
    const parent = join(directory, '..');
    if (parent === directory) break;
    directory = parent;
  }
  return null;
}

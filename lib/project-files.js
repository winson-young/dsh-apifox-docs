import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import picomatch from 'picomatch';

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_ENTRIES = 50_000;
const MAX_SOURCE_FILES = 5_000;
const MAX_SOURCE_BYTES = 32 * 1024 * 1024;

function isInside(root, file) {
  const subpath = relative(root, file);
  return subpath !== '..' && !subpath.startsWith('..' + sep) && !isAbsolute(subpath);
}

export async function resolveProjectRoot(workspace, root = '.', signal) {
  signal?.throwIfAborted();
  const requested = resolve(workspace, root);
  if (!isInside(resolve(workspace), requested)) throw new Error('扫描目录必须位于当前工作区内。');
  const [workspacePath, projectPath] = await Promise.all([realpath(workspace), realpath(requested)]);
  if (!isInside(workspacePath, projectPath)) throw new Error('扫描目录的实际位置超出了当前工作区。');
  if (!(await lstat(projectPath)).isDirectory()) throw new Error('扫描目标必须是目录。');
  return projectPath;
}

export async function readProjectFile(root, path, signal) {
  signal?.throwIfAborted();
  const requested = resolve(root, path);
  if (!isInside(root, requested)) throw new Error('文件超出了扫描目录。');
  const initial = await lstat(requested);
  if (!initial.isFile() || initial.isSymbolicLink()) throw new Error('跳过链接或非普通文件。');
  const file = await realpath(requested);
  if (!isInside(root, file) || relative(requested, file)) throw new Error('跳过经过链接的文件路径。');
  if (initial.size > MAX_FILE_BYTES) throw new Error('文件超过 1 MiB 扫描上限。');

  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(file, flags);
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || actual.dev !== initial.dev || actual.ino !== initial.ino || relative(file, await realpath(file))) {
      throw new Error('读取期间文件位置发生变化。');
    }
    if (actual.size > MAX_FILE_BYTES) throw new Error('文件超过 1 MiB 扫描上限。');
    const buffer = Buffer.allocUnsafe(actual.size + 1);
    let length = 0;
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== actual.size) throw new Error('读取期间文件大小发生变化。');
    return buffer.toString('utf8', 0, length);
  } finally {
    await handle.close();
  }
}

export function projectDiagnostic(level, message, file, code) {
  return { level, ...(file ? { file } : {}), ...(code && { code }), message };
}

export async function listProjectSources(root, { include, exclude, signal }) {
  const included = picomatch(include);
  const excluded = picomatch(exclude);
  const paths = [];
  const diagnostics = [];
  const pending = [''];
  let entries = 0;
  let limited = false;
  while (pending.length) {
    signal?.throwIfAborted();
    const folder = pending.pop();
    const directory = join(root, folder);
    let children;
    try {
      if (relative(directory, await realpath(directory))) throw new Error('跳过经过链接的目录。');
      children = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      diagnostics.push(projectDiagnostic('warn', error.code ? '无法读取目录（' + error.code + '）。' : error.message, folder));
      continue;
    }
    children.sort((left, right) => left.name < right.name ? -1 : Number(left.name > right.name));
    for (const child of children) {
      if (++entries > MAX_ENTRIES || paths.length >= MAX_SOURCE_FILES) {
        limited = true;
        break;
      }
      const file = folder ? folder + '/' + child.name : child.name;
      if (child.name.startsWith('.') || excluded(file) || child.isSymbolicLink()) continue;
      if (child.isDirectory()) pending.push(file);
      else if (child.isFile() && /\.php$/i.test(child.name) && included(file)) paths.push(file);
    }
    if (limited) break;
  }
  if (limited) diagnostics.push(projectDiagnostic('warn', '文件遍历达到资源上限，扫描结果不完整。', undefined, 'sourceLimit'));
  return { paths: paths.sort(), diagnostics, complete: !limited && diagnostics.length === 0 };
}

// Read ahead in bounded batches for incremental scans. Parse, account for the
// source budget and emit diagnostics in the original deterministic file order.
async function* readSources(root, paths, signal, batchSize) {
  for (let start = 0; start < paths.length; start += batchSize) {
    signal?.throwIfAborted();
    const batch = paths.slice(start, start + batchSize);
    const results = await Promise.allSettled(batch.map(file => readProjectFile(root, file, signal)));
    for (const [index, result] of results.entries()) yield [batch[index], result];
  }
}

export async function loadProjectSources(root, paths, parse, signal, { prefetch = false } = {}) {
  const sources = new Map();
  const diagnostics = [];
  let totalBytes = 0;
  for await (const [file, result] of readSources(root, paths, signal, prefetch ? 12 : 1)) {
    signal?.throwIfAborted();
    try {
      if (result.status === 'rejected') throw result.reason;
      const text = result.value;
      totalBytes += Buffer.byteLength(text);
      if (totalBytes > MAX_SOURCE_BYTES) {
        diagnostics.push(projectDiagnostic('warn', '源码达到 32 MiB 扫描上限，扫描结果不完整。', file, 'sourceLimit'));
        break;
      }
      sources.set(file, { text, ast: parse(text, file) });
    } catch (error) {
      signal?.throwIfAborted();
      const line = Number.isInteger(error.lineNumber) ? error.lineNumber : undefined;
      const message = error instanceof SyntaxError ? '无法静态解析 PHP 文件。' : error.code ? '无法读取源码（' + error.code + '）。' : error.message;
      const code = error instanceof SyntaxError ? 'sourceSyntax' : 'sourceRead';
      diagnostics.push({ ...projectDiagnostic('warn', message, file, code), ...(line ? { line } : {}), confidence: 'uncertain', notes: [message] });
    }
  }
  return { sources, diagnostics, complete: diagnostics.length === 0 };
}

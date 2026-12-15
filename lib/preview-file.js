import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

export function writePreviewFile(json, options) {
  return writeResultFile(json, { ...options, directory: 'preview', prefix: 'openapi' });
}

export async function writeResultFile(json, { storageHome = homedir(), signal, directory, prefix }) {
  if (!/^[a-z]+$/.test(directory ?? '') || !/^[a-z]+$/.test(prefix ?? '')) throw new Error('报告目录或文件名前缀无效。');
  signal?.throwIfAborted();
  let current = await realpath(storageHome);
  for (const name of ['.dsh', 'apifox-docs', directory]) {
    signal?.throwIfAborted();
    const next = join(current, name);
    await mkdir(next, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (relative(next, await realpath(next))) throw new Error('报告目录包含链接。');
    current = next;
  }

  const folder = await mkdtemp(join(current, 'result-'));
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const finalPath = join(folder, prefix + '-' + timestamp + '.json');
  const temporary = join(folder, 'document.tmp');
  try {
    await writeFile(temporary, json, { flag: 'wx', mode: 0o600, signal });
    signal?.throwIfAborted();
    await rename(temporary, finalPath);
    return finalPath;
  } catch (error) {
    await rm(folder, { force: true, recursive: true }).catch(() => {});
    throw error;
  }
}

import { randomUUID } from 'node:crypto';
import { lstat, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveStoragePaths } from '../config.js';
import { readProjectFile } from '../project-files.js';
import { normalizeName } from './score.js';

export function createMatchHistory(home) {
  const { baselineDir } = resolveStoragePaths(home);
  const directory = join(baselineDir, 'match-history');
  let tail = Promise.resolve();

  async function checkedFile(key, create) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new TypeError('无效的项目标识。');
    for (const folder of [dirname(baselineDir), baselineDir, directory]) {
      if (create) await mkdir(folder, { recursive: true, mode: 0o700 });
      if (!(await lstat(folder)).isDirectory()) throw new Error('无法访问推荐历史目录。');
    }
    return join(directory, key + '.json');
  }

  async function read(key, signal) {
    try {
      await tail;
      const file = await checkedFile(key, false);
      const record = JSON.parse(await readProjectFile(directory, file, signal));
      if (record.source === 'directory' && Number.isSafeInteger(record.projectId) && record.projectId > 0)
        return { projectId: record.projectId };
    } catch {
      signal?.throwIfAborted();
    }
  }

  // A preference is optional. Storage failure must never invalidate a committed binding.
  function remember({ rootKey, projectId, projectName, updatedAt }) {
    tail = tail.then(async () => {
      const file = await checkedFile(rootKey, true);
      const temp = file + '.' + randomUUID() + '.tmp';
      const record = { projectId, name: normalizeName(projectName), confirmedAt: updatedAt, source: 'directory' };
      try {
        await writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
        await rename(temp, file);
      } catch {
        await unlink(temp).catch(() => {});
      }
    }).catch(() => {});
    return tail;
  }

  return { read, remember };
}

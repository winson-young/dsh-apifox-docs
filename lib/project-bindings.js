import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { resolveStoragePaths } from './config.js';
import { resolveProjectRoot } from './project-files.js';

const MAX_BYTES = 64 * 1024;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const REVISION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TARGET_IDS = ['branchId', 'moduleId', 'targetEndpointFolderId', 'targetSchemaFolderId'];
const RECORD_FIELDS = ['version', 'rootKey', 'projectRoot', 'workspaceRoot', 'projectId', 'projectName',
  'target', 'revision', 'createdAt', 'updatedAt'];

const failure = (code, message) => Object.assign(new Error(message), { code });
const corrupt = () => failure('BINDING_CORRUPT', '目录绑定文件损坏或版本不支持，已保留原文件。');
const changed = () => failure('BINDING_CHANGED', '目录或项目绑定已变更，请刷新后重试。');
const invalidRoot = () => failure('PROJECT_ROOT_INVALID', '项目目录必须存在且位于当前工作区内。');
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const absolute = (value) => typeof value === 'string' && isAbsolute(value) && !value.includes('\0');

function missing(error) {
  if (error.code !== 'ENOENT') throw error;
  return null;
}

// 调用方先取 realpath，保留原路径用于展示，仅在计算 Windows 键时折叠大小写。
export function rootKeyOf(projectRoot) {
  if (!absolute(projectRoot)) throw invalidRoot();
  const key = process.platform === 'win32' ? normalize(projectRoot).toLowerCase() : projectRoot;
  return createHash('sha256').update(key).digest('hex');
}

async function identity(workspace, localRoot) {
  if (!absolute(workspace) || typeof localRoot !== 'string' || !localRoot) throw invalidRoot();
  try {
    const projectRoot = await resolveProjectRoot(workspace, localRoot);
    return { rootKey: rootKeyOf(projectRoot), projectRoot, workspaceRoot: await realpath(workspace) };
  } catch {
    throw invalidRoot();
  }
}

function projectFields({ projectId, projectName, target }) {
  if (!positiveId(projectId) || typeof projectName !== 'string' || !projectName.trim() || projectName.length > 512) {
    throw new TypeError('项目 ID 或项目名称无效。');
  }
  const overrides = {};
  if (target != null) {
    if (typeof target !== 'object' || Array.isArray(target)) throw new TypeError('项目目标无效。');
    for (const [key, value] of Object.entries(target)) {
      const isPolicy = key === 'overwriteBehavior';
      if (!isPolicy && !TARGET_IDS.includes(key)) throw new TypeError('未知的项目目标字段。');
      if (value == null) continue;
      if (isPolicy ? !['AUTO_MERGE', 'OVERWRITE_EXISTING'].includes(value) : !positiveId(value)) {
        throw new TypeError('项目目标值无效。');
      }
      overrides[key] = value;
    }
  }
  return { projectId, projectName, target: Object.keys(overrides).length ? overrides : null };
}

function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function parseRecord(bytes, rootKey) {
  try {
    const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (record.version !== 1 || record.rootKey !== rootKey || rootKeyOf(record.projectRoot) !== rootKey
      || !absolute(record.workspaceRoot) || !RECORD_FIELDS.every((key) => Object.hasOwn(record, key))
      || Object.keys(record).length !== RECORD_FIELDS.length || typeof record.revision !== 'string'
      || !REVISION.test(record.revision) || !timestamp(record.createdAt) || !timestamp(record.updatedAt)) throw corrupt();
    const path = relative(record.workspaceRoot, record.projectRoot);
    if (path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) throw corrupt();
    return { ...record, ...projectFields(record) };
  } catch {
    throw corrupt();
  }
}

async function readRecord(file, rootKey) {
  const initial = await lstat(file).catch(missing);
  if (!initial) return null;
  if (!initial.isFile() || initial.nlink !== 1 || initial.size > MAX_BYTES) throw corrupt();
  const handle = await open(file, READ_FLAGS).catch(missing);
  if (!handle) return null;
  try {
    const current = await handle.stat();
    if (current.dev !== initial.dev || current.ino !== initial.ino) throw changed();
    if (!current.isFile() || current.nlink > 1 || current.size > MAX_BYTES) throw corrupt();
    const bytes = Buffer.alloc(current.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== current.size) throw corrupt();
    return parseRecord(bytes.subarray(0, offset), rootKey);
  } finally {
    await handle.close();
  }
}

export function createProjectBindingStore(home) {
  const { baselineDir } = resolveStoragePaths(home);
  const directory = join(baselineDir, 'project-bindings');

  async function resolveFile(rootKey, create) {
    // 逐层检查，避免通过存储路径上的链接在仓库中创建文件。
    for (const path of [dirname(baselineDir), baselineDir, directory]) {
      if (create) await mkdir(path, { recursive: true, mode: 0o700 });
      const info = await lstat(path).catch(missing);
      if (!info) return null;
      if (!info.isDirectory()) throw corrupt();
    }
    return join(directory, rootKey + '.json');
  }

  async function read(workspaceRoot, localRoot) {
    const { rootKey } = await identity(workspaceRoot, localRoot);
    const file = await resolveFile(rootKey, false);
    return file && readRecord(file, rootKey);
  }

  async function write(workspaceRoot, localRoot, project, expectedRevision, beforeCommit, expectedRootKey) {
    const roots = await identity(workspaceRoot, localRoot);
    if (expectedRootKey !== undefined && expectedRootKey !== roots.rootKey) throw changed();
    const fields = project === null ? null : projectFields(project);
    const file = await resolveFile(roots.rootKey, true);

    async function checkRevision() {
      const previous = await readRecord(file, roots.rootKey);
      if ((previous?.revision ?? null) !== expectedRevision) throw changed();
      return previous;
    }

    // 固定名称的临时文件同时是跨进程写锁，成功改名即释放，不能再清理下一位写者的临时文件。
    const temp = file + '.tmp';
    const handle = await open(temp, 'wx', 0o600).catch((error) => {
      if (error.code === 'EEXIST') throw changed();
      throw error;
    });
    let owned;
    async function ownsTemp() {
      const info = await lstat(temp).catch(missing);
      return info?.isFile() && info.dev === owned.dev && info.ino === owned.ino && info.nlink === 1;
    }

    try {
      let record = null;
      try {
        owned = await handle.stat();
        const previous = await checkRevision();
        if (!fields && !previous) return null;
        if (fields) {
          const now = new Date().toISOString();
          record = { version: 1, ...roots, ...fields, revision: randomUUID(),
            createdAt: previous?.createdAt ?? now, updatedAt: now };
          const data = JSON.stringify(record);
          if (Buffer.byteLength(data) > MAX_BYTES) throw new RangeError('目录绑定记录超过 64 KiB。');
          await handle.writeFile(data);
          await handle.sync();
        }
      } finally {
        await handle.close();
      }
      await beforeCommit?.();
      if ((await identity(workspaceRoot, localRoot)).rootKey !== roots.rootKey) throw changed();
      if (!(await ownsTemp())) throw changed();
      // 异步取消期间若文件被外部程序换掉，保留新记录供重新确认。
      await checkRevision();
      if (record) {
        await rename(temp, file);
        owned = null;
      } else {
        await unlink(file);
      }
      return record;
    } finally {
      if (owned && await ownsTemp()) await unlink(temp).catch(missing);
    }
  }

  return { read, write };
}

import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, normalize, relative, sep } from 'node:path';
import { resolveProjectRoot } from './project-files.js';
import { claimLock, withStore } from './sqlite.js';

const TABLE = 'project_bindings';
const LOCKS = 'binding_locks';
const MAX_BYTES = 64 * 1024;
const REVISION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TARGET_IDS = ['branchId', 'moduleId', 'targetEndpointFolderId', 'targetSchemaFolderId'];
const RECORD_FIELDS = ['version', 'rootKey', 'projectRoot', 'workspaceRoot', 'projectId', 'projectName',
  'target', 'createdAt'];

const failure = (code, message) => Object.assign(new Error(message), { code });
const corrupt = () => failure('BINDING_CORRUPT', '目录绑定记录损坏或版本不支持，已保留原记录。');
const changed = () => failure('BINDING_CHANGED', '目录或项目绑定已变更，请刷新后重试。');
const invalidRoot = () => failure('PROJECT_ROOT_INVALID', '项目目录必须存在且位于当前工作区内。');
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const absolute = (value) => typeof value === 'string' && isAbsolute(value) && !value.includes('\0');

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

function readRecord(store, rootKey) {
  const row = store.get(TABLE, rootKey, MAX_BYTES);
  if (!row) return null;
  try {
    if (typeof row.value !== 'string' || !REVISION.test(row.revision)) throw corrupt();
    const record = JSON.parse(row.value);
    if (record.version !== 1 || record.rootKey !== rootKey || rootKeyOf(record.projectRoot) !== rootKey
      || !absolute(record.workspaceRoot) || !RECORD_FIELDS.every((key) => Object.hasOwn(record, key))
      || Object.keys(record).length !== RECORD_FIELDS.length || !timestamp(record.createdAt)) throw corrupt();
    const path = relative(record.workspaceRoot, record.projectRoot);
    if (path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) throw corrupt();
    return { ...record, ...projectFields(record), revision: row.revision, updatedAt: new Date(row.updatedAt).toISOString() };
  } catch {
    throw corrupt();
  }
}

export function createProjectBindingStore(home) {
  function transaction(write, fn) {
    try { return withStore(home, write, fn); }
    catch (error) {
      if (error.code === 'STORAGE_UNSAFE' || error.code === 'STORAGE_LIMIT') throw corrupt();
      throw error;
    }
  }

  async function read(workspaceRoot, localRoot) {
    const { rootKey } = await identity(workspaceRoot, localRoot);
    return transaction(false, store => readRecord(store, rootKey));
  }

  async function write(workspaceRoot, localRoot, project, expectedRevision, beforeCommit, expectedRootKey) {
    const roots = await identity(workspaceRoot, localRoot);
    if (expectedRootKey !== undefined && expectedRootKey !== roots.rootKey) throw changed();
    const fields = project === null ? null : projectFields(project);
    const { rootKey } = roots;

    function checkRevision(store) {
      const previous = readRecord(store, rootKey);
      if ((previous?.revision ?? null) !== expectedRevision) throw changed();
      return previous;
    }

    // 取消旧任务期间，读取方仍能看到原绑定；同一目录只有锁的持有者可执行取消和提交。
    const pending = transaction(true, store => {
      const previous = checkRevision(store);
      const owner = claimLock(store, LOCKS, rootKey);
      if (!owner) throw changed();
      if (!fields && !previous) {
        store.remove(LOCKS, rootKey);
        return null;
      }
      const now = Date.now();
      const record = fields && { version: 1, ...roots, ...fields, createdAt: previous?.createdAt ?? new Date(now).toISOString() };
      const data = record && JSON.stringify(record);
      if (data && Buffer.byteLength(data) > MAX_BYTES) throw new RangeError('目录绑定记录超过 64 KiB。');
      return { owner, record, data, now };
    });
    if (!pending) return null;
    const ownsLock = store => store.stat(LOCKS, rootKey)?.revision === pending.owner;
    try {
      await beforeCommit?.();
      if ((await identity(workspaceRoot, localRoot)).rootKey !== rootKey) throw changed();
      return transaction(true, store => {
        if (!ownsLock(store)) throw changed();
        checkRevision(store);
        store.remove(LOCKS, rootKey);
        if (!pending.record) {
          store.remove(TABLE, rootKey);
          return null;
        }
        const revision = store.put(TABLE, rootKey, pending.data, pending.now);
        return { ...pending.record, revision, updatedAt: new Date(pending.now).toISOString() };
      });
    } catch (error) {
      transaction(true, store => { if (ownsLock(store)) store.remove(LOCKS, rootKey); });
      throw error;
    }
  }

  return { read, write };
}

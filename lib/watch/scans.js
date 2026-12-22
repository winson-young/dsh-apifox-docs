import { resolve } from 'node:path';
import { resolveBaselineIdentity } from '../project-identity.js';
import { scanProject } from '../scan.js';

// Track completion order privately: consumers may finish remote checks out of order.
const generations = new WeakMap();
let generation = 0;
export const scanGeneration = scan => generations.get(scan) ?? 0;

function freezeSnapshot(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeSnapshot(child);
  return value;
}

function notify(member, queued) {
  try { member.onQueued?.(queued); } catch { /* A status callback cannot interrupt other subscribers. */ }
}

// Callers pass the real project root validated against their own workspace.
export function createScanPool({ limit = 2, scan = scanProject, identity = resolveBaselineIdentity, storageHome } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('扫描并发数必须为正整数。');
  const directories = new Map();
  const ready = new Set();
  let running = 0;
  let disposed = false;

  function schedule(dir) {
    if (dir.active || disposed) return;
    if (dir.waiting.size) ready.add(dir);
    else {
      ready.delete(dir);
      directories.delete(dir.root);
    }
    // Re-enter at the tail after each scan, even with several different filters waiting.
    while (running < limit && ready.size) {
      const next = ready.values().next().value;
      ready.delete(next);
      const job = next.waiting.values().next().value;
      next.waiting.delete(job.key);
      next.active = job;
      running++;
      void run(next, job);
    }
  }

  async function run(dir, job) {
    const { signal } = job.controller;
    try {
      for (const member of job.members) if (member.queued) notify(member, false);
      signal.throwIfAborted();
      const before = await identity(dir.root, { signal });
      signal.throwIfAborted();
      const verifyScan = async () => {
        const after = await identity(dir.root, { signal });
        signal.throwIfAborted();
        if (before.key !== after.key || before.branch !== after.branch) {
          throw new Error('扫描期间项目或 Git 分支发生变化，请重新扫描。');
        }
        return after;
      };
      const result = await scan({
        workspace: dir.root, root: '.', ...job.options, signal,
        storageHome, canWriteCache: () => !job.stale, verifyScan,
        withBaselineCoverage: true, withProjectTitle: true,
      });
      signal.throwIfAborted();
      // A branch switch may also land during the asynchronous cache write.
      const after = await verifyScan();
      const snapshot = freezeSnapshot({ ...result, branch: after.branch });
      generations.set(snapshot, job.stale ? -1 : ++generation);
      for (const member of job.members) member.resolve(snapshot);
    } catch (error) {
      for (const member of job.members) member.reject(error);
    } finally {
      for (const member of job.members) member.detach();
      dir.active = undefined;
      running--;
      schedule(dir);
    }
  }

  function invalidate(projectRoot) {
    const active = directories.get(resolve(projectRoot))?.active;
    if (active) active.stale = true;
  }

  async function request({ projectRoot, config = {}, signal, onQueued }) {
    signal?.throwIfAborted();
    if (disposed) throw new DOMException('扫描池已关闭。', 'AbortError');
    const root = resolve(projectRoot);
    const options = { adapter: config.adapter ?? 'auto', include: config.include?.slice(), exclude: config.exclude?.slice() };
    // Normalize before keying shared scans; 'off' and false use the plain full scan.
    const mode = config.incrementalScan;
    if (mode === 'on' || mode === true) options.incremental = true;
    else if (mode === 'auto' || mode === 'shadow') options.incremental = mode;
    const key = JSON.stringify(options);
    const dir = directories.get(root) ?? { root, waiting: new Map() };
    directories.set(root, dir);
    let job = dir.active;
    if (!job || job.key !== key || job.stale || job.controller.signal.aborted) {
      job = dir.waiting.get(key);
      if (!job) {
        job = { key, options, members: new Set(), controller: new AbortController() };
        dir.waiting.set(key, job);
      }
    }
    return new Promise((resolve, reject) => {
      const detach = () => signal?.removeEventListener('abort', leave);
      const member = { resolve, reject, detach, onQueued };
      function leave() {
        job.members.delete(member);
        reject(signal.reason);
        if (job.members.size) return;
        if (dir.active === job) job.controller.abort();
        else {
          dir.waiting.delete(key);
          schedule(dir);
        }
      }
      job.members.add(member);
      signal?.addEventListener('abort', leave, { once: true });
      schedule(dir);
      if (dir.active !== job) {
        member.queued = true;
        notify(member, true);
      }
    });
  }

  function dispose() {
    disposed = true;
    ready.clear();
    for (const dir of directories.values()) {
      for (const job of [dir.active, ...dir.waiting.values()]) {
        if (!job) continue;
        for (const member of job.members) {
          member.detach();
          member.reject(new DOMException('扫描池已关闭。', 'AbortError'));
        }
        job.members.clear();
        job.controller.abort();
      }
      dir.waiting.clear();
    }
    directories.clear();
  }

  return { request, invalidate, dispose };
}

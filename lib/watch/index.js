import { watch } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { createWatchSchedule } from './debounce.js';
import { collectWatchDirectories, createWatchFilter, eventPath, readGitHead } from './filter.js';

const CONFIG_POLL_MS = 1_000;
const SCAN_TIMEOUT_MS = 15_000;
const MAX_SCAN_FAILURES = 3;
const DEFAULT_DEBOUNCE_MS = 400;
const MAX_PENDING_DIRECTORY_CHECKS = 64;
const watchedConfigKeys = [
  'enabled', 'watch', 'watchEnabled', 'askOnChange', 'watchDebounceMs', 'watchCooldownMs', 'watchMaxFiles',
  'include', 'exclude', 'adapter', 'projectId', 'branchId', 'moduleId', 'overwriteBehavior',
  'targetEndpointFolderId', 'targetSchemaFolderId',
];

function readSettings(readConfig, target, previous) {
  const config = { ...readConfig(target) };
  if (config.enabled === false || config.watch === false || config.watchEnabled === false) return undefined;
  for (const name of ['include', 'exclude']) {
    if (Array.isArray(config[name])) config[name] = Object.freeze([...config[name]]);
  }
  const key = JSON.stringify([config.scanProfiles, ...watchedConfigKeys.map((name) => config[name])]);
  if (previous?.key === key) return previous;
  const debounceMs = Number.isFinite(config.watchDebounceMs) && config.watchDebounceMs >= 0
    ? config.watchDebounceMs : DEFAULT_DEBOUNCE_MS;
  return {
    config: Object.freeze(config),
    key,
    debounceMs,
    filter: config.scanProfiles ? combineFilters(config.scanProfiles) : createWatchFilter(config),
  };
}

function combineFilters(profiles) {
  const filters = profiles.map(createWatchFilter);
  return {
    acceptsFile: (path, framework) => filters.some((f) => f.acceptsFile(path, framework)),
    acceptsDirectory: (path) => filters.some((f) => f.acceptsDirectory(path)),
    watchesDirectory: (path, framework) => filters.some((f) => f.watchesDirectory(path, framework)),
    fileLimit: Math.max(...filters.map((f) => f.fileLimit)),
  };
}

function isSameRoot(left, right) {
  return typeof right === 'string' && right.length > 0 && relative(left, resolve(right)) === '';
}

export function createProjectWatcher({
  inspect, onResult, readConfig, onStop, onInvalidate, onDirty, watchImpl = watch, now = Date.now,
  setTimer = setTimeout, clearTimer = clearTimeout, minIntervalMs = 60_000, maxWaitMs = 10_000,
}) {
  let current;
  let terminal;
  let inFlight;
  let disposed = false;
  let cleanup = Promise.resolve();

  function timer(callback, delay) {
    const handle = setTimer(callback, delay);
    handle?.unref?.();
    return handle;
  }

  function closeHandle(session, folder) {
    const entry = session.handles.get(folder);
    session.handles.delete(folder);
    entry?.handle.close();
  }

  function notify(callback, session, reason) {
    if (!callback) return;
    cleanup = cleanup.then(() => callback({ ...session.target, reason }, session.registration)).catch(() => {
      if (current === session) recordFailure(session, '无法清理已过期的监听结果。');
    });
  }

  function end(session, reason) {
    current = undefined;
    if (reason === 'failed' || reason === 'root-unavailable' || reason === 'config-error') terminal = session;
    session.lifetime.abort();
    session.running?.abort();
    session.schedule.clear();
    if (session.scanTimer !== undefined) clearTimer(session.scanTimer);
    if (session.pollTimer !== undefined) clearTimer(session.pollTimer);
    for (const folder of session.handles.keys()) closeHandle(session, folder);
    notify(onStop, session, reason);
  }

  function change(session, reason) {
    if (reason === 'branch-changed') onDirty?.(session.target.projectRoot);
    session.revision++;
    session.running?.abort();
    notify(onInvalidate, session, reason);
    request(session, true);
  }

  function refresh() {
    const session = current;
    if (!session) return false;
    let settings;
    try {
      settings = readSettings(readConfig, session.target, session.settings);
    } catch {
      session.lastError = '无法读取文件监听配置。';
      end(session, 'config-error');
      return false;
    }
    if (!settings) {
      end(session, 'disabled');
      return false;
    }
    if (session.settings.key !== settings.key) {
      if (session.settings.config.adapter !== settings.config.adapter) session.framework = undefined;
      session.settings = settings;
      for (const folder of session.handles.keys()) {
        if (!settings.filter.watchesDirectory(folder, session.framework)) closeHandle(session, folder);
      }
      change(session, 'config-changed');
    }
    return current === session;
  }

  function verifyRoot(session) {
    session.rootProbe ??= checkRoot(session).finally(() => { session.rootProbe = undefined; });
    return session.rootProbe;
  }

  async function checkRoot(session) {
    const root = session.target.projectRoot;
    try {
      const [stat, actual] = await Promise.all([lstat(root), realpath(root)]);
      if (current !== session) return false;
      const previous = session.rootStat;
      if (stat.isDirectory() && relative(root, actual) === ''
        && (!previous || (previous.dev === stat.dev && previous.ino === stat.ino))) {
        session.rootStat = stat;
        return true;
      }
    } catch {
      if (current !== session) return false;
    }
    session.lastError = '监听项目目录已消失、被替换或不可访问。';
    end(session, 'root-unavailable');
    return false;
  }

  function probeGit(session) {
    if (session.gitProbe) return session.gitProbe;
    session.gitProbe = readGitHead(session.target.projectRoot, session.lifetime.signal).then((head) => {
      if (current !== session) return;
      const previous = session.gitHead;
      session.gitHead = head;
      if (previous !== undefined && previous !== head) change(session, 'branch-changed');
    }).catch(() => {}).finally(() => { session.gitProbe = undefined; });
    return session.gitProbe;
  }

  function poll(session) {
    if (current !== session) return;
    session.pollTimer = timer(() => {
      if (current !== session || !refresh()) return;
      void verifyRoot(session).then((valid) => {
        if (!valid || current !== session) return;
        void probeGit(session);
        if (!session.handles.size && session.initialized) request(session, true);
      });
      poll(session);
    }, CONFIG_POLL_MS);
  }

  function acceptEvent(session) {
    onDirty?.(session.target.projectRoot);
    // A directory rename may arrive while handles are still being reconciled.
    // Only discard a snapshot if the source inspection has already begun.
    if (session.inspecting) {
      session.revision++;
      session.running?.abort();
    }
    session.lastEventAt = new Date(now()).toISOString();
    request(session);
  }

  function directoryRename(session, folder) {
    if (session.handles.has(folder)) {
      // Folder handles may still point at the old inode after a rename.
      closeHandle(session, folder);
      acceptEvent(session);
      return;
    }
    if (session.renameChecks.has(folder) || !session.settings.filter.watchesDirectory(folder, session.framework)) return;
    if (session.renameChecks.size >= MAX_PENDING_DIRECTORY_CHECKS) {
      acceptEvent(session);
      return;
    }
    session.renameChecks.add(folder);
    void lstat(join(session.target.projectRoot, folder)).then((stat) => {
      if (current === session && !session.lifetime.signal.aborted && stat.isDirectory() && !stat.isSymbolicLink()
        && session.settings.filter.watchesDirectory(folder, session.framework)) acceptEvent(session);
    }).catch(() => {}).finally(() => session.renameChecks.delete(folder));
  }

  function handleEvent(session, folder, entry, event, filename) {
    if (current !== session || session.handles.get(folder) !== entry || !refresh()) return;
    const path = eventPath(folder, filename);
    if (path === undefined) {
      if (event === 'rename') closeHandle(session, folder);
      acceptEvent(session);
    } else if (path !== null) {
      const file = session.settings.filter.acceptsFile(path, session.framework);
      if (file) acceptEvent(session);
      if (event === 'rename' && (!file || session.handles.has(path))) directoryRename(session, path);
    }
  }

  async function reconcile(session, settings, signal) {
    const seen = new Set();
    let inaccessible = false;
    const coverage = await collectWatchDirectories(session.target.projectRoot, settings.filter, (folder, directory, stat) => {
      seen.add(folder);
      const previous = session.handles.get(folder);
      if (previous?.dev === stat.dev && previous.ino === stat.ino) return;
      closeHandle(session, folder);
      const entry = { dev: stat.dev, ino: stat.ino };
      try {
        entry.handle = watchImpl(directory, { persistent: false }, (event, filename) => {
          handleEvent(session, folder, entry, event, filename);
        });
        session.handles.set(folder, entry);
        const lost = () => {
          if (session.handles.get(folder) !== entry) return;
          closeHandle(session, folder);
          session.warning = '部分项目目录无法监听，自动检测可能不完整。';
          acceptEvent(session);
        };
        entry.handle.on?.('error', lost);
        entry.handle.on?.('close', lost);
      } catch {
        closeHandle(session, folder);
        inaccessible = true;
      }
    }, signal, session.framework);
    signal.throwIfAborted();
    for (const folder of session.handles.keys()) {
      if (!seen.has(folder)) closeHandle(session, folder);
    }
    session.initialized = true;
    session.limited = coverage.limited;
    session.warning = coverage.limited ? '文件监听达到资源上限，自动检测范围不完整。'
      : inaccessible || coverage.unreadable ? '部分项目目录无法监听，自动检测可能不完整。'
      : null;
  }

  function recordFailure(session, message) {
    session.lastError = message;
    session.failureCount++;
    if (session.failureCount >= MAX_SCAN_FAILURES) end(session, 'failed');
    else request(session, true);
  }

  async function scan(session, controller, revision, settings, onQueued) {
    const { signal } = controller;
    const context = { ...session.target, signal, config: settings.config, onQueued };
    const isCurrent = () => current === session && session.running === controller && !signal.aborted
      && refresh() && session.revision === revision && current === session;
    try {
      await cleanup;
      if (!isCurrent() || !await verifyRoot(session) || !isCurrent()) return;
      await probeGit(session);
      if (!isCurrent()) return;
      await reconcile(session, settings, signal);
      if (!isCurrent()) return;
      session.inspecting = true;
      const data = await inspect(context);
      if (!isCurrent() || !await verifyRoot(session) || !isCurrent()) return;
      await probeGit(session);
      if (!isCurrent()) return;
      if (data?.framework !== undefined && data.framework !== session.framework) {
        session.framework = data.framework;
        // Reconcile Laravel's extra directory when detection first makes it relevant.
        await reconcile(session, settings, signal);
        if (!isCurrent()) return;
      }
      await onResult(data, { ...context, isCurrent });
      if (!isCurrent()) return;
      session.lastScanAt = new Date(now()).toISOString();
      session.lastError = null;
      session.failureCount = 0;
    } catch {
      if (isCurrent()) recordFailure(session, '文件监听扫描或结果处理失败。');
    }
  }

  function run(session) {
    if (current !== session || inFlight || !refresh()) return;
    const due = session.schedule.dueIn(session.settings.debounceMs);
    if (due === undefined || due > 0) {
      schedule(session);
      return;
    }
    session.schedule.take();
    const controller = new AbortController();
    session.running = controller;
    const armTimeout = () => timer(() => {
      if (controller.signal.aborted || current !== session) return;
      controller.abort();
      recordFailure(session, '文件监听扫描超过 15 秒时限。');
    }, SCAN_TIMEOUT_MS);
    let deadline = armTimeout();
    let queued = false;
    const onQueued = (waiting) => {
      if (controller.signal.aborted || session.running !== controller || waiting === queued) return;
      queued = waiting;
      if (waiting) clearTimer(deadline);
      else deadline = armTimeout();
    };
    controller.signal.addEventListener('abort', () => clearTimer(deadline), { once: true });
    inFlight = scan(session, controller, session.revision, session.settings, onQueued).finally(() => {
      clearTimer(deadline);
      session.inspecting = false;
      session.running = undefined;
      inFlight = undefined;
      if (current) schedule(current);
    });
  }

  function schedule(session) {
    if (session.scanTimer !== undefined) {
      clearTimer(session.scanTimer);
      session.scanTimer = undefined;
    }
    if (current !== session || inFlight) return;
    const delay = session.schedule.dueIn(session.settings.debounceMs);
    if (delay === undefined) return;
    session.scanTimer = timer(() => {
      session.scanTimer = undefined;
      run(session);
    }, delay);
  }

  function request(session, immediate = false) {
    session.schedule.request(immediate);
    schedule(session);
  }

  function start({ projectRoot, owner } = {}, registration) {
    if (disposed || typeof projectRoot !== 'string' || !projectRoot || typeof owner !== 'string' || !owner) return false;
    if (current && current.target.owner !== owner) return false;
    if (current && !refresh()) return false;
    if (current && isSameRoot(current.target.projectRoot, projectRoot)) return true;
    const target = { projectRoot: resolve(projectRoot), owner };
    let settings;
    try {
      settings = readSettings(readConfig, target);
    } catch {
      return false;
    }
    if (!settings) return false;
    if (current) end(current, 'replaced');
    terminal = undefined;
    const session = {
      target, settings, registration, lifetime: new AbortController(), revision: 0,
      handles: new Map(), renameChecks: new Set(),
      schedule: createWatchSchedule({ now, minIntervalMs, maxWaitMs }),
      lastEventAt: null, lastScanAt: null, lastError: null, failureCount: 0, limited: false, warning: null,
    };
    current = session;
    poll(session);
    request(session, true);
    return true;
  }

  function stop(owner) {
    if (!current || (owner !== undefined && owner !== current.target.owner)) return false;
    end(current, 'stopped');
    return true;
  }

  function dispose() {
    disposed = true;
    if (current) end(current, 'disposed');
  }

  function invalidate(projectRoot, owner) {
    if (!current || current.target.owner !== owner || !isSameRoot(current.target.projectRoot, projectRoot) || !refresh()) return false;
    change(current, 'requested');
    return true;
  }

  function status(projectRoot, owner) {
    refresh();
    const session = current ?? terminal;
    if (!session || owner !== session.target.owner || (projectRoot !== undefined && !isSameRoot(session.target.projectRoot, projectRoot))) {
      return { phase: 'stopped', lastEventAt: null, lastScanAt: null, lastError: null, failureCount: 0, limited: false, watchedDirectories: 0, warning: null };
    }
    const phase = session === terminal ? 'stopped' : session.lastError || session.warning ? 'degraded'
      : !session.initialized ? 'starting' : session.running ? 'scanning' : 'watching';
    return {
      phase, projectRoot: session.target.projectRoot, lastEventAt: session.lastEventAt,
      lastScanAt: session.lastScanAt, lastError: session.lastError, failureCount: session.failureCount,
      limited: session.limited, watchedDirectories: session.handles.size, warning: session.warning,
    };
  }

  function rescan() {
    if (current && (!current.running || current.inspecting)) request(current, true);
  }

  return { start, stop, dispose, status, refresh, invalidate, rescan };
}

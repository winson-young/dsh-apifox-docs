import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createProjectWatcher } from '../../lib/watch/index.js';
import { createWatchFilter, eventPath, MAX_WATCH_DIRECTORIES } from '../../lib/watch/filter.js';
import { createWatchSchedule, WATCH_DEFAULTS } from '../../lib/watch/debounce.js';

function fakeClock() {
  const timers = new Map();
  let time = 0;
  const clock = {
    now: () => time,
    unrefCalls: 0,
    setTimer(fn, delay) {
      const handle = { unref() { clock.unrefCalls++; } };
      timers.set(handle, { fn, at: time + delay });
      return handle;
    },
    clearTimer: (handle) => timers.delete(handle),
    get timerCount() { return timers.size; },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        const [handle, { at, fn }] = next;
        timers.delete(handle);
        time = at;
        fn();
      }
      time = end;
    },
  };
  return clock;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function until(predicate, message) {
  const end = Date.now() + 8_000;
  while (!predicate()) {
    if (Date.now() >= end) assert.fail(message);
    await wait(10);
  }
}

const owner = 'session-a';

async function fixture(t, options = {}) {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'apifox-watcher-'));
  const projectRoot = await realpath(temporaryDirectory);
  await mkdir(join(projectRoot, 'app'));
  const clock = fakeClock();
  const config = { include: ['app/**/*.php'], exclude: [], watch: true, watchDebounceMs: 10 };
  const handles = new Map();
  const started = [];
  const results = [];
  const stopped = [];
  const invalidated = [];
  const progress = [];
  const watcher = createProjectWatcher({
    ...clock,
    onProgress: (snapshot) => progress.push(snapshot),
    minIntervalMs: 50, maxWaitMs: 25,
    watchImpl(directory, watchOptions, emit) {
      assert.equal(watchOptions.persistent, false);
      const handle = new EventEmitter();
      handle.fire = emit;
      handle.close = () => {
        if (handles.get(directory) === handle) handles.delete(directory);
        handle.emit('close');
      };
      handles.set(directory, handle);
      return handle;
    },
    readConfig: () => config,
    inspect: (context) => {
      started.push(context);
      return options.inspect ? options.inspect(context) : { framework: 'laravel' };
    },
    onResult: async (data, context) => {
      results.push({ data, context });
      await options.onResult?.(data, context);
    },
    onStop: (event) => { stopped.push(event); },
    onInvalidate: async (event) => {
      invalidated.push(event);
      await options.onInvalidate?.(event);
    },
  });
  t.after(async () => {
    watcher.dispose();
    await rm(temporaryDirectory, { recursive: true, force: true });
  });
  const start = () => {
    assert.equal(watcher.start({ projectRoot, owner }), true);
    clock.advance(0);
  };
  return {
    projectRoot, owner, clock, config, watcher, handles, started, results, stopped, invalidated, progress, start,
    status: () => watcher.status(projectRoot, owner),
    async waitWatching() { await until(() => watcher.status(projectRoot, owner).phase === 'watching', '监听未进入空闲状态'); },
  };
}

test('监听过滤按 PHP 路径、祖先目录排除和 Laravel 引导文件判定', () => {
  const filter = createWatchFilter({ include: ['app/**/*.php'], exclude: ['app/private', 'app/**/skip.php'] });
  assert.equal(filter.acceptsFile('app/子目录/Route.php', 'thinkphp'), true);
  assert.equal(filter.acceptsFile('app/.hidden/route.php', 'thinkphp'), false);
  assert.equal(filter.acceptsFile('app/private/nested/route.php', 'thinkphp'), false);
  assert.equal(filter.acceptsFile('app/skip.php', 'thinkphp'), false);
  assert.equal(filter.acceptsFile('app/README.md', 'thinkphp'), false);
  assert.equal(filter.acceptsFile('bootstrap/app.php', 'webman'), false);
  assert.equal(filter.acceptsFile('bootstrap/app.php', 'laravel'), true);
  assert.equal(filter.acceptsFile('Bootstrap/App.php', 'laravel'), sep === '\\');
  assert.equal(createWatchFilter({ exclude: ['bootstrap/app.php'] }).acceptsFile('bootstrap/app.php', 'laravel'), false);
  assert.equal(eventPath('app', Buffer.from('接口.php')), 'app/接口.php');
  assert.equal(eventPath('app', null), undefined);
  assert.equal(eventPath('app', '../else.php'), null);
});

test('持续事件由最大等待截断，扫描间隔仍为硬下限', () => {
  let now = 0;
  const schedule = createWatchSchedule({ now: () => now, minIntervalMs: 60, maxWaitMs: 25 });
  const config = { watchDebounceMs: 10 };
  assert.throws(() => schedule.request(true), /来源无效/);
  assert.equal(schedule.dueIn(), undefined);
  schedule.request('file', config);
  assert.equal(schedule.dueIn(), 10);
  now = 9;
  schedule.request('file', config);
  now = 18;
  schedule.request('file', config);
  assert.equal(schedule.dueIn(), 7);
  now = 25;
  schedule.take();
  now = 26;
  schedule.request('rescan', config);
  assert.equal(schedule.dueIn(), 59);
  now = 85;
  assert.equal(schedule.dueIn(), 0);
  schedule.clear();
  assert.equal(schedule.dueIn(), undefined);
});

test('默认时限从扫描开始计算，冷却期间不重置已结束的防抖', () => {
  const clock = fakeClock();
  const schedule = createWatchSchedule(clock);
  assert.deepEqual(WATCH_DEFAULTS, { debounceMs: 400, minIntervalMs: 2_000, maxWaitMs: 5_000,
    manualCooldownMs: 0, statusGraceMs: 500 });
  schedule.request('initial');
  const token = schedule.take();
  clock.advance(1_000);
  schedule.finish(token, true);
  schedule.request('file');
  clock.advance(900);
  schedule.request('file');
  assert.equal(schedule.dueIn(), 100);
  clock.advance(100);
  const next = schedule.take();
  assert.equal(next.generation, 3);
  assert.equal(schedule.take(), undefined);
  schedule.finish(token, true);
  assert.ok(schedule.isCurrent(next));
  schedule.finish(next, true);
  clock.advance(2_000);
  for (let i = 0; i < 20; i++) {
    schedule.request('file');
    clock.advance(250);
  }
  assert.equal(schedule.dueIn(), 0);
});

test('100 次保存合并为一轮，检查期间的修改仅续扫最后一代', async (t) => {
  const active = deferred();
  let value = 0;
  const f = await fixture(t, { inspect: () => value === 100 ? active.promise : { value } });
  f.start();
  await f.waitWatching();
  const change = () => {
    value++;
    f.handles.get(join(f.projectRoot, 'app')).fire('change', '接口.php');
  };
  for (let i = 0; i < 100; i++) change();
  const dirty = f.status().scan;
  assert.equal(dirty, f.progress.at(-1));
  assert.equal(dirty.phase, 'dirty');
  assert.equal(dirty.lastResultGeneration, 1);
  assert.equal(dirty.outdated, true);
  assert.equal(Date.parse(dirty.nextEligibleAt), 50);
  f.clock.advance(49);
  assert.equal(f.started.length, 1);
  f.clock.advance(1);
  await until(() => f.started.length === 2, '连续保存后未开始检查');
  assert.equal(f.started[1].generation, 101);
  change();
  change();
  assert.equal(f.status().scan.phase, 'scanningDirty');
  assert.equal(f.started[1].signal.aborted, false);
  f.clock.advance(75);
  assert.equal(f.started.length, 2);
  active.resolve({ value: 100 });
  await until(() => f.status().scan.phase === 'dirty', '未安排续扫');
  assert.equal(f.status().scan.lastResultGeneration, 1);
  assert.equal(f.progress.filter((s) => s.phase === 'idle').length, 1);
  f.clock.advance(0);
  await f.waitWatching();
  assert.equal(f.results.at(-1).data.value, 102);
  assert.deepEqual(f.results.map(({ context }) => context.generation), [1, 103]);
  assert.equal(f.status().scan.lastResultGeneration, 103);
  assert.equal(f.status().scan.outdated, false);
  assert.equal(f.status().scan.nextEligibleAt, null);
  f.clock.advance(100);
  assert.equal(f.started.length, 3);
});

test('手动请求跳过间隔，忙时只续扫一次，结果处理完才推送空闲', async (t) => {
  const active = deferred();
  const publishing = deferred();
  const f = await fixture(t, {
    inspect: ({ generation }) => generation === 2 ? active.promise : {},
    onResult: (_data, { generation }) => generation > 1 ? publishing.promise : undefined,
  });
  assert.equal(f.watcher.checkNow(), false);
  f.start();
  await f.waitWatching();
  f.clock.advance(1);
  assert.equal(f.watcher.checkNow(), true);
  assert.equal(f.progress.at(-1).source, 'manual');
  assert.equal(Date.parse(f.status().scan.nextEligibleAt), 1);
  f.clock.advance(0);
  await until(() => f.started.length === 2, '未立即检查');
  assert.equal(f.started[1].source, 'manual');
  for (let i = 0; i < 4; i++) assert.equal(f.watcher.checkNow(), true);
  f.clock.advance(0);
  assert.equal(f.started.length, 2);
  assert.equal(f.started[1].signal.aborted, false);
  active.resolve({});
  await until(() => f.status().scan.phase === 'dirty', '手动续扫未入队');
  f.clock.advance(0);
  await until(() => f.results.length === 2, '未发布最后一次检查');
  assert.equal(f.status().scan.phase, 'scanning');
  assert.equal(f.results[1].context.generation, f.status().scan.generation);
  publishing.resolve();
  await f.waitWatching();
  assert.equal(f.progress.at(-1).phase, 'idle');
  assert.equal(f.progress.at(-1).source, 'manual');
  f.clock.advance(100);
  assert.equal(f.started.length, 3);
});

test('手动加速文件检查仍向同目录订阅者报告进度', () => {
  const clock = fakeClock();
  const schedule = createWatchSchedule(clock);
  schedule.request('file');
  const active = schedule.take();
  schedule.request('manual');
  assert.equal(schedule.snapshot().source, 'file');
  schedule.finish(active, true);
  assert.equal(schedule.dueIn(), 0);
  assert.equal(schedule.take().source, 'file');
  schedule.request('manual');
  schedule.request('file');
  assert.equal(schedule.snapshot().source, 'file');
});

test('目录配置文件立即使旧代次失效，暂停后清空计时器和待执行槽', async (t) => {
  const active = deferred();
  const f = await fixture(t, { inspect: ({ generation }) => generation === 2 ? active.promise : {} });
  f.start();
  await f.waitWatching();
  const root = f.handles.get(f.projectRoot);
  root.fire('change', 'composer.lock');
  assert.equal(f.status().scan.phase, 'idle');
  f.watcher.checkNow();
  f.clock.advance(0);
  await until(() => f.started.length === 2, '未进入扫描');
  root.fire('rename', 'composer.json');
  assert.equal(f.status().scan.source, 'config');
  assert.equal(f.status().scan.lastResultGeneration, null);
  assert.equal(f.started[1].signal.aborted, true);
  active.resolve({});
  await until(() => f.invalidated.length && f.status().scan.phase === 'dirty', '未清理旧结果');
  assert.equal(f.invalidated[0].reason, 'config-file-changed');
  assert.equal(f.results.length, 1);
  assert.equal(f.watcher.stop(owner), true);
  const count = f.progress.length;
  root.fire('change', 'start.php');
  assert.equal(f.watcher.checkNow(), false);
  f.clock.advance(1000);
  assert.equal(f.clock.timerCount, 0);
  assert.equal(f.progress.length, count);
  assert.equal(f.started.length, 2);
});

test('发布期间修改会使旧回调失效，释放后不启动待处理的扫描', async (t) => {
  const publishing = deferred();
  let writes = 0;
  const f = await fixture(t, { async onResult(_data, { isCurrent }) {
    await publishing.promise;
    if (isCurrent()) writes++;
  } });
  f.start();
  await until(() => f.results.length === 1, '未开始发布');
  const { context } = f.results[0];
  assert.equal(context.isCurrent(), true);
  f.handles.get(join(f.projectRoot, 'app')).fire('change', 'route.php');
  assert.equal(context.isCurrent(), false);
  assert.equal(context.signal.aborted, false);
  assert.equal(f.status().scan.phase, 'scanningDirty');
  assert.equal(f.watcher.checkNow(), true);
  f.watcher.dispose();
  const count = f.progress.length;
  assert.equal(context.signal.aborted, true);
  publishing.resolve();
  await until(() => f.stopped.length > 0, '未释放监听');
  context.onQueued(true);
  f.clock.advance(5_000);
  assert.equal(writes, 0);
  assert.equal(f.progress.length, count);
  assert.equal(f.started.length, 1);
  assert.equal(f.clock.timerCount, 0);
});

test('失败保留上次成功快照，手动重试后恢复为最新代次', async (t) => {
  let fail = false;
  const f = await fixture(t, { inspect() { if (fail) throw new Error('failed'); return {}; } });
  f.start();
  await f.waitWatching();
  const first = f.status().scan;
  fail = true;
  f.clock.advance(1);
  f.watcher.checkNow();
  f.clock.advance(0);
  await until(() => f.status().scan.phase === 'failed', '未推送失败状态');
  assert.equal(f.progress.at(-1).outdated, true);
  assert.equal(f.status().scan.lastCompletedAt, first.lastCompletedAt);
  assert.equal(f.status().scan.lastResultGeneration, first.lastResultGeneration);
  fail = false;
  f.watcher.checkNow();
  f.clock.advance(0);
  await f.waitWatching();
  assert.equal(f.status().scan.outdated, false);
  assert.equal(f.status().scan.generation, f.status().scan.lastResultGeneration);
  assert.equal(f.started.length, 3);
});

test('初扫、同会话幂等、其他会话隔离、关闭和卸载', async (t) => {
  const f = await fixture(t);
  f.start();
  await f.waitWatching();
  assert.equal(f.started.length, 1);
  assert.equal(f.watcher.start({ projectRoot: f.projectRoot, owner }), true);
  assert.equal(f.watcher.start({ projectRoot: f.projectRoot, owner: 'other' }), false);
  assert.equal(f.watcher.stop('other'), false);
  assert.equal(f.watcher.invalidate(f.projectRoot, 'other'), false);
  assert.equal(f.watcher.status(f.projectRoot, 'other').projectRoot, undefined);
  assert.equal(f.watcher.status().projectRoot, undefined);
  assert.equal(f.status().lastScanAt, '1970-01-01T00:00:00.000Z');
  const previous = f.handles.get(join(f.projectRoot, 'app'));
  assert.equal(f.watcher.stop(owner), true);
  previous.fire('change', 'route.php');
  assert.equal(f.watcher.stop(owner), false);
  await until(() => f.stopped.length === 1, '未报告停止');
  assert.deepEqual(f.stopped, [{ projectRoot: f.projectRoot, owner, reason: 'stopped' }]);
  assert.equal(f.handles.size, 0);
  assert.equal(f.clock.timerCount, 0);
  assert.ok(f.clock.unrefCalls > 0);
  f.watcher.dispose();
  assert.equal(f.watcher.start({ projectRoot: f.projectRoot, owner }), false);
});

test('无关文件及其他引导文件不调度，目录重命名及匿名事件会补扫', async (t) => {
  const f = await fixture(t);
  const oldFolder = join(f.projectRoot, 'app', 'old');
  const newFolder = join(f.projectRoot, 'app', 'new');
  const app = join(f.projectRoot, 'app');
  const bootstrap = join(f.projectRoot, 'bootstrap');
  await mkdir(oldFolder);
  await mkdir(bootstrap);
  f.start();
  await f.waitWatching();
  f.handles.get(app).fire('change', 'README.md');
  f.handles.get(bootstrap).fire('change', 'other.php');
  f.clock.advance(50);
  assert.equal(f.started.length, 1);
  const old = f.handles.get(oldFolder);
  await rename(oldFolder, newFolder);
  f.handles.get(app).fire('rename', 'old');
  f.handles.get(app).fire('rename', 'new');
  await until(() => f.status().lastEventAt !== null, '未接收目录重命名');
  f.clock.advance(10);
  await until(() => f.results.length === 2, '目录重命名后未扫描');
  await f.waitWatching();
  assert.equal(f.handles.has(oldFolder), false);
  assert.equal(f.handles.has(newFolder), true);
  f.clock.advance(50);
  old.fire('change', 'route.php');
  f.handles.get(newFolder).fire('rename', null);
  f.clock.advance(10);
  await until(() => f.results.length === 3, '匿名事件后未扫描');
  await f.waitWatching();
  assert.equal(f.handles.has(newFolder), true);
  f.clock.advance(50);
  f.handles.get(bootstrap).fire('change', 'app.php');
  f.clock.advance(10);
  await until(() => f.results.length === 4, 'Laravel 引导文件变化后未扫描');
});

test('配置变化清除旧结果且同项目串行，轮询关闭立即取消进行中的结果', async (t) => {
  const duringInspect = deferred();
  const duringPublish = deferred();
  const duringCleanup = deferred();
  let scans = 0;
  let sideEffects = 0;
  const f = await fixture(t, {
    async inspect() {
      if (++scans === 1) await duringInspect.promise;
      return { framework: 'laravel' };
    },
    async onInvalidate() {
      await duringCleanup.promise;
    },
    async onResult(_data, { isCurrent }) {
      await duringPublish.promise;
      if (isCurrent()) sideEffects++;
    },
  });
  f.start();
  await until(() => f.started.length === 1, '首次扫描未开始');
  f.config.include.push('config/**/*.php');
  assert.equal(f.watcher.refresh(), true);
  assert.equal(f.started[0].signal.aborted, true);
  assert.deepEqual(f.started[0].config.include, ['app/**/*.php']);
  f.clock.advance(100);
  assert.equal(scans, 1);
  duringInspect.resolve();
  await until(() => f.invalidated.length === 1, '配置变更未清理旧结果');
  await wait(15);
  f.clock.advance(0);
  assert.equal(scans, 1);
  duringCleanup.resolve();
  await until(() => f.results.length === 1, '配置变更后无扫描结果');
  assert.equal(f.invalidated[0].reason, 'config-changed');
  assert.equal(f.results[0].context.isCurrent(), true);
  f.config.watch = false;
  f.clock.advance(900);
  assert.equal(f.handles.size, 0);
  assert.equal(f.results[0].context.signal.aborted, true);
  assert.equal(f.results[0].context.isCurrent(), false);
  duringPublish.resolve();
  await until(() => f.stopped.length === 1, '未报告配置关闭');
  assert.equal(f.stopped[0].reason, 'disabled');
  assert.equal(sideEffects, 0);
});

test('显式要求下一轮扫描，失败摘要不会回显异常原文', async (t) => {
  let tries = 0;
  const f = await fixture(t, { inspect() {
    if (++tries === 1) throw new Error('secret text');
    return {};
  } });
  f.start();
  await until(() => f.status().phase === 'degraded', '扫描失败未反映到状态');
  assert.equal(f.status().failureCount, 1);
  assert.doesNotMatch(f.status().lastError, /secret text/);
  assert.equal(f.watcher.invalidate(f.projectRoot, owner), true);
  f.clock.advance(49);
  assert.equal(f.started.length, 1);
  f.clock.advance(1);
  await f.waitWatching();
  assert.equal(f.status().lastError, null);
  assert.equal(f.status().failureCount, 0);
});

test('目录数达到上限时公开降级状态并保持有限的监听句柄', async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < MAX_WATCH_DIRECTORIES; i += 50) {
    await Promise.all(Array.from({ length: Math.min(50, MAX_WATCH_DIRECTORIES - i) }, (_, j) => mkdir(join(f.projectRoot, 'app', String(i + j)))));
  }
  f.start();
  await until(() => f.results.length === 1, '达到目录上限后未完成初扫');
  assert.equal(f.status().phase, 'degraded');
  assert.equal(f.status().limited, true);
  assert.equal(f.status().watchedDirectories, MAX_WATCH_DIRECTORIES);
  assert.match(f.status().warning, /资源上限/);
});

test('Git HEAD 切换即使没有 PHP 事件也会清理旧结果和补扫', async (t) => {
  const f = await fixture(t);
  const gitDir = join(f.projectRoot, '.git');
  await mkdir(gitDir);
  const head = join(gitDir, 'HEAD');
  await writeFile(head, 'ref: refs/heads/one\n');
  f.start();
  await f.waitWatching();
  await writeFile(head, 'ref: refs/heads/two\n');
  f.clock.advance(1000);
  await until(() => f.invalidated.length === 1, '未检测到 Git 分支切换');
  assert.equal(f.status().scan.source, 'git');
  assert.equal(f.status().scan.lastResultGeneration, null);
  assert.equal(f.status().scan.outdated, true);
  f.clock.advance(0);
  await until(() => f.results.length === 2, 'Git 分支切换后未重新扫描');
  assert.equal(f.invalidated[0].reason, 'branch-changed');
  assert.equal(f.status().lastEventAt, null);
});

test('等待共享解析资源期间不计入扫描超时，取得名额后恢复计时', async (t) => {
  const active = deferred();
  const f = await fixture(t, { inspect: ({ onQueued }) => { onQueued(true); return active.promise; } });
  f.start();
  await until(() => f.started.length === 1, '尚未进入等待队列');
  assert.equal(f.status().scan.phase, 'queued');
  assert.equal(f.status().scan.queueReason, 'scan-limit');
  f.clock.advance(30_000);
  assert.equal(f.started[0].signal.aborted, false);
  f.started[0].onQueued(false);
  assert.equal(f.status().scan.phase, 'scanning');
  assert.equal(f.status().scan.queueReason, null);
  f.clock.advance(15_000);
  assert.equal(f.started[0].signal.aborted, true);
  assert.equal(f.status().failureCount, 1);
  active.resolve();
});

test('扫描软超时会取消旧扫描，等它结束后重试', async (t) => {
  const active = deferred();
  const f = await fixture(t, { inspect: () => active.promise });
  f.start();
  await until(() => f.started.length === 1, '扫描未开始');
  f.clock.advance(15_000);
  assert.equal(f.started[0].signal.aborted, true);
  assert.equal(f.status().failureCount, 1);
  assert.match(f.status().lastError, /15 秒/);
  f.clock.advance(15_000);
  assert.equal(f.started.length, 1);
  assert.equal(f.status().failureCount, 1);
  active.resolve({});
  await until(() => {
    f.clock.advance(0);
    return f.started.length === 2;
  }, '超时扫描退出后未重试');
});

test('三次连续失败自动停止且错误仅所属会话和项目可见', async (t) => {
  const f = await fixture(t, { inspect() { throw new Error('internal error'); } });
  f.start();
  await until(() => f.status().failureCount === 1, '第一次失败未记录');
  f.clock.advance(50);
  await until(() => f.status().failureCount === 2, '第二次失败未记录');
  f.clock.advance(50);
  await until(() => f.stopped.length === 1, '三次失败后未停止');
  assert.equal(f.stopped[0].reason, 'failed');
  assert.equal(f.status().failureCount, 3);
  assert.equal(f.status().phase, 'stopped');
  assert.equal(f.handles.size, 0);
  assert.equal(f.watcher.status(f.projectRoot, 'other').lastError, null);
  assert.equal(f.watcher.status(join(f.projectRoot, 'other'), owner).lastError, null);
});

test('轮询发现根目录换 inode 时释放句柄并保留所属会话的失败状态', async (t) => {
  const f = await fixture(t);
  f.start();
  await f.waitWatching();
  const replacement = await mkdtemp(join(tmpdir(), 'apifox-watcher-moved-'));
  t.after(() => rm(replacement, { recursive: true, force: true }));
  await rename(f.projectRoot, join(replacement, 'project'));
  await mkdir(f.projectRoot);
  f.clock.advance(1000);
  await until(() => f.stopped.length === 1, '项目根被替换但监听未停止');
  assert.equal(f.stopped[0].reason, 'root-unavailable');
  assert.equal(f.status().phase, 'stopped');
  assert.match(f.status().lastError, /被替换/);
  assert.equal(f.handles.size, 0);
});

test('原生监听识别当前平台的 PHP 文件写入', async (t) => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'apifox-watcher-native-'));
  const projectRoot = await realpath(temporaryDirectory);
  await mkdir(join(projectRoot, 'app'));
  let results = 0;
  const watcher = createProjectWatcher({
    readConfig: () => ({ include: ['app/**/*.php'], exclude: [], watchDebounceMs: 10 }),
    inspect: () => ({ framework: 'thinkphp' }),
    onResult: () => { results++; },
    minIntervalMs: 0,
  });
  t.after(async () => {
    watcher.dispose();
    await rm(temporaryDirectory, { recursive: true, force: true });
  });
  assert.equal(watcher.start({ projectRoot, owner }), true);
  await until(() => results === 1, '原生监听未完成初扫');
  await writeFile(join(projectRoot, 'app', 'native.php'), '<?php');
  await until(() => results >= 2, '原生监听未收到 PHP 文件事件');
  assert.ok(watcher.status(projectRoot, owner).lastEventAt);
});

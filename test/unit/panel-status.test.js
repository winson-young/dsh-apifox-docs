import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { panelStatus } from '../../lib/auto/panel.js';
import { registerHost } from '../../lib/index.js';

const project = { id: 1, name: 'Demo', source: 'directory', localRoot: 'api' };
const context = { project, connected: true };
const state = { phase: 'watching', projectId: 1, revision: 'v1', root: 'api',
  counts: { changed: 0, pending: 5, unpublished: 5 }, lastCheckedAt: '2026-10-01T01:00:00.000Z' };

test('目录识别、初始化和扫描期间不会误报未绑定或沿用旧发布动作', () => {
  const cases = [
    [{ phase: 'unbound' }, {}, 'unbound', 'bind'],
    [{ phase: 'unbound' }, { code: 'ROOT_REQUIRED' }, 'select', 'selectRoot'],
    [{ phase: 'unbound' }, { code: 'NO_PROJECT' }, 'error', 'refresh'],
    [{ phase: 'unbound' }, context, 'loading'],
    [{ phase: 'discovering' }, context, 'loading'],
    [{ phase: 'initializing' }, context, 'initializing'],
    [{ phase: 'queued' }, context, 'queued'],
    [{ ...state, phase: 'waiting' }, context, 'queued'],
    [{ ...state, counts: undefined }, context, 'checking'],
    [{ ...state, scan: { phase: 'queued' } }, context, 'queued'],
    [{ ...state, phase: 'paused' }, context, 'paused', 'resumeWatch'],
    [{ ...state, phase: 'error', code: 'NO_ENDPOINTS' }, context, 'error', 'retry'],
    [{ ...state, phase: 'error', code: 'DISABLED' }, context, 'error', 'settings'],
    [{ ...state, phase: 'newPhase' }, context, 'error', 'refresh'],
    [{ ...state, scan: { phase: 'failed', outdated: true } }, context, 'error', 'checkNow'],
    ...['dirty', 'scanning', 'scanningDirty'].map((phase) => [{ ...state, scan: { phase } }, context, 'checking']),
  ];
  for (const [input, ctx, key, action = null] of cases) {
    const view = panelStatus(input, ctx);
    assert.deepEqual([view.statusKey, view.primaryAction], [key, action], JSON.stringify(input));
    assert.ok(!view.secondaryActions.includes('publishPlan'));
  }
});

test('日常变化优先于首次发布，保留统一计数、上次检查时间和原始作业', () => {
  const initial = panelStatus(state, context);
  assert.equal(initial.statusKey, 'unpublished');
  assert.equal(initial.primaryAction, 'publishPlan');
  assert.equal(initial.lastScan, state.lastCheckedAt);
  assert.equal(initial.error, null);
  assert.deepEqual(initial.project, project);
  const counts = { changed: 2, unpublished: 5, pending: 7 };
  const mixed = panelStatus({ ...state, counts, job: { phase: 'completed' } }, context);
  assert.equal(mixed.statusKey, 'changes');
  assert.equal(mixed.primaryAction, 'review');
  assert.equal(mixed.counts, counts);
  assert.equal(mixed.activeJob, null);
  assert.equal(mixed.job.phase, 'completed');
  const job = { jobId: 'job', phase: 'running', total: 5, succeeded: 1, failed: 1 };
  const failures = [{ id: 'GET /example', code: 'TIMEOUT' }];
  const active = panelStatus({ ...state, job: { ...job, failures } }, context);
  assert.equal(active.statusKey, 'uploading');
  assert.equal(active.primaryAction, 'progress');
  assert.deepEqual(active.activeJob, job);
  assert.equal(active.job.failures, failures);
  const partial = panelStatus({ ...state, counts, job: { ...job, phase: 'partial', failures } }, context);
  assert.equal(partial.statusKey, 'changes');
  assert.equal(partial.primaryAction, 'review');
  assert.equal(partial.activeJob, null);
  const clean = panelStatus({ ...state, counts: { changed: 0, unpublished: 0, pending: 0 } }, context);
  assert.equal(clean.statusKey, 'clean');
  assert.equal(clean.primaryAction, 'review');
});

test('连接失效或目标已不可用时保留本地检查和查看入口', () => {
  for (const [code, action] of [['TOKEN_MISSING', 'settings'], ['AUTH_FAILED', 'settings'], ['NETWORK', 'refresh'],
    ['TIMEOUT', 'refresh'], ['PROJECT_NOT_AVAILABLE', 'change']]) {
    const view = panelStatus(state, { project, connected: code === 'PROJECT_NOT_AVAILABLE', code });
    assert.deepEqual(view.error, { code });
    assert.equal(view.primaryAction, action);
    assert.ok(view.secondaryActions.includes('checkNow'));
    assert.ok(view.secondaryActions.includes('review'));
    assert.ok(!view.secondaryActions.includes('publishPlan'));
    assert.equal(view.counts, state.counts);
  }
});

test('真实 RPC 回执读取当前目录与连接缓存，轮询不拉取项目列表', async (t) => {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-panel-'));
  const cwd = join(storageHome, 'workspace');
  const effects = [];
  t.after(async () => {
    for (const dispose of effects.reverse()) await dispose?.();
    await rm(storageHome, { recursive: true, force: true, maxRetries: 3 });
  });
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), join(cwd, 'api'), { recursive: true });
  let dispatch, requests = 0;
  const ctx = { effect(fn) { effects.push(fn()); }, inject(_, fn) { fn(ctx); },
    tools: { register() {} }, connection: { rpc: { handle(_, fn) { dispatch = fn; return () => {}; } } },
    sessions: { get: () => undefined, list: () => [] },
    sessionPersistence: { stat: async (id) => ({ header: { id, cwd } }) },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } } };
  registerHost(ctx, { accessToken: 'fixture-only', watch: false }, { storageHome, inventoryReader: null, async listProjects() {
    if (++requests === 2) throw Object.assign(new Error(), { code: 'NETWORK' });
    return { projects: [{ id: 1, name: 'Demo' }, { id: 2, name: 'Other' }] };
  } });
  const call = async (method, args) => (await dispatch(method, { sessionId: 'main', ...args },
    AbortSignal.timeout(5000), { principal: { kind: 'owner' } })).value;
  const poll = () => call('autoStatus');
  assert.equal((await poll()).statusKey, 'unbound');
  assert.equal(requests, 0);
  const saved = await call('bind', { mode: 'directory', revision: null, projectId: 1, previousProjectId: null });
  assert.ok(saved.bindingSaved);
  let ready;
  for (let i = 0; i < 200; i++) {
    ready = await poll();
    assert.notEqual(ready.statusKey, 'unbound');
    if (ready.statusKey === 'unpublished') break;
    await delay(25);
  }
  assert.equal(ready.statusKey, 'unpublished');
  assert.deepEqual(ready.project, project);
  assert.equal(ready.bindingRevision, saved.binding.revision);
  assert.equal(ready.directoryRevision, saved.directoryBinding.revision);
  assert.equal(Object.hasOwn(ready, 'pending'), false);
  assert.doesNotMatch(JSON.stringify(ready), /fixture-only|Other|workspaceRoot|canonicalRoot|rootKey/);
  const args = { projectId: 1, revision: ready.revision };
  assert.equal((await call('checkNow', args)).statusKey, 'checking');
  const paused = await call('pauseWatch', args);
  assert.equal(paused.primaryAction, 'resumeWatch');
  assert.equal(paused.bindingRevision, paused.revision);
  assert.equal((await call('resumeWatch', { ...args, revision: paused.revision })).statusKey, 'loading');
  assert.equal(requests, 1);
  await call('refresh');
  const offline = await poll();
  assert.equal(offline.statusKey, 'disconnected');
  assert.deepEqual(offline.error, { code: 'NETWORK' });
  assert.deepEqual(offline.project, project);
  assert.equal(requests, 2);
  await call('refresh');
  const override = await call('bind', { mode: 'session-override', projectId: 2, previousProjectId: 1,
    revision: offline.bindingRevision });
  assert.ok(override.bindingSaved);
  const stale = await call('checkNow', args);
  assert.deepEqual(stale.error, { code: 'BINDING_CHANGED' });
  assert.equal(stale.primaryAction, 'refresh');
  assert.deepEqual(stale.project, { ...project, id: 2, name: 'Other', source: 'session-override' });
  assert.equal(stale.bindingRevision, override.binding.revision);
  assert.equal(stale.directoryRevision, saved.directoryBinding.revision);
  assert.equal(requests, 3);
});

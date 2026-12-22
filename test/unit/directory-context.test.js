import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { registerHost } from '../../lib/index.js';
import { resolveStoragePaths } from '../../lib/config.js';

async function fixture(t, { multi = false, inventoryReader = null } = {}) {
  const storageHome = await mkdtemp(join(tmpdir(), 'directory-context-'));
  const cwd = join(storageHome, 'workspace');
  const effects = [], events = new Map(), tools = new Map();
  const fetchImpl = t.mock.fn(async () => { throw new Error('测试不应上传'); });
  let dispatch;
  const ctx = {
    effect(fn) { effects.push(fn()); },
    inject(_, fn) { fn(ctx); },
    on(event, fn) { events.set(event, fn); },
    tools: { register(tool) { tools.set(tool.name, tool); } },
    connection: { rpc: { handle(_, fn) { dispatch = fn; return () => {}; } } },
    sessions: { list: () => [], get: () => undefined },
    sessionPersistence: { stat: async (id) => ({ header: { id, cwd } }) },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } },
  };
  async function unload() {
    for (const dispose of effects.splice(0).reverse()) await dispose();
  }
  t.after(async () => {
    await unload();
    await rm(storageHome, { recursive: true, force: true, maxRetries: 3 });
    assert.equal(fetchImpl.mock.callCount(), 0);
  });
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), join(cwd, 'api'), { recursive: true });
  if (multi) await cp(new URL('../fixtures/laravel-basic/', import.meta.url), join(cwd, 'admin'), { recursive: true });
  const load = () => registerHost(ctx, { accessToken: 'fixture-only', watch: false }, {
    storageHome, inventoryReader, syncOptions: { fetchImpl },
    listProjects: async () => ({ projects: [{ id: 7, name: '商城' }, { id: 8, name: '后台' }] }),
  });
  load();
  const session = (id) => ({ header: { id, cwd } });
  const open = (id) => events.get('session/created')(session(id));
  const close = (id) => events.get('session/disposed')(session(id));
  async function bindingFiles() {
    const dir = join(resolveStoragePaths(storageHome).baselineDir, 'project-bindings');
    return Promise.all((await readdir(dir)).map(async (name) => {
      const { ino, mtimeNs } = await stat(join(dir, name), { bigint: true });
      return { name, ino, mtimeNs };
    }));
  }
  const tool = (id, name, args = {}) => tools.get('apifox_docs_' + name).execute(args, {
    agent: { session: session(id) }, signal: new AbortController().signal,
  });
  async function call(sessionId, method = 'overview', args = {}) {
    const result = await dispatch(method, { sessionId, ...args }, new AbortController().signal, { principal: { kind: 'owner' } });
    assert.equal(result.ok, true);
    return result.value;
  }
  function bind(id, { binding, candidateId }, projectId, mode = 'directory') {
    return call(id, 'bind', { mode, projectId, candidateId, previousProjectId: binding?.id ?? null, revision: binding?.revision ?? null });
  }
  async function ready(id, projectId) {
    const deadline = Date.now() + 10000;
    let state;
    do {
      state = await call(id, 'autoStatus');
      if (state.phase === 'ready' && state.projectId === projectId) return state;
      if (state.phase === 'error') break;
      await delay(25);
    } while (Date.now() < deadline);
    assert.fail(`${id} 未就绪 ${JSON.stringify(state)}`);
  }
  return { call, bind, ready, tool, open, close, bindingFiles, async reload() { await unload(); load(); } };
}

test('单个 PHP 子目录绑定一次，新开三个会话都继承同一绑定并自动初始化', async (t) => {
  const { call, bind, ready, open, bindingFiles } = await fixture(t);
  const initial = await call('first');
  assert.equal(initial.binding, null);
  assert.equal(initial.candidateId, initial.candidates[0].id);
  const saved = await bind('first', initial, 7);
  assert.equal(saved.bindingSaved, true);
  assert.equal(saved.binding.localRoot, 'api');
  assert.equal(saved.binding.source, 'directory');
  assert.ok(saved.binding.revision);
  const baseline = await ready('first', 7);
  assert.equal(baseline.counts.unpublished, 4);
  const files = await bindingFiles();
  assert.equal(files.length, 1);
  await Promise.all(['a', 'b', 'c'].map(async (id) => {
    await open(id);
    const view = await call(id);
    assert.deepEqual(view.binding, saved.binding);
    assert.deepEqual(view.directoryBinding, saved.directoryBinding);
    assert.deepEqual((await ready(id, 7)).counts, baseline.counts);
  }));
  assert.deepEqual(await bindingFiles(), files);
});

test('临时覆盖只影响发起会话，主动恢复或重载宿主后使用目录默认值', async (t) => {
  const { call, bind, ready, tool, open, close, reload } = await fixture(t);
  const saved = await bind('a', await call('a'), 7);
  await ready('a', 7);
  const temporary = await bind('a', saved, 8, 'session-override');
  assert.equal(temporary.binding.source, 'session-override');
  assert.equal(temporary.binding.id, 8);
  assert.equal(temporary.directoryBinding.id, 7);
  assert.deepEqual(temporary.directoryBinding, saved.directoryBinding);
  await ready('a', 8);
  assert.equal((await tool('a', 'status')).projectId, 8);
  assert.deepEqual((await call('b', 'refresh')).binding, saved.binding);
  assert.equal((await tool('b', 'status')).projectId, 7);
  assert.equal((await bind('a', temporary, null)).code, 'BINDING_CHANGED');
  const restored = await bind('a', temporary, null, 'restore');
  assert.deepEqual(restored.binding, saved.binding);
  await ready('a', 7);
  assert.equal((await bind('a', restored, 8, 'session-override')).binding.id, 8);
  await ready('a', 8);
  await close('a');
  await open('a');
  const reopened = await call('a');
  assert.deepEqual(reopened.binding, saved.binding);
  await ready('a', 7);
  assert.equal((await bind('a', reopened, 8, 'session-override')).binding.id, 8);
  await ready('a', 8);
  await reload();
  assert.deepEqual((await call('a')).binding, saved.binding);
  await ready('a', 7);
});

test('另一会话清除目录后旧计划失效，重绑同一项目也不接受旧版本', async (t) => {
  const { call, bind, ready } = await fixture(t);
  const saved = await bind('a', await call('a'), 7);
  await ready('a', 7);
  const other = await call('b');
  assert.deepEqual(other.binding, saved.binding);
  await ready('b', 7);
  const { plan } = await call('a', 'publishPlan', { projectId: 7 });
  assert.equal(plan.total, 3);
  assert.equal(plan.partialExcluded, 1, '未核实远端时排除只能部分解析的路径');
  const cleared = await bind('b', other, null);
  assert.equal(cleared.bindingSaved, true);
  assert.equal(cleared.binding, null);
  assert.equal(cleared.directoryBinding, null);
  const confirm = await call('a', 'publishConfirm', { projectId: 7, planId: plan.planId });
  assert.equal(confirm.code, 'PLAN_CHANGED');
  assert.equal((await call('a')).binding, null);
  assert.equal((await call('c')).binding, null);
  const fresh = await bind('b', cleared, 7);
  assert.notEqual(fresh.binding.revision, saved.binding.revision);
  assert.equal((await bind('a', saved, 8)).code, 'BINDING_CHANGED');
  assert.deepEqual((await call('a')).binding, fresh.binding);
  await ready('a', 7);
});

test('两个 PHP 子目录独立选根、计数和发布，工具显式 root 不改变当前目录', async (t) => {
  const { call, bind, ready, tool } = await fixture(t, { multi: true, inventoryReader: async () => new Map() });
  const view = await call('a');
  assert.equal(view.candidateId, null);
  assert.equal(view.binding, null);
  assert.equal((await bind('a', view, 7)).code, 'ROOT_REQUIRED');
  const select = (id, root) => call(id, 'selectRoot', { candidateId: view.candidates.find((c) => c.root === root).id });
  const api = await bind('a', await select('a', 'api'), 7);
  assert.equal(api.binding.localRoot, 'api');
  assert.equal((await ready('a', 7)).counts.unpublished, 4);
  assert.equal((await tool('a', 'status', { root: 'admin' })).projectId, null);
  const admin = await select('a', 'admin');
  assert.equal(admin.binding, null);
  const saved = await bind('a', admin, 8);
  assert.equal(saved.binding.localRoot, 'admin');
  assert.equal((await ready('a', 8)).counts.unpublished, 5);
  const other = await call('b');
  assert.equal(other.candidateId, null);
  // 每次显式选根会改变会话版本，跨会话比较共享的目录版本。
  assert.deepEqual((await select('b', 'api')).directoryBinding, api.directoryBinding);
  await ready('b', 7);
  for (const [id, projectId, root, total] of [['a', 8, 'admin', 5], ['b', 7, 'api', 4]]) {
    const { plan } = await call(id, 'publishPlan', { projectId });
    assert.deepEqual([plan.projectId, plan.root, plan.total], [projectId, root, total]);
    assert.equal(plan.partialCount, 1);
  }
  const status = await tool('a', 'status', { root: 'api' });
  assert.equal(status.projectId, 7);
  const preview = await tool('a', 'sync', { root: 'api', endpointIds: ['GET /v2/assets'], confirm: true, dryRun: true });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.projectId, 7);
  assert.equal((await tool('a', 'status')).projectId, 8);
  assert.equal((await tool('a', 'scan')).framework, 'laravel');
  assert.deepEqual((await call('a')).binding, saved.binding);
  assert.deepEqual((await select('a', 'api')).directoryBinding, api.directoryBinding);
  assert.equal((await ready('a', 7)).counts.unpublished, 4);
});

test('解除后推荐上次使用的项目，历史按当前会话与目录隔离，重开后可查', async (t) => {
  const { call, bind, ready, tool, reload } = await fixture(t);
  const id = 'history-owner';
  const initial = await call(id);
  const saved = await bind(id, initial, 7);
  const state = await ready(id, 7);
  const target = { projectId: 7, revision: saved.binding.revision, scopeKey: state.scopeKey };
  const change = { action: 'ignore', endpointIds: ['GET /v2/assets'] };
  const result = await tool(id, 'baseline', change);
  assert.equal(result.changed, 1);
  await ready(id, 7);
  const list = await call(id, 'historyList', target);
  assert.equal(list.total, 1, JSON.stringify(list));
  assert.equal(list.rows[0].kind, 'ignore');
  assert.equal(list.rows[0].operationId, result.operationId);
  assert.equal((await tool(id, 'history', { action: 'list' })).total, 1);
  assert.equal((await call(id, 'historyList', { ...target, scopeKey: '0'.repeat(24) })).code, 'PLAN_CHANGED');
  await call('other');
  await ready('other', 7);
  assert.equal((await call('other', 'historyDetail', { ...target, operationId: result.operationId })).code, 'HISTORY_NOT_FOUND');
  assert.equal((await call(id, 'historyClear', target)).ok, false);
  await reload();
  await call(id);
  await ready(id, 7);
  const detail = await call(id, 'historyDetail', { ...target, operationId: result.operationId });
  assert.equal(detail.operation.items[0].path, '/v2/assets');
  assert.equal((await call(id, 'historyClear', { ...target, confirm: true })).ok, true);
  assert.equal((await call(id, 'historyList', target)).total, 0);
  assert.equal((await tool(id, 'baseline', { ...change, action: 'unignore' })).changed, 1);
  const unbound = await bind(id, await call(id), null);
  assert.equal(unbound.binding, null);
  const match = await call(id, 'recommend', { candidateId: initial.candidateId });
  assert.equal(match.selectedDefault, 7, JSON.stringify(match));
  assert.equal((await call(id)).binding, null);
  assert.equal((await call(id, 'historyList', target)).ok, false);
});

import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { registerHost } from '../../lib/index.js';

const id = 'GET /v2/fleet/status';
const prefix = '/v2/fleet';
const general = '业务';
const fleet = '业务/车队';
const archive = '业务/归档';

// Use the registered tool and panel RPC, not the underlying mapping store.
async function fixture(t, failOnce = false) {
  const storageHome = await mkdtemp(join(tmpdir(), 'mapping-flows-'));
  const cwd = join(storageHome, 'workspace');
  const cleanups = [];
  t.after(async () => {
    for (const dispose of cleanups.reverse()) await dispose();
    await rm(storageHome, { recursive: true, force: true, maxRetries: 3 });
  });
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), join(cwd, 'api'), { recursive: true });
  const rows = new Map([['GET /other/fleet', fleet], ['GET /other/archive', archive]]);
  const inventoryReader = t.mock.fn(async () => new Map(rows));
  const sent = [];
  async function upload(_, request) {
    const { paths } = JSON.parse(JSON.parse(request.body).input);
    const [[url, methods]] = Object.entries(paths);
    const [[method, op]] = Object.entries(methods);
    const key = method.toUpperCase() + ' ' + url;
    const path = op['x-apifox-folder'];
    sent.push({ id: key, path });
    if (failOnce && key === id) {
      failOnce = false;
      return Response.json({ data: { counters: { endpointFailed: 1 }, errors: [] } });
    }
    rows.set(key, path);
    return Response.json({ data: { counters: { endpointCreated: 1 }, errors: [] } });
  }
  t.mock.method(globalThis, 'fetch', upload);
  const tools = new Map();
  let dispatch;
  const ctx = {
    effect(fn) { cleanups.push(fn()); },
    inject(deps, fn) { fn(ctx); },
    tools: { register(tool) { tools.set(tool.name, tool); } },
    connection: { rpc: { handle(path, fn) { dispatch = fn; return () => {}; } } },
    sessions: { list: () => [], get: () => undefined },
    sessionPersistence: { stat: async id => ({ header: { id, cwd } }) },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } },
  };
  registerHost(ctx, { accessToken: 'fixture-only', watch: false }, {
    storageHome, listProjects: async () => ({ projects: [{ id: 7, name: 'test' }] }),
    inventoryReader, syncOptions: { batchSize: 1, fetchImpl: upload },
  });
  const exec = { signal: new AbortController().signal, agent: { session: { header: { id: 'one', cwd } } } };
  const tool = (name, args) => tools.get('apifox_docs_' + name).execute(args, exec);
  const call = async (method, args) => {
    const reply = await dispatch(method, { sessionId: 'one', projectId: 7, ...args }, exec.signal, { principal: { kind: 'owner' } });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.value;
  };
  async function until(check) {
    const deadline = Date.now() + 10000;
    let status;
    do {
      status = await call('autoStatus');
      if (check(status)) return status;
      await delay(25);
    } while (Date.now() < deadline);
    assert.fail(JSON.stringify(status));
  }
  assert.ok((await call('bind', { mode: 'directory', revision: null, previousProjectId: null })).bindingSaved);
  const { revision, scopeKey } = await until(s => s.phase === 'ready');
  const scoped = (method, args) => call(method, { revision, scopeKey, ...args });
  const parent = await tool('folder_mappings', { action: 'add', mappingRevision: 'empty', prefix: '/v2', path: general });
  assert.ok(parent.ok, parent.code);
  const reads = inventoryReader.mock.callCount();
  const listed = await scoped('folderMappings', { action: 'list' });
  assert.equal(listed.mappingRevision, parent.mappingRevision);
  assert.deepEqual(listed.mappings, [{ prefix: '/v2', path: general }]);
  assert.equal(inventoryReader.mock.callCount(), reads);
  const added = await scoped('folderMappings', { action: 'add', mappingRevision: parent.mappingRevision, prefix, path: fleet });
  assert.ok(added.ok, added.code);
  return { call, scoped, tool, rows, sent, until, mappingRevision: added.mappingRevision };
}

async function workbench(scoped) {
  const list = await scoped('changeList', { kind: 'unpublished', refresh: true });
  const { version, folder } = list.items.find(row => row.id === id);
  const expectedVersion = list.version;
  const prepared = await scoped('changePrepare', { action: 'sync', expectedVersion, selected: [{ id, version }] });
  assert.ok(prepared.ok, prepared.code);
  return { folder, plan: prepared.plan, commit: () => scoped('changeCommit', { expectedVersion, planId: prepared.plan.planId }) };
}

function checkMapping(plan, path) {
  const item = plan.folderEditor.items.find(row => row.id === id);
  assert.equal(item.source, 'mapping');
  assert.equal(item.path, path);
}

test('管理规则跨入口生效：改动会阻断工作台和首发的旧计划，目录失效时不能退到短前缀', async t => {
  const { call, scoped, tool, rows, sent, mappingRevision } = await fixture(t);
  const preview = () => tool('sync', { endpointIds: [id], confirm: true, previewFolders: true });
  checkMapping(await preview(), fleet);
  const desk = await workbench(scoped);
  assert.deepEqual(desk.folder, { source: 'mapping', path: fleet });
  checkMapping(desk.plan, fleet);
  const list = () => scoped('changeList', { kind: 'unpublished', knownVersion: desk.plan.version });
  assert.ok((await list()).unchanged);
  const { plan } = await call('publishPlan');
  checkMapping(plan, fleet);

  const edited = await tool('folder_mappings', { action: 'edit', mappingRevision, originalPrefix: prefix, prefix, path: archive });
  assert.ok(edited.ok, edited.code);
  const pending = await list();
  assert.notEqual(pending.version, desk.plan.version);
  assert.equal(pending.items.find(row => row.id === id).folder, undefined);
  assert.equal((await desk.commit()).code, 'PLAN_CHANGED');
  assert.equal((await call('publishConfirm', { planId: plan.planId })).code, 'PLAN_CHANGED');
  checkMapping(await preview(), archive);
  const refreshed = await workbench(scoped);
  assert.deepEqual(refreshed.folder, { source: 'mapping', path: archive });
  checkMapping(refreshed.plan, archive);
  checkMapping((await call('publishPlan')).plan, archive);

  rows.delete('GET /other/archive');
  const conflict = await workbench(scoped);
  for (const target of [await preview(), conflict.plan, (await call('publishPlan')).plan]) {
    assert.ok(target.rootIds.includes(id));
    assert.ok(target.conflictIds.includes(id));
  }
  assert.equal((await conflict.commit()).code, 'ROOT_CONFIRM_REQUIRED');
  assert.equal((await tool('sync', { endpointIds: [id], confirm: true })).code, 'ROOT_CONFIRM_REQUIRED');
  assert.deepEqual(sent, []);
});

test('工具按新规则发送，管理端改动规则后再同步已有接口仍保留原目录', async t => {
  const { tool, scoped, sent, mappingRevision, until } = await fixture(t);
  const sync = () => tool('sync', { endpointIds: [id], confirm: true });
  assert.equal((await sync()).succeededCount, 1);
  await until(s => s.phase === 'ready');
  const edited = await scoped('folderMappings', { action: 'edit', mappingRevision, originalPrefix: prefix, prefix, path: archive });
  assert.ok(edited.ok, edited.code);
  assert.equal((await sync()).succeededCount, 1);
  await until(s => s.phase === 'ready');
  assert.deepEqual(sent, [{ id, path: fleet }, { id, path: fleet }]);
});

test('首发失败后删除具体规则，旧重试计划失效；重新预览仅重发失败项并使用剩余规则', async t => {
  const { call, scoped, sent, until, mappingRevision } = await fixture(t, true);
  const { plan } = await call('publishPlan');
  checkMapping(plan, fleet);
  assert.ok((await call('publishConfirm', { planId: plan.planId })).ok);
  await until(s => s.job?.phase === 'partial');
  assert.deepEqual(sent.filter(item => item.id === id), [{ id, path: fleet }]);
  const count = sent.length;
  const retry = async () => (await call('publishPlan', { retry: true })).plan;
  const stale = await retry();
  checkMapping(stale, fleet);
  const removed = await scoped('folderMappings', { action: 'remove', mappingRevision, prefix });
  assert.ok(removed.ok, removed.code);
  assert.equal((await call('publishConfirm', { planId: stale.planId })).code, 'PLAN_CHANGED');
  const fresh = await retry();
  assert.equal(fresh.total, 1);
  checkMapping(fresh, general);
  assert.ok((await call('publishConfirm', { planId: fresh.planId })).ok);
  await until(s => s.job?.phase === 'completed');
  assert.deepEqual(sent.slice(count), [{ id, path: general }]);
});

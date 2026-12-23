import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scanScope } from '../../lib/auto/initialize.js';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';
import { createWorkbench } from '../../lib/changes/service.js';
import { snapshot } from '../../lib/ledger.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';

const route = (path, summary = '') => ({ path, id: `GET ${path}`, method: 'GET', confidence: 'certain', summary, params: [], responses: [] });

async function fixture(t) {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'quick-sync-')));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const config = { projectId: 7, projectName: '示例', branchId: 8, git: null, accessToken: 'fixture-token' };
  const identity = await resolveBaselineIdentity(workspace, config);
  const endpoints = ['/added', '/failed', '/ignored', '/initial', '/synced'].map((path) => route(path));
  endpoints.push(route('/modified', '新描述'), { ...route('/uncertain'), confidence: 'uncertain' });
  const scan = { projectRoot: workspace, adapter: 'php', framework: 'laravel', sourceComplete: true, complete: true, endpoints };
  const baseline = createBaseline(identity, scan);
  baseline.meta.hasPublished = true;
  baseline.meta.scanScope = scanScope(scan, config);
  baseline.meta.initialIds = ['GET /initial'];
  for (const item of [route('/removed'), route('/modified', '原描述'), route('/synced')]) {
    const { fingerprint, contract } = snapshot(item);
    baseline.confirmations[item.id] = { fingerprint, contract, confirmedAt: baseline.createdAt };
  }
  baseline.ignores['GET /ignored'] = { fingerprint: snapshot(route('/ignored')).fingerprint, ignoredAt: baseline.createdAt };
  baseline.attempts['GET /failed'] = { fingerprint: snapshot(route('/failed')).fingerprint, at: baseline.createdAt, code: 'IMPORT_FAILED' };
  await withBaseline(identity, { storageHome: workspace }, ({ save }) => save(baseline));
  const scope = { key: identity.key, projectId: 7, root: '.', signal: new AbortController().signal };
  const binding = { revision: 1, id: 7, workspaceRoot: workspace, localRoot: '.' };
  const auto = () => ({ scopeFor: () => scope, snapshotFor: () => scan, refresh() {},
    autoStatus: () => ({ revision: binding.revision, phase: 'ready' }) });
  const launch = t.mock.fn(() => ({ ok: true }));
  let time = 100;
  const workbench = createWorkbench({ auto, now: () => time, storageHome: workspace, localConfig: () => config,
    projects: { getBinding: () => binding }, scans: { request: () => structuredClone(scan), invalidate() {} },
    publisher: { busy: () => false, launch, context: () => ({ workspace, root: scope.root, scope, config, signal: scope.signal }) },
    remote: { resolveRemote: t.mock.fn() },
  });
  const call = (method, args = {}) => workbench.request(method, { sessionId: 'a', projectId: 7, revision: 1, scopeKey: scope.key, ...args }, workspace);
  const list = await call('changeList', { kind: 'catalog', limit: 1 });
  const context = { scopeKey: list.scopeKey, expectedVersion: list.version };
  const prepare = (args = { action: 'sync', selected: list.safeSelection }) => call('changePrepare', { ...context, ...args });
  const commit = (plan, args) => call('changeCommit', { ...context, planId: plan.planId, ...args });
  return { call, prepare, commit, list, endpoints, config, binding, launch, advance: (ms) => { time += ms; },
    read: async () => (await readBaseline(identity, { storageHome: workspace })).baseline };
}

test('跨页默认选择仅新增与修改，排除八类状态，显式取消后按实际选择生成摘要', async (t) => {
  const { prepare, list, launch } = await fixture(t);
  assert.equal(list.items.length, 1);
  const { plan } = await prepare();
  assert.deepEqual(plan.items, [{ id: 'GET /added', kind: 'added' }, { id: 'GET /modified', kind: 'modified' }]);
  assert.equal(plan.remoteCheck, 'unavailable');
  assert.deepEqual(plan.rootIds, plan.ids);
  assert.deepEqual(plan.summary, { added: 1, modified: 1, unpublished: 0, failed: 0, removed: 0 });
  assert.deepEqual(plan.excluded, { added: 0, modified: 0, removed: 1, unpublished: 1, synced: 1, failed: 1, ignored: 1, uncertain: 1 });
  assert.equal(plan.expiresAt, 300100);
  assert.equal(plan.branchId, 8);
  assert.doesNotMatch(JSON.stringify(plan), /fixture-token/);
  const only = await prepare({ action: 'sync', selected: [{ ...list.safeSelection[0], kind: 'removed' }] });
  assert.deepEqual(only.plan.items, [{ id: 'GET /added', kind: 'added' }]);
  assert.equal(only.plan.excluded.modified, 1);
  assert.equal(launch.mock.callCount(), 0);
});

test('同路径默认选择 POST，手动选择 GET 有效，同时提交两种方法时整次拒绝', async (t) => {
  const { call, endpoints, launch } = await fixture(t);
  endpoints.push({ ...route('/added'), id: 'POST /added', method: 'POST' });
  const { items, safeSelection, version } = await call('changeList', { kind: 'added', refresh: true });
  assert.deepEqual(safeSelection.map(({ id }) => id), ['POST /added', 'GET /modified']);
  const [get] = items;
  const [post] = get.variants;
  const sync = selected => call('changePrepare', { action: 'sync', selected, expectedVersion: version });
  assert.deepEqual((await sync([get])).plan.ids, ['GET /added']);
  assert.equal((await sync([get, { ...post, path: '/fake' }, safeSelection[1]])).code, 'INVALID_TARGET');
  assert.equal(launch.mock.callCount(), 0);
});

test('首次项仅显式加入，删除不能混入同步，重复选择和越权操作不可准备', async (t) => {
  const { call, prepare, launch } = await fixture(t);
  const { items: [initial] } = await call('changeList', { kind: 'unpublished' });
  const { items: [removed] } = await call('changeList', { kind: 'removed' });
  const sync = (selected) => prepare({ action: 'sync', selected });
  assert.equal((await sync([initial])).plan.summary.unpublished, 1);
  assert.deepEqual((await sync([initial, { ...removed, canSync: true }])).conflicts, [removed.id]);
  assert.equal((await sync([initial, initial])).code, 'INVALID_TARGET');
  assert.equal((await prepare({ action: 'delete', selected: [initial] })).code, 'PLAN_CHANGED');
  assert.equal((await sync([])).code, 'INVALID_TARGET');
  assert.equal((await prepare({ intent: 'sync-safe' })).code, 'INVALID_TARGET');
  assert.equal((await prepare({ intent: 'sync-selected', selected: [initial] })).code, 'INVALID_TARGET');
  assert.equal(launch.mock.callCount(), 0);
});

test('未选项变化使新预览过期，已有确认仅检查原版本和选中内容', async (t) => {
  const { prepare, commit, endpoints, launch } = await fixture(t);
  const { plan } = await prepare();
  endpoints.push(route('/other'));
  assert.equal((await prepare()).code, 'PLAN_CHANGED');
  assert.equal((await commit(plan, { expectedVersion: 'other' })).code, 'PLAN_CHANGED');
  assert.ok((await commit(plan, { confirmRoot: true })).ok);
  assert.equal(launch.mock.calls[0].arguments[2].confirmRoot, true);
  assert.deepEqual(launch.mock.calls[0].arguments[2].endpointIds, ['GET /added', 'GET /modified']);
});

test('其他会话无法消费计划，同一计划并发确认只启动一次', async (t) => {
  const { prepare, commit, launch } = await fixture(t);
  const { plan } = await prepare();
  assert.equal((await commit(plan, { sessionId: 'b' })).code, 'PLAN_CHANGED');
  const replies = await Promise.all([commit(plan, { confirmRoot: true }), commit(plan, { confirmRoot: true })]);
  assert.equal(replies.filter((reply) => reply.ok).length, 1);
  assert.equal(launch.mock.callCount(), 1);
  assert.deepEqual(launch.mock.calls[0].arguments[2].endpointIds, plan.ids);
});

test('计划过期、作用域或绑定变化、替换令牌均拒绝，选择内容变化返回具体冲突', async (t) => {
  const { prepare, commit, list, advance, launch, endpoints, binding, config } = await fixture(t);
  const selected = { action: 'sync', selected: list.safeSelection };
  assert.equal((await prepare({ ...selected, scopeKey: undefined })).code, 'PLAN_CHANGED');
  assert.equal((await prepare({ ...selected, expectedVersion: undefined })).code, 'PLAN_CHANGED');
  assert.equal((await prepare({ ...selected, scopeKey: 'x' })).code, 'PLAN_CHANGED');
  assert.equal((await prepare({ ...selected, expectedVersion: 'x' })).code, 'PLAN_CHANGED');
  const expired = await prepare();
  advance(300000);
  assert.equal((await commit(expired.plan)).code, 'PLAN_CHANGED');
  const rebound = await prepare();
  binding.revision++;
  assert.equal((await commit(rebound.plan, { revision: 2 })).code, 'PLAN_CHANGED');
  binding.revision--;
  const rotated = await prepare();
  config.accessToken = 'rotated';
  assert.equal((await commit(rotated.plan)).code, 'PLAN_CHANGED');
  const editing = await prepare();
  endpoints[0].summary = '再次更改';
  assert.deepEqual((await commit(editing.plan)).conflicts, ['GET /added']);
  assert.deepEqual((await prepare(selected)).conflicts, ['GET /added']);
  assert.equal(launch.mock.callCount(), 0);
});

test('忽略原因仅从预览计划写入，拒绝超长或带控制符的输入', async (t) => {
  const { list, prepare, commit, read, launch } = await fixture(t);
  const ignore = (reason) => prepare({ action: 'ignore', selected: list.safeSelection, reason });
  for (const invalid of ['x'.repeat(201), 'a\nb', false]) assert.equal((await ignore(invalid)).code, 'INVALID_TARGET');
  const { plan } = await ignore('  暂不发布  ');
  assert.ok((await commit(plan, { reason: '不应写入' })).ok);
  const baseline = await read();
  for (const id of plan.ids) assert.equal(baseline.ignores[id].reason, '暂不发布');
  assert.equal(launch.mock.callCount(), 0);
});

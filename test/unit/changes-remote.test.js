import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanScope } from '../../lib/auto/initialize.js';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';
import { createWorkbench } from '../../lib/changes/service.js';
import { createHistory } from '../../lib/history/service.js';
import { snapshot } from '../../lib/ledger.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';
import { resolveRemote, deleteRemote } from '../../lib/changes/remote.js';

const config = { projectId: 1, branchId: 2, moduleId: 3, targetEndpointFolderId: 4, accessToken: 'mock' };
const row = { id: 9, method: 'get', path: '/x', moduleId: 3, folderId: 4 };
const ids = ['GET /x'];
function mock(t) {
  const state = { calls: [], detail: row, first: { ...row, id: 8, method: 'post' }, total: 2, success: true };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    state.calls.push({ url, ...options });
    if (options.method === 'DELETE') return state.response ? state.response() : Response.json({ success: state.success });
    if (url.endsWith('/9')) return Response.json({ success: true, data: state.detail });
    const page = Number(new URL(url).searchParams.get('page'));
    return Response.json({ success: true, data: [page === 1 ? state.first : row],
      meta: { page, total: state.total, nextPage: page === 1 ? 2 : null } });
  });
  return state;
}

test('delete only the exact verified ID after checking all pages twice', async t => {
  const state = mock(t);
  const [item] = await resolveRemote(config, ids);
  assert.equal(item.remoteId, 9);
  assert.equal(await deleteRemote(config, item), true);
  assert.deepEqual(state.calls.map(c => c.method), [...Array(6).fill('GET'), 'DELETE']);
  assert.equal(state.calls.at(-1).url, 'https://api.apifox.com/api/v1/projects/1/http-apis/9');
  assert.ok(state.calls.every(c => c.headers['X-Branch-Id'] === '2' && c.redirect === 'error'));
});

test('refuse ambiguous, incomplete or mismatched targets', async t => {
  const state = mock(t);
  const mismatch = { code: 'REMOTE_MISMATCH' };
  for (const change of [{ moduleId: 5 }, { targetEndpointFolderId: 6 }]) {
    await assert.rejects(resolveRemote({ ...config, ...change }, ids), mismatch);
  }
  state.total = 3;
  await assert.rejects(resolveRemote(config, ids), { code: 'DELETE_UNAVAILABLE' });
  state.total = 2;
  state.first = { ...row, id: 8 };
  await assert.rejects(resolveRemote(config, ids), mismatch);
  assert.ok(state.calls.every(c => c.method === 'GET'));
});

test('changed detail, changed branch, cancellation and failed deletion do not settle', async t => {
  const state = mock(t);
  const [item] = await resolveRemote(config, ids);
  await assert.rejects(deleteRemote({ ...config, branchId: 7 }, item), { code: 'REMOTE_MISMATCH' });
  state.detail = { ...row, updatedAt: 1 };
  await assert.rejects(deleteRemote(config, item), { code: 'REMOTE_MISMATCH' });
  state.detail = row;
  await assert.rejects(deleteRemote(config, item, AbortSignal.abort()), { code: 'DELETE_UNAVAILABLE' });
  assert.ok(state.calls.every(c => c.method === 'GET'));
  state.success = false;
  await assert.rejects(deleteRemote(config, item), { code: 'DELETE_FAILED' });
});

test('删除时断线、模糊响应和服务错误都需核实，明确拒绝才记作失败', async t => {
  const state = mock(t);
  const [item] = await resolveRemote(config, ids);
  for (const response of [() => { throw new Error('disconnect'); }, () => Response.json({}),
    () => new Response(null, { status: 503 }), () => new Response(null, { status: 408 })]) {
    state.response = response;
    await assert.rejects(deleteRemote(config, item), { code: 'DELETE_UNCONFIRMED' });
  }
  state.response = () => new Response(null, { status: 403 });
  await assert.rejects(deleteRemote(config, item), { code: 'DELETE_FAILED' });
});

async function workbench(t, remove, { history, paths = [row.path] } = {}) {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'apifox-delete-')));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const target = { ...config, git: null };
  const identity = await resolveBaselineIdentity(workspace, target);
  const scan = { projectRoot: workspace, adapter: 'php', framework: 'laravel', endpoints: [], sourceComplete: true, complete: true };
  const routes = paths.map(path => ({ id: `GET ${path}`, method: 'GET', path, confidence: 'certain' }));
  const baseline = createBaseline(identity, scan);
  baseline.meta.initialIds = routes.map(route => route.id);
  baseline.meta.scanScope = scanScope(scan, target);
  for (const route of routes) {
    baseline.endpoints[route.id] = snapshot(route);
    const { fingerprint, contract } = baseline.endpoints[route.id];
    baseline.confirmations[route.id] = { fingerprint, contract, confirmedAt: baseline.createdAt };
  }
  await withBaseline(identity, { storageHome: workspace }, ({ save }) => save(baseline));
  const scope = { key: identity.key, root: '.', projectId: config.projectId, signal: new AbortController().signal };
  const service = createWorkbench({
    auto: () => ({ scopeFor: () => scope, snapshotFor: () => scan, refresh() {},
      autoStatus: () => ({ phase: 'ready', revision: 1 }) }),
    projects: { getBinding: () => ({ workspaceRoot: workspace, revision: 1, id: config.projectId, localRoot: scope.root }) },
    history: history ?? createHistory({ storageHome: workspace }),
    publisher: { busy: () => false, context: (_id, _project, _root, signal) => ({ workspace, scope, ...scope, config: target, signal }) },
    localConfig: () => target, scans: { request: () => structuredClone(scan), invalidate() {} }, storageHome: workspace,
    remote: { resolveRemote: (_, selected) => selected.map((id, i) => ({ id, remoteId: 9 + i, version: 'fixed' })), deleteRemote: remove },
  });
  const call = (method, args, signal) => service.request(method, { sessionId: 'test', projectId: config.projectId, revision: 1, scopeKey: scope.key, ...args }, workspace, signal);
  const read = async () => (await readBaseline(identity, { storageHome: workspace })).baseline;
  const list = (kind = 'all') => call('changeList', { refresh: true, kind });
  const commit = async ({ items, version: expectedVersion }, action = 'delete', signal) => {
    const selected = items.map(({ id, version }) => ({ id, version }));
    const preview = await call('changePrepare', { expectedVersion, action, selected });
    assert.ok(preview.ok, JSON.stringify(preview));
    return call('changeCommit', { expectedVersion, planId: preview.plan.planId }, signal);
  };
  return { list, commit, read, route: routes[0], scan, identity, workspace };
}

test('删除最后一个接口失败保留确认，仅能显式重试删除，成功后清理历史并保留已发布标记', async t => {
  let calls = 0;
  const { list, commit, read, route, scan } = await workbench(t, () => ++calls === 2);
  const before = await list();
  assert.equal(before.counts.total, 1);
  assert.equal(before.counts.pending, 1);
  assert.equal(before.counts.removed, 1);
  assert.equal((await commit(before)).code, 'DELETE_FAILED');
  const failure = await read();
  assert.equal(failure.attempts[route.id].fingerprint, `removed:${failure.confirmations[route.id].fingerprint}`);
  const retry = await list();
  assert.equal(retry.counts.failed, 1);
  assert.equal(retry.counts.removed, 0);
  assert.equal(retry.counts.pending, 1);
  assert.equal(retry.counts.safe, 0);
  const [item] = retry.items;
  assert.equal(item.kind, 'failed');
  assert.equal(item.issue, 'deleteFailed');
  assert.equal(item.underlyingKind, 'removed');
  assert.ok(item.canDelete && item.canIgnore && !item.canSync);
  assert.deepEqual((await commit(retry)).deleted, ids);
  const done = await read();
  assert.equal(done.meta.hasPublished, true);
  assert.deepEqual(done.meta.initialIds, []);
  assert.deepEqual(done.attempts, {});
  assert.deepEqual(done.confirmations, {});
  assert.equal((await list()).counts.total, 0);
  scan.endpoints.push(route);
  assert.equal((await list()).counts.added, 1);
});

test('删除预检不可用保留原码，不假称已删除失败，明确重试权限不变', async t => {
  const { commit, list, read, route } = await workbench(t, () => {
    throw Object.assign(new Error(), { code: 'DELETE_UNAVAILABLE' });
  });
  assert.equal((await commit(await list())).code, 'DELETE_UNAVAILABLE');
  assert.equal((await read()).attempts[route.id].code, 'DELETE_UNAVAILABLE');
  const { items: [item], counts } = await list('issues');
  assert.equal(item.issue, 'remoteUnverified');
  assert.equal(counts.failed, 1);
  assert.match(item.reasons.join(), /尚未发起删除/);
  assert.doesNotMatch(item.reasons.join(), /删除失败/);
  assert.ok(item.canDelete && item.canIgnore && !item.canSync);
});

test('删除时远端身份不匹配转为不确定，保留确认并阻止进一步操作', async t => {
  const { commit, list, read, route } = await workbench(t, () => {
    throw Object.assign(new Error(), { code: 'REMOTE_MISMATCH' });
  });
  assert.equal((await commit(await list())).code, 'REMOTE_MISMATCH');
  const { items, counts } = await list();
  assert.equal(counts.uncertain, 1);
  assert.equal(counts.pending, 0);
  assert.equal(counts.failed, 0);
  assert.equal(items[0].issue, 'remoteMismatch');
  assert.ok(!items[0].canDelete && !items[0].canSync && !items[0].canIgnore);
  assert.ok((await read()).confirmations[route.id]);
});

test('重新打开历史后仍可核实断线记录，不重发删除或将同次未知尝试误判为失败', async t => {
  const remove = t.mock.fn(() => { throw Object.assign(new Error(), { code: 'DELETE_UNCONFIRMED' }); });
  const { list, commit, workspace, identity, read } = await workbench(t, remove);
  const { operationId } = await commit(await list());
  const { items: [item] } = await list('issues');
  assert.equal(item.issue, 'remoteUnverified');
  assert.match(item.reasons.join(), /删除结果未确认/);
  assert.ok(!item.canDelete && !item.canSync && !item.canIgnore);
  const history = createHistory({ storageHome: workspace });
  const args = { operationId, sessionId: 'test' };
  const before = await read();
  const { operation } = await history.query('historyDetail', args, identity);
  assert.equal(operation.status, 'uncertain');
  assert.deepEqual(operation.summary, { selected: 1, succeeded: 0, failed: 0, uncertain: 1, skipped: 0 });
  const { verification } = await history.query('historyVerify', args, identity);
  assert.equal(verification.status, 'still-unknown');
  assert.equal(remove.mock.callCount(), 1);
  assert.deepEqual(await read(), before);
});

function recorder(onProgress) {
  const operations = [];
  return { operations, begin(input) {
    const operationId = `00000000-0000-4000-8000-00000000000${operations.length}`;
    const record = { operationId, input, progress: [], finished: [] };
    operations.push(record);
    return { operationId, progress({ items }) { record.progress.push(...items); onProgress?.(); },
      finish(result) { record.finished.push(result); } };
  } };
}

test('忽略与解除只在确认后各记录一次，保留原目标与契约指纹', async t => {
  const history = recorder();
  const { scan, list, commit, route, identity } = await workbench(t, assert.fail, { history });
  scan.endpoints.push({ ...route, summary: '本地契约说明' });
  const initial = await list();
  assert.equal(history.operations.length, 0);
  for (const action of ['ignore', 'unignore']) {
    const result = await commit(action === 'ignore' ? initial : await list('ignored'), action);
    const { input, operationId, finished } = history.operations.at(-1);
    assert.deepEqual(result, { ok: true, changed: 1, operationId });
    assert.equal(input.sessionId, 'test');
    assert.equal(input.scopeKey, identity.key);
    assert.equal(input.kind, action);
    assert.deepEqual(input.target, { projectId: 1, projectName: undefined, branchId: 2, moduleId: 3, branchName: identity.branch });
    assert.deepEqual(input.items, [{ endpointId: route.id, action, underlyingKind: 'modified',
      fingerprintBefore: snapshot(route).fingerprint, fingerprintAfter: snapshot(scan.endpoints[0]).fingerprint }]);
    assert.deepEqual(finished.map(f => f.items), [[{ endpointId: route.id, result: 'success' }]]);
  }
  assert.equal(history.operations.length, 2);
  assert.doesNotMatch(JSON.stringify(history.operations), /mock|本地契约说明|accessToken/);
});

for (const mode of ['failed', 'uncertain', 'cancelled', 'interrupted', 'success']) {
  test(`批量删除历史保留已完成、当前和未执行结果：${mode}`, async t => {
    const controller = new AbortController();
    const history = recorder(() => { if (mode === 'cancelled') controller.abort(); });
    const remove = t.mock.fn((_, { id }) => {
      if (id !== 'GET /b') return true;
      if (mode === 'uncertain') throw new Error('private message');
      if (mode === 'interrupted') controller.abort();
      return mode !== 'failed';
    });
    const { commit, list, read } = await workbench(t, remove, { history, paths: ['/a', '/b', '/c'] });
    const result = await commit(await list(), 'delete', controller.signal);
    assert.equal(history.operations.length, 1);
    const [{ operationId, input, progress, finished }] = history.operations;
    assert.equal(result.operationId, operationId);
    assert.equal(input.kind, 'delete');
    assert.ok(input.items.every(item => item.fingerprintAfter === `removed:${item.fingerprintBefore}`));
    const completed = mode === 'success';
    assert.equal(remove.mock.callCount(), completed ? 3 : mode === 'cancelled' ? 1 : 2);
    assert.equal(finished.length, 1);
    assert.equal(Boolean(finished[0].cancelled), controller.signal.aborted);
    const middle = { interrupted: 'uncertain', cancelled: 'skipped' }[mode] ?? mode;
    assert.deepEqual(finished[0].items.map(item => item.result), ['success', middle, completed ? 'success' : 'skipped']);
    assert.deepEqual(progress, finished[0].items.filter(item => item.result === 'success'));
    assert.doesNotMatch(JSON.stringify(history.operations), /private message|mock|accessToken/);
    if (mode === 'uncertain' || mode === 'failed') {
      const attempt = (await read()).attempts['GET /b'];
      assert.equal(attempt.operationId, operationId);
      assert.equal(attempt.code, mode === 'uncertain' ? 'DELETE_UNCONFIRMED' : 'DELETE_FAILED');
      assert.equal(finished[0].items[1].code, attempt.code);
      assert.equal((await list()).items.find(row => row.id === 'GET /b').canDelete, mode === 'failed');
    }
  });
}

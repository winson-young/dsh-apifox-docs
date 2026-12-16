import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanScope } from '../../lib/auto/initialize.js';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';
import { createWorkbench } from '../../lib/changes/service.js';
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
    if (options.method === 'DELETE') return Response.json({ success: state.success });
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

async function workbench(t, remove) {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'apifox-delete-')));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const target = { ...config, git: null };
  const identity = await resolveBaselineIdentity(workspace, target);
  const scan = { projectRoot: workspace, adapter: 'php', framework: 'laravel', endpoints: [], sourceComplete: true, complete: true };
  const route = { id: ids[0], method: 'GET', path: '/x', confidence: 'certain' };
  const baseline = createBaseline(identity, scan);
  baseline.meta.initialIds = [route.id];
  baseline.meta.scanScope = scanScope(scan, target);
  baseline.endpoints[route.id] = snapshot(route);
  const { fingerprint, contract } = baseline.endpoints[route.id];
  baseline.confirmations[route.id] = { fingerprint, contract, confirmedAt: baseline.createdAt };
  await withBaseline(identity, { storageHome: workspace }, ({ save }) => save(baseline));
  const scope = { key: identity.key, root: '.', projectId: config.projectId, signal: new AbortController().signal };
  const service = createWorkbench({
    auto: () => ({ scopeFor: () => scope, snapshotFor: () => scan, refresh() {},
      autoStatus: () => ({ phase: 'ready', revision: 1 }) }),
    projects: { getBinding: () => ({ workspaceRoot: workspace, revision: 1, id: config.projectId, localRoot: scope.root }) },
    publisher: { busy: () => false, context: () => ({ workspace, scope, ...scope, config: target }) },
    localConfig: () => target, scans: { request: () => structuredClone(scan), invalidate() {} }, storageHome: workspace,
    remote: { resolveRemote: () => [{ id: route.id, remoteId: 9, version: 'fixed' }], deleteRemote: remove },
  });
  const call = (method, args) => service.request(method, { sessionId: 'test', projectId: config.projectId, revision: 1, scopeKey: scope.key, ...args }, workspace);
  const read = async () => (await readBaseline(identity, { storageHome: workspace })).baseline;
  const list = () => call('changeList', { refresh: true });
  const commit = async ({ items: [{ id, version }], version: expectedVersion }) => {
    const preview = await call('changePrepare', { expectedVersion, action: 'delete', selected: [{ id, version }] });
    assert.ok(preview.ok, JSON.stringify(preview));
    return call('changeCommit', { expectedVersion, planId: preview.plan.planId });
  };
  return { list, commit, read, route, scan };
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

test('删除时远端身份不匹配转为不确定，保留确认并阻止进一步操作', async t => {
  const { commit, list, read, route } = await workbench(t, () => {
    throw Object.assign(new Error(), { code: 'REMOTE_MISMATCH' });
  });
  assert.equal((await commit(await list())).code, 'REMOTE_MISMATCH');
  const { items, counts } = await list();
  assert.equal(counts.uncertain, 1);
  assert.equal(counts.pending, 0);
  assert.equal(counts.failed, 0);
  assert.ok(!items[0].canDelete && !items[0].canSync && !items[0].canIgnore);
  assert.ok((await read()).confirmations[route.id]);
});

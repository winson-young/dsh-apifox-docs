import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { scanScope } from '../../lib/auto/initialize.js';
import { createBaseline, readBaseline, withBaseline } from '../../lib/baseline.js';
import { createWorkbench } from '../../lib/changes/service.js';
import { snapshot } from '../../lib/ledger.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';
import { createPublisher } from '../../lib/publish/service.js';

const config = { enabled: true, projectId: 7, branchId: 3, accessToken: 'fixture-only', git: null };
const routes = ['/one', '/two'].map(path => ({
  path, id: `GET ${path}`, method: 'GET', confidence: 'certain', params: [], responses: [],
}));
const ids = routes.map(route => route.id);

async function fixture(t, { removed = false, fetchImpl } = {}) {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'binding-cancel-')));
  const identity = await resolveBaselineIdentity(workspace, config);
  const scan = { projectRoot: workspace, adapter: 'php', framework: 'laravel', endpoints: removed ? [] : routes,
    sourceComplete: true, complete: true };
  const baseline = createBaseline(identity, scan);
  baseline.meta.scanScope = scanScope(scan, config);
  baseline.meta.initialIds = ids;
  for (const route of routes) {
    baseline.endpoints[route.id] = snapshot(route);
    const { fingerprint, contract } = baseline.endpoints[route.id];
    if (removed) baseline.confirmations[route.id] = { fingerprint, contract, confirmedAt: baseline.createdAt };
  }
  await withBaseline(identity, { storageHome: workspace }, ({ save }) => save(baseline));
  const read = async () => (await readBaseline(identity, { storageHome: workspace })).baseline;
  const binding = new AbortController();
  const scope = { key: identity.key, projectId: config.projectId, root: '.', signal: binding.signal };
  const scopeFor = () => binding.signal.aborted ? undefined : scope;
  const refresh = t.mock.fn();
  const projects = { getBinding: () => ({ id: config.projectId, revision: 1, workspaceRoot: workspace, localRoot: '.' }),
    prepare() {} };
  const writes = [];
  const publisher = createPublisher({ projects, readConfig: () => config, scopeFor, refresh, storageHome: workspace,
    syncOptions: { batchSize: 1, fetchImpl }, journal: { write: (_, job) => writes.push(structuredClone(job)) } });
  t.after(async () => {
    await publisher.dispose();
    await rm(workspace, { recursive: true, force: true });
  });
  return { binding, scopeFor, refresh, projects, publisher, workspace, identity, baseline, scan, read, writes };
}

test('上传期间换绑，旧请求晚到不更新进度、不刷新其他会话、不再发送下一批', async t => {
  let requestSignal;
  const fetchImpl = t.mock.fn(async (_, request) => {
    requestSignal = request.signal;
    api.binding.abort();
    return Response.json({ data: { counters: { endpointCreated: 1 }, errors: [] } });
  });
  const api = await fixture(t, { fetchImpl });
  const { publisher, identity, scan, baseline, workspace } = api;
  const ctx = await publisher.context('session', config.projectId, workspace, new AbortController().signal);
  const destinations = new Map(ids.map(id => [id, { source: 'root' }]));
  await publisher.launch('session', ctx, { identity, scan, baseline, plan: { total: ids.length, rootIds: ids },
    endpointIds: ids, destinations, folders: new Map(), confirmRoot: true });
  await t.waitFor(() => assert.equal(publisher.busy(identity.key), false));
  assert.equal(fetchImpl.mock.callCount(), 1, JSON.stringify(api.writes));
  assert.equal(requestSignal.aborted, true);
  assert.equal(api.refresh.mock.callCount(), 0);
  assert.deepEqual(api.writes.map(job => job.phase), ['running']);
  const live = await api.read();
  assert.deepEqual(live.confirmations, {});
  assert.equal(live.attempts[ids[0]].code, 'UNCONFIRMED_BATCH');
  assert.equal(live.attempts[ids[1]], undefined);
});

for (const success of [true, false]) {
  test(`删除期间换绑，迟到的${success ? '成功' : '失败'}不结算也不继续删除`, async t => {
    const { binding, scopeFor, refresh, projects, publisher, workspace, scan, read } = await fixture(t, { removed: true });
    const before = await read();
    const deleteRemote = t.mock.fn(async () => { binding.abort(); return success; });
    const workbench = createWorkbench({ projects, publisher, storageHome: workspace, localConfig: () => config,
      auto: () => ({ scopeFor, refresh, snapshotFor: () => scan, autoStatus: () => ({ phase: 'ready', revision: 1 }) }),
      scans: { request: () => scan, invalidate() {} },
      remote: { deleteRemote, resolveRemote: (_, selected) => selected.map((id, i) => ({ id, remoteId: i + 1 })) },
    });
    const call = (method, args) => workbench.request(method, {
      sessionId: 'session', projectId: config.projectId, revision: 1, scopeKey: scopeFor().key, ...args,
    }, workspace);
    const { items, version: expectedVersion } = await call('changeList', { kind: 'removed' });
    const selected = items.map(({ id, version }) => ({ id, version }));
    const { plan } = await call('changePrepare', { expectedVersion, action: 'delete', selected });
    const result = await call('changeCommit', { expectedVersion, planId: plan.planId });
    assert.deepEqual(result, { ok: false, code: 'PLAN_CHANGED', deleted: [], remaining: plan.ids });
    assert.equal(deleteRemote.mock.callCount(), 1);
    assert.equal(refresh.mock.callCount(), 0);
    assert.deepEqual(await read(), before);
  });
}

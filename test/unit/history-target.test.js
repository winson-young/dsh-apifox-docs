import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBaseline, withBaseline } from '../../lib/baseline.js';
import { resolveSyncConfig } from '../../lib/config.js';
import { createHistoryRequest } from '../../lib/history/request.js';
import { createHistory } from '../../lib/history/service.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';
import { runSync } from '../../lib/sync.js';
import { registerTools } from '../../lib/tools.js';

const endpointId = 'GET /v2/assets';
const sessionId = 'owner';
const config = { ...resolveSyncConfig({ accessToken: 'fixture-only' }, {}), projectId: 7, branchId: 8, moduleId: 9,
  targetEndpointFolderId: 10, targetSchemaFolderId: 11 };
const target = { folderId: 20, schemaFolderId: 21, branchId: 22, moduleId: 23 };

async function fixture(t, { noGit = false } = {}) {
  const storageHome = await mkdtemp(join(tmpdir(), 'history-target-'));
  t.after(() => rm(storageHome, { recursive: true, force: true, maxRetries: 3 }));
  const workspace = join(storageHome, 'workspace');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), workspace, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const git = (...args) => execFileSync('git', args, { cwd: workspace, windowsHide: true,
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  git('init', '--quiet', '--initial-branch=main');
  const local = noGit ? { ...config, git: join(workspace, 'missing-git') } : config;
  const identity = await resolveBaselineIdentity(workspace, local);
  assert.equal(identity.branch, noGit ? undefined : 'main');
  const binding = { workspaceRoot: workspace, localRoot: '.', id: config.projectId, revision: 'revision' };
  const scope = { key: identity.key, projectId: binding.id, root: '.', signal: new AbortController().signal };
  const params = { projectId: binding.id, revision: binding.revision, scopeKey: scope.key };
  const history = createHistory({ storageHome });
  const recover = t.mock.fn(async () => true);
  const snapshot = t.mock.fn();
  const request = createHistoryRequest({ auto: () => ({ scopeFor: () => scope, autoStatus: () => params }),
    projects: { getBinding: async () => binding }, localConfig: () => local, history, inventory: { snapshot },
    publisher: { recover, busy: () => false, forgetHistory() {} } });
  const panel = (method, args) => request(method, { ...params, sessionId, ...args }, workspace);
  const registered = new Map();
  registerTools({ tools: { register: tool => registered.set(tool.name, tool) } }, null, null, null, null, null, assert.fail, assert.fail, {
    historyRequest: (method, args, exec) => request(method, { ...args, ...params, sessionId: exec.id }, workspace),
  });
  const query = (args, id = sessionId) => registered.get('apifox_docs_history').execute(args, { id });
  const fetchImpl = t.mock.fn(async () => { throw new Error('offline'); });
  const upload = args => runSync({ endpointIds: [endpointId], confirm: true, ...args }, config,
    { agent: { session: { header: { cwd: workspace } } } }, { history, storageHome, sessionId, fetchImpl });
  return { storageHome, workspace, binding, git, upload, query, panel, recover, snapshot, fetchImpl };
}

test('同步临时目标的历史按实际上传目标查询，默认目标、其他会话和相邻目标均隔离', async t => {
  const { upload, query, panel, recover, snapshot, fetchImpl, workspace, storageHome } = await fixture(t);
  const { operationId } = await upload(target);
  assert.ok(operationId);
  const list = await query({ action: 'list', ...target });
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].operationId, operationId);
  const actual = await resolveBaselineIdentity(workspace, { projectId: 7, targetEndpointFolderId: 20, targetSchemaFolderId: 21,
    branchId: 22, moduleId: 23 });
  assert.equal(recover.mock.calls.at(-1).arguments[0], actual.key);
  assert.equal((await query({ action: 'summarize', ...target })).uncertainItems, 1);
  assert.equal((await query({ action: 'list' })).total, 0);
  for (const field of Object.keys(target)) {
    assert.equal((await query({ action: 'list', ...target, [field]: 99 })).total, 0);
  }
  const detail = { action: 'detail', operationId, ...target };
  assert.equal((await query(detail, 'another')).code, 'HISTORY_NOT_FOUND');
  assert.equal((await query({ action: 'detail', operationId })).code, 'HISTORY_NOT_FOUND');
  const verify = () => query({ ...detail, action: 'verify' });
  const unknown = await verify();
  assert.equal(unknown.verification.status, 'still-unknown');
  assert.deepEqual(unknown.operation.items[0].destination, { source: 'fixed', folderId: 20 });
  assert.equal(snapshot.mock.callCount(), 0);
  const baseline = createBaseline(actual);
  baseline.confirmations[endpointId] = { operationId, fingerprint: unknown.operation.items[0].fingerprintAfter,
    contract: {}, confirmedAt: baseline.createdAt, remoteMissing: true };
  await withBaseline(actual, { storageHome }, ({ save }) => save(baseline));
  assert.equal((await query(detail)).operation.items[0].remoteMissing, true);
  assert.equal((await verify()).verification.status, 'confirmed');
  assert.equal((await panel('historyClear', { confirm: true })).ok, true);
  assert.equal((await query(detail)).ok, true);
  assert.equal(fetchImpl.mock.callCount(), 1);
});

test('只覆盖指定字段；工具不接收绑定信息，面板不能指定目标或清除临时目标', async t => {
  const { upload, query, panel, binding, git, recover } = await fixture(t);
  const { operationId } = await upload({ folderId: 20 });
  assert.ok(operationId);
  const list = { action: 'list', folderId: 20 };
  assert.equal((await query({ ...list, schemaFolderId: 11, branchId: 8, moduleId: 9 })).rows[0].operationId, operationId);
  for (const args of [{ projectId: 8 }, { sessionId: 'another' }, { scopeKey: 'a'.repeat(24) }, { key: 'raw' },
    { target: {} }, { root: '..' }, { folderId: 0 }, { branchId: -2 }, { moduleId: 2 ** 53 }]) {
    assert.equal((await query({ ...list, ...args })).code, 'INVALID_TARGET');
  }
  assert.equal((await panel('historyList', list)).code, 'INVALID_TARGET');
  for (const args of [list, { targetEndpointFolderId: 20 }, { target: { folderId: 20 } }]) {
    assert.equal((await panel('historyClear', { ...args, confirm: true })).code, 'INVALID_TARGET');
  }
  assert.equal((await query(list)).total, 1);
  const before = recover.mock.callCount();
  binding.id = 8;
  assert.equal((await query(list)).code, 'PLAN_CHANGED');
  binding.id = 7;
  git('symbolic-ref', 'HEAD', 'refs/heads/other');
  assert.equal((await query(list)).code, 'PLAN_CHANGED');
  assert.equal(recover.mock.callCount(), before);
});

test('禁用 Git 时默认目标和临时目标均按路径隔离', async t => {
  const { query, recover } = await fixture(t, { noGit: true });
  assert.equal((await query({ action: 'list' })).ok, true);
  assert.equal((await query({ action: 'list', ...target })).ok, true);
  assert.notEqual(recover.mock.calls[0].arguments[0], recover.mock.calls[1].arguments[0]);
});

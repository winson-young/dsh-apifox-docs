import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { registerProjectRpc, sessionWorkspace } from '../../lib/project-rpc.js';
import { createSessionProjects } from '../../lib/session-projects.js';
import { resolveConfig } from '../../lib/config.js';
import { createSessionPreferences } from '../../lib/session-preferences.js';
import { rootKeyOf } from '../../lib/project-bindings.js';
import { createMatchHistory } from '../../lib/project-match/history.js';
import { withStore } from '../../lib/sqlite.js';

const first = { id: 10, name: '订单' };
const second = { id: 20, name: '库存' };

async function fixture(t) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-directory-'));
  const workspace = join(storageHome, '工作区');
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), workspace, { recursive: true });
  t.after(() => rm(storageHome, { recursive: true, force: true, maxRetries: 3 }));
  let token = 'first-key';
  const catalog = t.mock.fn(async () => ({ projects: token === 'first-key' ? [first, second] : [second] }));
  const connect = () => {
    const service = createSessionProjects({ storageHome, readToken: () => ({ token }), listProjects: catalog });
    t.after(service.dispose);
    return service;
  };
  return { storageHome, workspace, connect, catalog, setToken(value) { token = value; } };
}

test('目录绑定离线恢复，登录账号发生变化后发送前重新检查目录权限', async (t) => {
  const { workspace, connect, catalog, setToken } = await fixture(t);
  const service = connect();
  const target = { moduleId: 4, targetEndpointFolderId: 17, targetSchemaFolderId: 91, overwriteBehavior: 'OVERWRITE_EXISTING' };
  const saved = await service.bind('a', 10, null, workspace, { mode: 'directory', revision: null, target });
  assert.equal(saved.binding.source, 'directory');
  assert.equal(catalog.mock.callCount(), 1);
  service.dispose();
  const next = connect();
  await next.prepare('b', { workspace });
  assert.equal(catalog.mock.callCount(), 1);
  const settings = resolveConfig({ projectId: 10, branchId: 33 }, {});
  const routed = next.routeConfig(settings, 'b');
  assert.equal(routed.projectId, 10);
  for (const [field, value] of Object.entries(target)) assert.equal(routed[field], value);
  assert.equal(routed.branchId, undefined);
  assert.equal(next.routeConfig({ projectId: 10, branchId: 33 }, 'b').branchId, undefined);
  assert.equal(next.routeConfig(settings, 'other').projectId, undefined);
  setToken('another-account');
  await next.prepare('b', { verify: true });
  assert.equal(next.routeConfig({}, 'b', { verify: true }).projectId, undefined);
  assert.equal((await next.overview('b', false, workspace)).binding.available, false);
  setToken(undefined);
  const result = await next.bind('b', null, 10, workspace, { mode: 'directory', revision: saved.binding.revision });
  assert.ok(result.bindingSaved);
  assert.equal(result.binding, null);
});

test('旧目录绑定、会话偏好与推荐历史不读取、不迁移、不改写', async t => {
  const { workspace, storageHome, connect } = await fixture(t);
  const projectRoot = await realpath(workspace);
  const rootKey = rootKeyOf(projectRoot);
  const sessionKey = createHash('sha256').update('main').digest('hex');
  const now = new Date().toISOString();
  const old = [
    ['project-bindings', rootKey, { version: 1, rootKey, projectRoot, workspaceRoot: projectRoot, projectId: 20,
      projectName: second.name, target: null, revision: randomUUID(), createdAt: now, updatedAt: now }],
    ['session-preferences', sessionKey, { version: 1, sessionId: 'main', workspaceRoot: workspace, localRoot: '.',
      paused: true, revision: randomUUID() }],
    ['match-history', rootKey, { projectId: 20, name: second.name, confirmedAt: now, source: 'directory' }],
  ];
  const files = new Map();
  for (const [folder, key, value] of old) {
    const dir = join(storageHome, '.dsh', 'apifox-docs', folder);
    await mkdir(dir, { recursive: true });
    const path = join(dir, key + '.json');
    files.set(path, JSON.stringify(value));
    await writeFile(path, files.get(path));
  }
  const service = connect();
  assert.equal((await service.overview('main', false, workspace)).binding, null);
  assert.equal(await createSessionPreferences(storageHome).read('main'), null);
  assert.equal(await createMatchHistory(storageHome).read(rootKey), undefined);
  const saved = await service.bind('main', 10, null, workspace, { mode: 'directory', revision: null });
  assert.equal(saved.binding.id, 10);
  assert.equal(saved.binding.paused, false);
  assert.deepEqual(await createMatchHistory(storageHome).read(rootKey), { projectId: 10 });
  for (const [path, value] of files) assert.equal(await readFile(path, 'utf8'), value);
});

test('损坏的目录记录不能自动替换', async (t) => {
  const { workspace, storageHome, connect } = await fixture(t);
  const service = connect();
  assert.equal((await service.overview('main', false, workspace)).binding, null);
  await service.bind('main', 20, null, workspace, { mode: 'directory', revision: null });
  const key = (await service.getBinding('main')).rootKey;
  withStore(storageHome, true, db => db.put('project_bindings', key, '{'));
  const broken = await service.overview('main', false, workspace);
  assert.equal(broken.code, 'BINDING_CORRUPT');
  assert.equal(broken.binding, null);
  assert.equal((await service.bind('main', 10, null, workspace, { mode: 'directory', revision: null })).code, 'BINDING_CORRUPT');
  assert.equal(withStore(storageHome, false, db => db.get('project_bindings', key).value), '{');
});

test('会话偏好仅保存本地选项，拒绝覆盖损坏或超限的记录', async t => {
  const { storageHome, workspace } = await fixture(t);
  const prefs = createSessionPreferences(storageHome);
  const state = { workspaceRoot: workspace, localRoot: '.', paused: true, revision: randomUUID() };
  const read = () => withStore(storageHome, false, db => db.get('session_projects', 'main'));
  await prefs.write('main', { ...state, projectId: 10, accessToken: 'secret' });
  assert.deepEqual(JSON.parse(read().value), { version: 1, sessionId: 'main', ...state });
  assert.deepEqual(await createSessionPreferences(storageHome).read('main'), state);
  assert.equal(await prefs.read('other'), null);
  await assert.rejects(prefs.write('main', { ...state, localRoot: '../api' }));
  await assert.rejects(prefs.write('main', { ...state, localRoot: 'x'.repeat(16384) }));
  assert.deepEqual(await prefs.read('main'), state);
  await prefs.write('main', null);
  assert.equal(await prefs.read('main'), null);
  for (const value of ['{', ' '.repeat(16385), JSON.stringify({ version: 1, sessionId: 'other', ...state })]) {
    withStore(storageHome, true, db => db.put('session_projects', 'main', value));
    await assert.rejects(prefs.read('main'));
    await assert.rejects(prefs.write('main', state));
    await assert.rejects(prefs.write('main', null));
    assert.equal(read().value, value);
  }
});

test('其他会话改绑时保留临时目标，恢复后沿用最新目录默认项目', async (t) => {
  const { workspace, connect } = await fixture(t);
  const service = connect();
  const saved = await service.bind('a', 10, null, workspace, { mode: 'directory', revision: null, target: { branchId: 15 } });
  const revision = saved.binding.revision;
  const temporary = await service.bind('a', 20, 10, workspace, { mode: 'session-override', revision });
  const oldScope = await service.toolConfig({}, 'a', workspace, '.', false);
  assert.equal(oldScope.branchId, undefined);
  assert.equal(oldScope.projectId, 20);
  const unlinked = await service.bind('b', null, 10, workspace, { mode: 'directory', revision });
  assert.ok(unlinked.bindingSaved);
  assert.equal(service.directoryRevision('a'), null);
  assert.equal((await service.getBinding('a')).id, 20);
  const rebound = await service.bind('b', 10, null, workspace, { mode: 'directory', revision: null });
  assert.equal(service.directoryRevision('a'), rebound.directoryBinding.revision);
  assert.equal(oldScope.bindingSignal.aborted, false);
  const result = await service.bind('a', null, 20, workspace, { mode: 'restore', revision: temporary.binding.revision });
  assert.equal(oldScope.bindingSignal.aborted, true);
  assert.deepEqual(result.binding, rebound.binding);
});

test('暂停仅属于该会话，重启不失效，过期版本不能恢复监听', async (t) => {
  const { workspace, connect } = await fixture(t);
  const service = connect();
  const { binding } = await service.bind('main', 10, null, workspace, { mode: 'directory', revision: null });
  assert.deepEqual(await Promise.all([
    service.setPaused('main', 10, binding.revision, true),
    service.setPaused('main', 10, binding.revision, false),
  ]), [true, false]);
  const paused = await service.getBinding('main');
  service.dispose();
  const next = connect();
  await next.prepare('main', { workspace });
  await next.prepare('other', { workspace });
  assert.deepEqual(await next.getBinding('main'), paused);
  assert.equal((await next.getBinding('other')).paused, false);
  const changed = await next.bind('other', 20, 10, workspace, { mode: 'directory', revision: binding.revision });
  assert.ok(changed.bindingSaved);
  const fresh = await next.getBinding('main');
  assert.equal(fresh.id, 20);
  assert.equal(fresh.paused, true);
  assert.equal(await next.setPaused('main', 20, paused.revision, false), false);
  assert.equal(await next.setPaused('main', 20, fresh.revision, false), true);
});

test('project RPC is owner-only and limits writes to existing main sessions', async () => {
  const observed = [];
  const transitions = [];
  let dispatch;
  const ctx = {
    connection: { rpc: {
      handle(channel, handler) {
        assert.equal(channel, '/apifox-docs');
        dispatch = handler;
      },
    } },
    sessionQuery: {
      async observeSession(id, options) {
        assert.equal(options.projectionMode, 'none');
        observed.push(id);
        if (id === 'unknown') throw new Error('missing');
        return { header: { id, cwd: tmpdir(), origin: id === 'child' ? 'subagent' : 'user' }, [Symbol.dispose]() {} };
      },
    },
  };
  registerProjectRpc(ctx, {
    overview: () => ({ ok: true }),
    bind: (...args) => { transitions.push(args); return { bindingSaved: true }; },
  });
  const attempt = (sessionId, kind = 'owner', projectId = 10) => dispatch('bind',
    { sessionId, projectId, previousProjectId: null, mode: 'directory', revision: null }, undefined, { principal: { kind } });
  assert.equal((await attempt('main', 'guest')).value.code, 'ACCESS_DENIED');
  assert.equal((await attempt('main', 'owner', 0)).value.code, 'INVALID_TARGET');
  assert.equal((await attempt('child')).value.code, 'SESSION_UNAVAILABLE');
  assert.equal((await attempt('unknown')).value.code, 'SESSION_UNAVAILABLE');
  assert.equal((await attempt('main')).value.bindingSaved, true);
  assert.deepEqual(observed, ['child', 'unknown', 'main']);
  assert.deepEqual(transitions.map((args) => args.slice(0, 4)), [['main', 10, null, tmpdir()]]);
});

test('auto RPC accepts scoped IDs only and derives the workspace from the session header', async () => {
  const calls = [];
  const released = [];
  let invoke;
  const ctx = {
    connection: { rpc: { handle: (_channel, handler) => { invoke = (method, args) => handler(method, args, undefined, { principal: { kind: 'owner' } }); } } },
    sessionQuery: { async observeSession(id) {
      const header = { id, cwd: id === 'missing-cwd' ? undefined : tmpdir(), delegationDepth: id === 'delegated' ? 1 : 0 };
      return { header, [Symbol.dispose]: () => released.push(id) };
    } },
  };
  const call = (method) => (...args) => { calls.push([method, ...args]); return { phase: 'waiting' }; };
  registerProjectRpc(ctx, { autoStatus: call('autoStatus'), retry: call('retry'), overview: call('overview'), bind: call('bind'), setPaused: call('pause') });
  assert.equal(await sessionWorkspace(ctx, 'missing-cwd'), null);
  assert.equal(await sessionWorkspace(ctx, 'delegated'), null);
  const args = { sessionId: 'main', projectId: 10, candidateId: 'a'.repeat(24) };
  assert.equal((await invoke('autoStatus', {})).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('retry', { ...args, projectId: -1 })).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('selectRoot', { ...args, candidateId: '../root' })).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('autoStatus', args)).value.phase, 'waiting');
  await invoke('retry', args);
  await invoke('selectRoot', args);
  assert.equal((await invoke('bind', { ...args, previousProjectId: null, revision: null })).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('bind', { ...args, previousProjectId: null, mode: 'directory' })).value.code, 'INVALID_TARGET');
  await invoke('bind', { ...args, previousProjectId: null, mode: 'directory', revision: null, workspaceRoot: '/bogus' });
  assert.deepEqual(calls, [['autoStatus', 'main'], ['retry', 'main', 10], ['overview', 'main', false, tmpdir(), args.candidateId],
    ['bind', 'main', 10, null, tmpdir(), { candidateId: args.candidateId, revision: null, mode: 'directory', target: undefined }]]);
  assert.deepEqual(released, ['missing-cwd', 'delegated', 'main', 'main', 'main', 'main']);
  const revision = '11223344-5566-4789-8123-123456789abc';
  assert.equal((await invoke('resumeWatch', args)).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('pauseWatch', { ...args, revision, projectId: 0 })).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('pauseWatch', { ...args, revision, paused: false })).value.phase, 'waiting');
  await invoke('resumeWatch', { ...args, revision, paused: true });
  assert.deepEqual(calls.slice(4), [['pause', 'main', 10, revision, true], ['pause', 'main', 10, revision, false]]);
});

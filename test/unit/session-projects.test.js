import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { registerProjectRpc, sessionWorkspace } from '../../lib/project-rpc.js';
import { createSessionProjectStore, createSessionProjects } from '../../lib/session-projects.js';

const first = { id: 10, name: '订单' };
const second = { id: 20, name: '库存' };

function assertBinding(actual, expected) {
  const { revision, ...fields } = actual;
  assert.match(revision, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  assert.deepEqual(fields, { paused: false, ...expected });
}

test('bindings survive restart and route each session independently without using a global fallback', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-bindings-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  let token = 'first-key';
  let calls = 0;
  const connect = () => createSessionProjects({
    readToken: () => ({ token, ...(token ? { tokenSource: 'config' } : {}) }),
    listProjects: async () => { calls++; return { projects: token === 'first-key' ? [first, second] : [second] }; },
    store: createSessionProjectStore(home),
  });
  const service = connect();
  const [a, b] = await Promise.all([service.bind('session-a', 10, null), service.bind('session-b', 20, null)]);
  assert.equal(calls, 1);
  assertBinding(a.binding, { ...first, available: true });
  assertBinding(b.binding, { ...second, available: true });
  assert.equal((await service.bind('session-b', 10, null)).code, 'BINDING_CHANGED');
  service.dispose();

  const reopened = connect();
  t.after(reopened.dispose);
  await reopened.prepare('session-a');
  assert.equal(calls, 1, 'offline modes do not load the catalog');
  await Promise.all([reopened.prepare('session-a', { verify: true }), reopened.prepare('session-b', { verify: true })]);
  const oldConfig = { projectId: 10, branchId: 30, moduleId: 40, enabled: true };
  assert.deepEqual(reopened.routeConfig(oldConfig, 'session-a'), { ...oldConfig, projectName: first.name, projectBindingUnavailable: false });
  assert.deepEqual(reopened.routeConfig(oldConfig, 'session-b'), { enabled: true, projectId: 20, projectName: second.name, projectBindingUnavailable: false });
  assert.equal(reopened.routeConfig(oldConfig, 'session-c').projectId, undefined);

  token = 'other-account';
  await reopened.prepare('session-a', { verify: true });
  assert.equal(reopened.routeConfig(oldConfig, 'session-a', { verify: true }).projectId, undefined);
  assert.equal(reopened.routeConfig(oldConfig, 'session-b', { verify: true }).projectId, 20);
  assert.equal((await reopened.overview('session-a')).binding.available, false);
  assert.equal((await reopened.bind('session-c', 10, null)).code, 'PROJECT_NOT_AVAILABLE');

  token = undefined;
  const unbound = await reopened.bind('session-a', null, 10);
  assert.equal(unbound.bindingSaved, true);
  assert.equal(unbound.binding, null);
  assert.equal(await createSessionProjectStore(home).read('session-a'), null);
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
    { sessionId, projectId, previousProjectId: null }, undefined, { principal: { kind } });
  assert.equal((await attempt('main', 'guest')).value.code, 'ACCESS_DENIED');
  assert.equal((await attempt('main', 'owner', 0)).value.code, 'INVALID_TARGET');
  assert.equal((await attempt('child')).value.code, 'SESSION_UNAVAILABLE');
  assert.equal((await attempt('unknown')).value.code, 'SESSION_UNAVAILABLE');
  assert.equal((await attempt('main')).value.bindingSaved, true);
  assert.deepEqual(observed, ['child', 'unknown', 'main']);
  assert.deepEqual(transitions, [['main', 10, null, tmpdir()]]);
});

test('v1 bindings upgrade after root selection and recover independently of damaged files or credentials', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-recovery-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const workspace = join(home, '工作区');
  await mkdir(join(workspace, 'apps', '订单'), { recursive: true });
  const dir = join(home, '.dsh', 'apifox-docs', 'session-projects');
  const file = (id) => join(dir, createHash('sha256').update(id).digest('hex') + '.json');
  const store = createSessionProjectStore(home);
  assert.deepEqual(await store.listSessionIds(), []);
  await store.write('old', first);
  assert.equal(JSON.parse(await readFile(file('old'), 'utf8')).version, 1);
  await store.write('active', { ...second, workspaceRoot: workspace, localRoot: '.' });
  await writeFile(file('damaged'), '{');
  await writeFile(file('mismatch'), JSON.stringify({ version: 1, sessionId: 'other', ...first }));
  await writeFile(file('oversize'), ' '.repeat(4097));
  await writeFile(file('bad-root'), JSON.stringify({ version: 2, sessionId: 'bad-root', ...first, workspaceRoot: workspace, localRoot: '../other' }));
  const offline = () => createSessionProjects({ store, readToken: () => assert.fail('token access'), listProjects: () => assert.fail('network') });
  const service = offline();
  assert.deepEqual(await service.listSessionIds(), ['active', 'old']);
  assertBinding(await service.getBinding('old'), first);
  assert.equal(await service.saveRoot('old', 10, workspace, 'apps/订单'), true);
  const stored = JSON.parse(await readFile(file('old'), 'utf8'));
  assertBinding(stored, { version: 2, sessionId: 'old', ...first, workspaceRoot: workspace, localRoot: 'apps/订单' });
  service.dispose();
  const restored = offline();
  t.after(restored.dispose);
  const snapshot = await restored.getBinding('old');
  assert.equal(snapshot.localRoot, 'apps/订单');
  assert.equal(snapshot.workspaceRoot, workspace);
  snapshot.id = 80;
  assert.equal(restored.routeConfig({}, 'old').projectId, 10);
  assert.equal(await restored.saveRoot('old', 20, workspace, '.'), false);
  assert.equal(await restored.saveRoot('old', 10, home, '.'), false);
  for (const path of ['../outside', '', '/tmp', 'C:\\temp', 'a/../b', 'a//b']) {
    assert.equal(await restored.saveRoot('old', 10, workspace, path), false);
  }
  assert.equal((await restored.getBinding('old')).localRoot, 'apps/订单');
});

test('binding writes and root selection are serialized per session', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-race-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createSessionProjectStore(home);
  const service = createSessionProjects({ store, readToken: () => ({ token: 'mock' }), listProjects: async () => ({ projects: [first, second] }) });
  t.after(service.dispose);
  await service.bind('main', first.id, null, home);
  const replacement = service.bind('main', second.id, first.id, home);
  const outdated = service.saveRoot('main', first.id, home, '.');
  assert.equal((await replacement).bindingSaved, true);
  assert.equal(await outdated, false);
  assertBinding(await store.read('main'), { ...second, workspaceRoot: home });
  assert.equal(await service.saveRoot('main', second.id, home, '.'), true);
  assert.equal((await service.bind('main', first.id, second.id, home)).bindingSaved, true);
  assertBinding(await store.read('main'), { ...first, workspaceRoot: home, localRoot: '.' });
  await store.write('main', { ...second, workspaceRoot: home });
  assert.equal(await service.saveRoot('main', first.id, home, '.'), false);
  assertBinding(await service.getBinding('main'), { ...second, workspaceRoot: home });
});

test('pause is durable, serialized and guarded against stale resume after root or binding changes', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-pause-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createSessionProjectStore(home);
  const connect = () => createSessionProjects({ store, readToken: () => ({ token: 'mock' }), listProjects: async () => ({ projects: [first, second] }) });
  await store.write('main', first);
  const old = connect();
  const { revision } = await old.getBinding('main');
  assert.deepEqual(await Promise.all([
    old.setPaused('main', 10, revision, true),
    old.setPaused('main', 10, revision, false),
  ]), [true, false]);
  const paused = await old.getBinding('main');
  assert.notEqual(paused.revision, revision);
  old.dispose();
  const service = connect();
  t.after(service.dispose);
  assert.deepEqual(await service.getBinding('main'), paused);
  assert.equal(await service.saveRoot('main', 10, home, '.'), true);
  const rooted = await service.getBinding('main');
  assert.equal(rooted.paused, true);
  assert.equal(await service.setPaused('main', 10, paused.revision, false), false);
  await service.bind('main', 20, 10, home);
  const rebound = (await service.bind('main', 10, 20, home)).binding;
  assert.equal(rebound.paused, true);
  assert.equal(await service.setPaused('main', 10, rooted.revision, false), false);
  assert.equal(await service.setPaused('main', 20, rebound.revision, false), false);
  assert.equal(await service.setPaused('main', 10, rebound.revision, false), true);
  assertBinding(await store.read('main'), { ...first, workspaceRoot: home, localRoot: '.' });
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
  registerProjectRpc(ctx, { autoStatus: call('autoStatus'), retry: call('retry'), selectRoot: call('selectRoot'), bind: call('bind'), setPaused: call('pause') });
  assert.equal(await sessionWorkspace(ctx, 'missing-cwd'), null);
  assert.equal(await sessionWorkspace(ctx, 'delegated'), null);
  const args = { sessionId: 'main', projectId: 10, candidateId: 'a'.repeat(24) };
  assert.equal((await invoke('autoStatus', {})).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('retry', { ...args, projectId: -1 })).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('selectRoot', { ...args, candidateId: '../root' })).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('autoStatus', args)).value.phase, 'waiting');
  await invoke('retry', args);
  await invoke('selectRoot', args);
  await invoke('bind', { ...args, previousProjectId: null, workspaceRoot: '/bogus' });
  assert.deepEqual(calls, [['autoStatus', 'main'], ['retry', 'main', 10], ['selectRoot', 'main', 10, args.candidateId], ['bind', 'main', 10, null, tmpdir()]]);
  assert.deepEqual(released, ['missing-cwd', 'delegated', 'main', 'main', 'main', 'main']);
  const revision = '11223344-5566-4789-8123-123456789abc';
  assert.equal((await invoke('resumeWatch', args)).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('pauseWatch', { ...args, revision, projectId: 0 })).value.code, 'INVALID_TARGET');
  assert.equal((await invoke('pauseWatch', { ...args, revision, paused: false })).value.phase, 'waiting');
  await invoke('resumeWatch', { ...args, revision, paused: true });
  assert.deepEqual(calls.slice(4), [['pause', 'main', 10, revision, true], ['pause', 'main', 10, revision, false]]);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerProjectRpc } from '../../lib/project-rpc.js';

test('发布 RPC 仅允许在预览阶段传递受限的方法选择', async () => {
  const requests = [];
  const dispatch = registerProjectRpc({
    connection: { rpc: { handle: (_, handler) => handler } },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd: process.cwd() }, [Symbol.dispose]() {} }; } },
  }, { publisher: { preview(...args) { requests.push(args); return { ok: true }; },
    confirm(...args) { requests.push(args); return { ok: true }; } } });
  const signal = new AbortController().signal;
  const rpc = async (method, args) => (await dispatch(method, { sessionId: 'one', projectId: 7, ...args },
    signal, { principal: { kind: 'owner' } })).value;
  const choices = ['GET /assets', 'PUT /users'];
  const folderChoices = [{ id: choices[0], path: '管理/资产', remember: true }];
  assert.ok((await rpc('publishPlan', { retry: true, choices, folderChoices })).ok);
  for (const invalid of [null, 'GET /assets', [''], [7], ['x'.repeat(4097)], Array(5001).fill('GET /assets')]) {
    assert.equal((await rpc('publishPlan', { choices: invalid })).code, 'INVALID_TARGET');
  }
  const planId = '00000000-0000-0000-0000-000000000000';
  assert.equal((await rpc('publishConfirm', { planId, choices })).code, 'INVALID_TARGET');
  for (const [method, action] of [['publishConfirm'], ['changeCommit'], ['changePrepare', 'ignore']]) {
    assert.equal((await rpc(method, { action, planId, revision: planId, folderChoices })).code, 'INVALID_TARGET');
  }
  for (const invalid of [null, 1, [null], [...folderChoices, ...folderChoices], [{ id: choices[0], path: 'A//B' }],
    [{ id: choices[0], path: '', remember: true }], [{ ...folderChoices[0], prefix: '/other' }], [{ ...folderChoices[0], remember: 1 }]]) {
    assert.equal((await rpc('publishPlan', { folderChoices: invalid })).code, 'INVALID_TARGET');
  }
  assert.equal((await rpc('publishPlan', { confirmRoot: true })).code, 'INVALID_TARGET');
  assert.equal((await rpc('publishConfirm', { planId, confirmRoot: 'true' })).code, 'INVALID_TARGET');
  assert.equal((await rpc('changeCommit', { planId, revision: planId, confirmRoot: 1 })).code, 'INVALID_TARGET');
  assert.ok((await rpc('publishConfirm', { planId, confirmRoot: true })).ok);
  assert.deepEqual(requests, [['one', 7, process.cwd(), true, signal, choices, folderChoices],
    ['one', 7, process.cwd(), planId, signal, true]]);
});

test('历史目录复查只接受主会话的当前绑定和操作编号，不允许注入临时目标', async t => {
  const historyRequest = t.mock.fn(() => ({ ok: true }));
  const dispatch = registerProjectRpc({
    connection: { rpc: { handle: (_, handler) => handler } },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd: process.cwd() }, [Symbol.dispose]() {} }; } },
  }, { historyRequest });
  const signal = new AbortController().signal;
  const args = { sessionId: 'owner', projectId: 7, revision: '00000000-0000-0000-0000-000000000000',
    scopeKey: 'a'.repeat(24), operationId: '00000000-0000-0000-0000-000000000001' };
  const rpc = async patch => (await dispatch('historyCheckFolders', { ...args, ...patch }, signal, { principal: { kind: 'owner' } })).value;
  for (const invalid of [{ operationId: undefined }, { operationId: 'bad' }, { revision: 'old' }, { scopeKey: null },
    { folderId: 22 }, { moduleId: 1 }, { target: {} }, { confirm: true }]) assert.equal((await rpc(invalid)).code, 'INVALID_TARGET');
  assert.equal(historyRequest.mock.callCount(), 0);
  assert.equal((await rpc({})).ok, true);
  assert.deepEqual(historyRequest.mock.calls[0].arguments, ['historyCheckFolders', args, process.cwd(), signal]);
});

test('本地变化 RPC 校验绑定、分页和条目版本，仅转发主会话与真实目录', async () => {
  const requests = [];
  const dispatch = registerProjectRpc({
    connection: { rpc: { handle: (_, handler) => handler } },
    sessionQuery: { async observeSession(id) {
      return { header: { id, cwd: process.cwd(), origin: id === 'side' ? 'side' : 'user' }, [Symbol.dispose]() {} };
    } },
  }, { localRequest(...args) { requests.push(args); return { ok: false, code: 'PLAN_CHANGED' }; } });
  const signal = new AbortController().signal;
  const target = { sessionId: 'one', projectId: 7, revision: '00000000-0000-0000-0000-000000000000', scopeKey: 'a'.repeat(24) };
  const rpc = async (method, args, kind = 'owner') => (await dispatch(method, { ...target, ...args }, signal, { principal: { kind } })).value;
  const row = { id: 'GET /keys', version: 'b'.repeat(64) };
  assert.equal((await rpc('localDismiss', row, 'guest')).code, 'ACCESS_DENIED');
  assert.equal((await rpc('localList', { sessionId: 'side' })).code, 'SESSION_UNAVAILABLE');
  for (const args of [{ sessionId: '' }, { projectId: 0 }, { revision: 'invalid' }, { scopeKey: 'wrong' }, { root: '..' },
    { kind: 'sync' }, { issue: 'other' }, { query: 'x'.repeat(201) }, { method: 'get' },
    { limit: 101 }, { limit: 0 }, { offset: -1 }, { offset: 1.5 }, { expectedVersion: 'old' }, row]) {
    assert.equal((await rpc('localList', args)).code, 'INVALID_TARGET');
  }
  for (const method of ['localDetail', 'localDismiss']) {
    for (const args of [{ id: row.id }, { ...row, version: 'old' }, { ...row, id: ' ' }, { ...row, id: 'x'.repeat(4097) },
      { ...row, offset: 0 }, { ...row, delete: true }, { ...row, query: 'foo' }]) {
      assert.equal((await rpc(method, args)).code, 'INVALID_TARGET');
    }
  }
  assert.equal(requests.length, 0);
  const page = { query: 'foo', method: 'POST', kind: 'reviewRequired', issue: 'responseUnknown', offset: 1, limit: 100, expectedVersion: 'c'.repeat(64) };
  for (const [method, args] of [['localList', {}], ['localList', page], ['localDetail', row], ['localDismiss', row]]) {
    assert.deepEqual(await rpc(method, args), { ok: false, code: 'PLAN_CHANGED' });
    assert.deepEqual(requests.pop(), [method, { ...target, ...args }, process.cwd(), signal]);
  }
});

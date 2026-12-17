import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerProjectRpc } from '../../lib/project-rpc.js';

test('发布 RPC 仅允许在预览阶段传递受限的方法选择', async () => {
  const requests = [];
  const dispatch = registerProjectRpc({
    connection: { rpc: { handle: (_, handler) => handler } },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd: process.cwd() }, [Symbol.dispose]() {} }; } },
  }, { publisher: { preview(...args) { requests.push(args); return { ok: true }; } } });
  const signal = new AbortController().signal;
  const rpc = async (method, args) => (await dispatch(method, { sessionId: 'one', projectId: 7, ...args },
    signal, { principal: { kind: 'owner' } })).value;
  const choices = ['GET /assets', 'PUT /users'];
  assert.ok((await rpc('publishPlan', { retry: true, choices })).ok);
  for (const invalid of [null, 'GET /assets', [''], [7], ['x'.repeat(4097)], Array(5001).fill('GET /assets')]) {
    assert.equal((await rpc('publishPlan', { choices: invalid })).code, 'INVALID_TARGET');
  }
  const planId = '00000000-0000-0000-0000-000000000000';
  assert.equal((await rpc('publishConfirm', { planId, choices })).code, 'INVALID_TARGET');
  assert.deepEqual(requests, [['one', 7, process.cwd(), true, signal, choices]]);
});

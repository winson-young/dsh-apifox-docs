import test from 'node:test';
import assert from 'node:assert/strict';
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

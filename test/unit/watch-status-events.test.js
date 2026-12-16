import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { createStatusEvents } from '../../lib/watch/status-events.js';
import { registerProjectRpc } from '../../lib/project-rpc.js';

test('按会话通知所有等待者，重订阅间隙的变化不会丢失', async () => {
  const hub = createStatusEvents();
  const { cursor } = await hub.wait('a');
  const other = await hub.wait('b');
  const waiting = [hub.wait('a', cursor), hub.wait('a', cursor)];
  const independent = hub.wait('b', other.cursor);
  hub.changed('a');
  const [one, two] = await Promise.all(waiting);
  assert.deepEqual(one, two);
  assert.equal(one.changed, true);
  assert.notEqual(one.cursor, cursor);
  hub.changed('a');
  assert.notEqual((await hub.wait('a', one.cursor)).cursor, one.cursor);
  hub.dispose();
  assert.equal((await independent).ok, false);
});

test('状态订阅在取消、会话释放和超时后解除等待', async () => {
  const hub = createStatusEvents(10);
  const { cursor } = hub.wait('a');
  const stop = new AbortController();
  const cancelled = hub.wait('a', cursor, stop.signal);
  stop.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  const released = hub.wait('a', cursor);
  hub.release('a');
  assert.notEqual((await released).cursor, cursor);
  const next = hub.wait('a', cursor);
  const alive = setTimeout(() => {}, 500);
  try { assert.deepEqual(await hub.wait('a', next.cursor), { ...next, changed: false }); }
  finally { clearTimeout(alive); hub.dispose(); }
});

test('订阅与主动检查仅允许主会话所有者，断开连接时中止订阅', async () => {
  let invoke;
  const hub = createStatusEvents();
  const peer = new AbortController();
  const ctx = { connection: { rpc: { handle(_, fn) { invoke = fn; } } },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd: tmpdir(), origin: id }, [Symbol.dispose]() {} }; } } };
  registerProjectRpc(ctx, { watchStatusChanged: hub.wait });
  const watch = (args, kind = 'owner') => invoke('watchStatusChanged', args, undefined, { principal: { kind }, signal: peer.signal });
  assert.equal((await watch({ sessionId: 'user' }, 'guest')).value.code, 'ACCESS_DENIED');
  assert.equal((await watch({ sessionId: 'side' })).value.code, 'SESSION_UNAVAILABLE');
  assert.equal((await watch({ sessionId: 'user', since: 'bad' })).value.code, 'INVALID_TARGET');
  const { value } = await watch({ sessionId: 'user' });
  const waiting = watch({ sessionId: 'user', since: value.cursor });
  peer.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  hub.dispose();
});

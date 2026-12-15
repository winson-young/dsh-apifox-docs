import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWatchNotifier } from '../../lib/watch/notify.js';

const owner = 'session-1';
const details = {
  projectRoot: 'example',
  summary: '新增 1 个接口',
  ids: { added: ['GET /example'], modified: [], removed: [] },
  strategy: 'saved-baseline',
};

test('无正式后台送达通道时返回 false，供调用方保留差异', async () => {
  const notifier = createWatchNotifier({});
  assert.equal(notifier.available, false);
  const delivered = notifier.notify(owner, details);
  assert.ok(delivered instanceof Promise);
  assert.equal(await delivered, false);
});

test('状态降级不访问宿主、不读取通知详情，也不触发回调', async () => {
  const accessed = [];
  const observe = (object) => new Proxy(object, {
    get(target, key, receiver) {
      accessed.push(key);
      return Reflect.get(target, key, receiver);
    },
  });
  const ctx = observe({ inbox: {}, agents: {}, userQuestions: {}, actionCards: {}, sessionStatus: {} });
  const notifier = createWatchNotifier(ctx);
  const event = observe(details);
  const current = { signal: new AbortController().signal, isCurrent: () => accessed.push('isCurrent') };
  const stale = { signal: AbortSignal.abort(), isCurrent: () => accessed.push('isCurrent') };
  assert.equal(notifier.available, false);
  assert.deepEqual(await Promise.all([
    notifier.notify(owner, event, current),
    notifier.notify(owner, event, stale),
  ]), [false, false]);
  assert.deepEqual(accessed, []);
});

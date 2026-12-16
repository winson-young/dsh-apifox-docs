import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNoticeCoordinator, noticeFacts } from '../../lib/notifications/coordinator.js';

const added = { id: 'GET /orders', kind: 'added', currentFingerprint: 'f1' };
const modified = { id: 'POST /orders', kind: 'modified', currentFingerprint: 'f2' };
const config = { askOnChange: true, watchCooldownMs: 45000 };
function facts(...changes) {
  const counts = { added: 0, modified: 0, removed: 0, failed: 0 };
  for (const item of changes) if (Object.hasOwn(counts, item.kind)) counts[item.kind]++;
  return noticeFacts({ changes, counts });
}
function fixture(t, fail = false) {
  const records = new Map();
  let time = 100000;
  const timers = new Map();
  const notify = t.mock.fn();
  const store = { async read(key) { return structuredClone(records.get(key)); },
    async write(key, record) { if (fail) throw new Error('storage'); records.set(key, structuredClone(record)); } };
  const create = () => createNoticeCoordinator({ store, notify, now: () => time,
    setTimer(fn, ms) { timers.set(fn, time + ms); return fn; }, clearTimer(fn) { timers.delete(fn); } });
  let service = create();
  t.after(() => service.dispose());
  const target = { rootKey: 'local', key: 'branch', projectId: 17, signal: new AbortController().signal };
  const state = { phase: 'watching', revision: 'current', projectId: 17, counts: { pending: 5 } };
  const request = (method, body) => service.request(method, body, target, state);
  return { records, notify, target, state, request,
    diagnostics: (id) => service.diagnostics(id),
    observe: (id, value, options = config) => service.observe(id, target, value, options),
    poll: (id, options) => request('noticeStatus', { sessionId: id, active: true, desktop: true, ...options }),
    reboot() { service.dispose(); service = create(); }, release(id) { service.release(id); },
    advance(ms) { time += ms; for (const [fn, at] of timers) if (at <= time) { timers.delete(fn); fn(); } },
  };
}

test('签名排除时间、路径、非业务字段和顺序，包含版本及主状态', () => {
  assert.deepEqual(facts(added, modified), facts({ ...modified, at: 'later', source: { file: 'x.php' } }, added));
  assert.notEqual(facts(added).signature, facts({ ...added, currentFingerprint: 'next' }).signature);
  assert.notEqual(facts(added).signature, facts({ ...added, kind: 'failed' }).signature);
  assert.equal(facts({ kind: 'unpublished' }, { kind: 'uncertain' }, { kind: 'ignored' }).signature, null);
});

test('两个会话和多个窗口只能领取一次，重启不重复，关闭一方保留另一方', async (t) => {
  const api = fixture(t);
  await Promise.all(['a','b'].map((id) => api.observe(id, facts(added))));
  assert.equal((await api.poll('a', { active: false })).claim, undefined);
  const results = await Promise.all(['a','b','a'].map((id) => api.poll(id)));
  assert.equal(results.filter((r) => r.claim).length, 1);
  assert.ok(results.every((r) => r.unread && r.pending === 5));
  const { claim, route } = results.find((r) => r.claim);
  assert.ok((await api.request('noticeAck', { ...route, claim, delivered: 'desktop' })).ok);
  api.release('a');
  assert.equal((await api.poll('b')).lastDeliveryResult, 'desktop');
  api.reboot(); api.advance(50000);
  await api.observe('b', facts(added));
  assert.equal((await api.poll('b')).claim, undefined);
  assert.doesNotMatch(JSON.stringify([...api.records]), /GET |orders|f1"|local|branch/);
});

test('冷却期间只更新未读，移除部分项不提示，已处理的旧提醒不能确认新变化', async (t) => {
  const api = fixture(t);
  await api.observe('a', facts());
  assert.equal((await api.poll('a')).claim, undefined);
  await api.observe('a', facts(added));
  const first = await api.poll('a');
  assert.ok(first.claim);
  await api.observe('a', facts(added, modified));
  assert.equal((await api.poll('a')).claim, undefined);
  api.advance(44999);
  assert.equal((await api.poll('a')).claim, undefined);
  const before = api.notify.mock.callCount();
  api.advance(1);
  assert.ok(api.notify.mock.callCount() > before);
  assert.ok((await api.poll('a')).claim);
  await api.observe('a', facts(modified));
  api.advance(45000);
  const next = await api.poll('a');
  assert.equal(next.claim, undefined);
  assert.equal((await api.request('noticeOpen', first.route)).expired, true);
  assert.equal((await api.poll('a')).unread, true);
  assert.equal((await api.request('noticeOpen', next.route)).expired, false);
  assert.equal((await api.poll('a')).unread, false);
  await api.observe('a', facts());
  assert.equal((await api.poll('a')).unread, false);
  await api.observe('a', facts({ ...modified, currentFingerprint: 'v2' }));
  assert.ok((await api.poll('a')).claim);
});

test('桌面通知异步报错时保留角标，断开超过两个心跳后能力过期', async (t) => {
  const api = fixture(t);
  await api.observe('a', facts(added));
  assert.equal(api.diagnostics('a').capability, 'none');
  const { route, claim } = await api.poll('a');
  assert.equal(api.diagnostics('a').capability, 'desktop');
  assert.ok((await api.request('noticeAck', { ...route, claim, delivered: 'desktop' })).ok);
  assert.ok((await api.request('noticeAck', { ...route, claim, delivered: 'badge' })).ok);
  const failed = await api.poll('a', { desktop: false });
  assert.equal(failed.lastDeliveryResult, 'badge');
  assert.equal(failed.lastFailureCode, 'DESKTOP_UNAVAILABLE');
  assert.equal(failed.unread, true);
  assert.equal(failed.claim, undefined);
  api.advance(45000);
  assert.equal(api.diagnostics('a').capability, 'none');
  assert.equal((await api.poll('a')).claim, undefined);
});

test('默认关闭、未授权、过期扫描与存储故障均不触发弹窗', async (t) => {
  const api = fixture(t);
  await api.observe('a', facts(added), { askOnChange: false });
  assert.equal((await api.poll('a')).claim, undefined);
  await api.observe('a', facts(modified));
  assert.equal((await api.poll('a', { desktop: false })).capability, 'badge');
  api.state.scan = { outdated: true };
  assert.equal((await api.poll('a')).claim, undefined);
  api.state.phase = 'paused';
  assert.equal((await api.poll('a')).code, 'NOTICE_EXPIRED');
  const broken = fixture(t, true);
  await broken.observe('b', facts(added));
  const result = await broken.poll('b');
  assert.equal(result.lastFailureCode, 'STORAGE_ERROR');
  assert.equal(result.claim, undefined);
  assert.equal(result.pending, 5);
});

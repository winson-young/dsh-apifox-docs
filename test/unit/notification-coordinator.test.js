import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNoticeCoordinator, mergeNoticeFacts, noticeFacts } from '../../lib/notifications/coordinator.js';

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

test('冷却中 A → A+B 后清理部分项，只有保留未投递的 B 才能再领取一次', async t => {
  for (const remaining of [[added], [modified], [added, modified]]) {
    const api = fixture(t);
    await api.observe('a', facts(added));
    assert.ok((await api.poll('a')).claim);
    await api.observe('a', facts(added, modified));
    if (remaining.length === 2) await api.observe('a', facts(modified));
    api.reboot();
    await Promise.all(['a', 'b'].map(id => api.observe(id, facts(...remaining))));
    api.advance(44999);
    assert.equal((await api.poll('a')).claim, undefined);
    api.advance(1);
    const results = await Promise.all(['a', 'b'].map(id => api.poll(id)));
    assert.equal(results.filter(r => r.claim).length, remaining.includes(modified) ? 1 : 0);
    api.advance(45000);
    assert.equal((await api.poll('a')).claim, undefined);
  }
});

test('日常指纹不变时重叠的本地解析问题更新应重报，旧点击不清除新问题', async t => {
  const api = fixture(t);
  const merged = (signature, kind = 'reviewRequired') => mergeNoticeFacts(facts(modified), [
    { id: modified.id, kind, signature },
  ]);
  await api.observe('a', merged('complete', 'localModified'));
  const first = await api.poll('a');
  await api.request('noticeOpen', first.route);
  for (const signature of ['request_unknown', 'response_unknown']) {
    api.reboot();
    await api.observe('a', merged(signature));
    const next = await api.poll('a');
    assert.equal(next.unread, true);
    assert.equal(next.claim, undefined);
    assert.deepEqual(next.summary, facts(modified).summary);
    assert.equal((await api.request('noticeOpen', first.route)).expired, true);
    api.advance(45000);
    assert.ok((await api.poll('a')).claim);
    await api.request('noticeOpen', next.route);
    await api.observe('a', merged(signature));
    assert.equal((await api.poll('a')).unread, false);
  }
});

test('已读的日常项合并普通本地项不重报，冷却内已消失的解析问题也不报', async t => {
  const api = fixture(t);
  const daily = facts(modified);
  await api.observe('a', daily);
  const first = await api.poll('a');
  await api.request('noticeOpen', first.route);
  await api.observe('a', mergeNoticeFacts(daily, [{ id: modified.id, kind: 'localModified', signature: 'ok' }]));
  assert.equal((await api.poll('a')).unread, false);
  await api.observe('a', mergeNoticeFacts(daily, [{ id: modified.id, kind: 'reviewRequired', signature: 'issue' }]));
  assert.equal((await api.poll('a')).unread, true);
  await api.observe('a', daily);
  api.advance(45000);
  assert.equal((await api.poll('a')).claim, undefined);
});

test('冷却中日常与本地切换不丢待发资格，打开后不再补发', async t => {
  const api = fixture(t);
  const local = [{ id: modified.id, kind: 'localModified', signature: 'same' }];
  await api.observe('a', facts(added));
  assert.ok((await api.poll('a')).claim);
  await api.observe('a', mergeNoticeFacts(facts(added, modified), local));
  api.reboot();
  await api.observe('a', mergeNoticeFacts(facts(), local));
  api.advance(45000);
  assert.ok((await api.poll('a')).claim);
  await api.observe('a', mergeNoticeFacts(facts(added), local));
  await api.request('noticeOpen', (await api.poll('a')).route);
  api.reboot();
  await api.observe('a', facts(added));
  api.advance(45000);
  assert.equal((await api.poll('a')).claim, undefined);
});

test('冷却中重启并合并重叠项，未投递项仍按原时间领取一次', async t => {
  const api = fixture(t);
  await api.observe('a', facts(added));
  assert.ok((await api.poll('a')).claim);
  await api.observe('a', facts(added, modified));
  api.advance(30000);
  api.reboot();
  await api.observe('a', mergeNoticeFacts(facts(added, modified), [{ id: modified.id, kind: 'localModified', signature: 'same' }]));
  api.advance(14999);
  assert.equal((await api.poll('a')).claim, undefined);
  api.advance(1);
  assert.ok((await api.poll('a')).claim);
  assert.equal((await api.poll('a')).claim, undefined);
});

test('冷却中关闭桌面通知会取消待发而保留未读，重启再启用不补发', async t => {
  const api = fixture(t);
  await api.observe('a', facts(added));
  assert.ok((await api.poll('a')).claim);
  const both = facts(added, modified);
  await api.observe('a', both);
  await api.observe('a', both, { askOnChange: false });
  api.reboot();
  api.advance(45000);
  await api.observe('b', both);
  const status = await api.poll('b');
  assert.equal(status.unread, true);
  assert.equal(status.claim, undefined);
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

test('同一路径的多种本地变化只计一次，优先提示核对且不丢失其他方法的后续更新', () => {
  const rows = [
    { id: 'GET /files', kind: 'localModified', signature: 'a' },
    { id: 'POST /files', kind: 'reviewRequired', signature: 'b' },
    { id: 'PUT /files', kind: 'localAdded', signature: 'c' },
  ];
  const merged = mergeNoticeFacts(facts(), rows);
  assert.deepEqual(merged.summary, { ...facts().summary, reviewRequired: 1 });
  assert.deepEqual(mergeNoticeFacts(facts(), rows.toReversed()).summary, merged.summary);
  assert.equal(merged.localPending, 1);
  rows[0].signature = 'd';
  assert.notEqual(mergeNoticeFacts(facts(), rows).signature, merged.signature);
});

test('待发布、本地和日常按路径取并集，方法独立，摘要只包含分类数量', async t => {
  const api = fixture(t);
  api.state.counts.pending = 2;
  const daily = noticeFacts({ changes: [added], counts: facts(added).summary,
    projection: { items: [{ id: 'GET /inventory', state: 'unpublished' }, { id: 'GET /old', state: 'uncertain' }] } });
  const rows = [
    { id: added.id, kind: 'localAdded', signature: 'a' },
    { id: modified.id, kind: 'localAdded', signature: 'b' },
    { id: 'GET /inventory', kind: 'localModified', signature: 'c' },
    { id: 'GET /export', kind: 'reviewRequired', signature: 'd' },
    { id: 'POST /export', kind: 'reviewRequired', signature: 'e' },
    { id: 'GET /gone', kind: 'localRemoved', signature: 'f' },
  ];
  const merged = mergeNoticeFacts(daily, rows);
  assert.equal(merged.tokens.length, 6);
  assert.equal(merged.signature, mergeNoticeFacts(daily, rows.toReversed()).signature);
  assert.notEqual(merged.signature, mergeNoticeFacts(daily, rows.slice(0, 4)).signature);
  await api.observe('a', merged);
  const item = await api.poll('a');
  assert.ok(item.claim);
  assert.deepEqual([item.pending, item.localPending, item.badgeCount], [2, 4, 4]);
  assert.deepEqual(item.summary, { ...daily.summary, localAdded: 1, localModified: 1, reviewRequired: 1, localRemoved: 1 });
  assert.doesNotMatch(JSON.stringify([item, ...api.records]), /orders|inventory|export|gone|GET |POST /);
  assert.equal((await api.request('noticeOpen', item.route)).initialKind, 'mixed');
});

test('同一操作从本地转为日常、忽略后再只剩本地均不重报，新失败单独提示', async t => {
  const api = fixture(t);
  const local = [{ id: modified.id, kind: 'localModified', signature: 'same' }];
  await api.observe('a', mergeNoticeFacts(facts(), local));
  const first = await api.poll('a');
  assert.ok(first.claim);
  await api.request('noticeOpen', first.route);
  for (const daily of [facts(modified), facts()]) {
    api.advance(46000); api.reboot();
    await api.observe('a', mergeNoticeFacts(daily, local));
    const status = await api.poll('a');
    assert.equal(status.claim, undefined);
    assert.equal(status.unread, false);
  }
  await api.observe('a', mergeNoticeFacts(facts({ ...modified, kind: 'failed' }), local));
  assert.ok((await api.poll('a')).claim);
});

test('重启保留已读及冷却，诊断语义变更合并一次，旧点击不能处理新版', async t => {
  const api = fixture(t);
  const daily = facts(added);
  await api.observe('a', daily);
  const first = await api.poll('a');
  await api.request('noticeOpen', first.route);
  api.reboot();
  await api.observe('a', daily);
  assert.equal((await api.poll('a')).unread, false);
  const rows = [{ id: 'GET /private', kind: 'reviewRequired', signature: 'response_schema_unknown' }];
  await api.observe('a', mergeNoticeFacts(daily, rows));
  const waiting = await api.poll('a');
  assert.equal(waiting.unread, true);
  assert.equal(waiting.claim, undefined);
  await api.observe('a', mergeNoticeFacts(daily, [{ ...rows[0], line: 200, version: 'later' }]));
  assert.equal((await api.poll('a')).route.signature, waiting.route.signature);
  api.advance(45000);
  assert.ok((await api.poll('a')).claim);
  await api.observe('a', mergeNoticeFacts(daily, [{ ...rows[0], signature: 'request_unknown' }]));
  assert.equal((await api.request('noticeOpen', waiting.route)).expired, true);
  api.advance(45000);
  assert.ok((await api.poll('a')).claim);
  await api.observe('a', daily);
  api.advance(45000);
  assert.equal((await api.poll('a')).claim, undefined);
});

test('重复稳定扫描撞上回执写盘时不丢掉唯一的桌面领取资格', async t => {
  const saving = Promise.withResolvers(), release = Promise.withResolvers();
  const store = { async read() { return null; }, async write(key, record) {
    if (record.queued) return;
    saving.resolve();
    await release.promise;
  } };
  const service = createNoticeCoordinator({ store });
  t.after(() => service.dispose());
  const target = { rootKey: 'root', key: 'scope', projectId: 7, signal: new AbortController().signal };
  const state = { phase: 'watching', projectId: 7, counts: { pending: 0 } };
  const observe = () => service.observe('a', target, mergeNoticeFacts(facts(), [
    { id: 'GET /export', kind: 'reviewRequired', signature: 'same' },
  ]), config);
  const poll = () => service.request('noticeStatus', { sessionId: 'a', active: true, desktop: true }, target, state);
  await observe();
  const first = poll();
  await saving.promise;
  const again = observe();
  release.resolve();
  assert.ok((await first).claim);
  await again;
  assert.equal((await poll()).claim, undefined);
});

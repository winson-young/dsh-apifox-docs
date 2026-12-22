import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

function mount({ desktop = true, hidden = false, language, initialKind } = {}) {
  let module, render, effect, notice, workspace, onUpdate, cleanup, available, dismissed = 0;
  let messages;
  const calls = [], listeners = new Map();
  const events = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) };
  const document = { hidden, ...events };
  const window = { ...events, __ModuleLoader__: { load(value) { module = value; } } };
  runInNewContext(readFileSync(new URL('../../lib/client.notice-badge.js', import.meta.url), 'utf8'), { window, document });
  const route = { sessionId: 'abc', projectId: 8, scopeKey: 'scope', revision: 'version', signature: 'signature' };
  const snapshot = { ok: true, route, pending: 7, badgeCount: 7, unread: true, summary: { added: 1, failed: 1 } };
  let claimed = false;
  const api = {
    openWorkspace(target) { workspace = target; return true; }, setNoticeBadgeAvailable(value) { available = value; },
    async loadNotifications() { return { getCapabilities: () => ({ desktop }), publish(event) {
      notice = event; return { delivered: 'desktop', dismiss() { dismissed++; } };
    } }; },
    subscribeStatus(id, fn) { assert.equal(id, 'abc'); onUpdate = fn; return () => { onUpdate = null; }; },
    async noticeStatus(options) {
      const claim = !claimed && options.active && options.desktop ? 'claim' : undefined;
      claimed ||= !!claim;
      return { ...snapshot, claim };
    },
    async noticeOpen(args) {
      calls.push(['open', args]); snapshot.unread = false;
      return { ok: true, route, directoryRevision: 'dir', ...(initialKind && { initialKind }) };
    },
    async noticeAck(args) { calls.push(['ack', args.delivered]); },
  };
  const ctx = { effect: (fn) => fn(), locale: {
    register(_, dictionaries) { messages = dictionaries[language]; },
    bind: () => (key, params) => messages ? messages[key].replace('{count}', params?.count) : key + (params?.count ?? ''),
  },
    slots: { inject: (name, fn) => fn(), register(options, fn) {
      assert.equal(options.name, 'conversation.session.header.utilities'); render = fn; return () => { render = null; };
    } } };
  let index = 0;
  const hooks = [];
  const React = { Fragment: 'Fragment', createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) { const i = index++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], (next) => { hooks[i] = next; }]; },
    useRef(value) { return hooks[index++] ??= { current: value }; }, useEffect(fn) { effect = fn; } };
  const unregister = module.factory().registerNoticeBadge(ctx, React, api);
  const entry = render({ sessionId: 'abc' });
  function view() { index = 0; return entry.type(entry.props); }
  view(); cleanup = effect();
  return { api, view, calls, get workspace() { return workspace; }, route, snapshot, document, listeners, get notice() { return notice; },
    get available() { return available; }, get dismissed() { return dismissed; }, get subscribed() { return !!onUpdate; },
    refresh: () => onUpdate(), dispose() { cleanup(); unregister(); } };
}

test('标题栏角标显示完整待处理数，权限未获准仍可打开工作台', async () => {
  const ui = mount({ desktop: false });
  await setImmediate();
  assert.equal(ui.available, true);
  assert.equal(ui.notice, undefined);
  const button = ui.view().children[0];
  assert.equal(button.children.at(-1), 7);
  assert.match(button.props['aria-label'], /unread/);
  button.props.onClick(); await setImmediate();
  assert.deepEqual(ui.calls, [['open', ui.route]]);
  assert.equal(ui.workspace.directoryRevision, 'dir');
  assert.equal(ui.workspace.route, ui.route);
  assert.doesNotMatch(ui.view().children[0].props['aria-label'], /unread/);
  ui.snapshot.badgeCount = 0; ui.refresh(); await setImmediate();
  assert.equal(ui.view().children[0], false);
  ui.dispose(); assert.equal(ui.available, false);
});

test('仅有待核对项时桌面不会泄露路径和报错，点击已读但保留本地待办', async () => {
  const ui = mount({ language: 'zh', initialKind: 'local' });
  Object.assign(ui.snapshot, { pending: 0, localPending: 1, badgeCount: 1,
    summary: { reviewRequired: 1, failed: 0, added: -1, modified: 'private', path: '/secret', reason: 'unknown response' } });
  await setImmediate();
  assert.equal(ui.notice.title, 'Apifox 接口变化 · #8');
  assert.equal(ui.notice.body, '需核对 1');
  const button = ui.view().children[0];
  assert.equal(button.children.at(-1), 1);
  assert.match(button.props['aria-label'], /有新变化.*本地变化 1/);
  await ui.notice.onClick(); await setImmediate();
  assert.equal(ui.workspace.initialKind, 'local');
  assert.equal(ui.workspace.route, ui.route);
  assert.equal(ui.view().children[0].children.at(-1), 1);
  assert.equal(ui.view().children[0].props['data-unread'], false);
  assert.deepEqual(ui.calls, [['ack', 'desktop'], ['open', ui.route]]);
  ui.dispose();
});

test('只显示路径并集，按宿主分类的非零计数投递，打开混合工作台', async () => {
  const ui = mount({ language: 'en', initialKind: 'mixed' });
  Object.assign(ui.snapshot, { pending: 5, localPending: 4, badgeCount: 6,
    summary: { modified: 2, localAdded: 1, localModified: 1, localRemoved: 1, reviewRequired: 0 } });
  await setImmediate();
  assert.equal(ui.notice.body, '2 modified · 1 added locally · 1 modified locally · 1 removed locally');
  const button = ui.view().children[0];
  assert.equal(button.children.at(-1), 6);
  assert.match(button.props['aria-label'], /pending paths: 6.*Includes 4 with local changes/);
  await button.props.onClick();
  assert.equal(ui.workspace.initialKind, 'mixed');
  ui.dispose();
});

test('撤销桌面权限后关闭弹窗，含未首发时仍从角标直达本地变化', async () => {
  const ui = mount({ language: 'en', initialKind: 'local' });
  Object.assign(ui.snapshot, { pending: 1, localPending: 1, badgeCount: 1, summary: { reviewRequired: 1 } });
  await setImmediate();
  assert.equal(ui.notice.body, 'Needs review: 1');
  ui.api.loadNotifications = async () => ({ getCapabilities: () => ({ desktop: false, permission: 'denied' }) });
  ui.refresh(); await setImmediate();
  assert.equal(ui.dismissed, 1);
  ui.api.loadNotifications = async () => ({ getCapabilities() { throw new Error('blocked'); } });
  ui.refresh(); await setImmediate();
  const button = ui.view().children[0];
  assert.equal(button.children.at(-1), 1);
  await button.props.onClick();
  assert.equal(ui.workspace.initialKind, 'local');
  ui.dispose();
});

test('无桌面权限且仅有本地待核对项时，打开失败可重试，待办清空后隐藏', async () => {
  const ui = mount({ desktop: false, initialKind: 'local' });
  Object.assign(ui.snapshot, { pending: 0, localPending: 1, badgeCount: 1, summary: { reviewRequired: 1 } });
  await setImmediate();
  assert.equal(ui.notice, undefined);
  const open = ui.api.openWorkspace;
  ui.api.openWorkspace = () => false;
  await ui.view().children[0].props.onClick(); await setImmediate();
  assert.equal(ui.view().children[1].props.role, 'alert');
  ui.api.openWorkspace = open;
  await ui.view().children[0].props.onClick(); await setImmediate();
  assert.equal(ui.workspace.initialKind, 'local');
  assert.ok(!ui.view().children[1]);
  Object.assign(ui.snapshot, { localPending: 0, badgeCount: 0 });
  ui.refresh(); await setImmediate();
  assert.ok(!ui.view().children.some(Boolean));
  ui.dispose();
});

test('桌面提醒仅含摘要，点击走同一入口，会话卸载后忽略迟到点击', async () => {
  const ui = mount(); await setImmediate();
  assert.equal(ui.notice.body, 'added1 · failed1');
  assert.match(ui.notice.title, /#8/);
  assert.deepEqual(ui.calls, [['ack', 'desktop']]);
  await ui.notice.onClick(); await setImmediate();
  assert.equal(ui.workspace.route, ui.route);
  assert.equal(ui.dismissed, 1);
  ui.dispose(); await ui.notice.onClick();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.listeners.size, 0); assert.equal(ui.subscribed, false);
});

test('启动和恢复焦点时后台读取失败不显示打开错误，恢复后重新显示角标', async () => {
  const ui = mount({ desktop: false });
  const readStatus = ui.api.noticeStatus;
  ui.api.noticeStatus = async () => { throw new Error('disconnected'); };
  await setImmediate();
  assert.ok(!ui.view().children.some(Boolean));
  ui.api.noticeStatus = readStatus;
  ui.listeners.get('focus')(); await setImmediate();
  assert.equal(ui.view().children[0].children.at(-1), 7);
  ui.api.noticeStatus = async () => { throw new Error('disconnected'); };
  ui.listeners.get('focus')(); await setImmediate();
  assert.ok(!ui.view().children.some(Boolean));
  assert.equal(ui.calls.length, 0);
  ui.dispose();
});

test('仅在点击打开失败时提示，重试成功、换绑或清空待处理后移除提示', async () => {
  const ui = mount({ desktop: false }); await setImmediate();
  const click = async () => { ui.view().children[0].props.onClick(); await setImmediate(); };
  const workspace = ui.api.openWorkspace;
  ui.api.openWorkspace = () => false;
  await click();
  assert.equal(ui.view().children[1].props.role, 'alert');
  ui.api.openWorkspace = workspace;
  await click();
  assert.ok(!ui.view().children[1]);
  ui.api.noticeOpen = async () => { throw new Error('unavailable'); };
  await click();
  assert.equal(ui.view().children[1].props.role, 'alert');
  ui.snapshot.route = { ...ui.route, revision: 'new' };
  ui.refresh(); await setImmediate();
  assert.ok(!ui.view().children[1]);
  await click();
  ui.snapshot.badgeCount = 0; ui.refresh(); await setImmediate();
  assert.ok(!ui.view().children.some(Boolean));
  ui.dispose();
});

test('待处理清单变动后，仍将旧通知交给宿主核实，换绑后不再打开', async () => {
  const ui = mount(); await setImmediate();
  const notice = ui.notice;
  ui.snapshot.route = { ...ui.route, signature: 'updated' };
  ui.refresh(); await setImmediate();
  await notice.onClick(); await setImmediate();
  assert.deepEqual(ui.calls.at(-1), ['open', ui.route]);
  const previous = ui.calls.length;
  ui.snapshot.route = { ...ui.route, revision: 'new-binding' };
  ui.refresh(); await setImmediate();
  await notice.onClick(); await setImmediate();
  assert.equal(ui.calls.length, previous);
  ui.dispose();
});

test('活动会话不明时只显示角标，获得焦点后才接收桌面提醒', async () => {
  const ui = mount({ hidden: true }); await setImmediate();
  assert.equal(ui.notice, undefined);
  assert.equal(ui.view().children[0].children.at(-1), 7);
  ui.document.hidden = false; ui.listeners.get('focus')(); await setImmediate();
  assert.ok(ui.notice);
  ui.dispose(); assert.equal(ui.dismissed, 1);
});

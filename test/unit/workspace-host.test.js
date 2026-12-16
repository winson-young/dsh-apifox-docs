import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

function load(chunk) {
  let entry;
  const source = readFileSync(new URL(`../../lib/${chunk}`, import.meta.url), 'utf8');
  runInNewContext(source, { window: { __ModuleLoader__: { load(value) { entry = value; } } } });
  assert.equal(entry.chunk, chunk);
  return entry.factory();
}

const React = { createElement: (type, props, ...children) => ({ type, props, children }),
  useRef: (current) => ({ current }), useState: (value) => [value, () => {}] };
const route = { sessionId: 'a', projectId: 11, revision: 'current', scopeKey: 'branch' };

function register(sidebar, tabs) {
  let pane;
  const api = {};
  const dispose = load('client.session-picker.js').registerSessionPicker({
    effect: (fn) => fn(), locale: { register() {}, bind: () => (key) => key },
    get: (key) => ({ sidebarRight: sidebar, sidebarRightTabs: tabs })[key],
    slots: { inject: (_, fn) => fn(), register(options, body) {
      if (options.name === 'sidebar.right.pane.tab') pane = { key: options.key, body };
    } },
  }, React, api);
  return { pane, api, dispose };
}

test('workbench uses a single native tab, with isolated state per session, binding and branch', () => {
  let definition, params, full = false, closed = false;
  const { api, pane, dispose } = register({
    mounted: { getSnapshot: () => 'a' },
    openContent(kind, target, options) {
      assert.equal(kind, definition.kind);
      assert.equal(options.destination, 'sidebar');
      params = target; // The host returns void.
    },
    enterFullscreen() { full = true; }, exitFullscreen() { full = false; },
  }, { register(tab) { definition = tab; return () => { definition = null; }; } });
  assert.equal(pane.key, definition.id);
  assert.equal(api.openWorkspace({ route, initialKind: 'catalog' }), true);
  assert.equal(full, true);
  const show = (sessionId, visible = true) => pane.body({ sessionId, useTabInfo: () => ({ tab: { visible,
    navigation: { params, revision: 7 }, actions: { close() { closed = true; } } } }) });
  assert.equal(show('a', false), null);
  assert.equal(show('b').props.role, 'alert');
  const host = show('a');
  const local = (entry) => entry.type(entry.props).children.at(-1).props;
  assert.equal(local(host).initialKind, 'catalog');
  const state = local(host).workspaceState;
  host.props.close();
  assert.ok(closed && !full);
  assert.equal(api.openWorkspace({ route }), true);
  assert.equal(local(show('a')).initialKind, 'pending');
  assert.equal(local(show('a')).workspaceState, state);
  for (const delta of [{ revision: 'changed' }, { scopeKey: 'other' }, { projectId: 22 }]) {
    const before = local(show('a')).workspaceState;
    assert.equal(api.openWorkspace({ route: { ...params.route, ...delta } }), true);
    assert.notEqual(local(show('a')).workspaceState, before);
  }
  assert.equal(api.openWorkspace({ route: { ...route, sessionId: 'b' } }), false);
  dispose();
  assert.equal(definition, null);
  assert.equal(api.openWorkspace, undefined);
});

test('missing and unavailable sidebar services keep the modal entry usable', () => {
  for (const [sidebar, tabs] of [[undefined, undefined], [{ mounted: { getSnapshot: () => 'a' },
    openContent() { throw new Error('unmounted'); } }, { register() {} }]]) {
    const { api, dispose } = register(sidebar, tabs);
    assert.equal(api.openWorkspace({ route }), false);
    assert.equal(typeof api.NoticeView, 'function');
    dispose();
  }
});

test('large response schemas render in groups and preserve required and falsy values', () => {
  const Field = load('client.contract.js').createContractTree(React);
  const properties = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`p${i}`, { type: 'boolean', default: false }]));
  const tree = Field({ label: '200', value: { type: 'object', required: ['p0'], properties } });
  const group = tree.children.at(-1).children;
  assert.equal(group.length, 41);
  assert.equal(group[40].type, 'button');
  assert.equal(group[0].props.required, true);
  assert.match(JSON.stringify(Field(group[0].props)), /"false"/);
  assert.equal(Field({ label: 'nested', depth: 1, value: { items: {} } }).props.open, false);
});

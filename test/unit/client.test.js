import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveConfig } from '../../lib/config.js';

const h = (type, props, ...children) => ({ type, props: props ?? {}, children });
const useState = (initial) => [typeof initial === 'function' ? initial() : initial, () => {}];

function find(node, predicate) {
  if (node && typeof node === 'object') {
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const match = find(child, predicate);
      if (match) return match;
    }
  }
}

test('设置页随宿主命名空间注册，提交修改时保留未填写的令牌', async (t) => {
  let browserEntry;
  t.mock.method(globalThis, 'FormData', class {
    constructor(values) { return values; }
  });
  globalThis.window = { __ModuleLoader__: { load(entry) { browserEntry = entry; } } };
  t.after(() => { delete globalThis.window; });
  await import('../../lib/client.js');
  assert.equal(browserEntry.id, 'dsh-apifox-docs');
  const plugin = browserEntry.factory((name) => {
    assert.equal(name, 'react');
    return { createElement: h, useState, useSyncExternalStore: (_subscribe, snapshot) => snapshot() };
  });

  const value = resolveConfig({ projectId: 9 }, {});
  const statuses = [];
  const snapshot = { status: 'ready', value, revision: 17, writable: true };
  const form = {
    getSnapshot: () => snapshot,
    mutate: async (ops, revision) => { statuses.push({ ops, revision }); return true; },
  };
  let mount;
  let unmount;
  let registration;
  plugin.apply({
    effect: (register) => { unmount = register(); },
    configForms: {
      get: (name) => { assert.equal(name, 'apifox-docs'); return form; },
      whileServed: (names, register) => {
        assert.deepEqual(names, ['apifox-docs']);
        mount = register;
        return () => { mount = undefined; };
      },
    },
    slots: {
      inject: (slot, register) => { assert.equal(slot, 'plugins.item'); return register(); },
      register: (slot, render) => { registration = { slot, render }; return () => { registration = undefined; }; },
    },
  });
  assert.equal(registration, undefined);
  const disposePage = mount();
  assert.equal(registration.slot.id, 'apifox-docs');
  assert.equal(typeof registration.render({ view: 'summary' }), 'string');
  const page = registration.render({ view: 'page' });
  const ready = page.type(page.props);
  const readyView = ready.type(ready.props);
  const editor = readyView.children.find((child) => typeof child.type === 'function');
  const editorView = editor.type(editor.props);
  const tokenField = find(editorView, (node) => node.type === 'input' && node.props.name === 'accessToken');
  assert.equal(tokenField.props.type, 'password');
  assert.equal(tokenField.props.defaultValue, undefined);
  assert.equal(tokenField.props.value, undefined);

  const data = new Map(Object.entries(value).flatMap(([key, item]) => {
    if (item === undefined || item === false) return [];
    return [[key, Array.isArray(item) ? item.join('\n') : String(item)]];
  }));
  data.set('projectId', '42');
  const submit = () => editorView.props.onSubmit({ currentTarget: data, preventDefault() {} });
  await submit();
  assert.deepEqual(statuses.pop(), { ops: [{ op: 'set', path: ['projectId'], value: 42 }], revision: 17 });
  data.set('projectId', '9');
  data.set('accessToken', ' test-token ');
  await submit();
  assert.deepEqual(statuses.pop(), { ops: [{ op: 'set', path: ['accessToken'], value: 'test-token' }], revision: 17 });
  data.set('clearToken', 'on');
  await submit();
  assert.deepEqual(statuses.pop(), { ops: [{ op: 'unset', path: ['accessToken'] }], revision: 17 });
  disposePage();
  assert.equal(registration, undefined);
  unmount();
  assert.equal(mount, undefined);
});

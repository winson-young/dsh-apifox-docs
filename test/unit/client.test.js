import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';

const h = (type, props, ...children) => ({ type, props: props ?? {}, children });
const missing = { ok: false, connected: false, projects: [], code: 'TOKEN_MISSING' };
const projects = [{ id: 11, name: 'Alpha' }, { id: 22, name: 'Beta' }];
const connected = { ok: true, connected: true, projects, tokenSource: 'config' };
const previous = {
  enabled: true, adapter: 'auto', include: ['routes/**'], exclude: ['vendor/**'], watch: true, askOnChange: true,
  overwriteBehavior: 'AUTO_MERGE', projectId: 9, branchId: 4, moduleId: 5, targetEndpointFolderId: 6, targetSchemaFolderId: 7,
};

function find(node, predicate) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = find(child, predicate);
      if (match) return match;
    }
    return;
  }
  if (predicate(node)) return node;
  return find(node.children, predicate);
}

const button = (view, label) => find(view, (node) => node.type === 'button' && node.children[0] === label);
const input = (view, name) => find(view, (node) => node.props?.name === name);
const hasText = (view, text) => Boolean(find(view, (node) => node.children?.includes(text)));
const submit = (view, data) => find(view, (node) => node.type === 'form').props.onSubmit({ currentTarget: data, preventDefault() {} });

function setup(browserEntry, { overview = missing, refresh = missing, saved = false, writable = true, accept = true, rpc } = {}) {
  let hookIndex;
  let currentHooks;
  function useState(initial) {
    const index = hookIndex++;
    const hooks = currentHooks;
    if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
    return [hooks[index], (next) => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next; }];
  }
  function useEffect(effect, deps) {
    const entry = useState(() => ({}))[0];
    if (!entry.deps || deps.some((dep, i) => !Object.is(dep, entry.deps[i]))) {
      entry.cleanup?.();
      entry.deps = deps;
      entry.cleanup = effect();
    }
  }
  const require = (name) => {
    assert.equal(name, 'react');
    return { createElement: h, useId: () => 'test-id', useRef: (value) => useState({ current: value })[0],
      useEffect, useState, useSyncExternalStore: (_subscribe, snapshot) => snapshot() };
  };
  require.async = async (name) => {
    assert.equal(name, './client.session-picker.js');
    return { registerSessionPicker() {} };
  };
  const plugin = browserEntry.factory(require);
  let snapshot = {
    status: 'ready', value: { ...previous, ...(saved && { accessToken: 'host-redacted-placeholder' }) },
    user: saved ? { accessToken: 'host-redacted-placeholder' } : {}, revision: 17, writable,
  };
  const calls = [];
  const reply = (value) => typeof value === 'function' ? value() : value;
  const api = {
    overview: async (args) => { calls.push(['overview', args]); return reply(overview); },
    refresh: async (args) => { calls.push(['refresh', args]); return reply(refresh); },
  };
  const form = {
    getSnapshot: () => snapshot,
    mutate: async (ops, revision) => {
      calls.push(['mutate', ops, revision]);
      if (!accept) return false;
      const value = { ...snapshot.value };
      const user = { ...snapshot.user };
      for (const { op, path: [key], value: next } of ops) {
        if (op === 'set') value[key] = user[key] = next;
        else { delete value[key]; delete user[key]; }
      }
      snapshot = { ...snapshot, value, user, revision: revision + 1 };
      return true;
    },
  };
  let mount;
  let dictionaries;
  let registration;
  const effects = [];
  plugin.apply({
    effect: (register) => { effects.push(register()); },
    locale: {
      register: (name, values) => { assert.equal(name, 'settings.apifoxDocs'); dictionaries = values; return () => { dictionaries = undefined; }; },
      bind: (name) => { assert.equal(name, 'settings.apifoxDocs'); return (key) => dictionaries.zh[key]; },
    },
    configForms: {
      get: (name) => { assert.equal(name, 'apifox-docs'); return form; },
      whileServed: (names, register) => {
        assert.deepEqual(names, ['apifox-docs']);
        mount = register;
        return () => { mount = undefined; };
      },
    },
    connection: { rpc: rpc ?? { async call(channel, endpoint, args) {
      assert.equal(channel, '/apifox-docs');
      return { ok: true, value: await api[endpoint](args) };
    } } },
    slots: {
      inject: (slot, register) => { assert.equal(slot, 'settings.section'); return register(); },
      register: (slot, render) => { registration = { slot, render }; return () => { registration = undefined; }; },
    },
  });
  assert.equal(registration, undefined);
  const disposePage = mount();
  assert.equal(registration.slot.name, 'settings.section');
  assert.equal(registration.slot.id, 'apifox-docs');
  assert.equal(registration.slot.label(), 'Apifox 文档');
  assert.equal(dictionaries.en.title, 'Apifox Docs');
  const componentHooks = new Map();
  return {
    calls, form, api: registration.slot.inject().api,
    page() { return registration.render({ ...registration.slot.inject(), t: (name) => dictionaries.zh[name] }); },
    view(key) {
      const page = this.page();
      const component = find(page, (node) => typeof node.type === 'function' && node.props.key === key);
      if (!componentHooks.has(key)) componentHooks.set(key, []);
      hookIndex = 0;
      currentHooks = componentHooks.get(key);
      return component.type(component.props);
    },
    dispose() {
      for (const hooks of componentHooks.values()) for (const entry of hooks) entry?.cleanup?.();
      disposePage();
      assert.equal(registration, undefined);
      for (const dispose of effects.reverse()) dispose();
      assert.equal(mount, undefined);
      assert.equal(dictionaries, undefined);
    },
  };
}

test('Apifox 设置页', async (t) => {
  let browserEntry;
  t.mock.method(globalThis, 'FormData', class FormData {
    constructor(values) { return values; }
  });
  globalThis.window = { __ModuleLoader__: { load(entry) { browserEntry = entry; } } };
  t.after(() => { delete globalThis.window; });
  await import('../../lib/client.js');
  assert.equal(browserEntry.id, 'dsh-apifox-docs');

  await t.test('检查按会话传递绑定版本，状态订阅从游标续读并在取消时终止', async (t) => {
    const pending = Promise.withResolvers();
    const calls = [];
    const rpc = { async call(channel, endpoint, args, signal) {
      calls.push({ channel, endpoint, args, signal });
      if (endpoint === 'checkNow') return { ok: true, value: { phase: 'watching' } };
      if (args.since === 'v2') return pending.promise;
      return { ok: true, value: { ok: true, cursor: args.since ? 'v2' : 'v1', changed: Boolean(args.since) } };
    } };
    const page = setup(browserEntry, { rpc });
    t.after(() => page.dispose());
    const params = { sessionId: 's', projectId: 7, revision: 'r' };
    assert.equal((await page.api.checkNow(params)).phase, 'watching');
    assert.equal(calls[0].endpoint, 'checkNow');
    assert.deepEqual(calls[0].args, params);
    let received = 0;
    const stop = page.api.subscribeStatus('s', () => { received++; });
    t.after(stop);
    await setImmediate();
    assert.equal(received, 2);
    assert.ok(calls.every(({ channel }) => channel === '/apifox-docs'));
    assert.ok(calls.slice(1).every(({ endpoint }) => endpoint === 'watchStatusChanged'));
    assert.deepEqual(calls.slice(1).map(({ args }) => args), [
      { sessionId: 's' }, { sessionId: 's', since: 'v1' }, { sessionId: 's', since: 'v2' },
    ]);
    stop();
    assert.equal(calls.at(-1).signal.aborted, true);
    pending.resolve({ ok: true, value: { ok: true, cursor: 'late', changed: true } });
    await setImmediate();
    assert.equal(received, 2);
  });

  await t.test('状态订阅中断后每秒补读，重连成功或离开面板即停止补读', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const pending = Promise.withResolvers();
    let received = 0, attempts = 0;
    const rpc = { async call() {
      if (++attempts === 1) throw new Error('offline');
      if (attempts === 2) return { ok: true, value: { ok: true, cursor: 'after', changed: false } };
      return pending.promise;
    } };
    const page = setup(browserEntry, { rpc });
    t.after(() => page.dispose());
    const stop = page.api.subscribeStatus('s', () => { received++; });
    await setImmediate();
    assert.equal(received, 1);
    t.mock.timers.tick(1000);
    assert.equal(received, 2);
    t.mock.timers.tick(4000);
    await setImmediate();
    assert.equal(attempts, 3);
    const before = received;
    t.mock.timers.tick(1500);
    assert.equal(received, before);
    stop();
    pending.reject(new Error('cancelled'));
    await setImmediate();
    t.mock.timers.tick(10000);
    assert.equal(received, before);
    assert.equal(attempts, 3);
  });

  await t.test('检查后端连接，保存新密钥后刷新项目，且不回填密钥', async (t) => {
    const page = setup(browserEntry, { refresh: connected });
    t.after(() => page.dispose());
    assert.ok(hasText(page.page(), '连接 Apifox 后，在「会话面板 → Apifox 文档」绑定本地目录。新会话会沿用该目录的默认项目。'));
    let view = page.view('connection');
    assert.ok(hasText(view, '正在检查连接…'));
    await setImmediate();
    view = page.view('connection');
    assert.ok(hasText(view, '未连接'));
    assert.equal(input(view, 'accessToken').props.type, 'password');
    assert.equal(input(view, 'accessToken').props.value, '');
    assert.equal(button(view, '连接并获取项目').props.disabled, true);
    input(view, 'accessToken').props.onChange({ target: { value: '   ' } });
    await submit(page.view('connection'));
    assert.deepEqual(page.calls, [['overview', {}]]);
    assert.ok(hasText(page.view('connection'), '请输入 API Key。'));
    input(view, 'accessToken').props.onChange({ target: { value: ' test-token ' } });
    await submit(page.view('connection'));
    assert.deepEqual(page.calls, [
      ['overview', {}], ['mutate', [{ op: 'set', path: ['accessToken'], value: 'test-token' }], 17], ['refresh', {}],
    ]);
    view = page.view('connection');
    assert.ok(hasText(view, '已连接'));
    assert.ok(hasText(view, '可访问项目'));
    assert.ok(hasText(view, 2));
    assert.equal(input(view, 'accessToken').props.value, '');
    assert.ok(button(view, '更换并获取项目'));
    await button(view, '刷新项目').props.onClick();
    assert.deepEqual(page.calls.slice(3), [['refresh', {}]]);
  });

  await t.test('已存密钥不代表连接，失败可重试，清除作用于已存密钥', async (t) => {
    const rejected = { ...connected, ok: false, connected: false, projects: [], code: 'AUTH_FAILED', detail: 'never render this' };
    const page = setup(browserEntry, { overview: rejected, saved: true });
    t.after(() => page.dispose());
    page.view('connection');
    await setImmediate();
    let view = page.view('connection');
    assert.ok(hasText(view, '未连接'));
    assert.equal(input(view, 'accessToken').props.value, '');
    assert.ok(hasText(view, 'Apifox 未接受此 API Key。请检查访问令牌，或创建新令牌后重试。'));
    assert.ok(!hasText(view, rejected.detail));
    assert.ok(button(view, '刷新项目'));
    button(view, '清除已存 API Key').props.onClick();
    button(page.view('connection'), '取消').props.onClick();
    assert.deepEqual(page.calls, [['overview', {}]]);
    button(page.view('connection'), '清除已存 API Key').props.onClick();
    await button(page.view('connection'), '确认清除').props.onClick();
    assert.deepEqual(page.calls.slice(1), [['mutate', [{ op: 'unset', path: ['accessToken'] }], 17], ['refresh', {}]]);
    view = page.view('connection');
    assert.ok(hasText(view, '未连接'));
    assert.equal(button(view, '清除已存 API Key'), undefined);
  });

  await t.test('已有项目可访问量为零时，给出处理提示和刷新入口', async (t) => {
    const page = setup(browserEntry, { overview: { ...connected, projects: [], code: 'EMPTY' } });
    t.after(() => page.dispose());
    page.view('connection');
    await setImmediate();
    const view = page.view('connection');
    assert.ok(hasText(view, '已连接'));
    assert.ok(hasText(view, 0));
    assert.ok(hasText(view, '此 API Key 当前可访问的项目为零。请检查 Apifox 项目权限。'));
    assert.ok(button(view, '刷新项目'));
  });

  await t.test('保存成功而刷新失败时，显示可重试反馈；保存拒绝时保留输入', async (t) => {
    const page = setup(browserEntry, { refresh: () => { throw new Error('raw backend error'); } });
    const denied = setup(browserEntry, { accept: false });
    t.after(() => { page.dispose(); denied.dispose(); });
    for (const editor of [page, denied]) editor.view('connection');
    await setImmediate();
    for (const editor of [page, denied]) {
      input(editor.view('connection'), 'accessToken').props.onChange({ target: { value: 'new-key' } });
      await submit(editor.view('connection'));
    }
    const failed = page.view('connection');
    assert.ok(hasText(failed, '连接状态未知'));
    assert.ok(hasText(failed, 'API Key 已保存，暂未完成验证。 无法与 DSH 的 Apifox 插件通信。请重新加载插件后刷新。'));
    assert.ok(button(failed, '刷新项目'));
    assert.ok(!hasText(failed, 'raw backend error'));
    const rejected = denied.view('connection');
    assert.equal(input(rejected, 'accessToken').props.value, 'new-key');
    assert.ok(hasText(rejected, '未能保存。请检查输入，或重新载入最新设置后再试。'));
    assert.deepEqual(denied.calls.map(([method]) => method), ['overview', 'mutate']);
  });

  await t.test('只读配置允许刷新，环境变量令牌不能从页面更换', async (t) => {
    const page = setup(browserEntry, { overview: { ...connected, tokenSource: 'environment' }, writable: false });
    t.after(() => page.dispose());
    page.view('connection');
    await setImmediate();
    const view = page.view('connection');
    assert.equal(input(view, 'accessToken'), undefined);
    assert.ok(hasText(view, '当前使用宿主环境变量 APIFOX_ACCESS_TOKEN。请在宿主环境中更换。'));
    await button(view, '刷新项目').props.onClick();
    assert.deepEqual(page.calls, [['overview', {}], ['refresh', {}]]);
  });

  await t.test('高级选项默认折叠，保存只写高级配置', async (t) => {
    const page = setup(browserEntry, { saved: true });
    t.after(() => page.dispose());
    const advanced = page.view('advanced');
    assert.equal(advanced.type, 'details');
    assert.equal(advanced.props.open, undefined);
    for (const key of ['enabled', 'adapter', 'include', 'exclude', 'watch', 'askOnChange', 'overwriteBehavior']) {
      assert.ok(input(advanced, key), key);
    }
    for (const key of ['accessToken', 'projectId', 'branchId', 'moduleId', 'targetEndpointFolderId', 'targetSchemaFolderId']) {
      assert.equal(input(advanced, key), undefined, key);
    }
    const data = new Map(Object.entries(previous).map(([key, value]) => [key, Array.isArray(value) ? value.join('\n') : String(value)]));
    data.set('accessToken', 'unrelated');
    data.set('projectId', '42');
    data.set('overwriteBehavior', 'OVERWRITE_EXISTING');
    await submit(advanced, data);
    assert.deepEqual(page.calls, [['mutate', [{ op: 'set', path: ['overwriteBehavior'], value: 'OVERWRITE_EXISTING' }], 17]]);
    assert.equal(page.form.getSnapshot().value.projectId, 9);
    assert.equal(page.form.getSnapshot().value.accessToken, 'host-redacted-placeholder');
  });
});

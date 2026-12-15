import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const h = (type, props, ...children) => ({ type, props: props ?? {}, children });
const section = 'conversation.session.panel.section';
const projects = [{ id: 11, name: 'Alpha', teamName: 'QA' }, { id: 22, name: 'Alpha', teamName: 'Dev' }];
const snapshot = (binding) => ({ ok: true, connected: true, projects, binding });

function find(node, match) {
  if (Array.isArray(node)) return node.map((child) => find(child, match)).find(Boolean);
  if (node && typeof node === 'object') return match(node) ? node : find(node.children, match);
}

const button = (view, label) => find(view, (node) => node.type === 'button' && node.children[0] === label);
const hasText = (view, text) => Boolean(find(view, (node) => node.children?.includes(text)));
const field = (view, type) => find(view, (node) => node.type === type);

function setup(responses, browser = {}, language = 'en') {
  const source = readFileSync(new URL('../../lib/client.session-picker.js', import.meta.url), 'utf8');
  let bundle;
  runInNewContext(source, { ...browser, window: { __ModuleLoader__: { load: (value) => { bundle = value; } } } });
  assert.equal(bundle.id, 'dsh-apifox-docs');
  assert.equal(bundle.chunk, 'client.session-picker.js');
  const { registerSessionPicker } = bundle.factory();
  let hookIndex;
  let hooks;
  function useState(initial) {
    const index = hookIndex++;
    const owner = hooks;
    if (!(index in owner)) owner[index] = initial;
    return [owner[index], (next) => { owner[index] = next; }];
  }
  function useEffect(effect) {
    const entry = useState({})[0];
    if (!entry.cleanup) {
      entry.cleanup = effect();
      hooks.cleanup = entry.cleanup;
    }
  }
  const calls = [];
  const api = Object.fromEntries(Object.entries(responses).map(([key, fn]) => [key, (args) => {
    calls.push([key, { ...args }]);
    return Promise.resolve(fn(args));
  }]));
  let registration;
  let dictionaries;
  const t = (key) => dictionaries[language][key];
  registerSessionPicker({
    effect: (apply) => apply(),
    locale: { register: (_name, dict) => { dictionaries = dict; }, bind: () => t },
    slots: {
      inject: (name, apply) => { assert.equal(name, section); return apply(); },
      register: (options, render) => { registration = { options, render }; },
    },
  }, { createElement: h, useEffect, useRef: (value) => useState({ current: value })[0], useState }, api);
  assert.equal(registration.options.name, section);
  assert.equal(registration.options.label(), language === 'en' ? 'Apifox Docs' : 'Apifox 文档');
  function mount(sessionId, component = registration.render({ sessionId, t })) {
    const mountHooks = [];
    assert.equal(component.props.key, sessionId);
    return {
      render() { hooks = mountHooks; hookIndex = 0; return component.type(component.props); },
      dispose() { mountHooks.cleanup(); },
    };
  }
  return { mount, calls };
}

test('session picker searches duplicate names and saves only on explicit action', async () => {
  const { mount, calls } = setup({
    overview: () => snapshot(null),
    bind: ({ projectId }) => ({ ...snapshot({ id: projectId, name: 'Alpha', available: true }), bindingSaved: true }),
  });
  const picker = mount('session-a');
  picker.render();
  await setImmediate();
  let view = picker.render();
  assert.ok(hasText(view, 'Alpha · QA (#11)'));
  assert.ok(hasText(view, 'Alpha · Dev (#22)'));
  field(view, 'input').props.onChange({ target: { value: 'Dev' } });
  view = picker.render();
  assert.equal(hasText(view, 'Alpha · QA (#11)'), false);
  field(view, 'select').props.onChange({ target: { value: '22' } });
  view = picker.render();
  assert.equal(calls.length, 1);
  button(view, 'Save selection').props.onClick();
  await setImmediate();
  assert.deepEqual(calls[1], ['bind', { sessionId: 'session-a', projectId: 22, previousProjectId: null }]);
  assert.ok(hasText(picker.render(), 'Session project saved.'));
});

test('a durable unbind succeeds while Apifox is disconnected', async () => {
  const disconnected = { ok: false, connected: false, projects: [], code: 'TOKEN_MISSING' };
  const { mount, calls } = setup({
    overview: () => ({ ...disconnected, binding: { id: 11, name: null, available: false } }),
    bind: () => ({ ...disconnected, binding: null, bindingSaved: true }),
  });
  const picker = mount('session-b');
  picker.render();
  await setImmediate();
  button(picker.render(), 'Remove binding').props.onClick();
  await setImmediate();
  const view = picker.render();
  assert.deepEqual(calls[1], ['bind', { sessionId: 'session-b', projectId: null, previousProjectId: 11 }]);
  assert.ok(hasText(view, 'Session project binding removed.'));
  assert.ok(hasText(view, 'Connect Apifox in the Apifox Docs settings first.'));
  assert.equal(find(view, (node) => node.props.role === 'alert'), undefined);
});

test('a stale binding write reloads the previous project ID before retry', async () => {
  let attempt = 0;
  const { mount, calls } = setup({
    overview: () => snapshot(null),
    bind: ({ projectId }) => ++attempt === 1
      ? { ...snapshot({ id: 11, name: 'Alpha', available: true }), ok: false, code: 'BINDING_CHANGED' }
      : { ...snapshot({ id: projectId, name: 'Alpha', available: true }), bindingSaved: true },
  });
  const picker = mount('session-c');
  picker.render();
  await setImmediate();
  field(picker.render(), 'select').props.onChange({ target: { value: '22' } });
  button(picker.render(), 'Save selection').props.onClick();
  await setImmediate();
  const conflict = picker.render();
  assert.equal(field(conflict, 'select').props.value, '11');
  assert.ok(find(conflict, (node) => node.props.role === 'alert'));
  field(conflict, 'select').props.onChange({ target: { value: '22' } });
  button(picker.render(), 'Save selection').props.onClick();
  await setImmediate();
  assert.deepEqual(calls[2], ['bind', { sessionId: 'session-c', projectId: 22, previousProjectId: 11 }]);
});

test('the session-scoped slot routes reads and writes to its own sessionId', async () => {
  const firstBinding = { id: 11, name: 'First session only', available: true };
  const secondBinding = { id: 22, name: 'Second session only', available: true };
  let resolveFirst;
  const firstOverview = new Promise((resolve) => { resolveFirst = resolve; });
  const { mount, calls } = setup({
    overview: ({ sessionId }) => sessionId === 'first' ? firstOverview : snapshot(secondBinding),
    bind: () => ({ ...snapshot(null), bindingSaved: true }),
  });
  const first = mount('first');
  first.render();
  first.dispose();
  const second = mount('second');
  second.render();
  await setImmediate();
  resolveFirst(snapshot(firstBinding));
  await setImmediate();
  const secondView = second.render();
  assert.ok(hasText(secondView, 'Second session only (#22)'));
  assert.equal(hasText(secondView, 'First session only (#11)'), false);
  button(secondView, 'Remove binding').props.onClick();
  await setImmediate();
  assert.deepEqual(calls, [
    ['overview', { sessionId: 'first' }],
    ['overview', { sessionId: 'second' }],
    ['bind', { sessionId: 'second', projectId: null, previousProjectId: 22 }],
  ]);
});

async function localPanel(t, responses, language) {
  let timer, observe, visibility;
  const browser = {
    setTimeout(fn, delay) { timer = { fn, delay }; return timer; },
    clearTimeout(id) { if (id === timer) timer = undefined; },
    IntersectionObserver: class {
      constructor(callback) { observe = (isIntersecting) => callback([{ isIntersecting }]); }
      observe() { observe(true); }
      disconnect() { observe = undefined; }
    },
    document: {
      hidden: false,
      addEventListener(_event, fn) { visibility = fn; },
      removeEventListener(_event, fn) { if (visibility === fn) visibility = undefined; },
    },
  };
  const { mount, calls } = setup({ overview: () => snapshot(projects[0]), ...responses }, browser, language);
  const picker = mount('session-local');
  picker.render();
  await setImmediate();
  const component = find(picker.render(), (node) => typeof node.type === 'function');
  const local = mount(11, component);
  local.render();
  await setImmediate();
  t.after(() => {
    local.dispose();
    picker.dispose();
    assert.equal(timer, undefined);
    assert.equal(observe, undefined);
    assert.equal(visibility, undefined);
  });
  return {
    calls, view: local.render, delay: () => timer?.delay,
    async tick() { timer.fn(); await setImmediate(); },
    async intersect(active) { observe(active); await setImmediate(); },
    async hide(hidden) { browser.document.hidden = hidden; visibility(); await setImmediate(); },
  };
}

test('local baseline reads status while visible and watches for changes after initialization', async (t) => {
  const states = [
    { phase: 'queued' }, { phase: 'initializing' },
    { phase: 'watching', endpoints: 5, observed: 5, synced: 0, pending: 0, lastCheckedAt: '2026-12-15T02:03:00Z' },
    { phase: 'watching', pending: 2 },
  ];
  const panel = await localPanel(t, { autoStatus: () => ({ projectId: 11, ...states.shift() }) });
  assert.deepEqual(panel.calls[1], ['autoStatus', { sessionId: 'session-local' }]);
  assert.equal(panel.delay(), 1000);
  await panel.tick();
  assert.ok(field(panel.view(), 'progress'));
  await panel.tick();
  const view = panel.view();
  assert.ok(hasText(view, 'Watching'));
  assert.ok(hasText(view, 'Local only'));
  assert.ok(hasText(view, 0));
  assert.equal(field(view, 'time').props.dateTime, '2026-12-15T02:03:00.000Z');
  assert.equal(panel.delay(), 5000);
  await panel.intersect(false);
  assert.equal(panel.delay(), undefined);
  await panel.hide(true);
  await panel.intersect(true);
  assert.equal(panel.delay(), undefined);
  await panel.hide(false);
  assert.ok(hasText(panel.view(), 2));
});

test('local folder selection, switching and retry send only session-bound IDs', async (t) => {
  const candidates = [
    { id: 'one', root: 'api', framework: 'Laravel' }, { id: 'two', root: 'shop', framework: 'webman' },
  ];
  const panel = await localPanel(t, {
    autoStatus: () => ({ projectId: 11, phase: 'select', candidates }),
    selectRoot: ({ candidateId }) => candidateId === 'one'
      ? { projectId: 11, phase: 'ready', root: 'api', candidates }
      : { projectId: 11, phase: 'error', code: 'INCOMPLETE_SOURCE' },
    retry: () => ({ projectId: 11, phase: 'initializing' }),
  }, 'zh');
  button(panel.view(), 'api · Laravel').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), '更换本地目录'));
  assert.equal(button(panel.view(), 'api · Laravel'), undefined);
  button(panel.view(), 'shop · webman').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), '部分源码无法读取或解析，未建立新基准。'));
  button(panel.view(), '重试').props.onClick();
  await setImmediate();
  assert.deepEqual(panel.calls.slice(2), [
    ['selectRoot', { sessionId: 'session-local', projectId: 11, candidateId: 'one' }],
    ['selectRoot', { sessionId: 'session-local', projectId: 11, candidateId: 'two' }],
    ['retry', { sessionId: 'session-local', projectId: 11 }],
  ]);
  assert.ok(hasText(panel.view(), '正在建立基准…'));
});

test('stale poll cannot overwrite a newer retry or show another project’s counts', async (t) => {
  let resolveRead;
  let n = 0;
  const panel = await localPanel(t, {
    autoStatus: () => ++n === 1 ? { projectId: 11, phase: 'error', code: 'FAILED' }
      : new Promise((resolve) => { resolveRead = resolve; }),
    retry: () => ({ projectId: 11, phase: 'watching' }),
  });
  await panel.tick();
  button(panel.view(), 'Retry').props.onClick();
  await setImmediate();
  resolveRead({ projectId: 22, phase: 'ready', endpoints: 999 });
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Watching'));
  assert.equal(hasText(panel.view(), 999), false);
});

const ready = { phase: 'watching', projectId: 11, root: 'api', observed: 4, publishable: 2, failed: 1 };
const initialPlan = { planId: 'plan1', projectId: 11, projectName: 'Alpha', root: 'api', branch: 'main',
  branchId: 15, moduleId: 19, targetEndpointFolderId: 21, targetSchemaFolderId: 45, overwriteBehavior: 'OVERWRITE_EXISTING',
  retry: false, total: 2, excluded: { changed: 1, synced: 0, uncertain: 1 } };
const running = { jobId: 'job1', phase: 'running', succeeded: 1, failed: 0, total: 2, failures: [] };
const target = { sessionId: 'session-local', projectId: 11 };

test('pausing a session leaves counts, upload progress and cancellation available', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, revision: 'a', job: running }),
    pauseWatch: () => ({ ...ready, phase: 'paused', revision: 'b', job: running }),
    publishCancel: () => ({ ok: true, job: { ...running, phase: 'cancelled' } }),
    resumeWatch: () => ({ ...ready, phase: 'queued', revision: 'c' }),
  }, 'zh');
  const pause = button(panel.view(), '暂停监听');
  assert.equal(pause.props.disabled, false);
  pause.props.onClick();
  await setImmediate();
  pause.props.onClick();
  const paused = panel.view();
  assert.ok(hasText(paused, '监听已暂停'));
  assert.ok(hasText(paused, 4));
  assert.ok(hasText(paused, '正在上传'));
  assert.equal(field(paused, 'progress').props.value, 1);
  assert.equal(panel.delay(), 1000);
  assert.equal(button(paused, '取消上传').props.disabled, false);
  assert.equal(button(paused, '继续监听').props.disabled, false);
  button(paused, '取消上传').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), '上传已取消'));
  button(panel.view(), '继续监听').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), '扫描排队中'));
  assert.deepEqual(panel.calls.slice(2), [
    ['pauseWatch', { ...target, revision: 'a' }],
    ['publishCancel', { ...target, jobId: 'job1' }],
    ['resumeWatch', { ...target, revision: 'b' }],
  ]);
});

test('waiting sessions can pause and resume without retrying a busy watcher', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, phase: 'waiting', revision: 'w' }),
    pauseWatch: () => ({ ...ready, phase: 'paused', revision: 'p', candidates: [{ id: 'two', root: 'shop' }] }),
    resumeWatch: () => ({ ...ready, revision: 'r' }),
  });
  assert.ok(hasText(panel.view(), 'Waiting to watch'));
  assert.equal(button(panel.view(), 'Retry'), undefined);
  button(panel.view(), 'Pause watching').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Watching paused'));
  assert.equal(hasText(panel.view(), 'Change local folder'), false);
  assert.equal(button(panel.view(), 'Preview initial upload (2)'), undefined);
  button(panel.view(), 'Resume watching').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Watching'));
});

test('previews destination without publishing, consumes confirmation once and permits cancellation', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: () => ({ ok: true, plan: initialPlan }),
    publishConfirm: () => ({ ok: true, job: running }),
    publishCancel: () => ({ ok: true, job: { ...running, phase: 'cancelled' } }),
  }, 'zh');
  button(panel.view(), '预览首次上传 (2)').props.onClick();
  await setImmediate();
  await panel.tick();
  for (const value of ['Alpha (#11)', 'api', 'main', 15, 19, 21, 45, '覆盖已有内容', '不确定的接口', '已同步后变更']) {
    assert.ok(hasText(panel.view(), value), value);
  }
  assert.deepEqual(panel.calls.slice(2), [['publishPlan', { ...target, retry: false }], ['autoStatus', { sessionId: target.sessionId }]]);
  const confirm = button(panel.view(), '确认上传').props.onClick;
  confirm();
  confirm();
  await setImmediate();
  confirm();
  assert.equal(panel.delay(), 1000);
  assert.equal(field(panel.view(), 'progress').props.value, 1);
  button(panel.view(), '取消上传').props.onClick();
  await setImmediate();
  assert.deepEqual(panel.calls.slice(4), [['publishConfirm', { ...target, planId: 'plan1' }], ['publishCancel', { ...target, jobId: 'job1' }]]);
  assert.ok(hasText(panel.view(), '上传已取消'));
  assert.ok(hasText(panel.view(), '已发送的请求可能已在 Apifox 生效，重试前请先核对。'));
});

test('failed-only retry shows causes and rejects expired plans without automatic resubmission', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, job: { ...running, phase: 'partial', failed: 1, failures: [{ id: 'item1', code: 'TIMEOUT' }] } }),
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, retry: true, total: 1 } }),
    publishConfirm: () => ({ ok: false, code: 'PLAN_CHANGED' }),
  });
  assert.ok(hasText(panel.view(), 'Upload request timed out.'));
  button(panel.view(), 'Preview failed uploads (1)').props.onClick();
  await setImmediate();
  assert.deepEqual(panel.calls[2], ['publishPlan', { ...target, retry: true }]);
  button(panel.view(), 'Confirm upload').props.onClick();
  await setImmediate();
  await panel.tick();
  assert.ok(hasText(panel.view(), 'Preview expired. Preview again and check the destination.'));
  assert.equal(button(panel.view(), 'Confirm upload'), undefined);
  assert.equal(panel.calls.filter(([key]) => key === 'publishConfirm').length, 1);
});

test('dismissing a preview or changing folders invalidates its old confirm action', async (t) => {
  let root = 'api';
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, root }),
    publishPlan: () => ({ ok: true, plan: initialPlan }),
  });
  for (const dismiss of [true, false]) {
    button(panel.view(), 'Preview initial upload (2)').props.onClick();
    await setImmediate();
    const confirm = button(panel.view(), 'Confirm upload').props.onClick;
    if (dismiss) button(panel.view(), 'Dismiss preview').props.onClick();
    else { root = 'shop'; await panel.tick(); }
    assert.equal(button(panel.view(), 'Confirm upload'), undefined);
    confirm();
    assert.ok(!panel.calls.some(([key]) => key === 'publishConfirm'));
  }
});

test('lost preview and confirmation responses report distinct remote risks', async (t) => {
  let attempt = 0;
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: () => {
      if (!attempt++) throw new Error('offline');
      return { ok: true, plan: initialPlan };
    },
    publishConfirm: () => { throw new Error('offline'); },
  });
  const preview = () => button(panel.view(), 'Preview initial upload (2)').props.onClick();
  preview();
  await setImmediate();
  const alert = () => find(panel.view(), (node) => node.props.role === 'alert').children.join('');
  assert.doesNotMatch(alert(), /may have taken effect/);
  preview();
  await setImmediate();
  button(panel.view(), 'Confirm upload').props.onClick();
  await setImmediate();
  assert.match(alert(), /may have taken effect/);
  assert.equal(button(panel.view(), 'Confirm upload'), undefined);
});

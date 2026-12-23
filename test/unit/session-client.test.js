import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { panelStatus } from '../../lib/auto/panel.js';

const h = (type, props, ...children) => ({ type, props: props ?? {}, children });
const section = 'conversation.session.panel.section';
const projects = [{ id: 11, name: 'Alpha', teamName: 'QA' }, { id: 22, name: 'Alpha', teamName: 'Dev' }];
const candidates = [{ id: 'one', root: 'api', framework: 'Laravel' }, { id: 'two', root: 'shop', framework: 'webman' }];
const snapshot = (project, extra = {}) => {
  const binding = project && { source: 'directory', available: true, localRoot: 'api', revision: 'v1', ...project };
  return { ok: true, connected: true, projects, binding, directoryBinding: binding, candidates: [candidates[0]],
    candidateId: 'one', ...extra };
};

function find(node, match) {
  if (Array.isArray(node)) return node.map((child) => find(child, match)).find(Boolean);
  if (node && typeof node === 'object') return match(node) ? node : find(node.children, match);
}

const button = (view, label) => find(view, (node) => node.type === 'button' && (node.children.includes(label) || node.props['aria-label'] === label));
const hasProject = (view, label) => Boolean(find(view, (node) => node.type === 'strong' && node.props.title === label));
const hasText = (view, text) => Boolean(find(view, (node) => node.children?.includes(text)));
const field = (view, type) => find(view, (node) => node.type === type);
const metric = (view, key) => find(view, (node) => node.type === 'dd' && node.props.key === key + '-value')?.children[0];
const initialCounts = { total: 5, pending: 5, changed: 0, actionable: 5, safe: 0, unpublished: 5, synced: 0,
  sync: 0, issues: 0, catalog: 5,
  added: 0, modified: 0, removed: 0, ignored: 0, failed: 0, uncertain: 0 };

function setup(responses, browser = {}, language = 'en', loadChanges) {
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
      if (entry.cleanup) hooks.cleanup = entry.cleanup;
    }
  }
  const calls = [];
  const api = Object.fromEntries(Object.entries(responses).map(([key, fn]) => [key, (args) => {
    calls.push([key, { ...args }]);
    return Promise.resolve(fn(args)).then((result) => ['autoStatus', 'checkNow', 'retry', 'resumeWatch', 'pauseWatch'].includes(key)
      && result?.phase && !result.statusKey ? panelStatus(result) : result);
  }]));
  if (responses.subscribeStatus) api.subscribeStatus = responses.subscribeStatus;
  api.recommend ??= async ({ candidateId }) => ({ ok: true, candidateId, candidates: [], ambiguity: false });
  let registration, counter;
  let dictionaries;
  const t = (key, params) => dictionaries[language][key].replace(/\{(\w+)\}/g, (_, name) => params?.[name]);
  registerSessionPicker({
    sidebarRightTabs: { register() {} },
    sidebarRight: { mounted: { getSnapshot: () => 'session-local' }, enterFullscreen() {},
      openContent(_kind, target) { calls.push(['openContent', target]); } },
    effect: (apply) => apply(),
    locale: { register: (_name, dict) => { dictionaries = dict; }, bind: () => t, getSnapshot: () => ({ active: language }) },
    slots: {
      inject: (name, apply) => { if (name !== 'sidebar.right.pane.tab') return apply(); },
      register: (options, render) => {
        if (options.name === section) registration = { options, render };
        else counter = { options, render };
      },
    },
  }, { createElement: h, useEffect, useRef: (value) => useState({ current: value })[0], useState }, api, loadChanges);
  assert.equal(registration.options.name, section);
  assert.equal(counter.options.name, section + '.actions');
  assert.equal(counter.options.key, registration.options.id);
  assert.equal(registration.options.label(), language === 'en' ? 'Apifox Docs' : 'Apifox 文档');
  function mount(sessionId, component = registration.render({ sessionId, t })) {
    const mountHooks = [];
    assert.equal(component.props.key, sessionId);
    return {
      render() { hooks = mountHooks; hookIndex = 0; return component.type(component.props); },
      dispose() { mountHooks.cleanup(); },
    };
  }
  return { mount, calls, counter };
}

test('折叠标题保留上次计数并标注读取失败，恢复为零后隐藏徽标', async () => {
  let push, fail = false, pending = 7;
  const { mount, counter } = setup({
    subscribeStatus(id, listener) { assert.equal(id, 'folded'); push = listener; return () => { push = null; }; },
    autoStatus() { if (fail) throw new Error('offline'); return { phase: 'watching', counts: { pending } }; },
  }, {}, 'zh');
  const badge = mount('folded', { type: counter.render, props: { key: 'folded', sessionId: 'folded' } });
  assert.equal(badge.render(), null);
  await setImmediate();
  assert.equal(badge.render().children[0], 7);
  fail = true; await push();
  assert.equal(badge.render().children[0], 7);
  assert.match(badge.render().props.title, /过期/);
  fail = false; pending = 3; await push();
  assert.doesNotMatch(badge.render().props.title, /过期/);
  assert.equal(badge.render().children[0], 3);
  pending = 0; await push();
  assert.equal(badge.render(), null);
  badge.dispose(); assert.equal(push, null);
});

test('session picker searches duplicate names and saves only on explicit action', async () => {
  const { mount, calls } = setup({
    overview: () => snapshot(null),
    bind: ({ projectId }) => ({ ...snapshot({ id: projectId, name: 'Alpha', available: true }), bindingSaved: true }),
  });
  const picker = mount('session-a');
  picker.render();
  await setImmediate();
  assert.equal(field(picker.render(), 'select'), undefined);
  button(picker.render(), 'Choose Apifox project').props.onClick();
  let view = picker.render();
  assert.ok(hasText(view, 'Alpha · QA (#11)'));
  assert.ok(hasText(view, 'Alpha · Dev (#22)'));
  field(view, 'input').props.onChange({ target: { value: 'Dev' } });
  view = picker.render();
  assert.equal(hasText(view, 'Alpha · QA (#11)'), false);
  field(view, 'select').props.onChange({ target: { value: '22' } });
  view = picker.render();
  assert.equal(calls.length, 1);
  button(view, 'Link folder').props.onClick();
  await setImmediate();
  assert.deepEqual(calls[1], ['bind', { sessionId: 'session-a', projectId: 22, previousProjectId: null,
    mode: 'directory', candidateId: 'one', revision: null }]);
  assert.ok(hasText(picker.render(), 'Folder default saved.'));
});

const suggested = (projectId, confidence = 'high') => ({
  projectId, confidence, score: { high: 0.9, medium: 0.7, low: 0.5 }[confidence], reasonCodes: ['history', 'git-remote'],
});
const recommendation = (extra = {}) => ({ ok: true, candidateId: 'one', candidates: [suggested(22)],
  selectedDefault: 22, ambiguity: false, ...extra });

async function openPicker(responses, language = 'en') {
  const { mount, calls } = setup({ overview: () => snapshot(null), ...responses }, {}, language);
  const picker = mount('recommend');
  picker.render();
  await setImmediate();
  button(picker.render(), language === 'en' ? 'Choose Apifox project' : '选择 Apifox 项目').props.onClick();
  return { picker, calls };
}

test('unique recommendation highlights the catalog project and only binds on explicit confirmation', async () => {
  const { picker, calls } = await openPicker({
    recommend: () => recommendation({ candidates: [{ ...suggested(22), name: 'Old name' }] }),
    bind: () => snapshot(projects[1], { bindingSaved: true }),
  }, 'zh');
  const view = picker.render();
  assert.deepEqual(calls, [['overview', { sessionId: 'recommend' }], ['recommend', { sessionId: 'recommend', candidateId: 'one' }]]);
  assert.ok(hasText(view, '上次使用 · Git 仓库名匹配'));
  assert.equal(field(view, 'select').props.value, '22');
  assert.ok(find(view, (node) => node.props['aria-pressed'] && hasText(node, 'Alpha · Dev (#22)')));
  const confirm = button(view, '确认绑定目录');
  assert.ok(hasText(find(view, node => node.type === 'footer'), 'Alpha · Dev (#22)'));
  confirm.props.onClick();
  await setImmediate();
  assert.deepEqual(calls[2], ['bind', { sessionId: 'recommend', projectId: 22, previousProjectId: null,
    mode: 'directory', candidateId: 'one', revision: null }]);
  assert.ok(hasProject(picker.render(), 'Alpha · Dev (#22)'));
});

test('similar matches and duplicate names require a choice before confirmation', async () => {
  const { picker, calls } = await openPicker({ recommend: () => recommendation({
    candidates: [suggested(22), suggested(11)], ambiguity: true, selectedDefault: undefined,
  }) });
  const view = picker.render();
  assert.ok(hasText(view, 'Similar projects found. Check the team and project ID.'));
  assert.equal(field(view, 'select').props.value, '');
  assert.equal(button(view, 'Link folder').props.disabled, true);
  const cards = find(view, (node) => node.props['aria-label'] === 'Suggested projects');
  assert.ok(hasText(cards, 'Alpha · Dev (#22)'));
  find(cards, (node) => node.type === 'button' && hasText(node, 'Alpha · QA (#11)')).props.onClick();
  assert.equal(field(picker.render(), 'select').props.value, '11');
  assert.equal(button(picker.render(), 'Link folder').props.disabled, false);
  button(picker.render(), 'Cancel').props.onClick();
  assert.equal(calls.some(([method]) => method === 'bind'), false);
});

test('medium matches explain the ranking, low matches only sort the catalog', async () => {
  for (const confidence of ['low', 'medium']) {
    const { picker } = await openPicker({ recommend: () => recommendation({
      candidates: [{ ...suggested(22, confidence), reasonCodes: ['composer-name', 'directory-name'] }], selectedDefault: undefined,
    }) });
    const view = picker.render();
    assert.equal(hasText(view, 'Suggested projects'), confidence === 'medium');
    assert.equal(hasText(view, 'Composer package name matches · Folder name matches'), confidence === 'medium');
    assert.equal(field(view, 'select').children[1].props.value, '22');
    assert.equal(field(view, 'select').props.value, '');
  }
});

test('search, explicit selection and clearing a draft win over a late recommendation', async () => {
  for (const value of [null, '11', '']) {
    let resolve;
    const { picker } = await openPicker({ recommend: () => new Promise((done) => { resolve = done; }) });
    if (value === null) field(picker.render(), 'input').props.onChange({ target: { value: 'Alpha' } });
    else field(picker.render(), 'select').props.onChange({ target: { value } });
    resolve(recommendation());
    await setImmediate();
    assert.equal(field(picker.render(), 'input').props.value, value === null ? 'Alpha' : '');
    assert.equal(field(picker.render(), 'select').props.value, value ?? '');
    assert.equal(button(picker.render(), 'Link folder').props.disabled, !value);
  }
});

test('opening the native selector freezes its order while recommendation is pending', async () => {
  let resolve;
  const { picker } = await openPicker({ recommend: () => new Promise((done) => { resolve = done; }) });
  field(picker.render(), 'select').props.onFocus();
  resolve(recommendation());
  await setImmediate();
  const select = field(picker.render(), 'select');
  assert.equal(select.props.value, '');
  assert.equal(select.children[1].props.value, '11');
});

test('three visible suggestions retain history, suppress unknown reasons and keep the full list searchable', async () => {
  const list = [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: `Project ${id}` }));
  const ranked = list.map(({ id }) => ({ ...suggested(id), reasonCodes: id === 5 ? ['history'] : ['git-remote', 'unknown'] }));
  const { picker } = await openPicker({
    overview: () => snapshot(null, { projects: list }),
    recommend: () => recommendation({ candidates: ranked, ambiguity: true, selectedDefault: undefined }),
  });
  const cards = find(picker.render(), (node) => node.props['aria-label'] === 'Suggested projects');
  assert.equal(cards.children.filter((node) => node.type === 'button').length, 3);
  assert.ok(hasText(cards, 'Previously used'));
  assert.ok(hasText(cards, 'Git repository name matches'));
  field(picker.render(), 'input').props.onChange({ target: { value: '#6' } });
  assert.equal(hasText(picker.render(), 'Suggested projects'), false);
  assert.equal(field(picker.render(), 'select').children[1].props.value, '6');
});

test('refresh discards stale requests and search cannot revive a suggested default', async () => {
  const pending = [];
  const { picker } = await openPicker({ recommend: () => new Promise((done) => pending.push(done)), refresh: () => snapshot(null) });
  button(picker.render(), 'Refresh projects').props.onClick();
  await setImmediate();
  pending[1](recommendation({ candidates: [suggested(11)], selectedDefault: 11 }));
  await setImmediate();
  pending[0](recommendation());
  await setImmediate();
  assert.equal(field(picker.render(), 'select').props.value, '11');
  for (const value of ['Dev', '']) {
    field(picker.render(), 'input').props.onChange({ target: { value } });
    assert.equal(field(picker.render(), 'select').props.value, '');
  }
});

test('failed, empty, stale and out-of-catalog recommendations leave ordinary manual selection available', async () => {
  for (const recommend of [() => { throw new Error('timeout'); }, () => ({ ok: false, code: 'FORBIDDEN' }),
    () => recommendation({ candidateId: 'two' }), () => recommendation({ candidates: [] }),
    () => recommendation({ candidates: [suggested(99)], selectedDefault: 99 })]) {
    const { picker } = await openPicker({ recommend });
    const view = picker.render();
    assert.equal(hasText(view, 'Suggested projects'), false);
    assert.equal(field(view, 'select').props.value, '');
    field(view, 'select').props.onChange({ target: { value: '11' } });
    assert.equal(button(picker.render(), 'Link folder').props.disabled, false);
  }
});

test('existing bindings only offer alternatives on explicit change and never preselect a replacement', async () => {
  const { mount, calls } = setup({ overview: () => snapshot(projects[0]), recommend: () => recommendation() });
  const picker = mount('linked');
  picker.render();
  await setImmediate();
  button(picker.render(), 'Switch for this session only').props.onClick();
  button(picker.render(), 'Cancel').props.onClick();
  assert.equal(calls.length, 1);
  button(picker.render(), 'Change folder default').props.onClick();
  await setImmediate();
  assert.ok(hasText(picker.render(), 'Suggested projects'));
  assert.equal(field(picker.render(), 'select').props.value, '');
  assert.equal(button(picker.render(), 'Confirm default change').props.disabled, true);
  assert.deepEqual(calls.map(([method]) => method), ['overview', 'recommend']);
});

test('a disconnected session can explicitly remove a folder binding after confirmation', async () => {
  const disconnected = { ok: false, connected: false, projects: [], code: 'TOKEN_MISSING' };
  const { mount, calls } = setup({
    overview: () => snapshot({ id: 11, name: null, available: false }, disconnected),
    bind: () => snapshot(null, { ...disconnected, bindingSaved: true }),
  });
  const picker = mount('session-b');
  picker.render();
  await setImmediate();
  button(picker.render(), 'Remove folder binding').props.onClick();
  assert.equal(calls.length, 1);
  button(picker.render(), 'Confirm removal').props.onClick();
  await setImmediate();
  const view = picker.render();
  assert.deepEqual(calls[1], ['bind', { sessionId: 'session-b', projectId: null, previousProjectId: 11,
    mode: 'directory', candidateId: 'one', revision: 'v1' }]);
  assert.ok(hasText(view, 'Folder binding removed.'));
  assert.ok(hasText(view, 'Connect Apifox in the Apifox Docs settings first.'));
  assert.equal(find(view, (node) => node.props.role === 'alert'), undefined);
});

test('a stale first binding keeps the draft but requires explicit confirmation of a directory change', async () => {
  let attempt = 0;
  const { mount, calls } = setup({
    overview: () => snapshot(null),
    bind: () => ++attempt === 1
      ? snapshot(projects[0], { ok: false, code: 'BINDING_CHANGED' })
      : snapshot({ ...projects[1], revision: 'v2' }, { bindingSaved: true }),
  });
  const picker = mount('session-c');
  picker.render();
  await setImmediate();
  assert.equal(field(picker.render(), 'select'), undefined);
  button(picker.render(), 'Choose Apifox project').props.onClick();
  field(picker.render(), 'input').props.onChange({ target: { value: 'Dev' } });
  field(picker.render(), 'select').props.onChange({ target: { value: '22' } });
  button(picker.render(), 'Link folder').props.onClick();
  await setImmediate();
  const conflict = picker.render();
  assert.equal(field(conflict, 'select'), undefined);
  assert.ok(find(conflict, (node) => node.props.role === 'alert'));
  button(conflict, 'Change folder default').props.onClick();
  const editor = picker.render();
  assert.equal(field(editor, 'input').props.value, 'Dev');
  assert.equal(field(editor, 'select').props.value, '22');
  assert.ok(hasText(editor, 'Pending uploads to the previous project will be cancelled.'));
  button(editor, 'Confirm default change').props.onClick();
  await setImmediate();
  assert.deepEqual(calls[2], ['bind', { sessionId: 'session-c', projectId: 22, previousProjectId: 11,
    mode: 'directory', candidateId: 'one', revision: 'v1' }]);
});

test('new sessions inherit the folder with no editor and temporary overrides must be restored before changing it', async () => {
  const main = snapshot(projects[0]);
  const { mount, calls } = setup({
    overview: () => main,
    bind: ({ mode }) => mode === 'restore' ? { ...main, bindingSaved: true } : snapshot({ ...projects[1], source: 'session-override', revision: 'override' },
      { bindingSaved: true, directoryBinding: main.binding }),
  }, {}, 'zh');
  for (const id of ['one', 'two', 'three']) {
    const inherited = mount(id);
    inherited.render();
    await setImmediate();
    const view = inherited.render();
    assert.ok(hasProject(view, 'Alpha · QA (#11)'));
    assert.ok(hasText(view, 'api'));
    assert.equal(field(view, 'input'), undefined);
    assert.equal(field(view, 'select'), undefined);
    assert.equal(button(view, '确认绑定目录'), undefined);
    inherited.dispose();
  }
  const picker = mount('override');
  picker.render();
  await setImmediate();
  button(picker.render(), '仅本次会话切换项目').props.onClick();
  field(picker.render(), 'select').props.onChange({ target: { value: '22' } });
  button(picker.render(), '确认临时切换').props.onClick();
  await setImmediate();
  const temporary = picker.render();
  assert.ok(hasText(temporary, '临时项目 · 仅本次会话'));
  assert.ok(hasProject(temporary, 'Alpha · Dev (#22)'));
  assert.equal(button(temporary, '更换此目录的项目'), undefined);
  assert.equal(button(temporary, '解除目录绑定'), undefined);
  button(temporary, '恢复使用目录默认绑定').props.onClick();
  const confirm = find(picker.render(), node => node.type?.name === 'Dialog' && node.props.title === '恢复使用目录默认绑定');
  for (const label of ['api', 'Alpha · QA (#11)', 'Alpha · Dev (#22)', '恢复后使用']) assert.ok(hasText(confirm, label));
  assert.equal(button(confirm, '取消').props.autoFocus, true);
  button(confirm, '取消').props.onClick();
  assert.equal(button(picker.render(), '恢复使用目录默认绑定').props.autoFocus, true);
  button(picker.render(), '恢复使用目录默认绑定').props.onClick();
  button(picker.render(), '确认恢复默认项目').props.onClick();
  await setImmediate();
  assert.ok(button(picker.render(), '更换此目录的项目'));
  assert.deepEqual(calls.slice(4), [
    ['bind', { sessionId: 'override', projectId: 22, previousProjectId: 11, mode: 'session-override', revision: 'v1', candidateId: 'one' }],
    ['bind', { sessionId: 'override', projectId: null, previousProjectId: 22, mode: 'restore', revision: 'override', candidateId: 'one' }],
  ]);
});

test('a lost binding reply keeps the selected project and search until a refresh resolves the outcome', async () => {
  const { mount, calls } = setup({
    overview: () => snapshot(null), refresh: () => snapshot(null),
    bind: () => { throw new Error('offline'); },
  });
  const picker = mount('lost');
  picker.render();
  await setImmediate();
  assert.equal(field(picker.render(), 'select'), undefined);
  button(picker.render(), 'Choose Apifox project').props.onClick();
  field(picker.render(), 'input').props.onChange({ target: { value: 'Dev' } });
  field(picker.render(), 'select').props.onChange({ target: { value: '22' } });
  button(picker.render(), 'Link folder').props.onClick();
  await setImmediate();
  const failed = picker.render();
  assert.equal(field(failed, 'input').props.value, 'Dev');
  assert.equal(field(failed, 'select').props.value, '22');
  assert.equal(button(failed, 'Link folder').props.disabled, true);
  button(failed, 'Refresh projects').props.onClick();
  await setImmediate();
  assert.equal(button(picker.render(), 'Link folder').props.disabled, false);
  assert.equal(calls.filter(([key]) => key === 'bind').length, 1);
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
  assert.ok(hasProject(secondView, 'Second session only (#22)'));
  assert.equal(hasProject(secondView, 'First session only (#11)'), false);
  button(secondView, 'Remove folder binding').props.onClick();
  button(second.render(), 'Confirm removal').props.onClick();
  await setImmediate();
  assert.deepEqual(calls, [
    ['overview', { sessionId: 'first' }],
    ['overview', { sessionId: 'second' }],
    ['bind', { sessionId: 'second', projectId: null, previousProjectId: 22, mode: 'directory', revision: 'v1', candidateId: 'one' }],
  ]);
});

async function localPanel(t, responses, language, loadChanges, navigation) {
  let timer, expiry, observe, visibility;
  const browser = {
    setTimeout(fn, delay) {
      if (delay > 10000) return expiry = { fn, delay };
      return timer = { fn, delay };
    },
    clearTimeout(id) { if (id === timer) timer = undefined; if (id === expiry) expiry = undefined; },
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
  const { mount, calls } = setup({ overview: () => snapshot(projects[0]), ...responses }, browser, language, loadChanges);
  const picker = mount('session-local');
  picker.render();
  await setImmediate();
  const component = find(picker.render(), (node) => typeof node.type === 'function');
  if (loadChanges || navigation) Object.assign(component.props, { expanded: true, route: {}, ...navigation });
  const local = mount(component.props.key, component);
  local.render();
  await setImmediate();
  t.after(() => {
    local.dispose();
    picker.dispose();
    assert.equal(timer, undefined);
    assert.equal(expiry, undefined);
    assert.equal(observe, undefined);
    assert.equal(visibility, undefined);
  });
  return {
    diagnostics() {
      const first = local.render();
      const trigger = button(first, language === 'zh' ? '详细统计与诊断' : 'Statistics and diagnostics');
      if (!trigger) return null;
      trigger.props.onClick();
      const dialog = find(local.render(), (node) => node.type?.name === 'Diagnostics');
      const child = mount(dialog.props.key, dialog);
      const result = child.render();
      dialog.props.close();
      return result;
    },
    calls, mount, view: local.render, picker: picker.render, delay: () => timer?.delay,
    async tick() { timer.fn(); await setImmediate(); },
    expirePreview() { expiry.fn(); },
    async intersect(active) { observe(active); await setImmediate(); },
    async hide(hidden) { browser.document.hidden = hidden; visibility(); await setImmediate(); },
  };
}

test('local baseline reads status while visible and watches for changes after initialization', async (t) => {
  const states = [
    { phase: 'queued' }, { phase: 'initializing' },
    { phase: 'watching', counts: initialCounts, lastCheckedAt: '2026-12-15T02:03:00Z' },
    { phase: 'watching', counts: { ...initialCounts, pending: 2, actionable: 2, unpublished: 2, synced: 3 } },
  ];
  const panel = await localPanel(t, { autoStatus: () => ({ projectId: 11, ...states.shift() }) });
  assert.deepEqual(panel.calls[1], ['autoStatus', { sessionId: 'session-local' }]);
  assert.equal(panel.delay(), 1000);
  await panel.tick();
  assert.ok(field(panel.view(), 'progress'));
  await panel.tick();
  const view = panel.view();
  assert.ok(hasText(view, 'Watching'));
  assert.ok(hasText(view, 'First publish 5'));
  assert.equal(field(view, 'dl'), undefined);
  assert.equal(metric(panel.diagnostics(), 'total'), 5);
  assert.equal(metric(panel.diagnostics(), 'pending'), 5);
  assert.equal(metric(panel.diagnostics(), 'synced'), 0);
  assert.equal(metric(panel.diagnostics(), 'changed'), 0);
  assert.ok(button(view, 'Review and publish'));
  assert.equal(field(view, 'time').props.dateTime, '2026-12-15T02:03:00.000Z');
  assert.equal(panel.delay(), 1000);
  await panel.intersect(false);
  assert.equal(panel.delay(), undefined);
  await panel.hide(true);
  await panel.intersect(true);
  assert.equal(panel.delay(), undefined);
  await panel.hide(false);
  assert.equal(metric(panel.diagnostics(), 'pending'), 2);
  assert.equal(metric(panel.diagnostics(), 'synced'), 3);
  assert.ok(hasText(panel.view(), 'First publish 2'));
  assert.ok(button(panel.view(), 'Review and publish'));
});

test('the last removed endpoint remains pending without an initial upload', async (t) => {
  const counts = { ...initialCounts, total: 1, sync: 1, catalog: 0, pending: 1, actionable: 1, changed: 1, unpublished: 0, removed: 1 };
  const panel = await localPanel(t, { autoStatus: () => ({ projectId: 11, phase: 'watching', counts }) }, 'zh');
  const view = panel.view();
  assert.ok(button(view, '全部接口 0'));
  assert.ok(button(view, '待同步 1'));
  assert.equal(metric(panel.diagnostics(), 'total'), 1);
  assert.equal(metric(panel.diagnostics(), 'removed'), 1);
  assert.equal(metric(panel.diagnostics(), 'pending'), 1);
  assert.equal(metric(panel.diagnostics(), 'changed'), 1);
  assert.equal(hasText(view, '首次发布 0'), false);
  assert.equal(button(view, '查看并发布'), undefined);
  assert.equal(hasText(view, '没有符合本次上传条件的接口。'), false);
});

test('folder choice precedes binding and switching folders never copies the old project', async () => {
  const { mount, calls } = setup({
    overview: () => snapshot(null, { candidates, candidateId: null, ok: false, code: 'ROOT_REQUIRED' }),
    selectRoot: ({ candidateId }) => candidateId === 'one' ? snapshot(projects[0], { candidates })
      : snapshot(null, { candidates, candidateId: 'two' }),
    bind: () => snapshot({ ...projects[1], localRoot: 'shop' }, { candidates, candidateId: 'two', bindingSaved: true }),
  }, {}, 'zh');
  const picker = mount('folders');
  picker.render();
  await setImmediate();
  assert.ok(hasText(picker.render(), '选择本地项目目录'));
  assert.equal(field(picker.render(), 'select'), undefined);
  button(picker.render(), 'api · Laravel').props.onClick();
  await setImmediate();
  assert.ok(hasProject(picker.render(), 'Alpha · QA (#11)'));
  button(picker.render(), '更换本地目录').props.onClick();
  button(picker.render(), 'shop · webman').props.onClick();
  await setImmediate();
  button(picker.render(), '选择 Apifox 项目').props.onClick();
  assert.equal(field(picker.render(), 'select').props.value, '');
  field(picker.render(), 'select').props.onChange({ target: { value: '22' } });
  button(picker.render(), '确认绑定目录').props.onClick();
  await setImmediate();
  assert.deepEqual(calls.slice(1), [
    ['selectRoot', { sessionId: 'folders', candidateId: 'one' }],
    ['selectRoot', { sessionId: 'folders', candidateId: 'two' }],
    ['bind', { sessionId: 'folders', projectId: 22, previousProjectId: null, revision: null, mode: 'directory', candidateId: 'two' }],
  ]);
  assert.ok(hasText(picker.render(), 'shop'));
});

test('a damaged folder binding or invalid root is explained without offering to overwrite it', async () => {
  for (const [code, message] of [['BINDING_CORRUPT', /目录绑定记录已损坏/], ['PROJECT_ROOT_INVALID', /项目目录不可用/]]) {
    const { mount } = setup({ overview: () => snapshot(null, { ok: false, code,
      candidateId: code === 'BINDING_CORRUPT' ? 'one' : null }) }, {}, 'zh');
    const picker = mount('blocked');
    picker.render();
    await setImmediate();
    const view = picker.render();
    assert.match(find(view, (node) => node.props.role === 'alert').children[0], message);
    assert.equal(field(view, 'select'), undefined);
    assert.ok(button(view, '刷新项目'));
  }
});

test('binding revision changes reload the folder before showing any new counts, including an initial bind or unlink', async (t) => {
  for (const original of [projects[0], null]) {
    let reads = 0;
    const panel = await localPanel(t, {
      overview: () => snapshot(reads++ === 0 ? original : original ? null : projects[1]),
      autoStatus: () => ({ projectId: original ? null : 22, phase: original ? 'unbound' : 'watching',
        bindingRevision: original ? null : 'v1', counts: { ...initialCounts, total: 999 } }),
    });
    assert.equal(hasText(panel.view(), 999), false);
    assert.equal(reads, 2);
    if (original) assert.ok(button(panel.picker(), 'Choose Apifox project'));
    else assert.ok(hasProject(panel.picker(), 'Alpha · Dev (#22)'));
  }
});

test('filtering out a previously selected target clears the selection and blocks confirmation', async () => {
  const { mount } = setup({ overview: () => snapshot(null) });
  const picker = mount('filter');
  picker.render();
  await setImmediate();
  assert.equal(field(picker.render(), 'select'), undefined);
  button(picker.render(), 'Choose Apifox project').props.onClick();
  field(picker.render(), 'select').props.onChange({ target: { value: '22' } });
  assert.equal(button(picker.render(), 'Link folder').props.disabled, false);
  for (const value of ['missing', '']) {
    field(picker.render(), 'input').props.onChange({ target: { value } });
    assert.equal(field(picker.render(), 'select').props.value, '');
    assert.equal(button(picker.render(), 'Link folder').props.disabled, true);
  }
});

test('an unlink in another session cannot turn an override draft into a folder binding', async (t) => {
  let linked = true;
  const panel = await localPanel(t, {
    overview: () => snapshot(linked ? projects[0] : null),
    autoStatus: () => linked ? { ...ready, bindingRevision: 'v1' } : { phase: 'unbound', projectId: null, bindingRevision: null },
  });
  button(panel.picker(), 'Switch for this session only').props.onClick();
  field(panel.picker(), 'input').props.onChange({ target: { value: 'Dev' } });
  field(panel.picker(), 'select').props.onChange({ target: { value: '22' } });
  linked = false;
  await panel.tick();
  assert.equal(field(panel.picker(), 'input'), undefined);
  button(panel.picker(), 'Choose Apifox project').props.onClick();
  const view = panel.picker();
  assert.equal(field(view, 'input').props.value, '');
  assert.equal(field(view, 'select').props.value, '');
  assert.equal(button(view, 'Link folder').props.disabled, true);
  assert.ok(find(view, (node) => node.props.role === 'alert'));
});

test('an override reloads a changed directory default and dismisses the stale restore prompt', async (t) => {
  let directoryBinding = { ...projects[0], revision: 'v1' };
  const panel = await localPanel(t, {
    overview: () => snapshot({ ...projects[1], revision: 'override', source: 'session-override' }, { directoryBinding }),
    autoStatus: () => ({ ...ready, projectId: 22, bindingRevision: 'override', directoryRevision: directoryBinding.revision }),
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, projectId: 22 } }),
  });
  button(panel.view(), 'Review and publish').props.onClick();
  await setImmediate();
  button(panel.picker(), 'Restore folder default').props.onClick();
  assert.ok(button(panel.picker(), 'Confirm restore'));
  directoryBinding = { id: 33, name: 'Other', revision: 'v2' };
  await panel.tick();
  const view = panel.picker();
  assert.equal(button(view, 'Confirm restore'), undefined);
  assert.ok(hasProject(view, 'Alpha · Dev (#22)'));
  assert.ok(button(panel.view(), 'Confirm upload'));
  assert.equal(panel.calls.at(-1)[0], 'overview');
});

test('pausing refreshes the concurrency token without reporting an unrelated folder conflict', async (t) => {
  let paused = false;
  const panel = await localPanel(t, {
    overview: () => snapshot({ ...projects[0], revision: paused ? 'after' : 'before', paused }, { directoryBinding: { revision: 'dir' } }),
    autoStatus: () => ({ ...ready, revision: 'before', bindingRevision: paused ? 'after' : 'before', directoryRevision: 'dir' }),
    pauseWatch: () => { paused = true; return { ...ready, phase: 'paused', revision: 'after' }; },
    bind: () => snapshot(null, { bindingSaved: true }),
  });
  button(panel.view(), 'Pause watching').props.onClick();
  await setImmediate();
  await panel.tick();
  assert.equal(find(panel.picker(), (node) => node.props.role === 'alert'), undefined);
  button(panel.picker(), 'Remove folder binding').props.onClick();
  button(panel.picker(), 'Confirm removal').props.onClick();
  await setImmediate();
  assert.equal(panel.calls.at(-1)[1].revision, 'after');
});

test('rebinding the same ID invalidates previous counts and upload plans', async (t) => {
  let version = 'v1';
  const panel = await localPanel(t, {
    overview: () => snapshot({ ...projects[0], revision: version }),
    autoStatus: () => ({ ...ready, bindingRevision: version }),
    publishPlan: () => ({ ok: true, plan: initialPlan }),
  });
  button(panel.view(), 'Review and publish').props.onClick();
  await setImmediate();
  const confirm = button(panel.view(), 'Confirm upload').props.onClick;
  version = 'v2';
  await panel.tick();
  assert.equal(button(panel.view(), 'Confirm upload'), undefined);
  confirm();
  assert.equal(panel.calls.at(-1)[0], 'overview');
  assert.equal(metric(panel.diagnostics(), 'pending'), undefined);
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
  resolveRead({ projectId: 22, phase: 'ready', counts: { ...initialCounts, total: 999 } });
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Watching'));
  assert.equal(hasText(panel.view(), 999), false);
});

const ready = { phase: 'watching', projectId: 11, root: 'api', canRetryUpload: true, counts: { ...initialCounts,
  total: 9, pending: 6, changed: 4, actionable: 6, safe: 2, unpublished: 2, synced: 1,
  sync: 3, issues: 2, catalog: 8,
  added: 1, modified: 1, removed: 1, ignored: 1, failed: 1, uncertain: 1 } };
const initialPlan = { planId: 'plan1', expiresAt: Date.now() + 300000, projectId: 11, projectName: 'Alpha', root: 'api', branch: 'main',
  branchId: 15, moduleId: 19, targetEndpointFolderId: 21, targetSchemaFolderId: 45, overwriteBehavior: 'OVERWRITE_EXISTING',
  retry: false, choices: [], total: 2, excluded: { unpublished: 0, added: 1, modified: 1, removed: 1, synced: 1, ignored: 1, failed: 1, uncertain: 1 } };
const running = { jobId: 'job1', phase: 'running', succeeded: 1, failed: 0, total: 2, failures: [] };
const target = { sessionId: 'session-local', projectId: 11 };

test('check now gives immediate feedback, joins a scan once and keeps the last snapshot until stable', async (t) => {
  let state = { ...ready, revision: 'r1', scan: { phase: 'scanning' }, lastCheckedAt: new Date().toISOString() };
  const wait = Promise.withResolvers();
  const panel = await localPanel(t, { autoStatus: () => state, checkNow: () => wait.promise }, 'zh');
  const click = button(panel.view(), '立即检查').props.onClick;
  click();
  click();
  assert.ok(button(panel.view(), '检查中…').props.disabled);
  assert.ok(hasText(panel.view(), '正在检测改动…'));
  assert.ok(hasText(panel.view(), '正在扫描本地源码'));
  assert.equal(field(panel.view(), 'progress').props.value, undefined);
  assert.ok(hasText(panel.view(), '上次结果可能已过期'));
  assert.equal(metric(panel.diagnostics(), 'pending'), 6);
  assert.deepEqual(panel.calls.slice(2), [['checkNow', { ...target, revision: 'r1' }]]);
  wait.resolve({ ...state, scan: { phase: 'queued', queueReason: 'scan-limit' } });
  await setImmediate();
  click();
  assert.equal(panel.calls.length, 3);
  assert.ok(hasText(panel.view(), '已加入检查队列'));
  assert.ok(hasText(panel.view(), '等待执行'));
  assert.ok(hasText(panel.view(), '等待其他项目检查完成'));
  for (const phase of ['dirty', 'scanning', 'scanningDirty']) {
    state = { ...state, scan: { phase } };
    await panel.tick();
    assert.ok(button(panel.view(), '检查中…').props.disabled);
    assert.equal(metric(panel.diagnostics(), 'pending'), 6);
  }
  state = { ...state, scan: { phase: 'idle' }, counts: initialCounts };
  await panel.tick();
  assert.equal(button(panel.view(), '立即检查').props.disabled, false);
  assert.ok(hasText(panel.view(), '刚刚检查'));
  assert.equal(field(panel.view(), 'progress'), undefined);
  assert.ok(hasText(panel.view(), '首次发布 5'));
  assert.ok(hasText(panel.view(), '本地未发布不代表远端没有文档。已有文档请先点「立即检查」。'));
  assert.equal(hasText(panel.view(), '上次结果可能已过期'), false);
  assert.equal(metric(panel.diagnostics(), 'pending'), 5);
});

test('会话面板以本地路径数为主入口，其他分类直达，首次发布独立于更多操作', async t => {
  const panel = await localPanel(t, { autoStatus: () => ({ ...ready, scopeKey: 'scope',
    counts: { ...ready.counts, sync: 2, issues: 1, catalog: 7 },
    localChanges: { total: 1, operations: 2 } }) }, 'zh');
  const view = panel.view();
  assert.match(button(view, '本地变化 1').props.className, /aps-main/);
  const more = field(view, 'details');
  assert.ok(hasText(view, '首次发布 2'));
  assert.ok(button(view, '查看并发布'));
  assert.equal(button(more, '查看并发布'), undefined);
  assert.ok(button(more, '同步历史'));
  button(more, '目录映射').props.onClick();
  assert.deepEqual(structuredClone(panel.calls.at(-1)), ['openContent', { initialKind: 'folders', directoryRevision: 'v1',
    route: { sessionId: 'session-local', projectId: 11, revision: 'v1', scopeKey: 'scope' } }]);
  for (const [label, kind] of [['本地变化 1', 'local'], ['待同步 2', 'sync'], ['需处理 1', 'issues'], ['全部接口 7', 'catalog']]) {
    assert.equal(button(more, label), undefined);
    button(view, label).props.onClick();
    const [action, opened] = panel.calls.at(-1);
    assert.equal(action, 'openContent');
    assert.equal(opened.initialKind, kind);
    assert.equal(opened.route.scopeKey, 'scope');
    assert.equal(opened.route.sessionId, 'session-local');
  }
  assert.equal(panel.calls.some(([name]) => name.startsWith('publish')), false);
});

test('本地记录暂不可用时，卡片说明原因，保留首次发布计数', async t => {
  const panel = await localPanel(t, { autoStatus: () => ({ ...ready, counts: initialCounts,
    localChanges: { total: 0, operations: 0, code: 'LOCAL_STORAGE' } }) });
  assert.ok(hasText(panel.view(), 'Cannot access local changes. Check storage and permissions.'));
  assert.ok(hasText(panel.view(), 'First publish 5'));
  assert.ok(button(panel.view(), 'Local changes 0'));
  assert.ok(button(panel.view(), 'All endpoints 5'));
  assert.ok(button(panel.view(), 'To sync 0'));
  assert.ok(button(panel.view(), 'Needs attention 0'));
});

test('基线创建失败时在项目错误旁显示诊断位置', async t => {
  const panel = await localPanel(t, { autoStatus: () => ({ phase: 'error', projectId: 11, code: 'INCOMPLETE_SOURCE',
    diagnostic: { code: 'sourceSyntax', file: 'config/route.php', line: 3 } }) }, 'zh');
  assert.ok(JSON.stringify(panel.view()).includes('config/route.php:3 · PHP 文件解析失败'));
});

test('扫描告警区分首次未跟踪和已有快照，并在恢复后清除', async t => {
  const issue = { code: 'LOCAL_INCOMPLETE', total: 0, diagnostic: { code: 'routeUnsupported',
    file: 'config/route.php', line: 20, call: 'Route::custom' } };
  let localChanges = issue;
  const autoStatus = () => ({ ...ready, localChanges });
  const panel = await localPanel(t, { autoStatus }, 'zh');
  const first = '扫描未完成，尚未开始跟踪本地变化。 config/route.php:20 · 暂不支持此路由调用 · Route::custom';
  assert.ok(hasText(panel.view(), first));
  localChanges = { ...issue, startedAt: '2026-01-01' };
  await panel.tick();
  assert.ok(hasText(panel.view(), first.replace('尚未开始跟踪本地变化', '上次的本地变化仅供查看')));
  localChanges = { total: 0 };
  await panel.tick();
  assert.doesNotMatch(JSON.stringify(panel.view()), /Route::custom/);
});

test('只有待确认项时可以直接进入需处理列表', async t => {
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, scopeKey: 'scope', counts: { ...initialCounts, pending: 0, unpublished: 0,
      actionable: 0, synced: 3, uncertain: 2, issues: 2 } }),
  }, 'zh');
  assert.equal(hasText(panel.view(), '暂无接口变化'), false);
  button(panel.view(), '需处理 2').props.onClick();
  const [action, opened] = panel.calls.at(-1);
  assert.equal(action, 'openContent');
  assert.equal(opened.initialKind, 'issues');
  assert.equal(opened.route.scopeKey, 'scope');
  assert.equal(opened.route.projectId, 11);
});

test('工作台默认进入本地，日常通知优先本地再按日常分类定位，后续刷新不跳转', async t => {
  const route = { signature: 'notice' };
  const local = { ...ready, localChanges: { total: 1 } };
  const issues = { ...ready, counts: { ...initialCounts, unpublished: 0, failed: 1, issues: 1 } };
  for (const [navigation, status, expected] of [
    [{}, ready, 'local'], [{ route }, local, 'local'], [{ route }, ready, 'sync'], [{ route }, issues, 'issues'],
    [{ route }, { ...ready, counts: { modified: 2, failed: 1 } }, 'sync'],
    [{ route }, { ...ready, counts: { uncertain: 1 } }, 'issues'],
    [{ route }, { ...ready, counts: initialCounts }, 'catalog'],
    [{ route, initialKind: 'catalog' }, local, 'catalog'], [{ route, initialKind: 'history' }, local, 'history'],
  ]) {
    let snapshot = status;
    const panel = await localPanel(t, { autoStatus: () => snapshot }, 'zh', undefined, navigation);
    const entry = () => find(panel.view(), node => node.type?.name === 'ChangeSection').props;
    assert.equal(entry().fromNotice, navigation.route === route);
    assert.equal(entry().initialKind, expected);
    snapshot = expected === 'local' ? issues : local;
    await panel.tick();
    assert.equal(entry().initialKind, expected);
  }
});
test('本地工作台复用上传进度、取消和未确认结果警告', async t => {
  let job = running;
  const panel = await localPanel(t, { autoStatus: () => ({ ...ready, job }),
    publishCancel: () => ({ ok: true, job: job = { ...job, phase: 'partial', failed: 1, unconfirmed: 1 } }),
  }, 'zh', undefined, { initialKind: 'local' });
  const feedback = () => find(panel.view(), node => node.type?.name === 'ChangeSection').props.uploadFeedback();
  assert.equal(field(feedback(), 'progress').props.value, 1);
  button(feedback(), '取消上传').props.onClick();
  await setImmediate();
  assert.ok(hasText(feedback(), '已发送的请求可能已在 Apifox 生效，重试前请先核对。'));
});


test('重新扫描只展示当前阶段，远端核对优先于旧的排队原因，再次检查不沿用上次的阶段', async t => {
  let state = { ...ready, revision: 'r1', scan: { phase: 'queued', queueReason: 'remote' } };
  const panel = await localPanel(t, { autoStatus: () => state, checkNow: () => state });
  for (const [checkStage, title] of [['exporting', 'Reading Apifox docs'], ['comparing', 'Comparing endpoint definitions'],
    ['applying', 'Updating check results']]) {
    state = { ...state, checkStage };
    await panel.tick();
    const card = find(panel.view(), node => node.props['data-check'] === 'scan');
    assert.ok(hasText(card, 'Rescan'));
    assert.ok(hasText(find(card, node => node.props.role === 'status'), title));
    assert.equal(field(card, 'progress').props['aria-label'], `Rescan · ${title}`);
    assert.equal(field(card, 'progress').props.value, undefined);
    assert.doesNotMatch(JSON.stringify(card), /%/);
    assert.equal(hasText(panel.view(), 'Check queued'), false);
    assert.equal(hasText(panel.view(), 'Checking Apifox endpoints and folders…'), false);
  }
  state = { ...state, scan: { phase: 'idle' }, checkReport: { checkedAt: new Date().toISOString(), recovered: 4, pending: 2, unverified: 3 } };
  await panel.tick();
  assert.equal(field(panel.view(), 'progress'), undefined);
  assert.ok(hasText(panel.view(), 'Newly confirmed 4 · Unconfirmed uploads 2 · Unverified contracts 3'));
  button(panel.view(), 'Check now').props.onClick();
  assert.equal(hasText(panel.view(), 'Newly confirmed 4 · Unconfirmed uploads 2 · Unverified contracts 3'), false);
  assert.ok(hasText(panel.view(), 'Scanning local source files'));
  await setImmediate();
  assert.equal(field(panel.view(), 'progress'), undefined);
});

test('变更工作台接收与会话共用的核对卡片，读屏能区分操作和阶段', async t => {
  let checkProgress, editor;
  const panel = await localPanel(t, { autoStatus: () => ready }, 'zh', async () => ({
    createPanel(...args) { checkProgress = args[5]; editor = args[7]; },
  }));
  const component = find(panel.view(), node => node.type?.name === 'ChangeSection');
  const section = panel.mount(component.props.key, component);
  t.after(section.dispose);
  section.render();
  await setImmediate();
  assert.equal(typeof editor.render, 'function');
  assert.equal(typeof editor.valid, 'function');
  const card = checkProgress('comparing', 'verify');
  assert.ok(hasText(card, '核对 Apifox'));
  assert.ok(hasText(card, '正在比对接口定义'));
  assert.equal(field(card, 'progress').props['aria-label'], '核对 Apifox · 正在比对接口定义');
  assert.equal(field(card, 'progress').props.value, undefined);
});

function clientChunk(name) {
  let result;
  runInNewContext(readFileSync(new URL(`../../lib/client.${name}.js`, import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(entry) { assert.equal(entry.chunk, `client.${name}.js`); result = entry.factory(); } } },
  });
  return result;
}

const mapped = { ...target, revision: 'v1', scopeKey: 'scope' };
const mappings = { ok: true, scopeKey: 'scope', projectId: 11, mappingRevision: 'm1', remoteCheck: 'checked',
  mappings: [{ prefix: '/api/orders', path: 'Shop/Orders' }, { prefix: '/api/cart', path: 'Old' }], directories: ['Shop', 'Shop/Orders'],
  learned: [{ prefix: '/api/home', path: 'Shop' }], fixedFolderId: 42, truncated: true };

async function folderPanel(t, folderMappings, language = 'zh', status = {}) {
  const panel = await localPanel(t, { autoStatus: () => ({ ...ready, ...mapped, ...status }),
    loadFolders: () => clientChunk('folders'), folderMappings }, language, async () => clientChunk('changes'),
  { initialKind: 'folders', route: mapped });
  const mount = node => panel.mount(node.props.key, node);
  const section = mount(find(panel.view(), node => node.type?.name === 'ChangeSection'));
  t.after(section.dispose);
  section.render();
  await setImmediate();
  const workbench = mount(mount(section.render()).render());
  const loader = mount(workbench.render());
  t.after(loader.dispose);
  loader.render();
  await setImmediate();
  const page = mount(find(loader.render(), node => node.type?.name === 'FolderPanel'));
  t.after(page.dispose);
  page.render();
  await setImmediate();
  const view = page.render;
  const click = label => {
    const node = button(view(), label);
    assert.ok(node && !node.props.disabled, label);
    return node.props.onClick();
  };
  const prefix = value => find(view(), node => node.type === 'input' && node.props['data-initial']).props.onChange({ target: { value } });
  return { view, click, prefix, header: loader.render, workbench: workbench.render, calls: () => panel.calls
    .filter(([method]) => method === 'folderMappings').map(([, args]) => args) };
}

test('目录映射复用工作台和目录搜索，自动学习只读，新增防丢失、重复和误选根目录', async t => {
  const app = await folderPanel(t, args => args.action === 'add' ? { ...mappings, mappingRevision: 'm2',
    mappings: [...mappings.mappings, { prefix: args.prefix, path: args.path }] } : mappings);
  assert.ok(hasText(app.header(), '目录映射'));
  assert.deepEqual(app.calls(), [{ ...mapped, action: 'refresh' }]);
  assert.ok(hasText(app.view(), '本次导出不可见，不能自动归类'));
  assert.ok(hasText(app.view(), '已指定接口目录 ID，优先于以下规则： 42'));
  field(app.view(), 'input').props.onChange({ target: { value: 'ORDER' } });
  assert.ok(hasText(app.view(), '/api/orders'));
  assert.equal(hasText(app.view(), '/api/cart'), false);
  app.click('自动学习 · 1');
  assert.ok(hasText(app.view(), '/api/home'));
  assert.ok(hasText(app.view(), '自动学习结果不完整。'));
  assert.equal(button(app.view(), '删除'), undefined);
  app.click('新增映射');
  assert.ok(button(app.view(), '保存').props.disabled);
  assert.equal(button(app.view(), 'Apifox 根目录'), undefined);
  app.prefix('/api/orders');
  app.click('Shop');
  assert.ok(button(app.view(), '保存').props.disabled);
  app.prefix('/api/{id}');
  assert.ok(button(app.view(), '保存').props.disabled);
  app.prefix('/api/news');
  app.click('取消');
  assert.ok(hasText(app.view(), '放弃尚未保存的修改？'));
  app.click('继续编辑');
  assert.equal(button(app.view(), 'Shop').props['aria-pressed'], true);
  await app.click('保存');
  assert.deepEqual(app.calls().at(-1), { ...mapped, action: 'add', prefix: '/api/news', path: 'Shop', mappingRevision: 'm1' });
  assert.ok(hasText(app.view(), '/api/news'));
  app.click('编辑 · /api/cart');
  app.prefix('/api/other');
  app.click('取消');
  app.click('放弃修改');
  assert.equal(app.calls().length, 2);
  button(app.header(), '返回工作台').props.onClick();
  assert.equal(app.workbench().props.initialKind, 'local');
});

test('编辑期间目录消失时保留前缀并刷新；若规则已变则不覆盖', async t => {
  for (const changed of [false, true]) {
    let count = 0;
    const app = await folderPanel(t, args => {
      if (args.action === 'refresh') return !count++ ? mappings : { ...mappings, directories: ['New'],
        mappingRevision: changed ? 'm2' : 'm1' };
      return args.path === 'New' ? mappings : { ok: false, code: 'FOLDER_NOT_FOUND' };
    });
    app.click('新增映射');
    app.prefix('/api/returns');
    app.click('Shop');
    await app.click('保存');
    assert.ok(button(app.view(), '保存').props.disabled);
    await app.click('保留前缀并刷新目录');
    if (changed) {
      assert.ok(button(app.view(), '放弃并刷新'));
      assert.equal(button(app.view(), '保存'), undefined);
      continue;
    }
    assert.ok(button(app.view(), '保存').props.disabled);
    app.click('New');
    await app.click('保存');
    assert.deepEqual(app.calls().at(-1), { ...mapped, action: 'add', prefix: '/api/returns', path: 'New', mappingRevision: 'm1' });
  }
});

test('目录映射达到条数上限只禁用新增', async t => {
  const app = await folderPanel(t, () => ({ ...mappings, mappings: Array.from({ length: 1000 }, (_, i) => ({ prefix: '/api/' + i, path: 'Shop' })) }));
  assert.ok(button(app.view(), '新增映射').props.disabled);
  app.click('编辑 · /api/0');
  app.click('取消');
  app.click('删除 · /api/0');
  assert.ok(button(app.view(), '确认删除'));
});

test('目录编辑失败保留草稿，过期阻止覆盖，刷新后使用最新版本', async t => {
  const errors = ['REMOTE_UNAVAILABLE', 'PLAN_CHANGED'];
  const app = await folderPanel(t, args => args.action === 'refresh' ? { ...mappings, mappingRevision: errors.length ? 'm1' : 'm3' }
    : errors.length ? { ok: false, code: errors.shift() } : mappings, 'en');
  app.click('Edit · /api/cart');
  app.prefix('/api/basket');
  app.click('Shop/Orders');
  await app.click('Save');
  const args = { ...mapped, action: 'edit', originalPrefix: '/api/cart', prefix: '/api/basket', path: 'Shop/Orders' };
  assert.deepEqual(app.calls().at(-1), { ...args, mappingRevision: 'm1' });
  assert.ok(hasText(app.view(), 'Cannot verify folders. Check connectivity and export permissions, then retry.'));
  await app.click('Save');
  assert.equal(button(app.view(), 'Save'), undefined);
  app.click('Discard and refresh');
  await setImmediate();
  app.click('Edit · /api/cart');
  app.prefix('/api/basket');
  app.click('Shop/Orders');
  await app.click('Save');
  assert.deepEqual(app.calls().at(-1), { ...args, mappingRevision: 'm3' });
});

test('导出不可用时仅允许确认删除本地映射，不把未核对当作目录失效', async t => {
  const app = await folderPanel(t, ({ action }) => ({ ...mappings, remoteCheck: action === 'refresh' ? 'unavailable' : 'unchecked',
    directories: [], learned: [], mappings: action === 'remove' ? [] : mappings.mappings }), 'zh', { scan: { phase: 'failed' } });
  assert.ok(button(app.view(), '新增映射').props.disabled);
  assert.ok(button(app.view(), '编辑').props.disabled);
  assert.equal(hasText(app.view(), '本次导出不可见，不能自动归类'), false);
  app.click('删除 · /api/cart');
  app.click('取消');
  assert.equal(app.calls().length, 1);
  app.click('删除 · /api/orders');
  await app.click('确认删除');
  assert.deepEqual(app.calls().at(-1), { ...mapped, action: 'remove', prefix: '/api/orders', mappingRevision: 'm1' });
  assert.ok(hasText(app.view(), '本地映射已删除。'));
});

test('跨绑定结果不展示，离开后忽略目录请求，重复写入只提交一次', async () => {
  const { controller } = clientChunk('folders');
  const deferred = Promise.withResolvers();
  const calls = [];
  let state;
  const model = controller({ folderMappings(args) {
    calls.push(args);
    if (calls.length === 1) return { ...mappings, scopeKey: 'wrong' };
    if (calls.length === 2) throw new Error('unavailable');
    if (args.action === 'list') return { ...mappings, remoteCheck: 'unchecked', directories: [], learned: [] };
    return deferred.promise;
  } }, mapped, next => { state = next; });
  await model.refresh();
  assert.equal(state.error, 'PLAN_CHANGED');
  assert.equal(state.data, null);
  await model.refresh();
  assert.equal(calls.at(-1).action, 'list');
  assert.equal(state.data.remoteCheck, 'unchecked');
  const draft = { action: 'remove', revision: 'm1', prefix: '/api/cart' };
  const pending = model.save(draft);
  await model.save(draft);
  assert.equal(calls.length, 4);
  const before = state;
  model.dispose();
  deferred.resolve(mappings);
  await pending;
  assert.equal(state, before);
});

test('failed checks preserve stale counts in ready mode and a changed binding clears them', async (t) => {
  const replies = [{ code: 'CHECK_FAILED' }, { code: 'BINDING_CHANGED' }];
  const state = { ...ready, phase: 'ready', revision: 'v1', lastCheckedAt: new Date(Date.now() - 130000).toISOString() };
  const panel = await localPanel(t, { autoStatus: () => state, checkNow: () => replies.shift() });
  assert.ok(hasText(panel.view(), '2 minutes ago'));
  button(panel.view(), 'Check now').props.onClick();
  await setImmediate();
  await panel.tick();
  assert.equal(metric(panel.diagnostics(), 'pending'), 6);
  assert.ok(hasText(panel.view(), 'Previous results may be out of date'));
  assert.ok(hasText(panel.view(), 'Check failed. Try again.'));
  button(panel.view(), 'Check now').props.onClick();
  await setImmediate();
  assert.equal(metric(panel.diagnostics(), 'pending'), undefined);
  assert.equal(button(panel.view(), 'Check now'), undefined);
  assert.equal(panel.calls.at(-1)[0], 'overview');
});

test('status pushes coalesce during a read, stop offscreen and resume on visibility', async (t) => {
  const wait = Promise.withResolvers();
  let count = 0, push, listeners = 0;
  const panel = await localPanel(t, {
    subscribeStatus(id, notify) {
      assert.equal(id, 'session-local');
      push = notify;
      listeners++;
      return () => { listeners--; };
    },
    autoStatus: () => ++count === 2 ? wait.promise : { ...ready, revision: 'v1', counts: count === 1 ? ready.counts : initialCounts },
  });
  assert.equal(listeners, 1);
  assert.equal(panel.delay(), undefined);
  push(); push(); push();
  assert.equal(count, 2);
  wait.resolve(ready);
  await setImmediate();
  assert.equal(count, 3);
  assert.equal(metric(panel.diagnostics(), 'pending'), 5);
  await panel.intersect(false);
  assert.equal(listeners, 0);
  push();
  assert.equal(count, 3);
  await panel.intersect(true);
  assert.equal(listeners, 1);
  assert.equal(count, 4);
  await panel.hide(true);
  assert.equal(listeners, 0);
});

test('另一会话只能查看进度，接近完成也不会提前显示 100%', async t => {
  const job = { ...running, total: 5000, succeeded: 4999, canCancel: false };
  const panel = await localPanel(t, { autoStatus: () => ({ ...ready, job }) }, 'en');
  assert.ok(hasText(panel.view(), '99%'));
  assert.ok(hasText(panel.view(), 'Cancel this upload in the original app instance and session.'));
  assert.equal(button(panel.view(), 'Cancel upload'), undefined);
});

test('同步卡以实际回执计数，跨批次显示阶段，取消时不再显示可重复操作', async t => {
  const job = { ...running, total: 120, succeeded: 0, activity: { stage: 'preparing', index: 1, batchCount: 3, size: 50 } };
  const panel = await localPanel(t, { autoStatus: () => ({ ...ready, job: structuredClone(job) }) }, 'zh');
  assert.ok(hasText(panel.view(), '正在准备上传'));
  assert.ok(hasText(panel.view(), '0%'));
  job.activity.stage = 'waiting';
  await panel.tick();
  assert.ok(hasText(panel.view(), '等待 Apifox 回执'));
  assert.equal(field(panel.view(), 'progress').props.value, 0);
  job.succeeded = 50;
  job.activity.index = 2;
  await panel.tick();
  const view = panel.view();
  for (const text of ['批次 2 / 3', '本批 50 个接口', '已处理 50 / 120', '剩余 70', '42%']) assert.ok(hasText(view, text), text);
  assert.equal(field(view, 'progress').props['aria-valuetext'], '已处理 50 / 120');
  job.activity.stage = 'saving';
  await panel.tick();
  assert.ok(hasText(panel.view(), '正在保存同步结果'));
  job.cancelling = true;
  await panel.tick();
  assert.ok(hasText(panel.view(), '正在取消上传…'));
  assert.equal(button(panel.view(), '取消上传'), undefined);
});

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
  assert.equal(metric(panel.diagnostics(), 'pending'), 6);
  assert.equal(metric(panel.diagnostics(), 'changed'), 4);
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

test('waiting for the directory shows the queue reason without bypassing the scheduler', async (t) => {
  const panel = await localPanel(t, { autoStatus: () => ({ ...ready, phase: 'waiting', revision: 'w',
    scan: { phase: 'queued', queueReason: 'waiting-directory', outdated: true } }) }, 'zh');
  assert.ok(hasText(panel.view(), '已加入检查队列'));
  assert.ok(hasText(panel.view(), '正在等待可用的目录监听名额'));
  assert.ok(hasText(panel.view(), '上次结果可能已过期'));
  assert.equal(button(panel.view(), '立即检查'), undefined);
  assert.ok(button(panel.view(), '暂停监听'));
});

test('a failed status read keeps stale counts and retries in one second even with a subscription', async (t) => {
  let push, count = 0;
  const panel = await localPanel(t, {
    subscribeStatus(_id, notify) { push = notify; return () => {}; },
    autoStatus() {
      if (++count === 2) throw new Error('offline');
      return { ...ready, revision: 'v1', scan: { phase: count === 3 ? 'failed' : 'idle' } };
    },
  });
  push();
  await setImmediate();
  assert.equal(metric(panel.diagnostics(), 'pending'), 6);
  assert.ok(hasText(panel.view(), 'Previous results may be out of date'));
  assert.equal(panel.delay(), 1000);
  await panel.tick();
  assert.ok(hasText(panel.view(), 'Check failed. Try again.'));
  assert.ok(hasText(panel.view(), 'Previous results may be out of date'));
  push();
  await setImmediate();
  assert.equal(hasText(panel.view(), 'Previous results may be out of date'), false);
  assert.ok(button(panel.view(), 'To sync 3'));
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
  assert.equal(button(panel.view(), 'Review and publish'), undefined);
  button(panel.view(), 'Resume watching').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Watching'));
});

test('成功上传只保留一行结果，不重复展示明细或取消入口', async (t) => {
  const panel = await localPanel(t, { autoStatus: () => ({ ...ready, revision: 'v1',
    job: { ...running, phase: 'completed', succeeded: 2, failed: 0 } }) }, 'zh');
  const view = panel.view();
  const receipt = find(view, (node) => node.type === 'p' && node.children.includes('上次上传'));
  assert.equal(receipt.children.join(''), '上次上传 · 上传完成 (2/2)');
  assert.equal(field(view, 'dl'), undefined);
  assert.equal(field(view, 'progress'), undefined);
  assert.equal(button(view, '取消上传'), undefined);
  assert.ok(button(view, '待同步 3'));
});

test('上传结束后仍显示目录核对阶段，核对汇总独立于上传与未确认结果', async t => {
  const job = { ...running, succeeded: 2, activity: { stage: 'checkingFolders' } };
  const panel = await localPanel(t, { autoStatus: () => ({ ...ready, job: structuredClone(job) }) }, 'zh');
  assert.equal(field(panel.view(), 'progress').props['aria-label'], '正在核对 Apifox 目录');
  assert.ok(hasText(panel.view(), '100%'));
  assert.equal(button(panel.view(), '取消上传'), undefined);
  assert.equal(hasText(panel.view(), '批次 undefined / undefined'), false);
  const folderCheck = { matched: 0, mismatch: 1, pending: 1, checkedAt: '2026-03-03T00:01:00.000Z' };
  Object.assign(job, { phase: 'completed', folderCheck });
  await panel.tick();
  assert.ok(hasText(panel.view(), '上传完成'));
  assert.ok(hasText(panel.view(), '上传后目录核对 · 一致 0 · 不一致 1 · 待核对 1'));
  assert.ok(hasText(panel.view(), '已成功的接口无需重传。可到「同步历史」查看详情或重新核对目录。'));
  assert.equal(hasText(panel.view(), '上传结果待核实'), false);
  const partial = await localPanel(t, { autoStatus: () => ({ ...ready, job: { ...job, phase: 'partial', total: 3, failed: 1, unconfirmed: 1 } }) }, 'en');
  assert.ok(hasText(partial.view(), 'Post-upload folder check · Matched 0 · Mismatched 1 · Pending 1'));
  assert.ok(hasText(partial.view(), 'Upload unconfirmed'));
});

test('首次上传按方法数汇总目录，远端核对不可用时保留本地预览', async (t) => {
  let remoteCheck = 'unavailable';
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, remoteCheck }),
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, targetEndpointFolderId: undefined, remoteCheck: 'unavailable',
      rootIds: ['GET /new'], rootConfirmed: true,
      folders: [{ path: '商店/订单', methods: [{ id: 'GET /shop', source: 'existing' }, { id: 'POST /shop/one', source: 'controller' }] }],
      total: 3, partialExcluded: 2, partialCount: 0 } }),
    publishConfirm: () => ({ ok: true, job: running }),
  }, 'zh');
  const warning = '未能核对 Apifox 远端接口，当前显示本地结果。';
  assert.ok(hasText(panel.view(), warning));
  remoteCheck = 'checked';
  await panel.tick();
  assert.equal(hasText(panel.view(), warning), false);
  button(panel.view(), '查看并发布').props.onClick();
  await setImmediate();
  const preview = panel.view();
  assert.ok(hasText(preview, '未能核对 Apifox 远端目录。下列未匹配的接口可能已存在，请先在 Apifox 核对。'));
  assert.ok(hasText(preview, '未能核对远端，已跳过 2 个解析不完整的接口。'));
  assert.equal(hasText(preview, '其中 0 个方法未能完整解析。'), false);
  assert.ok(hasText(preview, '商店/订单'));
  assert.ok(hasText(preview, '2 个方法'));
  assert.ok(hasText(preview, '同一控制器'));
  assert.ok(hasText(preview, 'POST /shop/one'));
  assert.ok(hasText(preview, '确认有效期至'));
  assert.ok(hasText(preview, '将上传 3 个方法'));
  assert.ok(hasText(preview, 'GET /new'));
  assert.ok(hasText(preview, '本次允许将这 1 个未匹配的方法放入 Apifox 根目录'));
  const check = () => field(panel.view(), 'input').props;
  const confirm = () => button(panel.view(), '确认上传').props;
  assert.equal(check().checked, false);
  assert.equal(confirm().disabled, true);
  confirm().onClick();
  check().onChange({ target: { checked: true } });
  const stale = confirm().onClick;
  check().onChange({ target: { checked: false } });
  stale();
  assert.equal(panel.calls.some(([name]) => name === 'publishConfirm'), false);
  check().onChange({ target: { checked: true } });
  assert.equal(confirm().disabled, false);
  confirm().onClick();
  await setImmediate();
  assert.deepEqual(panel.calls.at(-1), ['publishConfirm', { ...target, planId: 'plan1', confirmRoot: true }]);
});

test('首发从冲突中选择目录，记住推荐值、校验前缀、再选根后只确认新计划', async t => {
  const pair = ['GET /shop/a', 'POST /shop/b'];
  const paths = ['商店', '商店/订单', '用户/订单'];
  let sequence = 0;
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: ({ folderChoices = [] }) => {
      const items = pair.map((id, i) => {
        const choice = folderChoices.find(item => item.id === id);
        const destination = choice ? { source: 'manual', path: choice.path || undefined, remember: choice.remember }
          : i ? { source: 'mapping', path: '商店/订单' } : { source: 'root' };
        return { id, ...destination, prefix: '/shop', previousPath: '商店/订单' };
      });
      return { ok: true, plan: { ...initialPlan, targetEndpointFolderId: undefined, planId: 'p' + ++sequence,
        choices: [{ path: '/shop/a', options: [pair[0], 'POST /shop/a'], selected: pair[0] }],
        rootIds: items.filter(item => !item.path).map(item => item.id), rootConfirmed: true,
        conflictIds: items.filter(item => item.source === 'root').map(item => item.id), folderEditor: { items, paths } } };
    },
    publishConfirm: () => ({ ok: true, job: { ...running, phase: 'completed', succeeded: 2, mappingWarning: true } }),
  }, 'zh');
  const click = label => button(panel.view(), label).props.onClick();
  const root = () => field(find(panel.view(), node => node.type === 'footer'), 'input');
  function remember(id, checked) {
    const entry = find(panel.view(), node => node.type === 'div' && node.props?.key === id);
    field(entry, 'input').props.onChange({ target: { checked } });
  }
  click('查看并发布');
  await setImmediate();
  assert.ok(hasText(panel.view(), '目录依据冲突'));
  root().props.onChange({ target: { checked: true } });
  const oldConfirm = button(panel.view(), '确认上传').props.onClick;
  click('选择目录 · ' + pair[0]);
  click('用户/订单');
  remember(pair[0], true);
  assert.ok(hasText(panel.view(), '将替换原规则：商店/订单'));
  remember(pair[1], true);
  assert.ok(hasText(panel.view(), '同一前缀不能记住两个目录：/shop。请统一目录或取消一项记忆。'));
  assert.ok(button(panel.view(), '应用并重新预览').props.disabled);
  click('应用并重新预览');
  oldConfirm();
  assert.equal(sequence, 1);
  assert.equal(root(), undefined);
  assert.equal(button(panel.view(), '确认上传'), undefined);
  panel.expirePreview();
  assert.ok(hasText(panel.view(), '预览已失效，请重新预览并核对目标。'));
  assert.ok(button(panel.view(), '应用并重新预览').props.disabled);
  assert.ok(button(panel.view(), '撤销目录修改'));
  remember(pair[0], false);
  click('应用并重新预览');
  await setImmediate();
  assert.deepEqual(structuredClone(panel.calls.at(-1)), ['publishPlan', { ...target, retry: false, choices: [pair[0]],
    folderChoices: [{ id: pair[0], path: '用户/订单' }, { id: pair[1], path: '商店/订单', remember: true }] }]);
  assert.ok(hasText(panel.view(), '手动选择'));
  click('选择目录 · ' + pair[0]);
  click('Apifox 根目录');
  click('应用并重新预览');
  await setImmediate();
  assert.deepEqual(structuredClone(panel.calls.at(-1)[1].folderChoices), [
    { id: pair[0], path: '' }, { id: pair[1], path: '商店/订单', remember: true },
  ]);
  assert.equal(root().props.checked, false);
  assert.ok(button(panel.view(), '确认上传').props.disabled);
  root().props.onChange({ target: { checked: true } });
  click('确认上传');
  await setImmediate();
  assert.deepEqual(panel.calls.find(([name]) => name === 'publishConfirm'), ['publishConfirm', { ...target, planId: 'p3', confirmRoot: true }]);
  assert.ok(hasText(panel.view(), '已上传，但未保存目录规则。下次同步请重新选择，无需重传。'));
});

test('重试改方法后保留其他目录草稿，规则预览出错可就地纠正且不能确认旧计划', async t => {
  const options = ['GET /a', 'POST /a'];
  const id = 'GET /shop/order';
  const errors = ['INVALID_TARGET', 'STORAGE_ERROR'];
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: ({ choices, folderChoices }) => {
      if (choices && errors.length) return { ok: false, code: errors.shift() };
      const selected = choices?.[0] ?? options[0];
      const items = [{ id: selected, source: 'root' }, { id, source: 'prefix', path: 'A', prefix: '/shop' }];
      if (folderChoices) Object.assign(items[1], folderChoices[0], { source: 'manual' });
      return { ok: true, plan: { ...initialPlan, retry: true, targetEndpointFolderId: undefined, planId: choices ? 'new' : 'old',
        rootIds: [selected], choices: [{ path: '/a', options, selected }], folderEditor: { paths: ['A', 'B', 'C'], items } } };
    },
  }, 'zh');
  const click = label => button(panel.view(), label).props.onClick();
  const root = () => field(find(panel.view(), node => node.type === 'footer'), 'input');
  click('预览上传重试');
  await setImmediate();
  root().props.onChange({ target: { checked: true } });
  const stale = button(panel.view(), '确认上传').props.onClick;
  click('选择目录 · ' + options[0]);
  click('A');
  click('选择目录 · ' + id);
  click('B');
  field(panel.view(), 'select').props.onChange({ target: { value: options[1] } });
  for (const path of ['B', 'C']) {
    assert.equal(button(panel.view(), '选择目录 · ' + options[0]), undefined);
    click('应用并重新预览');
    await setImmediate();
    assert.deepEqual(structuredClone(panel.calls.at(-1)[1]), { ...target, retry: true, choices: [options[1]], folderChoices: [{ id, path }] });
    assert.equal(button(panel.view(), '确认上传'), undefined);
    stale();
    assert.equal(panel.calls.at(-1)[0], 'publishPlan');
    click('选择目录 · ' + id);
    click(path === 'B' ? 'C' : 'B');
  }
  click('应用并重新预览');
  await setImmediate();
  assert.equal(root().props.checked, false);
  assert.ok(button(panel.view(), '确认上传').props.disabled);
  assert.ok(button(panel.view(), '选择目录 · ' + options[1]));
});

test('retry folder search uses complete paths and group edits include hidden pages but not existing methods', async t => {
  const ids = Array.from({ length: 33 }, (_, index) => 'GET /group/' + index);
  const paths = [...Array.from({ length: 900 }, (_, i) => 'Group' + i), 'Shop/Orders', 'User/Orders'];
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: ({ folderChoices }) => folderChoices ? { ok: false, code: 'NETWORK' } : { ok: true,
      plan: { ...initialPlan, targetEndpointFolderId: undefined, retry: true, total: ids.length + 1, rootIds: ids,
        folders: [{ path: 'User/Orders', methods: [{ id: 'PATCH /existing', source: 'existing' }] }],
        folderEditor: { items: ids.map(id => ({ id, source: 'root' })), paths } } },
  });
  const click = label => button(panel.view(), label).props.onClick();
  const search = (name, value) => find(panel.view(), node => node.props?.['aria-label'] === name).props.onChange({ target: { value } });
  click('Preview failed uploads');
  await setImmediate();
  assert.equal(button(panel.view(), 'Choose folder · PATCH /existing'), undefined);
  assert.equal(hasText(panel.view(), ids.at(-1)), false);
  search('Search methods, endpoints or current folders', '/group/32');
  click('Change entire group (all 33)');
  assert.ok(hasText(panel.view(), 'Group changes include other pages and hidden results.'));
  assert.equal(button(panel.view(), 'Shop/Orders'), undefined);
  search('Search full folder paths', 'shop/orders');
  assert.equal(button(panel.view(), 'User/Orders'), undefined);
  click('Shop/Orders');
  assert.equal(find(panel.view(), node => node.props?.type === 'checkbox'), undefined);
  click('Apply and refresh preview');
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Preview failed. Your folder edits are kept. Please try again.'));
  assert.equal(panel.calls.at(-1)[1].retry, true);
  assert.deepEqual(structuredClone(panel.calls.at(-1)[1].folderChoices), ids.map(id => ({ id, path: 'Shop/Orders' })));
  click('Discard folder edits');
  assert.ok(button(panel.view(), 'Confirm upload').props.disabled);
});

test('目录筛选可单独核对全部根项；跨页同目录保留记忆，换目录提示并按草稿搜索', async t => {
  const ids = Array.from({ length: 33 }, (_, i) => 'GET /group/' + i);
  const rootIds = ['GET /none', 'GET /conflict'];
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, targetEndpointFolderId: undefined, total: 35,
      rootIds, conflictIds: [rootIds[1]], folderEditor: { paths: ['原部门', '业务/订单'], items: [
        ...rootIds.map(id => ({ id, source: 'root' })),
        ...ids.map(id => ({ id, path: '原部门', source: 'controller', prefix: '/group' })),
      ] } } }),
  }, 'zh');
  const click = label => button(panel.view(), label).props.onClick();
  const search = value => find(panel.view(), node => node.props?.['aria-label'] === '搜索方法、接口路径或当前目录')
    .props.onChange({ target: { value } });
  const first = () => field(find(panel.view(), node => node.type === 'div' && node.props.key === ids[0]), 'input');
  click('查看并发布');
  await setImmediate();
  search('/group/32');
  assert.ok(hasText(panel.view(), '当前页显示根目录项 0 / 2，勾选将授权全部 2 项（含其他页和隐藏项）。'));
  click('只看根目录项（2）');
  assert.ok(rootIds.every(id => hasText(panel.view(), id)));
  assert.equal(hasText(panel.view(), ids[0]), false);
  click('查看全部新接口');
  first().props.onChange({ target: { checked: true } });
  search('/group/32');
  click('更改整组（全部 33 项）');
  click('原部门');
  search('/group/0');
  assert.equal(first().props.checked, true);
  search('/group/32');
  click('更改整组（全部 33 项）');
  click('业务/订单');
  assert.ok(hasText(panel.view(), '目标目录已变化，已取消 1 项记忆，请重新核对前缀：'));
  assert.ok(hasText(panel.view(), '/group'));
  search('业务/订单');
  assert.equal(first().props.checked, false);
  assert.ok(hasText(panel.view(), '原分组：原部门'));
  search('原部门');
  assert.ok(hasText(panel.view(), ids[0]));
});

test('首次预览按来源显示目录，冲突项必须明确授权根目录', async t => {
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, targetEndpointFolderId: undefined, total: 4,
      folders: [{ path: '商店/订单', methods: ['hierarchy', 'mapping', 'prefix'].map(source => ({ id: 'GET /' + source, source })) }],
      rootIds: ['GET /new'], conflictIds: ['GET /new'], rootConfirmed: true } }),
    publishConfirm: () => ({ ok: true, job: running }),
  }, 'zh');
  button(panel.view(), '查看并发布').props.onClick();
  await setImmediate();
  for (const text of ['URL 目录层级', '已保存的路径映射', '自动学习的最长一致路径前缀', '目录依据冲突', 'GET /new']) {
    assert.ok(hasText(panel.view(), text), text);
  }
  const confirm = () => button(panel.view(), '确认上传').props;
  assert.equal(confirm().disabled, true);
  confirm().onClick();
  assert.equal(panel.calls.at(-1)[0], 'publishPlan');
  field(panel.view(), 'input').props.onChange({ target: { checked: true } });
  confirm().onClick();
  await setImmediate();
  assert.deepEqual(panel.calls.at(-1), ['publishConfirm', { ...target, planId: 'plan1', confirmRoot: true }]);
});

test('首发拒绝目录冲突清单格式错误、重复或超出未匹配范围的计划', async t => {
  for (const conflictIds of [null, 'GET /new', [1], ['GET /other'], ['GET /new', 'GET /new']]) {
    const panel = await localPanel(t, {
      autoStatus: () => ready,
      publishPlan: () => ({ ok: true, plan: { ...initialPlan, targetEndpointFolderId: undefined,
        rootIds: ['GET /new'], conflictIds } }),
    }, 'zh');
    button(panel.view(), '查看并发布').props.onClick();
    await setImmediate();
    assert.ok(hasText(panel.view(), '预览已失效，请重新预览并核对目标。'));
    assert.equal(button(panel.view(), '确认上传'), undefined);
  }
});

test('首发预览到期撤销根目录授权，即使复用原方法重新预览也不保留勾选', async t => {
  let attempt = 0;
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, planId: 'plan' + ++attempt, targetEndpointFolderId: undefined,
      total: 1, rootIds: ['GET /new'] } }),
  }, 'zh');
  button(panel.view(), '查看并发布').props.onClick();
  await setImmediate();
  field(panel.view(), 'input').props.onChange({ target: { checked: true } });
  const previous = button(panel.view(), '确认上传').props;
  assert.equal(previous.disabled, false);
  panel.expirePreview();
  previous.onClick();
  assert.ok(hasText(panel.view(), '预览已失效，请重新预览并核对目标。'));
  button(panel.view(), '重新预览').props.onClick();
  await setImmediate();
  assert.equal(field(panel.view(), 'input').props.checked, false);
  assert.equal(button(panel.view(), '确认上传').props.disabled, true);
  assert.equal(panel.calls.some(([name]) => name === 'publishConfirm'), false);
});

test('全局重试可分页查看所有未匹配项，筛选不缩小确认范围，服务端拒绝后不自动重发', async (t) => {
  const rootIds = Array.from({ length: 21 }, (_, index) => 'POST /shop/' + index);
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, job: { ...running, phase: 'partial', failed: 22 } }),
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, retry: true, total: 22, targetEndpointFolderId: undefined,
      rootIds, conflictIds: [rootIds.at(-1)], keptCount: 1 } }),
    publishConfirm: () => ({ ok: false, code: 'ROOT_CONFIRM_REQUIRED' }),
  });
  button(panel.view(), 'Preview failed uploads').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Keep existing folders'));
  assert.ok(hasText(panel.view(), 'Conflicting matches prevented automatic folder assignment. Affected operations: 1.'));
  assert.equal(hasText(panel.view(), rootIds.at(-1)), false);
  const pager = find(panel.view(), node => node.type?.name === 'Pager');
  button(pager.type(pager.props), 'Next').props.onClick();
  assert.ok(hasText(panel.view(), rootIds.at(-1)));
  assert.ok(hasText(panel.view(), 'Conflicting folder matches'));
  field(panel.view(), 'input').props.onChange({ target: { value: '/shop/0' } });
  assert.equal(hasText(panel.view(), 'Conflicting folder matches'), false);
  assert.ok(hasText(panel.view(), rootIds[0]));
  assert.ok(hasText(panel.view(), 'Use the Apifox root folder for all 21 unmatched operations this time'));
  assert.ok(hasText(panel.view(), 'Matches: 1 / 21. Approval covers all 21 operations.'));
  const check = find(panel.view(), node => node.props?.type === 'checkbox').props;
  assert.equal(check.checked, false);
  assert.equal(button(panel.view(), 'Confirm upload').props.disabled, true);
  check.onChange({ target: { checked: true } });
  button(panel.view(), 'Confirm upload').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Root folder not confirmed. Nothing was uploaded. Preview again and review the unmatched endpoints.'));
  assert.deepEqual(panel.calls.filter(([key]) => key === 'publishConfirm'), [['publishConfirm', { ...target, planId: 'plan1', confirmRoot: true }]]);
});

test('上千条待选路径按页展示，搜索和翻页只影响可见行，确认包含完整草稿', async (t) => {
  const paths = Array.from({ length: 1200 }, (_, i) => '/api/items/' + i);
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: ({ choices }) => ({ ok: true, plan: { ...initialPlan, total: paths.length, planId: choices ? 'new' : 'old',
      choices: paths.map((path, index) => ({ path, selected: choices?.[index] ?? 'POST ' + path,
        options: ['GET ' + path, 'POST ' + path] })),
    } }),
    publishConfirm: () => ({ ok: true, job: running }),
  });
  button(panel.view(), 'Review and publish').props.onClick();
  await setImmediate();
  const method = path => find(panel.view(), node => node.type === 'select' && node.props['aria-label'] === path);
  const search = value => field(panel.view(), 'input').props.onChange({ target: { value } });
  const select = path => method(path).props.onChange({ target: { value: 'GET ' + path } });
  const preview = panel.view();
  assert.ok(button(field(preview, 'footer'), 'Confirm upload'));
  assert.ok(hasText(preview, '1200 operations to upload'));
  assert.equal(find(preview, node => node.type === 'details' && hasText(node, 'Upload one method per path')).props.open, false);
  const pager = () => {
    const element = find(panel.view(), node => node.type?.name === 'Pager');
    return element.type(element.props);
  };
  assert.equal(method(paths[20]), undefined);
  assert.equal(method(paths.at(-1)), undefined);
  assert.equal(button(pager(), 'Page 1').props['aria-current'], 'page');
  assert.equal(button(pager(), 'Previous').props.disabled, true);
  assert.equal(button(pager(), 'Page 6'), undefined);
  select(paths[0]);
  button(pager(), 'Page 60').props.onClick();
  assert.equal(button(pager(), 'Next').props.disabled, true);
  assert.ok(method(paths.at(-1)));
  const jump = field(pager(), 'input').props.onKeyDown;
  let error;
  const input = { setCustomValidity(value) { error = value; }, reportValidity() { assert.ok(error); } };
  for (const value of ['0', '61', '-1', '1.5', '1e1', '', '40']) {
    input.value = value;
    jump({ key: 'Enter', currentTarget: input, preventDefault() {}, stopPropagation() {} });
    assert.equal(Boolean(error), value !== '40');
  }
  assert.equal(button(pager(), 'Page 40').props['aria-current'], 'page');
  assert.ok(button(pager(), 'Page 1') && button(pager(), 'Page 60'));
  assert.equal(method(paths[0]), undefined);
  select(paths[780]);
  const size = field(pager(), 'select');
  assert.deepEqual(size.children.map(option => option.props.value), [10, 20, 50, 100]);
  size.props.onChange({ target: { value: '100' } });
  assert.ok(method(paths[99]));
  assert.equal(method(paths[100]), undefined);
  button(pager(), 'Next').props.onClick();
  assert.ok(method(paths[100]));
  search('/API/ITEMS/1199');
  select(paths[1199]);
  assert.equal(button(panel.view(), 'Confirm upload'), undefined);
  assert.equal(button(pager(), 'Next'), undefined);
  search('not-found');
  assert.ok(hasText(panel.view(), 'No matching paths.'));
  button(panel.view(), 'Clear search').props.onClick();
  assert.equal(method(paths[0]).props.value, 'GET /api/items/0');
  assert.ok(hasText(panel.view(), '3 changed'));
  button(panel.view(), 'Refresh preview').props.onClick();
  await setImmediate();
  const draft = panel.calls.at(-1)[1].choices;
  assert.deepEqual([...draft], paths.map((path, i) => ([0, 780, 1199].includes(i) ? 'GET ' : 'POST ') + path));
  assert.equal(panel.calls.some(([name]) => name === 'publishConfirm'), false);
  button(panel.view(), 'Confirm upload').props.onClick();
  await setImmediate();
  assert.deepEqual(panel.calls.at(-1), ['publishConfirm', { ...target, planId: 'new' }]);
});

test('重新生成预览时保留方法草稿和弹窗，禁止重复请求或确认旧计划', async (t) => {
  const wait = Promise.withResolvers();
  const choice = { path: '/items', selected: 'POST /items', options: ['GET /items', 'POST /items'] };
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: ({ choices }) => choices ? wait.promise : { ok: true, plan: { ...initialPlan, choices: [choice] } },
  }, 'zh');
  button(panel.view(), '查看并发布').props.onClick();
  await setImmediate();
  const stale = button(panel.view(), '确认上传').props.onClick;
  field(panel.view(), 'select').props.onChange({ target: { value: 'GET /items' } });
  const refresh = button(panel.view(), '重新预览').props.onClick;
  refresh(); refresh(); stale();
  const loading = panel.view();
  assert.ok(find(loading, node => node.type?.name === 'Dialog' && node.props.busy));
  assert.ok(field(field(loading, 'footer'), 'progress'));
  assert.ok(button(loading, '重新预览').props.disabled);
  assert.ok(button(loading, '放弃预览').props.disabled);
  assert.equal(field(loading, 'select').props.value, 'GET /items');
  assert.equal(button(loading, '确认上传'), undefined);
  wait.resolve({ ok: true, plan: { ...initialPlan, planId: 'new', choices: [{ ...choice, selected: 'GET /items' }] } });
  await setImmediate();
  assert.equal(button(panel.view(), '确认上传').props.disabled, false);
  assert.equal(panel.calls.filter(([name]) => name === 'publishPlan').length, 2);
  assert.equal(panel.calls.some(([name]) => name === 'publishConfirm'), false);
});

test('切换方法并重新预览即撤销旧计划的根目录授权', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: ({ choices }) => ({ ok: true, plan: { ...initialPlan, planId: choices ? 'new' : 'old', targetEndpointFolderId: undefined,
      rootIds: [choices?.[0] ?? 'POST /item'], total: 1,
      choices: [{ path: '/item', selected: choices?.[0] ?? 'POST /item', options: ['GET /item', 'POST /item'] }] } }),
  }, 'zh');
  button(panel.view(), '查看并发布').props.onClick();
  await setImmediate();
  const checkbox = () => find(panel.view(), node => node.props?.type === 'checkbox')?.props;
  const previous = checkbox();
  previous.onChange({ target: { checked: true } });
  const confirm = button(panel.view(), '确认上传').props;
  assert.equal(confirm.disabled, false);
  field(panel.view(), 'select').props.onChange({ target: { value: 'GET /item' } });
  assert.equal(checkbox(), undefined);
  button(panel.view(), '重新预览').props.onClick();
  await setImmediate();
  previous.onChange({ target: { checked: true } });
  confirm.onClick();
  assert.equal(checkbox().checked, false);
  assert.equal(button(panel.view(), '确认上传').props.disabled, true);
  assert.ok(hasText(panel.view(), 'GET /item'));
  assert.equal(panel.calls.some(([name]) => name === 'publishConfirm'), false);
});

test('首次上传可一次修改多条路径，仅允许确认重新预览的方法和目录', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: ({ choices }) => ({ ok: true, plan: { ...initialPlan, planId: choices ? 'plan2' : 'plan1',
      partialCount: choices ? 0 : 1,
      targetEndpointFolderId: undefined, folders: [{ path: choices ? '新目录' : '旧目录',
        methods: ['/assets', '/users'].map((path, i) => ({ id: choices?.[i] ?? 'POST ' + path, source: 'prefix' })) }],
      choices: ['/assets', '/users'].map((path, index) => ({ path, selected: choices?.[index] ?? 'POST ' + path,
        options: ['GET ' + path, 'POST ' + path] })),
    } }),
    publishConfirm: () => ({ ok: true, job: running }),
  }, 'zh');
  button(panel.view(), '查看并发布').props.onClick();
  await setImmediate();
  const select = path => find(panel.view(), node => node.type === 'select' && node.props.value.endsWith(path));
  const oldConfirm = button(panel.view(), '确认上传').props.onClick;
  assert.ok(hasText(panel.view(), '旧目录'));
  const partial = '其中 1 个方法未能完整解析。';
  assert.ok(hasText(panel.view(), partial));
  assert.ok(hasText(panel.view(), '解析不完整的部分以远端为准，无法核实时不覆盖。若远端没有此接口，保留已识别的请求字段，未完整识别的响应不写入返回体。'));
  for (const path of ['/assets', '/users']) {
    assert.equal(select(path).props.value, 'POST ' + path);
    select(path).props.onChange({ target: { value: 'GET ' + path } });
  }
  oldConfirm();
  await panel.tick();
  assert.equal(button(panel.view(), '确认上传'), undefined);
  assert.equal(hasText(panel.view(), '旧目录'), false);
  assert.equal(hasText(panel.view(), partial), false);
  button(panel.view(), '重新预览').props.onClick();
  await setImmediate();
  assert.deepEqual([...panel.calls.at(-1)[1].choices], ['GET /assets', 'GET /users']);
  assert.equal(select('/assets').props.value, 'GET /assets');
  assert.ok(hasText(panel.view(), '新目录'));
  assert.equal(hasText(panel.view(), partial), false);
  oldConfirm();
  button(panel.view(), '确认上传').props.onClick();
  await setImmediate();
  assert.deepEqual(panel.calls.filter(([method]) => method === 'publishConfirm'),
    [['publishConfirm', { ...target, planId: 'plan2' }]]);
});

test('重新预览断网时保留草稿，重试成功前旧确认始终无效', async (t) => {
  let attempt = 0;
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: ({ choices }) => {
      if (++attempt === 2) throw new Error('offline');
      if (attempt === 3) return { ok: false, code: 'NETWORK' };
      return { ok: true, plan: { ...initialPlan, planId: 'plan' + attempt,
        choices: [{ path: '/assets', selected: choices?.[0] ?? 'POST /assets', options: ['GET /assets', 'POST /assets'] }] } };
    },
    publishConfirm: () => ({ ok: true, job: running }),
  }, 'zh');
  button(panel.view(), '查看并发布').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Apifox 中同一路径已有任一方法，就算已发布。'));
  const oldConfirm = button(panel.view(), '确认上传').props.onClick;
  field(panel.view(), 'select').props.onChange({ target: { value: 'GET /assets' } });
  for (let n = 0; n < 2; n++) {
    button(panel.view(), '重新预览').props.onClick();
    await setImmediate();
    oldConfirm();
    await panel.tick();
    assert.ok(hasText(panel.view(), '重新预览失败，已保留方法选择。请检查连接后重试。'));
    assert.equal(field(panel.view(), 'select').props.value, 'GET /assets');
    assert.equal(button(panel.view(), '确认上传'), undefined);
  }
  button(panel.view(), '重新预览').props.onClick();
  await setImmediate();
  assert.deepEqual([...panel.calls.at(-1)[1].choices], ['GET /assets']);
  oldConfirm();
  button(panel.view(), '确认上传').props.onClick();
  await setImmediate();
  assert.deepEqual(panel.calls.filter(([method]) => method === 'publishConfirm'),
    [['publishConfirm', { ...target, planId: 'plan4' }]]);
});

test('重试预览未返回所选方法时禁止确认', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, retry: true,
      choices: [{ path: '/assets', selected: 'POST /assets', options: ['GET /assets', 'POST /assets'] }] } }),
  }, 'zh');
  button(panel.view(), '预览上传重试').props.onClick();
  await setImmediate();
  field(panel.view(), 'select').props.onChange({ target: { value: 'GET /assets' } });
  button(panel.view(), '重新预览').props.onClick();
  await setImmediate();
  assert.equal(panel.calls.at(-1)[1].retry, true);
  assert.ok(hasText(panel.view(), '预览已失效，请重新预览并核对目标。'));
  assert.equal(button(panel.view(), '确认上传'), undefined);
});

test('an unverifiable partial upload explains the blocked overwrite instead of offering confirmation', async t => {
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: () => ({ ok: false, code: 'REMOTE_PRESERVE_FAILED' }),
  });
  button(panel.view(), 'Review and publish').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), 'Nothing was uploaded because the remote content could not be preserved. Check Apifox export permissions and endpoint definitions, then retry.'));
  assert.equal(button(panel.view(), 'Confirm upload'), undefined);
});

test('发送前因保留失败而中止的作业不提示网络故障或已发送风险', async t => {
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, job: { ...running, phase: 'failed', succeeded: 0, code: 'REMOTE_PRESERVE_FAILED' } }),
  }, 'zh');
  assert.ok(hasText(panel.view(), '无法安全保留远端内容，本次未上传。请检查 Apifox 导出权限和接口定义后重试。'));
  assert.equal(hasText(panel.view(), '上传失败，请核对目标和网络连接。'), false);
  assert.equal(hasText(panel.view(), '已发送的请求可能已在 Apifox 生效，重试前请先核对。'), false);
});

test('缺少方法选项的预览不可确认上传', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, choices: undefined } }),
  }, 'zh');
  button(panel.view(), '查看并发布').props.onClick();
  await setImmediate();
  assert.ok(hasText(panel.view(), '预览已失效，请重新预览并核对目标。'));
  assert.equal(button(panel.view(), '确认上传'), undefined);
});

test('待核实上传不同时计入失败，也不提示网络故障', async t => {
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, job: { ...running, phase: 'failed', succeeded: 0, failed: 2, unconfirmed: 2,
      code: 'UNCONFIRMED_BATCH', failures: ['a', 'b'].map(id => ({ id, code: 'UNCONFIRMED_BATCH' })) } }),
  }, 'zh');
  assert.ok(hasText(panel.view(), '上传结果待核实'));
  assert.equal(metric(panel.view(), 'pendingCheck'), 2);
  assert.equal(metric(panel.view(), 'uploadFailures'), 0);
  assert.equal(hasText(panel.view(), '上传失败，请核对目标和网络连接。'), false);
});

test('previews destination without publishing, consumes confirmation once and permits cancellation', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ready,
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, folders: [{ path: '不应显示', methods: [{ id: 'GET /x', source: 'prefix' }] }] } }),
    publishConfirm: () => ({ ok: true, job: running }),
    publishCancel: () => ({ ok: true, job: { ...running, phase: 'cancelled' } }),
  }, 'zh');
  button(panel.view(), '查看并发布').props.onClick();
  await setImmediate();
  await panel.tick();
  const preview = find(panel.view(), (node) => node.props.className?.includes('apifox-session-picker__publish'));
  for (const value of ['Alpha (#11)', 'api', 'main', 15, 19, 21, 45, '覆盖已有内容', '待确认', '新增', '修改',
    '源码已移除', '已同步', '已忽略', '失败或待核实']) {
    assert.ok(hasText(preview, value), value);
  }
  assert.equal(hasText(preview, '未发布'), false);
  assert.equal(hasText(preview, '不应显示'), false);
  assert.ok(hasText(preview, '指定目录仅用于新接口，已有接口保留原目录。'));
  assert.equal(find(panel.view(), node => node.props?.type === 'checkbox'), undefined);
  assert.equal(metric(preview, 'uploadTotal'), 2);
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
    publishPlan: () => ({ ok: true, plan: { ...initialPlan, retry: true, total: 1,
      excluded: { ...initialPlan.excluded, unpublished: 2, failed: 0 } } }),
    publishConfirm: () => ({ ok: false, code: 'PLAN_CHANGED' }),
  });
  assert.ok(hasText(panel.view(), 'Upload request timed out.'));
  button(panel.view(), 'Preview failed uploads').props.onClick();
  await setImmediate();
  assert.deepEqual(panel.calls[2], ['publishPlan', { ...target, retry: true }]);
  button(panel.view(), 'Confirm upload').props.onClick();
  await setImmediate();
  await panel.tick();
  assert.ok(hasText(panel.view(), 'Preview expired. Preview again and check the destination.'));
  assert.equal(button(panel.view(), 'Confirm upload'), undefined);
  assert.equal(panel.calls.filter(([key]) => key === 'publishConfirm').length, 1);
});

test('failed deletions point to the workbench when no upload can be retried', async (t) => {
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, canRetryUpload: false, counts: { ...ready.counts, total: 7, pending: 4, actionable: 4, unpublished: 0 } }),
  }, 'zh');
  assert.equal(button(panel.view(), '预览上传重试'), undefined);
  button(panel.view(), '去「需处理」逐项核对远端结果').props.onClick();
  assert.equal(panel.calls.at(-1)[1].initialKind, 'issues');
  assert.equal(button(panel.view(), '确认上传'), undefined);
});

test('dismissing a preview or changing folders invalidates its old confirm action', async (t) => {
  let root = 'api';
  const panel = await localPanel(t, {
    autoStatus: () => ({ ...ready, root }),
    publishPlan: () => ({ ok: true, plan: initialPlan }),
  });
  for (const dismiss of [true, false]) {
    button(panel.view(), 'Review and publish').props.onClick();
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
  const preview = () => button(panel.view(), 'Review and publish').props.onClick();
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

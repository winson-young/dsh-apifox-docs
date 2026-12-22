import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffEndpoints } from '../../lib/diff.js';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';

const endpoint = (path, overrides = {}) => ({
  method: 'GET', path, id: 'GET ' + path, name: 'list',
  source: { file: 'app/Users.php', line: 12, framework: 'laravel' },
  params: [], responses: [], confidence: 'certain', ...overrides,
});
const baseline = (entry) => ({
  ...fingerprintEndpoint(entry), confidence: entry.confidence, source: entry.source,
});
const ledger = (endpoints) => ({ meta: { hasPublished: true }, endpoints, confirmations: { ...endpoints }, ignores: {}, attempts: {} });
const find = (result, id) => result.changes.find((change) => change.id === id);

test('核对仅成功一部分时，只报告已核实的字段差异', () => {
  const old = endpoint('/partial', { params: [{ name: 'page', in: 'query' }], responses: [{ status: '200' }] });
  const entry = { ...baseline(old), observedRemote: true, remoteSections: ['params'] };
  const result = diffEndpoints([endpoint(old.path)], ledger({ [old.id]: entry }));
  assert.deepEqual(result.changes[0].reasons, ['请求参数变更：移除 query.page']);
  delete entry.remoteSections;
  assert.doesNotMatch(diffEndpoints([endpoint(old.path)], ledger({ [old.id]: entry })).changes[0].reasons.join(), /移除/);
});

test('识别新增、修改、删除、相同和可选显示的不确定接口', () => {
  const added = endpoint('/new', { summary: 'New' });
  const removed = endpoint('/gone');
  const before = endpoint('/modified', { summary: 'Old' });
  const modified = endpoint('/modified', { summary: 'Updated' });
  const same = endpoint('/stable');
  const pending = endpoint('/pending');
  const uncertain = endpoint('/maybe', { confidence: 'uncertain', notes: ['动态来源需要核对'] });
  const entries = {
    [removed.id]: baseline(removed), [before.id]: baseline(before),
    [same.id]: baseline(same), [pending.id]: baseline(pending),
  };
  const state = ledger(entries);
  state.attempts[pending.id] = { fingerprint: entries[pending.id].fingerprint, code: 'IMPORT_FAILED' };
  const inputs = [same, modified, uncertain, added, pending];
  const snapshot = structuredClone({ entries, inputs });
  const defaults = diffEndpoints(inputs, state);
  assert.deepEqual(defaults.summary, { added: 1, modified: 1, failed: 1, removed: 1, uncertain: 1, total: 4 });
  assert.deepEqual(defaults.changes.map(({ id, kind }) => [id, kind]), [
    [removed.id, 'removed'], [modified.id, 'modified'], [added.id, 'added'], [pending.id, 'failed'],
  ]);
  assert.equal(find(defaults, added.id).endpoint, added);
  assert.equal(find(defaults, modified.id).previousFingerprint, entries[before.id].fingerprint);
  assert.equal(find(defaults, modified.id).currentFingerprint, fingerprintEndpoint(modified).fingerprint);
  assert.deepEqual(find(defaults, pending.id).reasons, ['上次上传未确认，请先核对远端结果']);
  assert.deepEqual(find(defaults, removed.id).source, { file: 'app/Users.php', line: 12 });
  assert.equal('endpoint' in find(defaults, removed.id), false);
  assert.equal('currentFingerprint' in find(defaults, removed.id), false);
  const expanded = diffEndpoints(inputs, state, { includeUncertain: true });
  assert.equal(expanded.summary.total, 5);
  assert.equal(find(expanded, uncertain.id).kind, 'uncertain');
  assert.deepEqual(find(expanded, uncertain.id).reasons, uncertain.notes);
  assert.deepEqual({ entries, inputs }, snapshot);
});

test('忽略相同指纹和已消失接口，仅按扫描许可解除实际变更的确定项', () => {
  const ignored = endpoint('/ignored');
  const missing = endpoint('/missing');
  const removed = endpoint('/removed');
  const uncertain = endpoint('/uncertain');
  const unchangedUncertain = endpoint('/unchanged-uncertain');
  const changed = endpoint('/changed');
  const entries = Object.fromEntries([ignored, missing, removed, uncertain, unchangedUncertain, changed].map((item) => [
    item.id, baseline(item),
  ]));
  const state = ledger(entries);
  for (const [id, { fingerprint }] of Object.entries(entries)) {
    if (id !== removed.id) state.ignores[id] = { fingerprint };
  }
  state.ignores[missing.id].fingerprint = 'removed:' + entries[missing.id].fingerprint;
  const current = [
    ignored, { ...uncertain, confidence: 'uncertain', summary: 'Maybe changed', notes: ['动态定义'] },
    { ...unchangedUncertain, confidence: 'uncertain' }, { ...changed, summary: 'Changed' },
  ];
  const complete = diffEndpoints(current, state, { includeUncertain: true });
  assert.deepEqual(complete.expiredIgnores, [changed.id]);
  assert.deepEqual(complete.changes.map(({ id, kind }) => [id, kind]), [
    [changed.id, 'modified'], [removed.id, 'removed'], [uncertain.id, 'uncertain'], [unchangedUncertain.id, 'uncertain'],
  ]);
  const incomplete = diffEndpoints(current, state, { complete: false, includeUncertain: true });
  assert.deepEqual(incomplete.expiredIgnores, []);
  assert.equal(incomplete.summary.removed, 0);
  assert.equal(find(incomplete, changed.id).kind, 'modified');
  const scoped = diffEndpoints(current, state, { complete: false, canExpireIgnores: true });
  assert.equal(scoped.summary.removed, 0);
  assert.deepEqual(scoped.expiredIgnores, [changed.id]);
  const disallowed = diffEndpoints(current, state, { canExpireIgnores: false });
  assert.equal(disallowed.summary.removed, 1);
  assert.deepEqual(disallowed.expiredIgnores, []);
  assert.equal(state.ignores[changed.id].fingerprint, entries[changed.id].fingerprint);
});

test('从持久化索引报告参数与嵌套 Schema 字段变化', () => {
  const responseSchema = (list) => ({ type: 'object', properties: { data: { type: 'object', properties: { list } } } });
  const query = (name, settings = {}) => ({ in: 'query', name, required: false, schema: { type: 'string' }, ...settings });
  const before = endpoint('/fields', {
    params: [query('limit'), query('filter')],
    requestBody: { contentType: 'application/json', schema: { type: 'object', properties: { token: { type: 'integer' } } } },
    responses: [{ status: '200', schema: responseSchema({ type: 'array', items: { type: 'integer' } }) }],
  });
  const after = endpoint('/fields', {
    summary: 'Updated', params: [query('page'), query('limit', { required: true, schema: { type: 'integer' } })],
    requestBody: { contentType: 'application/json', schema: {
      type: 'object', required: ['token'], properties: { token: { type: 'string' }, raw: { type: 'boolean' } },
    } },
    responses: [{ status: '200', schema: responseSchema({ type: 'object' }) }, { status: '404' }],
  });
  const { changes } = diffEndpoints([after], JSON.parse(JSON.stringify(ledger({ [before.id]: baseline(before) }))));
  assert.deepEqual(changes[0].reasons, [
    '接口注释变更', '请求参数变更：移除 query.filter', '请求参数变更：query.limit 变为必填',
    '请求参数结构变更：query.limit 由 string 变为 integer', '请求参数变更：新增 query.page',
    '请求体结构变更：新增 raw', '请求体结构变更：token 由 integer 变为 string',
    '请求体结构变更：token 变为必填', '响应结构变更（200）：data.list 由 array 变为 object',
    '响应结构变更（200）：移除 data.list[] 的结构定义', '响应状态变更：新增 404',
  ]);
});

test('定位联合 Schema 中唯一发生变化的分支字段', () => {
  const responses = (type) => [{ status: '200', schema: { anyOf: [
    { type: 'null' }, { type: 'object', properties: { count: { type } } },
  ] } }];
  const before = endpoint('/union', { responses: responses('integer') });
  const after = endpoint('/union', { responses: responses('string') });
  const result = diffEndpoints([after], ledger({ [before.id]: baseline(before) }));
  assert.deepEqual(result.changes[0].reasons, ['响应结构变更（200）：根节点（联合约束分支）.count 由 integer 变为 string']);
});

test('有唯一同源且契约相同的一对时保留删除和新增并提示路径和方法变化', () => {
  const old = endpoint('/before/{id}', { params: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }] });
  const next = endpoint('/after/{id}', {
    method: 'POST', id: 'POST /after/{id}', params: structuredClone(old.params),
    source: { ...old.source, file: '.\\app\\Users.php', line: 23 },
  });
  const entries = ledger({ [old.id]: baseline(old) });
  const result = diffEndpoints([next], entries);
  assert.deepEqual(result.changes.map(({ kind }) => kind), ['removed', 'added']);
  for (const change of result.changes) {
    assert.ok(change.reasons.includes('疑似路径变更：/before/{id} → /after/{id}'));
    assert.ok(change.reasons.includes('疑似 HTTP 方法变更：GET → POST'));
  }
  const unrelated = { ...next, source: { ...next.source, file: 'app/Orders.php' } };
  const changed = { ...next, params: [{ ...next.params[0], name: 'other' }] };
  const second = endpoint('/ambiguous/{id}', { params: structuredClone(old.params) });
  for (const input of [[unrelated], [changed], [next, second], [{ ...next, name: 'another' }]]) {
    assert.ok(diffEndpoints(input, entries).changes.every((change) => !change.reasons.some((reason) => reason.startsWith('疑似'))));
  }
  const beforeUnnamed = { ...old, name: undefined };
  const afterUnnamed = { ...next, name: undefined, source: old.source };
  assert.ok(diffEndpoints([afterUnnamed], ledger({ [old.id]: baseline(beforeUnnamed) })).changes.every((change) => change.reasons.some((reason) => reason.startsWith('疑似'))));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScope } from '../../lib/auto/initialize.js';
import { listView } from '../../lib/changes/catalog.js';
import { buildView } from '../../lib/changes/view.js';
import { snapshot } from '../../lib/ledger.js';

const when = '2026-09-10T09:00:00.000Z';
const route = (path, fields = {}, method = 'GET') => ({
  id: method + ' ' + path, path, method, name: 'show', confidence: 'certain',
  source: { file: 'app/用户Controller.php', line: 42 }, ...fields,
});
function fixture(endpoints) {
  const scan = { endpoints, sourceComplete: true, complete: true, adapter: 'php', framework: 'laravel' };
  const config = { projectId: 1, accessToken: 'private-test-key' };
  const baseline = { meta: { initialized: true, scanScope: scanScope(scan, config), initialIds: [] },
    endpoints: {}, confirmations: {}, ignores: {}, attempts: {} };
  return { scan, config, baseline, identity: { key: 'scope', branch: 'main' } };
}
const catalog = (view, args = {}) => listView(view, { kind: 'catalog', ...args });

test('接口库支持条件交集、中文、大小写和控制字符，计数及选择始终按作用域返回', () => {
  const a = route('/路径/', { tags: ['Demo', '图书'], summary: '用户订单' }, 'POST');
  const b = route('/b', { controller: 'Books', tags: ['图书'] });
  const gone = route('/gone');
  const state = fixture([a, b]);
  state.baseline.meta.hasPublished = true;
  state.baseline.confirmations[gone.id] = snapshot(gone);
  const view = buildView(state);
  const options = { methods: ['post'], states: ['added'], controller: '用户controller', tag: 'demo' };
  for (const query of ['\u0000POst //路径', '用\r户订单', '用户Controller', 'SHOW', '图书', 'app\\用户']) {
    const result = catalog(view, { ...options, query });
    assert.equal(result.total, 1, query);
    assert.equal(result.items[0].id, a.id);
    assert.equal(result.counts.total, 3);
    assert.equal(result.safeSelection.length, 2);
    assert.deepEqual(result.filterOptions.tags, ['Demo', '图书']);
    assert.deepEqual(result.filterOptions.methods, ['GET', 'POST']);
    assert.deepEqual(result.filterOptions.controllers, ['Books', '用户Controller']);
    assert.equal(result.filterOptions.states.length, 8);
  }
  assert.equal(catalog(view, { query: '[.*]' }).total, 0);
  assert.equal(catalog(view).total, 2);
  assert.equal(catalog(view, { states: ['removed'] }).items[0].id, gone.id);
  assert.equal(catalog(view, { query: '🐈'.repeat(200) }).total, 0);
  for (const args of [{ page: 2 }, { expectedRevision: 'stale' }, { view: 'all' },
    { query: 'x'.repeat(201) }, { sort: 'bogus' }, { limit: 0 }, { limit: 101 }, { limit: 1.5 },
    { offset: -1 }, { offset: null }, { offset: '0' }, { offset: 1.5 }, { offset: Number.MAX_SAFE_INTEGER + 1 },
    { cursor: '[' }, { states: ['none'] }, { methods: 'GET' }, { controller: [] }, { tag: {} }]) {
    assert.throws(() => catalog(view, args), { code: 'INVALID_TARGET' });
  }
});

test('先按稳定问题码筛选再按路径合并，四个入口各自去重，游标绑定问题分类', () => {
  const uncertain = (...diagnosticCodes) => ({ confidence: 'uncertain', diagnosticCodes, notes: ['不依赖提示文案'] });
  const state = fixture([
    route('/a'), route('/a', uncertain('validation_rules_dynamic', 'response_format_unknown'), 'POST'),
    route('/a', uncertain('download_type_unknown'), 'PATCH'), route('/b', uncertain('body_unknown')),
    route('/c', uncertain('route_unknown', 'request_unknown')), route('/d', uncertain('handler_unknown')),
    route('/e', {}, 'POST'), route('/e'),
  ]);
  state.baseline.meta.hasPublished = true;
  const view = buildView(state);
  const issues = (args = {}) => listView(view, { kind: 'issues', ...args });
  assert.equal(view.counts.catalog, 5);
  assert.equal(view.counts.sync, 2);
  assert.equal(view.counts.issues, 4);
  assert.equal(view.operationCounts.uncertain, 5);
  assert.equal(issues().total, 4);
  const counts = { paramsUnknown: 2, responseUnknown: 1, parseUnknown: 2 };
  assert.deepEqual(issues().filterOptions.issueCounts, counts);
  assert.deepEqual(issues({ methods: ['PATCH'], issue: 'paramsUnknown' }).filterOptions.issueCounts, { responseUnknown: 1 });
  assert.deepEqual(issues({ query: '/b' }).filterOptions.issueCounts, { paramsUnknown: 1 });
  assert.equal(listView(view, { kind: 'sync' }).total, 2);
  assert.equal(issues().items[0].variants[0].method, 'POST');
  assert.deepEqual(issues({ issue: 'parseUnknown' }).items.map(row => row.path), ['/c', '/d']);
  const response = issues({ issue: 'responseUnknown' }).items;
  assert.equal(response.length, 1);
  assert.equal(response[0].method, 'PATCH');
  assert.equal(response[0].variants, undefined);
  assert.equal(issues({ issue: 'paramsUnknown', methods: ['patch'] }).total, 0);
  const first = issues({ limit: 1, issue: 'paramsUnknown' });
  assert.equal(first.items[0].id, 'POST /a');
  assert.deepEqual(first.filterOptions.issueCounts, counts);
  assert.equal(issues({ limit: 1, issue: 'paramsUnknown', cursor: first.nextCursor }).items[0].path, '/b');
  assert.throws(() => issues({ limit: 1, issue: 'responseUnknown', cursor: first.nextCursor }), { code: 'PLAN_CHANGED' });
  assert.equal(issues({ limit: 1, issue: '', cursor: issues({ limit: 1 }).nextCursor }).items[0].path, '/b');
  for (const issue of [null, false, {}, [], ['paramsUnknown'], 'unknown', 'paramsUnknown ', '__proto__']) {
    assert.throws(() => issues({ issue }), { code: 'INVALID_TARGET' });
  }
});

test('默认选择先排除不可同步的方法，再按 POST、GET、字母顺序选一个', () => {
  const endpoints = [
    route('/a', { confidence: 'uncertain' }, 'POST'), route('/a'), route('/a', {}, 'DELETE'),
    route('/b', {}, 'PUT'), route('/b', {}, 'PATCH'),
    route('/c'), route('/c', {}, 'POST'),
  ];
  const state = fixture(endpoints);
  state.baseline.meta.hasPublished = true;
  const view = buildView(state);
  assert.deepEqual(view.safeSelection.map(({ id }) => id).sort(), ['GET /a', 'PATCH /b', 'POST /c']);
  assert.equal(view.counts.safe, 3);
});

test('已有确认的路径只跟踪已同步方法的契约变化', () => {
  const ops = ['GET', 'POST', 'PATCH', 'DELETE'].map((method) => route('/a', {}, method));
  const state = fixture(ops);
  ops[2].confidence = 'uncertain';
  state.baseline.confirmations[ops[3].id] = snapshot({ ...ops[3], summary: '旧版' });
  const view = buildView(state);
  const result = listView(view);
  assert.equal(result.total, 1);
  assert.equal(result.allCount, 1);
  for (const key of ['total', 'modified', 'changed', 'pending', 'safe']) assert.equal(result.counts[key], 1, key);
  assert.equal(view.operationCounts.added, 0);
  assert.equal(result.counts.uncertain, 0);
  assert.deepEqual(result.safeSelection.map((row) => row.id), [ops[3].id]);
  assert.equal(catalog(view, { methods: ['post'] }).total, 0);
});

test('300 个方法合为 150 个路径，三种排序均整组翻页，跨页选择只保留有效项', () => {
  const endpoints = Array.from({ length: 300 }, (_, i) => route('/商品/' + (i >> 1), {}, i % 2 ? 'GET' : 'POST'));
  const state = fixture(endpoints);
  const [a, b] = endpoints;
  state.baseline.meta.hasPublished = true;
  a.updatedAt = when;
  const view = buildView(state);
  for (const sort of ['path', 'state', 'updated']) {
    let cursor;
    const ids = [];
    do {
      const page = catalog(view, { sort, cursor, limit: 50 });
      assert.equal(page.items.length, 50);
      assert.equal(page.total, 150);
      assert.ok(page.items.every((row) => row.variants.length === 1 && row.path === row.variants[0].path && !row.variants[0].canSync));
      ids.push(...page.items.flatMap((row) => [row.id, row.variants[0].id]));
      assert.ok(ids.length <= 300);
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(new Set(ids).size, 300);
    const last = catalog(view, { sort, offset: 100, limit: 100, expectedVersion: view.version });
    assert.equal(last.total, 150);
    assert.equal(last.nextCursor, null);
    assert.deepEqual(last.items.flatMap((item) => [item.id, item.variants[0].id]), ids.slice(200));
    assert.deepEqual(catalog(view, { sort, offset: 150 }).items, []);
    if (sort === 'path') assert.deepEqual(ids.slice(0, 2), [b.id, a.id]);
    if (sort === 'updated') assert.equal(ids[0], a.id);
    if (sort === 'state') assert.deepEqual(ids.slice(0, 2), [b.id, a.id]);
  }
  const { nextCursor: cursor, safeSelection } = catalog(view);
  assert.equal(safeSelection.length, 150);
  assert.ok(safeSelection.every(({ id }) => id.startsWith('POST ')));
  const selected = [safeSelection[0], safeSelection.at(-1)];
  assert.equal(catalog(view, { cursor, selected }).validSelected.length, 2);
  assert.throws(() => catalog(view, { cursor, offset: 0 }), { code: 'INVALID_TARGET' });
  assert.equal(catalog(view, { offset: 100, selected }).validSelected.length, 2);
  for (const args of [{ scopeKey: 'other' }, { cursor, query: 'new' }, { cursor, sort: 'state' }]) {
    assert.throws(() => catalog(view, args), { code: 'PLAN_CHANGED' });
  }
  endpoints.find((item) => item.id === selected[1].id).summary = 'changed';
  const updated = buildView(state);
  assert.throws(() => catalog(updated, { cursor }), { code: 'PLAN_CHANGED' });
  assert.throws(() => catalog(updated, { offset: 100, expectedVersion: view.version }), { code: 'PLAN_CHANGED' });
  assert.deepEqual(catalog(updated, { selected }).validSelected.map((item) => item.id), [selected[0].id]);
});

test('问题数量按路径去重，跨页提供各原因数量，不影响待同步的筛选项', () => {
  const partial = { confidence: 'uncertain', diagnosticCodes: ['body_unknown'] };
  const state = fixture([route('/a', partial), route('/a', partial, 'POST'), route('/b')]);
  state.baseline.attempts['GET /b'] = { code: 'UNCONFIRMED_BATCH', at: when, fingerprint: 'previous' };
  const view = buildView(state);
  const page = listView(view, { kind: 'issues', issue: 'uploadUnknown', limit: 1 });
  assert.equal(page.total, 1);
  assert.deepEqual(page.filterOptions.issueCounts, { paramsUnknown: 1, uploadUnknown: 1 });
  assert.equal(listView(view, { kind: 'sync' }).filterOptions.issueCounts, undefined);
});

test('接口库列表仅供阅读，首次项可显式选择，未知结果继续计入失败且单独核实', () => {
  const endpoints = ['first', 'synced', 'unknown', 'ledger', 'ignored', 'new'].map((name) => route('/' + name));
  const [first, synced, unknown, ledger, ignored, added] = endpoints;
  const state = fixture(endpoints);
  const { meta, confirmations, attempts, ignores } = state.baseline;
  meta.initialIds = [first.id];
  meta.hasPublished = true;
  confirmations[synced.id] = { ...snapshot(synced), confirmedAt: when };
  attempts[unknown.id] = { code: 'UNCONFIRMED_BATCH', at: when, fingerprint: 'previous' };
  attempts[ledger.id] = { code: 'LEDGER_WRITE_FAILED', at: when, fingerprint: 'previous' };
  ignores[ignored.id] = { reason: '暂不纳入', fingerprint: snapshot(ignored).fingerprint };
  const view = buildView(state);
  assert.equal(view.byId.size, 6);
  assert.equal(view.counts.failed, 2);
  assert.equal(view.items.length, 4);
  const result = catalog(view);
  assert.ok(result.items.every((row) => row.version && !row.canSync && !row.canIgnore && !row.canDelete && !row.canUnignore && !row.canRetryVerified));
  assert.deepEqual(result.safeSelection.map(({ id }) => id), [added.id]);
  assert.equal(view.details.get('outside'), undefined);
  assert.ok(view.details.get(first.id).canSync && !view.details.get(first.id).canIgnore);
  assert.ok(!view.details.get(synced.id).canSync);
  assert.ok(view.details.get(ignored.id).canUnignore);
  assert.ok(view.details.get(ignored.id).reasons.includes('暂不纳入'));
  for (const endpoint of [unknown, ledger]) {
    const row = view.details.get(endpoint.id);
    assert.equal(row.issue, 'uploadUnknown');
    assert.ok(row.uncertainResult && row.canRetryVerified && !row.canSync && !row.canIgnore);
    assert.deepEqual(row.lastFailure, { code: attempts[endpoint.id].code, at: when, uncertain: true });
  }
  const selected = result.items.filter(({ id }) => id === first.id || id === synced.id || id === unknown.id);
  assert.deepEqual(listView(view, { selected, kind: 'pending' }).validSelected.map(({ id }) => id), [first.id]);
  for (const { id, kind } of result.items) assert.ok(listView(view, { kind }).items.some((row) => row.id === id));
});

test('全局授权头不写入快照，业务请求头变化仍可见，忽略使用原始删除指纹', () => {
  const item = route('/developer/resource/compile', { params: [] }, 'POST');
  const state = fixture([item]);
  state.baseline.meta.hasPublished = true;
  const auth = { in: 'header', name: 'authorization', required: true, schema: { type: 'string' } };
  const old = snapshot({ ...item, params: [auth] });
  assert.deepEqual(old.contract.params, []);
  state.baseline.confirmations[item.id] = { ...old, confirmedAt: when };
  const saved = structuredClone(state.baseline);
  const same = buildView(state);
  assert.equal(same.byId.get(item.id).kind, 'synced');
  assert.deepEqual(same.details.get(item.id).details, []);
  item.params.push({ ...auth, name: 'X-Platform' });
  const changed = buildView(state).details.get(item.id);
  assert.equal(changed.kind, 'modified');
  assert.match(changed.reasons.join(), /x-platform/i);
  assert.doesNotMatch(JSON.stringify([changed.reasons, changed.details]), /authorization/i);
  assert.deepEqual(state.baseline, saved);
  state.scan.endpoints = [];
  state.baseline.ignores[item.id] = { fingerprint: `removed:${old.fingerprint}`, ignoredAt: when };
  assert.equal(buildView(state).byId.get(item.id).kind, 'ignored');
});

test('只在详情输出当前契约，保留必填、示例和嵌套类型，清除凭据、源码和历史结构', () => {
  const id = 'GET /details';
  const old = route('/details', { description: 'old documentation', requestBody: { schema: { properties: { old: { type: 'integer' } } } } });
  const latest = route('/details', { rawPath: 'private-raw', raw: 'private-raw', accessToken: 'private-key',
    summary: '订单 af_private', tags: ['private-test-key'], description: '本地契约；Authorization: Bearer private-key',
    params: [{ name: 'Authorization', in: 'header', example: 'private-key', schema: { default: 'private-key' } },
      { name: 'page', in: 'query', required: false, schema: { minimum: 0, example: 0 } }],
    requestBody: { required: true, schema: { type: 'object', required: ['token', 'age'], properties: {
      token: { type: 'string', example: 'private-key', enum: ['private-key'] },
      age: { type: 'integer', enum: [0, 1], example: null, 'x-dsh-raw': 'private-raw' },
    } } }, responses: [{ status: 200, schema: { type: 'array', items: { type: 'boolean', example: false } },
      example: { password: 'private-key', nested: [{ api_key: 'private-key', note: 'public' }] } }],
  });
  const state = fixture([latest]);
  state.baseline.confirmations[id] = { ...snapshot(old), confirmedAt: when };
  const view = buildView(state);
  const list = catalog(view);
  const detail = view.details.get(id);
  assert.doesNotMatch(JSON.stringify(list), /private-|af_private|本地契约|currentContract|responses|requestBody|schema|password/);
  assert.doesNotMatch(JSON.stringify(detail), /private-|af_private|old documentation|x-dsh-raw/);
  assert.equal(detail.confirmedContractDigest, snapshot(old).fingerprint);
  assert.equal(detail.confirmedAt, when);
  const { params, requestBody, responses } = detail.currentContract;
  assert.deepEqual(params.map(p => p.name), ['page']);
  assert.equal(params[0].schema.minimum, 0);
  assert.deepEqual(requestBody.schema.required, ['token', 'age']);
  assert.deepEqual(requestBody.schema.properties.age.enum, [0, 1]);
  assert.equal(requestBody.schema.properties.age.example, null);
  assert.equal(responses[0].schema.items.example, false);
  assert.equal(responses[0].example.nested[0].note, 'public');
  assert.equal(responses[0].example.password, '[redacted]');
  assert.deepEqual(detail.source, { file: 'app/用户Controller.php', line: 42 });
  assert.ok(detail.details.some((field) => field.path === 'body.old.type' && field.operation === 'removed'));
  assert.ok(detail.details.every((field) => field.sourceRef.file === detail.source.file));
  requestBody.schema.properties.age.example = 99;
  assert.equal(latest.requestBody.schema.properties.age.example, null);
});

test('缺失和不合规来源不能打开，删除只返回确认摘要，来源变化使旧选择失效', () => {
  const old = route('/gone');
  const current = route('/current');
  const state = fixture([current]);
  state.baseline.confirmations[old.id] = { ...snapshot(old), confirmedAt: when };
  state.baseline.endpoints[old.id] = snapshot(old);
  const view = buildView(state);
  const removed = view.details.get(old.id);
  assert.equal(removed.currentContract, null);
  assert.equal(removed.confirmedAt, when);
  assert.equal(removed.source, undefined);
  assert.equal(view.byId.get(old.id).source, undefined);
  const selected = [view.byId.get(current.id)];
  const read = () => buildView(state).details.get(current.id);
  current.source = { file: 'app\\User.php', line: 1 };
  assert.equal(read().source.file, 'app/User.php');
  assert.deepEqual(listView(buildView(state), { selected }).validSelected, []);
  for (const file of ['C:/outside.php', '\\\\nas\\dir\\file.php', '../outside.php', 'app/../outside.php', '/outside.php', 'a\u0000.php']) {
    current.source = { file, line: 1 };
    assert.equal(read().source, undefined, file);
  }
  current.source = { file: 'app/Users.php', line: 0 };
  assert.equal(read().source, undefined);
});

test('目录不完整或配置范围改变时缺失的路由保持不确定，没有来源、删除操作或移除字段', () => {
  const missing = route('/missing');
  const state = fixture([]);
  state.baseline.endpoints[missing.id] = snapshot(missing);
  state.baseline.confirmations[missing.id] = { ...snapshot(missing), confirmedAt: when };
  for (const config of [{ sourceComplete: false }, { sourceComplete: true, complete: false }, { complete: true, adapter: 'new' }]) {
    Object.assign(state.scan, config);
    const view = buildView(state);
    const detail = view.details.get(missing.id);
    assert.equal(detail.kind, 'uncertain');
    assert.equal(detail.currentContract, null);
    assert.equal(detail.source, undefined);
    assert.ok(!detail.canDelete && !detail.canSync && !detail.canIgnore);
    assert.deepEqual(detail.details, []);
    assert.equal(view.counts.removed, 0);
    assert.equal(catalog(view).total, 1);
    assert.equal(listView(view, { kind: 'pending' }).total, 0);
  }
});

test('大型响应只发送少量摘要，详情按需返回完整字段及变化原因', () => {
  const fields = Array.from({ length: 500 }, (_, i) => ['field' + i, { type: 'integer' }]);
  const make = (properties) => route('/large', { responses: [{ status: 200, schema: { type: 'object', properties } }] });
  const endpoint = make(Object.fromEntries(fields));
  const state = fixture([endpoint]);
  state.baseline.confirmations[endpoint.id] = snapshot(make({}));
  const view = buildView(state);
  const page = catalog(view);
  assert.equal(page.items[0].reasons.length, 3);
  assert.doesNotMatch(JSON.stringify(page), /field499|properties|schema/);
  const detail = view.details.get(endpoint.id);
  assert.equal(detail.reasons.length, 500);
  assert.equal(detail.currentContract.responses[0].schema.properties.field499.type, 'integer');
  assert.equal(detail.details.length, 500);
});

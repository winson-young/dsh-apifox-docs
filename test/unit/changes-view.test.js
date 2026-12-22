import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScope } from '../../lib/auto/initialize.js';
import { listView } from '../../lib/changes/catalog.js';
import { buildView } from '../../lib/changes/view.js';
import { selectItems } from '../../lib/changes/plan.js';
import { snapshot } from '../../lib/ledger.js';

const route = (path, fields = {}) => ({
  id: 'GET ' + path, path, method: 'GET', name: 'handler', confidence: 'certain',
  source: { file: 'app/Users.php', line: 10, framework: 'laravel' }, ...fields,
});
const selection = ({ id, version, kind }) => ({ id, version, kind });
function addConfirmation(state, synced = route('/synced')) {
  state.scan.endpoints.push(synced);
  state.baseline.meta.hasPublished = true;
  state.baseline.confirmations[synced.id] = snapshot(synced);
}
function fixture(endpoints, old = []) {
  const scan = { endpoints, sourceComplete: true, complete: true, adapter: 'php', framework: 'laravel' };
  const config = { projectId: 1, accessToken: 'private-test-key' };
  const baseline = {
    meta: { initialized: true, scanScope: scanScope(scan, config), initialIds: old.map(({ id }) => id) },
    endpoints: Object.fromEntries(old.map((item) => [item.id, snapshot(item)])),
    confirmations: {}, ignores: {}, attempts: {},
  };
  return { scan, config, baseline, identity: { key: 'scope', branch: 'main' } };
}

test('完整确认取代旧的部分观察，响应未解析时仍明确列出请求新增，风险路由不提供同步', () => {
  const before = route('/export', { confidence: 'uncertain', reviewable: true, diagnosticCodes: ['response_schema_unknown'],
    completeness: { params: 'complete', requestBody: 'complete', responses: 'partial' } });
  const now = { ...before, params: [{ name: 'page', in: 'query', schema: { type: 'integer' } }] };
  const state = fixture([now], [before]);
  const { contract, fingerprint } = snapshot(route('/export'));
  state.baseline.confirmations[now.id] = { contract, fingerprint };
  const row = buildView(state).details.get(now.id);
  assert.equal(row.kind, 'modified');
  assert.ok(row.details.some(item => item.path === 'query.page'));
  assert.deepEqual(row.partialSections, ['responses']);
  now.diagnosticCodes.push('handler_unknown');
  const blocked = buildView(state).byId.get(now.id);
  assert.equal(blocked.kind, 'uncertain');
  assert.equal(blocked.canSync, false);
  assert.equal(blocked.partialSections, undefined);
});

test('旧观测路径换方法时显示当前源码和唯一的阻止原因，不允许直接重复上传', () => {
  const now = route('/download');
  const prior = { ...now, method: 'POST', id: 'POST /download' };
  const state = fixture([now]);
  state.baseline.confirmations[prior.id] = { ...snapshot(prior), observedRemote: true };
  const view = buildView(state);
  assert.deepEqual(view.items.map(item => item.id), [now.id]);
  const item = view.details.get(now.id);
  assert.equal(item.issue, 'remoteUnverified');
  assert.equal(item.remoteUnverified, true);
  assert.equal(item.canSync, false);
  assert.equal(item.canDelete, false);
  assert.equal(item.reasons.length, 1);
  assert.match(item.reasons[0], /其他请求方法/);
  assert.deepEqual(item.details, []);
});

test('请求解析不完整时保留已读字段，不将分页、约束或请求体误报为删除', () => {
  const page = { in: 'query', name: 'page', required: true, schema: { type: 'integer', minimum: 1 } };
  const old = route('/reports', { params: [page, { ...page, name: 'page_size' }],
    requestBody: { schema: { type: 'object', properties: { query: { type: 'string' } } } } });
  const partial = route(old.path, { params: [{ ...page, schema: { type: 'integer' } }],
    confidence: 'uncertain', reviewable: true, notes: ['请核对公共规则'],
    completeness: { params: 'partial', requestBody: 'unknown', responses: 'complete' } });
  const state = fixture([partial]);
  state.baseline.confirmations[old.id] = snapshot(old);
  const view = buildView(state);
  const detail = view.details.get(old.id);
  assert.equal(detail.kind, 'uncertain');
  assert.equal(detail.issue, 'paramsUnknown');
  assert.deepEqual(detail.reasons, ['请核对公共规则']);
  assert.deepEqual(detail.details, []);
  assert.deepEqual(detail.currentContract.completeness, partial.completeness);
  assert.deepEqual(detail.currentContract.params.map(p => p.name), ['page']);
  assert.deepEqual(view.safeSelection, []);
  assert.equal(detail.canDelete, false);
  const [preview] = selectItems({ action: 'sync', selected: [detail] }, { view });
  assert.equal(preview.remoteOnly, undefined);
  assert.equal(preview.remoteUnverified, undefined);
});

test('响应未知仍列出可核实的请求变化，缺少完整度时不推断字段删除', () => {
  const old = route('/export', { responses: [{ status: '200', schema: { type: 'string' } }] });
  const now = route(old.path, { confidence: 'uncertain', reviewable: true, notes: ['请核对下载格式'],
    params: [{ in: 'query', name: 'start_time', schema: { type: 'string' } }],
    completeness: { params: 'complete', requestBody: 'complete', responses: 'unknown' } });
  const state = fixture([now]);
  state.baseline.confirmations[now.id] = snapshot(old);
  const detail = buildView(state).details.get(now.id);
  assert.equal(detail.issue, 'responseUnknown');
  assert.deepEqual(detail.reasons, ['请核对下载格式', '请求参数变更：新增 query.start_time']);
  assert.ok(detail.details.some(d => d.path === 'query.start_time' && d.operation === 'added'));
  assert.ok(detail.details.every(d => d.area !== 'response'));
  delete now.completeness;
  assert.deepEqual(buildView(state).details.get(now.id).details, []);
});

test('仅匹配到同路径时不能将本地指纹展示为远端确认，也不默认勾选', () => {
  const now = route('/observe');
  const state = fixture([now]);
  state.baseline.confirmations[now.id] = { ...snapshot(now), observedRemote: true, confirmedAt: '2026-04-02T12:00:00.000Z' };
  const view = buildView(state);
  const detail = view.details.get(now.id);
  assert.equal(detail.kind, 'uncertain');
  assert.equal(detail.issue, 'remoteUnverified');
  assert.equal(detail.remoteUnverified, true);
  assert.equal(detail.remoteOnly, true);
  assert.equal(detail.confirmedAt, null);
  assert.equal(detail.confirmedContractDigest, null);
  assert.deepEqual(detail.details, []);
  assert.deepEqual(view.safeSelection, []);
  assert.equal(detail.canDelete, false);
  const [preview] = selectItems({ action: 'sync', selected: [detail] }, { view });
  assert.equal(preview.remoteOnly, true);
  assert.equal(preview.remoteUnverified, true);
});

test('人工确认不能绕过范围、路由唯一性和远端结果校验', () => {
  const item = route('/review', { reviewable: true, confidence: 'uncertain' });
  const data = fixture([item]);
  const current = () => buildView(data).byId.get(item.id);
  assert.ok(current().canSync);
  data.scan.sourceComplete = false;
  assert.equal(current().canSync, false);
  data.scan.sourceComplete = true;
  data.scan.endpoints.push(item);
  assert.equal(current().canSync, false);
  data.scan.endpoints.pop();
  data.baseline.attempts[item.id] = { code: 'REMOTE_MISMATCH' };
  assert.equal(current().canSync, false);
  data.baseline.attempts[item.id] = { code: 'UNCONFIRMED_BATCH' };
  assert.ok(current().canRetryVerified && !current().canSync);
});

test('只读列表分页搜索覆盖全部状态，日常清单排除已同步和待首次发布', () => {
  const initial = Array.from({ length: 21 }, (_, i) => route(`/item/${i}`, { summary: `商品 ${i}` }));
  const state = fixture([...initial, route('/new')], initial);
  addConfirmation(state);
  const view = buildView(state);
  const first = listView(view, { kind: 'catalog' });
  const second = listView(view, { kind: 'catalog', cursor: first.nextCursor });
  assert.equal(first.total, 23);
  assert.equal(first.items.length, 20);
  assert.equal(second.items.length, 3);
  const rows = [...first.items, ...second.items];
  assert.equal(new Set(rows.map((item) => item.id)).size, 23);
  assert.ok(rows.every((item) => item.version === view.byId.get(item.id).version && !item.canSync && !item.canDelete));
  assert.equal(rows.find((item) => item.id === 'GET /synced').kind, 'synced');
  assert.equal(listView(view, { kind: 'catalog', query: '商品 20' }).items[0].kind, 'unpublished');
  const pending = listView(view, { kind: 'pending' });
  assert.deepEqual(pending.items.map(({ id }) => id), ['GET /new']);
  assert.equal(pending.total, first.counts.changed);
  assert.equal(pending.counts, second.counts);
});

test('未发布和已同步仅计入顶部，隐藏行的状态更新仍刷新列表版本', () => {
  const initial = [route('/one'), route('/two')];
  const state = fixture(initial, initial);
  const first = listView(buildView(state));
  assert.equal(first.counts.unpublished, 2);
  assert.equal(first.counts.pending, 2);
  assert.equal(first.allCount, 0);
  assert.equal(first.total, 0);
  state.baseline.meta.hasPublished = true;
  state.baseline.confirmations[initial[0].id] = snapshot(initial[0]);
  const next = listView(buildView(state), { knownVersion: first.version });
  assert.notEqual(next.version, first.version);
  assert.equal(next.counts.synced, 1);
  assert.equal(next.counts.unpublished, 1);
  assert.equal(next.counts.pending, 1);
  assert.equal(next.counts.changed, 0);
  assert.deepEqual(next.items, []);
});

test('日常待处理按 changed 筛选，首次待发布、已同步、不确定及忽略均不在内', () => {
  const unpublished = route('/first');
  const modified = route('/modified', { summary: 'changed' });
  const removed = route('/removed');
  const failed = route('/failed');
  const hidden = route('/ignored');
  const uncertain = route('/uncertain', { confidence: 'uncertain' });
  const state = fixture([unpublished, modified, route('/added'), failed, hidden, uncertain], [unpublished, removed]);
  addConfirmation(state);
  const { confirmations, attempts, ignores } = state.baseline;
  confirmations[modified.id] = snapshot(route(modified.path));
  confirmations[removed.id] = snapshot(removed);
  attempts[failed.id] = { code: 'SYNC_FAILED', fingerprint: snapshot(failed).fingerprint };
  ignores[hidden.id] = { fingerprint: snapshot(hidden).fingerprint };
  const view = buildView(state);
  const selected = listView(view, { kind: 'ignored' }).items;
  const result = listView(view, { kind: 'pending', selected });
  assert.equal(result.counts.pending, 5);
  assert.equal(result.total, result.counts.changed);
  assert.deepEqual(result.items.map((item) => item.kind), ['added', 'failed', 'modified', 'removed']);
  assert.deepEqual(result.validSelected, selected.map(selection));
  assert.equal(listView(view, { kind: 'pending', query: '/modified' }).total, 1);
  assert.equal(listView(view).total, 5);
  assert.equal(result.allCount, 5);
  for (const [kind, expected] of [['sync', 3], ['issues', 2], ['catalog', 7]]) {
    assert.equal(result.counts[kind], expected);
    assert.equal(listView(view, { kind }).total, expected);
  }
  assert.deepEqual(listView(view, { kind: 'sync' }).items.map(row => row.kind), ['added', 'modified', 'removed']);
  assert.deepEqual(listView(view, { kind: 'issues' }).items.map(row => row.issue), ['uploadFailed', 'parseUnknown']);
  assert.equal(listView(view, { kind: 'sync', states: ['removed'] }).items[0].canDelete, true);
  assert.equal(listView(view, { kind: 'issues', issue: 'uploadFailed' }).items[0].canSync, true);
});

test('核对上传时只用本次匹配的远端差异，未尝试、导出不完整和过期信息不推断失败或不一致', () => {
  const now = route('/upload');
  const state = fixture([now]);
  const { fingerprint } = snapshot(now);
  const detail = () => buildView(state).details.get(now.id);
  assert.equal(detail().issue, undefined);
  assert.equal(detail().lastFailure, null);
  const attempt = { operationId: 'current', fingerprint, code: 'UNCONFIRMED_BATCH' };
  state.baseline.attempts[now.id] = attempt;
  for (const issue of ['checkLocal', 'checkIncomplete', 'checkAbsent', 'checkParams', 'checkResponse', 'checkText']) {
    const check = { ...attempt, issue };
    state.issues = new Map([[now.id, check]]);
    assert.equal(detail().issue, ['checkLocal', 'checkIncomplete', 'checkAbsent'].includes(issue) ? 'uploadUnknown' : 'remoteMismatch');
    assert.ok(detail().canRetryVerified && !detail().canSync);
    check.operationId = 'older';
    assert.equal(detail().issue, 'uploadUnknown');
    check.operationId = attempt.operationId;
    check.fingerprint = 'older';
    assert.equal(detail().issue, 'uploadUnknown');
  }
});

test('识别疑似迁移、删除和不确定接口，范围或完整性变化时不推断删除', () => {
  const moved = route('/new');
  const maybe = route('/maybe', { confidence: 'uncertain' });
  const state = fixture([moved, maybe], [route('/old')]);
  assert.deepEqual(buildView(state).items.map((item) => item.kind), ['uncertain']);
  state.baseline.meta.hasPublished = true;
  state.baseline.confirmations['GET /old'] = snapshot(route('/old'));
  const view = buildView(state);
  const [uncertain, added, removed] = view.items;
  assert.ok(!uncertain.canSync && !uncertain.canIgnore);
  assert.ok(added.canSync && added.canIgnore);
  assert.ok(!removed.canSync && removed.canIgnore);
  assert.equal(removed.canDelete, true);
  for (const row of [added, removed]) assert.match(row.reasons.join(), /疑似路径变更/);
  state.scan.complete = false;
  const incomplete = listView(buildView(state));
  assert.equal(incomplete.counts.removed, 0);
  assert.equal(incomplete.counts.uncertain, 2);
  assert.equal(incomplete.counts.added, 1);
  assert.equal(incomplete.allCount, 3);
  state.scan.complete = true;
  state.config.exclude = ['app'];
  assert.equal(listView(buildView(state)).counts.removed, 0);
  assert.ok(buildView(state).items.every((row) => !row.canIgnore));
});

test('按上传确认对比字段，忽略过期后恢复变更，已删除和当前忽略项均可解除', () => {
  const old = route('/a', { params: [{ in: 'query', name: 'id', required: false }] });
  const now = route('/a', { params: [{ in: 'query', name: 'id', required: true }] });
  const hidden = route('/b');
  const gone = route('/c');
  const state = fixture([now, hidden], [now, hidden, gone]);
  const { confirmations, ignores } = state.baseline;
  confirmations[now.id] = snapshot(old);
  confirmations[gone.id] = snapshot(gone);
  ignores[now.id] = { fingerprint: snapshot(old).fingerprint };
  ignores[hidden.id] = { fingerprint: snapshot(hidden).fingerprint };
  ignores[gone.id] = { fingerprint: 'removed:' + snapshot(gone).fingerprint };
  const view = buildView(state);
  const { items, counts, allCount } = listView(view);
  assert.equal(allCount, 1);
  assert.equal(counts.total, 3);
  assert.equal(counts.pending, 1);
  assert.equal(counts.ignored, 2);
  assert.ok(items[0].canSync && items[0].canIgnore);
  assert.match(items[0].reasons.join(), /过期/);
  assert.ok(view.details.get(now.id).details.some((field) => field.path === 'query.id.required'));
  assert.ok(listView(view, { kind: 'ignored' }).items.every((row) => row.canUnignore && !row.canSync));
  state.scan.endpoints.push(gone);
  assert.equal(listView(buildView(state)).counts.ignored, 1);
  state.scan.sourceComplete = false;
  state.scan.endpoints = [now];
  assert.deepEqual(buildView(state).details.get(hidden.id).details, []);
  assert.ok(buildView(state).items.every((row) => !row.canSync && !row.canIgnore));
});

test('跨页搜索和选择去重，版本相同不重发列表，不透传原始接口', () => {
  const state = fixture(Array.from({ length: 23 }, (_, i) => route('/api/' + String(i).padStart(2, '0'), {
    summary: i === 21 ? '用户列表' : '测试', description: 'private-doc',
  })));
  addConfirmation(state);
  const view = buildView(state);
  const first = listView(view);
  assert.equal(first.items.length, 20);
  assert.equal(listView(view, { cursor: first.nextCursor }).items.length, 3);
  assert.equal(listView(view, { query: ' GET /API/0 ' }).total, 10);
  assert.equal(listView(view, { query: 'users.php' }).total, 23);
  const selected = [first.items[0], first.items[0], view.items[22]];
  const result = listView(view, { query: '用户', selected });
  assert.equal(result.total, 1);
  assert.equal(result.counts, first.counts);
  assert.equal(result.counts.total, 24);
  assert.equal(result.counts.added, 23);
  assert.equal(result.allCount, 23);
  assert.equal(listView(view, { kind: 'removed' }).counts, first.counts);
  assert.deepEqual(result.validSelected, [selection(first.items[0]), selection(view.items[22])]);
  assert.doesNotMatch(JSON.stringify(result), /private-|framework|endpoint/);
  const same = listView(view, { selected, knownVersion: result.version });
  assert.equal(same.unchanged, true);
  assert.deepEqual(same.items, []);
  assert.deepEqual(same.validSelected, result.validSelected);
});

test('版本绑定目标、完整内容和单项账本，失败重试与其他接口改动不丢失勾选', () => {
  const a = route('/a');
  const b = route('/b');
  const state = fixture([a, b]);
  addConfirmation(state);
  const before = buildView(state);
  const selected = [selection(before.items[0])];
  const retained = () => listView(buildView(state), { selected }).validSelected.length;
  b.summary = '别的接口';
  assert.equal(retained(), 1);
  state.baseline.attempts[a.id] = { code: 'SYNC_FAILED', fingerprint: snapshot(a).fingerprint };
  const failed = listView(buildView(state), { selected, kind: 'failed' });
  assert.equal(failed.total, 1);
  assert.deepEqual(failed.validSelected, [{ ...selected[0], kind: 'failed' }]);
  assert.equal(failed.items[0].underlyingKind, 'added');
  assert.ok(failed.items[0].canSync && !failed.items[0].canDelete);
  assert.equal(failed.counts.failed, 1);
  assert.equal(failed.counts.added, 1);
  assert.equal(failed.counts.safe, 1);
  assert.equal(failed.counts.changed, 2);
  assert.deepEqual(listView(buildView(state), { kind: 'added' }).items.map((item) => item.id), [b.id]);
  assert.notEqual(failed.version, before.version);
  a.name = 'differentHandler';
  assert.equal(retained(), 0);
  a.name = 'handler';
  state.config.moduleId = 2;
  assert.equal(retained(), 0);
  delete state.config.moduleId;
  state.baseline.ignores[a.id] = { fingerprint: snapshot(a).fingerprint };
  assert.equal(retained(), 0);
});

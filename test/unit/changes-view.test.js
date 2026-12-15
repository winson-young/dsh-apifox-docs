import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanScope } from '../../lib/auto/initialize.js';
import { buildView, listView } from '../../lib/changes/view.js';
import { snapshot } from '../../lib/ledger.js';

const route = (path, fields = {}) => ({
  id: 'GET ' + path, path, method: 'GET', name: 'handler', confidence: 'certain',
  source: { file: 'app/Users.php', line: 10, framework: 'laravel' }, ...fields,
});
const selection = ({ id, version }) => ({ id, version });
function fixture(endpoints, old = []) {
  const scan = { endpoints, sourceComplete: true, complete: true, adapter: 'php', framework: 'laravel' };
  const config = { projectId: 1, accessToken: 'private-test-key' };
  const baseline = {
    meta: { initialized: true, scanScope: scanScope(scan, config) },
    endpoints: Object.fromEntries(old.map((item) => [item.id, snapshot(item)])),
    confirmations: {}, ignores: {}, attempts: {},
  };
  return { scan, config, baseline, identity: { key: 'scope', branch: 'main' } };
}

test('识别疑似迁移、删除和不确定接口，范围或完整性变化时不推断删除', () => {
  const moved = route('/new');
  const maybe = route('/maybe', { confidence: 'uncertain' });
  const state = fixture([moved, maybe], [route('/old')]);
  const view = buildView(state);
  const [uncertain, added, removed] = view.items;
  assert.ok(!uncertain.canSync && !uncertain.canIgnore);
  assert.ok(added.canSync && added.canIgnore);
  assert.ok(!removed.canSync && removed.canIgnore);
  assert.equal(removed.canDelete, false);
  state.baseline.confirmations[removed.id] = snapshot(route('/old'));
  const confirmed = listView(buildView(state), { kind: 'removed' }).items[0];
  assert.equal(confirmed.canDelete, true);
  assert.notEqual(confirmed.version, removed.version);
  for (const row of [added, removed]) assert.match(row.reasons.join(), /疑似路径变更/);
  state.scan.complete = false;
  assert.equal(listView(buildView(state)).counts.removed, 0);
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
  ignores[now.id] = { fingerprint: snapshot(old).fingerprint };
  ignores[hidden.id] = { fingerprint: snapshot(hidden).fingerprint };
  ignores[gone.id] = { fingerprint: 'removed:' + snapshot(gone).fingerprint };
  const view = buildView(state);
  const { items, counts } = listView(view);
  assert.equal(counts.all, 1);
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
  const view = buildView(state);
  const first = listView(view);
  assert.equal(first.items.length, 20);
  assert.equal(listView(view, { page: 2 }).items.length, 3);
  assert.equal(listView(view, { query: ' GET /API/0 ' }).total, 10);
  assert.equal(listView(view, { query: 'users.php' }).total, 23);
  const selected = [first.items[0], first.items[0], view.items[22]];
  const result = listView(view, { query: '用户', selected });
  assert.equal(result.total, 1);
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
  const before = buildView(state);
  const selected = [selection(before.items[0])];
  const retained = () => listView(buildView(state), { selected }).validSelected.length;
  b.summary = '别的接口';
  assert.equal(retained(), 1);
  state.baseline.attempts[a.id] = { code: 'SYNC_FAILED', fingerprint: snapshot(a).fingerprint };
  const failed = listView(buildView(state), { selected, kind: 'failed' });
  assert.equal(failed.total, 1);
  assert.deepEqual(failed.validSelected, selected);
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

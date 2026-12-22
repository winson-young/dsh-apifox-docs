import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffEndpoints } from '../../lib/diff.js';
import { activeConfirmations, hasPublished, project } from '../../lib/endpoint-state/projector.js';
import { fingerprintEndpoint, reviewDigest } from '../../lib/fingerprint.js';

const route = (method, path = '/books') => ({ id: `${method} ${path}`, path, method, confidence: 'certain' });
const get = route('GET');
const post = route('POST');
const put = route('PUT');
const old = '2026-09-01T00:00:00.000Z';
const recent = '2026-10-01T00:00:00.000Z';
const confirmed = (endpoint, confirmedAt = old) => ({ ...fingerprintEndpoint(endpoint), confirmedAt });
const rows = ({ items }) => items.map(({ id, state }) => [id, state]);

test('未发布路径保留全部备选方法，确认后只追踪已选方法的变更', () => {
  const baseline = { meta: { hasPublished: true, initialIds: [get.id] }, confirmations: {} };
  const currentScan = [post, get];
  const pending = project({ baseline, currentScan });
  assert.deepEqual(rows(pending), [[get.id, 'unpublished'], [post.id, 'unpublished']]);
  assert.equal(pending.counts.pending, 1);
  assert.equal(pending.operationCounts.unpublished, 2);
  baseline.confirmations[post.id] = confirmed(post);
  const sibling = { ...get, confidence: 'uncertain', reviewable: true };
  const synced = diffEndpoints([post, sibling], baseline, { includeUncertain: true });
  assert.deepEqual(rows(synced.projection), [[post.id, 'synced']]);
  assert.deepEqual(synced.changes, []);
  assert.equal(synced.counts.pending, 0);
  const changed = diffEndpoints([sibling, { ...post, summary: '已修改' }], baseline, { includeUncertain: true });
  assert.deepEqual(rows(changed.projection), [[post.id, 'modified']]);
  assert.equal(changed.counts.safe, 1);
  assert.deepEqual(changed.changes[0].reasons, ['接口注释变更']);
  baseline.endpoints = { [get.id]: fingerprintEndpoint(get), [post.id]: fingerprintEndpoint(post) };
  assert.deepEqual(rows(project({ baseline })), [[post.id, 'synced']]);
});

test('本地仅换方法不建议删除，整条路径消失且扫描完整才建议删除', () => {
  const baseline = { confirmations: { [post.id]: confirmed(post) } };
  const changed = diffEndpoints([get], baseline);
  assert.deepEqual(changed.changes, []);
  assert.deepEqual(rows(changed.projection), [[post.id, 'synced']]);
  assert.equal(changed.counts.total, 1);
  assert.deepEqual(rows(project({ baseline, currentScan: [], completeness: false })), [[post.id, 'uncertain']]);
  assert.deepEqual(rows(project({ baseline, currentScan: [] })), [[post.id, 'removed']]);
});

test('同路径多份确认按实际匹配、当前存在、最近确认和固定顺序选择，不改写记录', () => {
  const currentScan = [get, post, put];
  const confirmations = { [post.id]: confirmed(post, recent), [get.id]: confirmed(get), [put.id]: { ...confirmed(put, recent), remoteMissing: true } };
  const initial = structuredClone(confirmations);
  const chosen = (scan) => rows(project({ baseline: { confirmations }, currentScan: scan }));
  assert.deepEqual(chosen(currentScan), [[post.id, 'synced']]);
  assert.deepEqual(chosen([get, put]), [[get.id, 'synced']]);
  assert.deepEqual(chosen([]), [[post.id, 'removed']]);
  assert.deepEqual(confirmations, initial);
  confirmations[post.id].remoteIdKey = get.id;
  assert.deepEqual(chosen(currentScan), [[get.id, 'synced']]);
  delete confirmations[post.id].remoteIdKey;
  confirmations[post.id].confirmedAt = old;
  const ids = new Set(currentScan.map(({ id }) => id));
  for (const entries of [Object.entries(confirmations), Object.entries(confirmations).reverse()]) {
    assert.equal(activeConfirmations(Object.fromEntries(entries), ids).get(get.path), get.id);
  }
});

test('纯远端观察不会冻结初始集合或授权删除，同一方法后续编辑仍可检测', () => {
  const baseline = { confirmations: { [post.id]: { ...confirmed(post), observedRemote: true, remoteIdKey: get.id } } };
  assert.equal(hasPublished(baseline), false);
  const extra = route('GET', '/extra');
  const observed = project({ baseline, currentScan: [get, post, extra] });
  assert.deepEqual(rows(observed), [[extra.id, 'unpublished'], [post.id, 'uncertain']]);
  assert.equal(observed.byId.get(post.id).reasonCode, 'REMOTE_UNVERIFIED');
  assert.equal(observed.byId.get(post.id).reviewable, false);
  const replacement = project({ baseline, currentScan: [put] }).items[0];
  assert.equal(replacement.endpoint, put);
  assert.equal(replacement.reviewable, false);
  assert.equal(replacement.state, 'uncertain');
  const edited = { ...post, summary: '新内容' };
  const changed = project({ baseline, currentScan: [get, edited] });
  assert.deepEqual(rows(changed), [[post.id, 'modified']]);
  assert.equal(changed.counts.safe, 0);
  baseline.attempts = { [post.id]: { code: 'SYNC_FAILED', fingerprint: fingerprintEndpoint(edited).fingerprint } };
  assert.equal(project({ baseline, currentScan: [edited] }).canRetryUpload, false);
  assert.deepEqual(diffEndpoints([], baseline).changes, []);
  delete baseline.confirmations[post.id].remoteIdKey;
  assert.equal(project({ baseline, currentScan: [edited] }).canRetryUpload, true);
  assert.deepEqual(diffEndpoints([], baseline).changes, []);
  delete baseline.confirmations[post.id].observedRemote;
  baseline.confirmations[post.id].remoteIdKey = get.id;
  assert.deepEqual(diffEndpoints([], baseline).changes, []);
});

test('相同指纹和历史结构核实都不能替代人工复核，重复路由和编辑后需重新核对', () => {
  const item = { ...post, confidence: 'uncertain', reviewable: true };
  const baseline = { confirmations: { [item.id]: { ...confirmed(item), observedRemote: true } } };
  const status = (...currentScan) => project({ baseline, currentScan }).items[0];
  assert.equal(status(item, get).reasonCode, 'UNCERTAIN_ROUTE');
  assert.equal(status(post).reasonCode, 'REMOTE_UNVERIFIED');
  baseline.confirmations[item.id].remoteVerified = true;
  assert.equal(status(post).state, 'synced');
  assert.equal(status(item).state, 'uncertain');
  const uploaded = confirmed(item);
  baseline.confirmations[item.id] = { ...uploaded, reviewDigest: reviewDigest(item, uploaded.contract) };
  assert.equal(status(item, get).state, 'synced');
  assert.equal(status({ ...item, notes: ['出现新的解析问题'] }).state, 'uncertain');
  assert.equal(status(item, item).reasonCode, 'DUPLICATE_ROUTE');
  const edited = status({ ...item, summary: '修改' }, get);
  assert.equal(edited.state, 'uncertain');
  assert.equal(edited.reviewable, true);
});

test('失败路径只能重试原方法，过期普通失败释放选择，未知结果在编辑或移除方法后仍阻止绕过', () => {
  const { fingerprint } = fingerprintEndpoint(post);
  const baseline = { attempts: { [post.id]: { code: 'SYNC_FAILED', fingerprint } } };
  const scan = (...currentScan) => project({ baseline, currentScan });
  assert.deepEqual(rows(scan(get, post)), [[post.id, 'failed']]);
  assert.equal(scan(get, post).canRetryUpload, true);
  const edited = { ...post, summary: '修改' };
  assert.equal(scan(get, edited).byId.size, 2);
  baseline.attempts[post.id].code = 'UNCONFIRMED_BATCH';
  assert.deepEqual(rows(scan(get, edited)), [[post.id, 'failed']]);
  assert.equal(scan(get, edited).canRetryUpload, false);
  const blocked = diffEndpoints([get], baseline, { includeUncertain: true });
  assert.equal(blocked.counts.safe, 0);
  assert.equal(blocked.counts.pending, 0);
  assert.deepEqual(rows(blocked.projection), [[post.id, 'uncertain']]);
  assert.equal(blocked.projection.byId.get(post.id).reviewable, false);
  assert.match(blocked.changes[0].reasons[0], /核对远端结果/);
  baseline.confirmations = { [get.id]: confirmed(get) };
  assert.deepEqual(rows(scan({ ...get, summary: '修改' }, post)), [[get.id, 'uncertain']]);
  assert.equal(scan().counts.removed, 0);
  baseline.attempts[get.id] = { code: 'LEDGER_WRITE_FAILED', fingerprint: fingerprintEndpoint(get).fingerprint };
  assert.equal(scan(get, post).byId.get(get.id).reasonCode, 'PATH_UNCONFIRMED');
  assert.equal(scan(get, post).canRetryUpload, false);
});

test('忽略后不会再次冒出同路径其他方法，原方法编辑或解除忽略后恢复所有选项', () => {
  const { fingerprint } = fingerprintEndpoint(post);
  const baseline = { meta: { hasPublished: true }, ignores: { [post.id]: { fingerprint, ignoredAt: old } } };
  const currentScan = [post, get];
  const ignored = diffEndpoints(currentScan, baseline);
  assert.deepEqual(rows(ignored.projection), [[post.id, 'ignored']]);
  assert.equal(ignored.counts.pending, 0);
  assert.deepEqual(ignored.changes, []);
  const edited = diffEndpoints([get, { ...post, summary: '修改' }], baseline);
  assert.deepEqual(edited.expiredIgnores, [post.id]);
  assert.equal(edited.projection.byId.size, 2);
  delete baseline.ignores[post.id];
  assert.equal(project({ baseline, currentScan }).counts.added, 1);
  assert.equal(project({ baseline, currentScan }).byId.size, 2);
});

const partial = { ...post, confidence: 'uncertain', reviewable: true, diagnosticCodes: ['response_schema_unknown'],
  completeness: { params: 'complete', requestBody: 'complete', responses: 'partial' },
  params: [{ in: 'query', name: 'page' }], responses: [{ status: 200 }] };

test('只有明确的契约缺口可以首发或作为新增，其他风险仍独立阻断', () => {
  const baseline = {};
  const status = (...currentScan) => project({ baseline, currentScan }).items[0];
  assert.equal(status(partial).state, 'unpublished');
  baseline.meta = { hasPublished: true };
  assert.equal(status(partial).state, 'added');
  baseline.meta.initialIds = [post.id];
  assert.equal(status(partial).state, 'unpublished');
  assert.equal(status(partial, partial).reasonCode, 'DUPLICATE_ROUTE');
  for (const risk of ['route_unknown', 'handler_unknown', 'duplicate_route', 'other']) {
    assert.equal(status({ ...partial, diagnosticCodes: [...partial.diagnosticCodes, risk] }).state, 'uncertain');
  }
  assert.equal(status({ ...partial, reviewable: false }).state, 'uncertain');
  assert.equal(status({ ...partial, diagnosticCodes: [] }).state, 'uncertain');
  const { fingerprint } = fingerprintEndpoint(partial);
  baseline.attempts = { [post.id]: { fingerprint, code: 'REMOTE_MISMATCH' } };
  assert.equal(status(partial).reasonCode, 'REMOTE_MISMATCH');
  baseline.attempts[post.id].code = 'UNCONFIRMED_BATCH';
  baseline.ignores = { [post.id]: { fingerprint } };
  assert.equal(status(partial).state, 'failed');
  assert.equal(status({ ...partial, summary: '编辑后仍不可重试' }).state, 'failed');
  assert.equal(status(get).reasonCode, 'PATH_UNCONFIRMED');
});

test('局部契约不产生假变更，可信字段、失败、忽略仍按原始版本区分', () => {
  const old = confirmed({ ...partial, responses: [{ status: 200, schema: { type: 'string' } }] });
  const baseline = { confirmations: { [post.id]: old } };
  const status = endpoint => project({ baseline, currentScan: [endpoint] }).byId.get(post.id);
  const current = status(partial);
  assert.equal(current.state, 'synced');
  assert.equal(current.fingerprint, fingerprintEndpoint(partial).fingerprint);
  assert.notEqual(current.fingerprint, old.fingerprint);
  assert.deepEqual(current.previous, old);
  assert.equal(status({ ...partial, summary: '新说明' }).state, 'modified');
  const edit = { ...partial, params: [] };
  const { changes } = diffEndpoints([edit], baseline);
  assert.deepEqual(changes[0].reasons, ['请求参数变更：移除 query.page']);
  const { fingerprint } = fingerprintEndpoint(edit);
  baseline.attempts = { [post.id]: { fingerprint, code: 'SYNC_FAILED' } };
  assert.equal(status(edit).state, 'failed');
  baseline.ignores = { [post.id]: { fingerprint } };
  assert.equal(status(edit).state, 'ignored');
  assert.equal(status({ ...edit, responses: [] }).state, 'modified');
});

test('响应重新完整时允许发布，即使指纹相同；旧人工复核不能掩盖可信段改动', () => {
  const entry = confirmed(partial);
  entry.reviewDigest = reviewDigest(partial, entry.contract);
  const baseline = { confirmations: { [post.id]: entry } };
  const status = endpoint => project({ baseline, currentScan: [endpoint] }).byId.get(post.id);
  assert.equal(status({ ...partial, params: [] }).state, 'modified');
  entry.completeness = partial.completeness;
  const original = structuredClone(baseline);
  assert.equal(status({ ...partial, responses: [] }).state, 'synced');
  assert.equal(status({ ...partial, diagnosticCodes: ['route_unknown'] }).state, 'uncertain');
  const recovered = status({ ...partial, confidence: 'certain', completeness: { ...partial.completeness, responses: 'complete' } });
  assert.equal(recovered.state, 'modified');
  assert.equal(recovered.fingerprint, entry.fingerprint);
  assert.deepEqual(baseline, original);
});

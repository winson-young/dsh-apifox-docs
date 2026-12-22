import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { diffEndpoints } from '../../lib/diff.js';
import { fingerprintEndpoint, reviewDigest } from '../../lib/fingerprint.js';
import { compareLocal, dismissLocal, localDetails, validLocalState } from '../../lib/local-changes/compare.js';
import { scanProject } from '../../lib/scan.js';

const id = 'GET /keys';
const complete = { params: 'complete', requestBody: 'complete', responses: 'complete' };
const route = (...params) => ({ id, method: 'GET', path: '/keys', confidence: 'certain',
  params: params.map(name => ({ name, in: 'query', schema: { type: 'string' } })), responses: [{ status: 200 }] });
const uncertain = (endpoint, sections, ...diagnosticCodes) => ({ ...endpoint, confidence: 'uncertain', reviewable: true,
  completeness: { ...complete, ...sections }, diagnosticCodes });
function restore(state) {
  const saved = JSON.parse(JSON.stringify(state));
  assert.equal(validLocalState(saved), true);
  return saved;
}
const added = (state, key = id) => localDetails(state, key).filter(d => d.area === 'parameter' && d.operation === 'added'
  && d.path.split('.').length === 2).map(d => d.path);
const a = route('page');
const b = route('page', 'vin');
const c = route('status', 'page');

test('Webman A → B：未发布也能看见六个新增参数，两个未知响应单独待核对，不改变日常口径', async () => {
  async function scan(version) {
    const workspace = fileURLToPath(new URL(`../fixtures/webman-change/${version}/`, import.meta.url));
    const result = await scanProject({ workspace });
    assert.equal(result.complete, true);
    return result.endpoints;
  }
  const first = await scan('A');
  const next = await scan('B');
  const state = compareLocal(restore(compareLocal(null, first)), next);
  const key = 'GET /apps/vehiclekey/list';
  assert.deepEqual(Object.values(state.pending).map(row => row.kind).sort(),
    ['localModified', 'localModified', 'localModified', 'reviewRequired', 'reviewRequired']);
  assert.deepEqual(added(state, key), ['key_pn', 'key_software_id', 'key_type', 'remote_button_functions', 'status', 'vin']
    .map(name => 'query.' + name));
  const daily = diffEndpoints(next, { meta: { hasPublished: false }, confirmations: {} });
  assert.equal(daily.projection.byId.get(key).state, 'unpublished');
  assert.equal(daily.summary.modified, 0);
});

test('首次扫描静默记录所有身份，不按路径合并不同方法，不因重复保存和位置信息误报', () => {
  const post = { ...a, id: 'POST /keys', method: 'POST' };
  const unknown = uncertain(post, { responses: 'unknown' }, 'response_unknown');
  const first = compareLocal(null, [a, unknown]);
  assert.deepEqual(Object.keys(first.observations), [id, post.id]);
  assert.deepEqual(first.pending, {});
  const moved = { ...unknown, source: { file: 'other.php', line: 100 }, name: 'moved', notes: ['line 100'] };
  assert.deepEqual(compareLocal(restore(first), [moved, a]), first);
  const changed = compareLocal(first, [b, { ...moved, diagnosticCodes: ['download_unknown'] }]);
  assert.equal(changed.pending[id].kind, 'localModified');
  assert.equal(changed.pending[post.id].kind, 'reviewRequired');
  assert.deepEqual(compareLocal(changed, [a, unknown]).pending, {});
});

test('A → B → B → C 只保留 A → C，恢复后撤销；过期操作不能处理再次出现的相同变化', () => {
  const first = compareLocal(null, [a]);
  const second = compareLocal(first, [b], { epoch: 2 });
  const { version } = second.pending[id];
  assert.match(version, /^[0-9a-f]{64}$/);
  assert.equal(second.pending[id].baseFingerprint, fingerprintEndpoint(a).fingerprint);
  assert.deepEqual(added(second), ['query.vin']);
  const repeated = compareLocal(restore(second), [{ ...b, params: b.params.toReversed() }], { epoch: 3 });
  assert.deepEqual(repeated, second);
  const third = compareLocal(repeated, [c], { epoch: 4 });
  assert.deepEqual(added(third), ['query.status']);
  assert.ok(!localDetails(third, id).some(d => d.path.includes('vin')));
  assert.equal(dismissLocal(third, id, version), null);
  const restored = compareLocal(third, [a], { epoch: 5 });
  assert.deepEqual(restored.pending, {});
  const again = compareLocal(restored, [b], { epoch: 6 });
  assert.equal(dismissLocal(again, id, version), null);
  const dismissed = dismissLocal(again, id, again.pending[id].version);
  assert.deepEqual(compareLocal(restore(dismissed), [b]).pending, {});
  assert.equal(again.pending[id].kind, 'localModified');
  const later = compareLocal(dismissed, [a], { epoch: 7 });
  assert.equal(later.pending[id].baseFingerprint, fingerprintEndpoint(b).fingerprint);
  assert.ok(localDetails(later, id).some(d => d.path === 'query.vin' && d.operation === 'removed'));
});

test('首次出现按可信度分类；新增再消失抵消，存在远端事实时只说明本地移除', () => {
  const empty = compareLocal(null, []);
  const unknown = uncertain(a, { responses: 'unknown' });
  const review = compareLocal(empty, [unknown]);
  assert.equal(review.pending[id].kind, 'reviewRequired');
  assert.deepEqual(compareLocal(review, []).pending, {});
  const added = compareLocal(review, [a]);
  assert.equal(added.pending[id].kind, 'localAdded');
  assert.deepEqual(compareLocal(added, []).pending, {});
  const removed = compareLocal(added, [], { confirmations: { [id]: { observedRemote: true } } });
  assert.equal(removed.pending[id].kind, 'localRemoved');
  assert.deepEqual(removed.observations, {});
  assert.deepEqual(localDetails(removed, id), []);
  assert.deepEqual(compareLocal(restore(removed), []), removed);
  const dismissed = dismissLocal(removed, id, removed.pending[id].version);
  assert.equal(compareLocal(dismissed, [a]).pending[id].kind, 'localAdded');
});

test('既有未发布接口移除再恢复仍相对原起点比较，而非误判为新增', () => {
  const changed = compareLocal(compareLocal(null, [a]), [b]);
  const removed = restore(compareLocal(changed, []));
  assert.equal(removed.pending[id].kind, 'localRemoved');
  assert.deepEqual(compareLocal(removed, [a]).pending, {});
  assert.deepEqual(added(compareLocal(removed, [c])), ['query.status']);
});

test('分区不完整只报一次待核对，保留可信差异；解析恢复后与各自的可信起点比较', () => {
  const first = compareLocal(null, [a]);
  const missing = uncertain({ ...b, responses: [] }, { responses: 'unknown' }, 'response_unknown');
  const review = compareLocal(first, [missing]);
  assert.equal(review.pending[id].kind, 'reviewRequired');
  assert.deepEqual(added(review), ['query.vin']);
  assert.ok(!localDetails(review, id).some(d => d.area === 'response'));
  const dynamic = uncertain(route(), { params: 'partial' }, 'validation_rules_dynamic');
  const partial = compareLocal(restore(review), [dynamic]);
  assert.notEqual(partial.pending[id].version, review.pending[id].version);
  assert.deepEqual(localDetails(partial, id), []);
  assert.deepEqual(compareLocal(restore(partial), [a]).pending, {});
  const recovered = compareLocal(restore(partial), [b]);
  assert.equal(recovered.pending[id].kind, 'localModified');
  assert.deepEqual(added(recovered), ['query.vin']);
  const dismissed = dismissLocal(partial, id, partial.pending[id].version);
  assert.deepEqual(compareLocal(restore(dismissed), [b]).pending, {});
});

test('从未可信的区域恢复时不编造差异，后续再变动则正常比较', () => {
  const unknown = uncertain(route(), { params: 'unknown' });
  const first = compareLocal(null, [unknown]);
  const seen = compareLocal(first, [uncertain(a, { params: 'partial' })]);
  assert.equal(seen.pending[id].kind, 'reviewRequired');
  assert.deepEqual(localDetails(seen, id), []);
  const edited = restore(compareLocal(seen, [uncertain(b, { params: 'partial' })]));
  assert.notEqual(edited.pending[id].version, seen.pending[id].version);
  assert.deepEqual(localDetails(edited, id), []);
  const restored = compareLocal(restore(seen), [a]);
  assert.deepEqual(restored.pending, {});
  assert.deepEqual(added(compareLocal(restored, [b])), ['query.vin']);
  const untrusted = compareLocal(null, [{ ...a, confidence: 'uncertain' }]);
  assert.deepEqual(compareLocal(untrusted, [b]).pending, {});
  delete untrusted.observations[id].reviewable;
  assert.equal(validLocalState(untrusted), false);
});

test('可信无请求体与未知请求体有别；部分结果不能抹去可信索引或误报删除', () => {
  const body = { ...a, requestBody: { schema: { type: 'object', properties: { vin: { type: 'string' } } } } };
  const unknown = uncertain(a, { requestBody: 'unknown' }, 'body_unknown', 'validation_rules_dynamic');
  const first = compareLocal(null, [a]);
  const withBody = restore(compareLocal(first, [body]));
  assert.ok(localDetails(withBody, id).some(d => d.path === 'body' && d.operation === 'added'));
  const partial = restore(compareLocal(compareLocal(null, [body]), [unknown]));
  assert.deepEqual(localDetails(partial, id), []);
  const reordered = { ...unknown, diagnosticCodes: unknown.diagnosticCodes.toReversed(), notes: ['line 42'] };
  assert.deepEqual(compareLocal(partial, [reordered], { epoch: 20 }), partial);
  const removed = restore(compareLocal(partial, [a]));
  assert.ok(localDetails(removed, id).some(d => d.path === 'body' && d.operation === 'removed'));
  assert.deepEqual(compareLocal(removed, [body]).pending, {});
});

test('既有确认、远端观测及其他版本成功都不能清除本地变化，新上传确切版本才会关闭', () => {
  const receipt = (endpoint, extra) => ({ confirmations: { [id]: { ...fingerprintEndpoint(endpoint),
    confirmedAt: '2026-12-21T12:00:00.000Z', ...extra } } });
  const first = compareLocal(null, [a], receipt(b));
  const changed = compareLocal(first, [b], receipt(b));
  assert.equal(changed.pending[id].kind, 'localModified');
  const next = { confirmedAt: '2026-12-21T13:00:00.000Z' };
  for (const evidence of [receipt(a, next), receipt(b, { ...next, observedRemote: true, remoteVerified: true }),
    receipt(b, { confirmedAt: undefined, operationId: 'no-receipt' }),
    receipt(b, { ...next, remoteMissing: true }), receipt(b, { ...next, contract: fingerprintEndpoint(c).contract })]) {
    assert.deepEqual(compareLocal(restore(changed), [b], evidence).pending, changed.pending);
  }
  assert.deepEqual(compareLocal(restore(changed), [b], receipt(b, next)).pending, {});
  assert.deepEqual(compareLocal(first, [b], receipt(b, next)).pending, {});
  const review = uncertain(b, { responses: 'unknown' }, 'response_unknown');
  const pending = compareLocal(first, [review]);
  assert.equal(compareLocal(pending, [review], receipt(review, next)).pending[id].kind, 'reviewRequired');
  const digest = reviewDigest(review, fingerprintEndpoint(review).contract);
  assert.deepEqual(compareLocal(pending, [review], receipt(review, { ...next, reviewDigest: digest })).pending, {});
});

test('仅保存脱敏索引及变化分区，不持久化诊断原文、样例、凭据或危险对象键', () => {
  const token = 'sensitive_value';
  const data = { ...a, description: 'secret documentation', notes: ['secret note'], source: { file: 'secret.php', line: 1 },
    requestBody: { schema: { properties: JSON.parse('{"__proto__":{"example":"secret value"}}') } },
    responses: [{ status: 200, example: 'secret response' }] };
  const first = compareLocal(null, [data], { token });
  const changed = compareLocal(first, [{ ...data, params: route(token).params }], { token });
  const saved = JSON.stringify(changed);
  assert.equal(validLocalState(changed, token), true);
  assert.doesNotMatch(saved, /secret|sensitive_value|"__proto__":/);
  assert.equal(saved.split('"properties"').length, 2);
  assert.doesNotMatch(JSON.stringify(localDetails(changed, id, { token })), /sensitive_value/);
  assert.throws(() => compareLocal(first, [{ ...a, id: '__proto__' }]), { code: 'LOCAL_STORAGE' });
  assert.equal(dismissLocal(first, '__proto__', undefined), null);
});

test('拒绝损坏的本地起点、终点、版本和移除记录，避免将其当作新项目', () => {
  const changed = restore(compareLocal(compareLocal(null, [a]), [b]));
  const removed = restore(compareLocal(changed, []));
  for (const corrupt of [s => delete s.pending[id].base, s => delete s.observations[id].contract.params,
    s => { s.observations[id].contract.params[0].schema = JSON.parse('{"constructor":{"prototype":{}}}'); },
    s => { s.observations[id].diagnosticCodes = ['line 90']; }, s => { s.pending[id].version = '123'; },
    s => { s.pending[id].base.fields = JSON.parse('{"__proto__":{}}'); }]) {
    const copy = restore(changed);
    corrupt(copy);
    assert.equal(validLocalState(copy), false);
  }
  delete removed.pending[id].removed;
  assert.equal(validLocalState(removed), false);
});

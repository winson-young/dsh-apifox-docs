import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';
import { readInventory } from '../../lib/changes/inventory.js';
import { reconcile } from '../../lib/changes/reconcile.js';
import { uploadDifference } from '../../lib/changes/remote-contract.js';
import { project } from '../../lib/endpoint-state/projector.js';
import { generateOpenApi } from '../../lib/openapi.js';

const path = '/apps/feedback/close';
const id = 'POST ' + path;
const form = 'multipart/form-data';
const json = 'application/json';
const schema = { type: 'object', properties: { feedback_id: { type: 'integer' } }, required: ['feedback_id'] };
const endpoint = { id, path, method: 'POST', confidence: 'certain', summary: '关闭反馈',
  params: [{ name: 'mode', in: 'query', required: false, schema: { type: 'string' } }],
  requestBody: { contentType: form, required: false, schema },
  responses: [{ status: 200, schema: { type: 'object', properties: { code: { type: 'integer' } } } }] };
const legacy = { ...endpoint, requestBody: { ...endpoint.requestBody, contentType: json } };
const baseline = (old = legacy) => ({ attempts: {}, endpoints: {}, confirmations: { [id]: { ...fingerprintEndpoint(old),
  observedRemote: true, confirmedAt: '2026-12-17T06:02:22.652Z' } } });
const scan = { endpoints: [endpoint], sourceComplete: true, complete: true };
async function inventory(t, change = () => {}) {
  const { document } = generateOpenApi([endpoint], { title: 'test', version: '1' });
  change(document.paths[path].post, document);
  t.mock.method(globalThis, 'fetch', async () => Response.json(document));
  return readInventory({ projectId: 7, accessToken: 'fixture-only' });
}
const state = confirmations => project({ currentScan: [endpoint], baseline: { confirmations } }).byId.get(id).state;

test('未知上传的核对不借用旧快照：参数、约束、响应和说明缺失均不能确认', () => {
  const { document } = generateOpenApi([endpoint], { title: 'test', version: '1' });
  const operation = document.paths[path].post;
  assert.equal(uploadDifference(endpoint, { operation }), null);
  for (const [issue, change] of [
    ['checkParams', op => { op.parameters = []; }],
    ['checkBody', op => { op.requestBody.content[form].schema.properties.feedback_id.minimum = 2; }],
    ['checkBody', op => { delete op.requestBody; }],
    ['checkResponse', op => { delete op.responses['200'].content; }],
    ['checkText', op => { delete op.summary; }],
    ['checkIncomplete', op => { op.requestBody = { $ref: '#/components/requestBodies/missing' }; }],
  ]) {
    const copy = structuredClone(operation);
    change(copy);
    assert.equal(uploadDifference(endpoint, { operation: copy }), issue);
  }
});

test('路径与操作级授权头及组件引用均忽略，远端业务请求头仍会产生差异', async t => {
  const rows = await inventory(t, (op, doc) => {
    doc.components = { parameters: { Auth: { in: 'header', name: 'Authorization' } } };
    doc.paths[path].parameters = [{ $ref: '#/components/parameters/Auth' }];
    op.parameters.push({ in: 'header', name: 'aUtHoRiZaTiOn', schema: { oneOf: [] } });
  });
  const unverified = new Set();
  const next = reconcile(baseline(endpoint), rows, scan, unverified);
  assert.equal(unverified.size, 0);
  assert.equal(state(next), 'synced');
  assert.deepEqual(next[id].contract.params, fingerprintEndpoint(endpoint).contract.params);
  const business = await inventory(t, op => op.parameters.push({ in: 'header', name: 'X-Platform', schema: { type: 'string' } }));
  assert.equal(state(reconcile(baseline(endpoint), business, scan)), 'modified');
});

test('远端已是表单时校正旧 JSON 观测，重复检查稳定且不扩大删除权限', async t => {
  const rows = await inventory(t);
  const before = baseline();
  assert.equal(state(before.confirmations), 'modified');
  const next = reconcile(before, rows, scan);
  assert.equal(state(next), 'synced');
  assert.equal(next[id].contract.requestBody.contentType, form);
  assert.equal(next[id].observedRemote, true);
  assert.equal(before.confirmations[id].contract.requestBody.contentType, json);
  assert.deepEqual(reconcile({ ...before, confirmations: next }, rows, scan), next);
});

test('远端仍是 JSON 时即使原先记录为表单也应提示修改', async t => {
  const rows = await inventory(t, op => { op.requestBody.content = { [json]: op.requestBody.content[form] }; });
  const next = reconcile(baseline(endpoint), rows, scan);
  assert.equal(state(next), 'modified');
  assert.equal(next[id].contract.requestBody.contentType, json);
});

test('本地只推断出 feedback_id 名称时不把远端补充的类型当作本地删除', async t => {
  const local = structuredClone(endpoint);
  local.requestBody.schema.properties.feedback_id = {};
  const old = structuredClone(local);
  old.requestBody.contentType = json;
  const next = reconcile(baseline(old), await inventory(t), { ...scan, endpoints: [local] });
  assert.equal(project({ currentScan: [local], baseline: { confirmations: next } }).byId.get(id).state, 'synced');
});

test('远端字段类型、必填项、查询参数与响应结构独立比较', async t => {
  const rows = await inventory(t, op => {
    op.parameters[0].required = true;
    const body = op.requestBody.content[form].schema;
    body.required = [];
    body.properties.feedback_id.type = 'string';
    op.responses[200].content[json].schema.properties = {};
  });
  const next = reconcile(baseline(), rows, scan);
  const contract = next[id].contract;
  assert.equal(state(next), 'modified');
  assert.equal(contract.params[0].required, true);
  assert.equal(contract.requestBody.contentType, form);
  assert.equal(contract.requestBody.schema.required, undefined);
  assert.equal(contract.requestBody.schema.properties[0][1].type, 'string');
  assert.equal(contract.responses[0].schema.properties, undefined);
});

test('仅同路径的其他方法存在时，不用其他方法的格式校正 POST', async t => {
  const rows = await inventory(t, (op, doc) => { doc.paths[path] = { put: op }; });
  const next = reconcile(baseline(), rows, scan);
  assert.equal(next[id].remoteIdKey, 'PUT ' + path);
  assert.equal(next[id].contract.requestBody.contentType, json);
});

test('循环引用不会覆盖既有记录，也不发起外部读取', async t => {
  const rows = await inventory(t, (op, doc) => {
    const ref = { $ref: '#/components/requestBodies/Feedback' };
    doc.components = { requestBodies: { Feedback: ref } };
    op.requestBody = ref;
  });
  const unverified = new Set();
  const before = baseline();
  const next = reconcile(before, rows, scan, unverified);
  assert.deepEqual(next, before.confirmations);
  assert.ok(unverified.has(id));
  assert.equal(globalThis.fetch.mock.callCount(), 1);
});

test('未结算批次、重复路由和不完整扫描都不改动旧格式', async t => {
  const rows = await inventory(t);
  for (const [data, input] of [[{ ...baseline(), attempts: { [id]: { code: 'UNCONFIRMED_BATCH' } } }, scan],
    [baseline(), { ...scan, endpoints: [endpoint, endpoint] }], [baseline(), { ...scan, sourceComplete: false }]]) {
    assert.deepEqual(reconcile(data, rows, input), data.confirmations);
  }
});

test('本地引用可核对，但不保存远端文案、默认值或示例', async t => {
  const rows = await inventory(t, (op, doc) => {
    const schema = op.requestBody.content[form].schema;
    Object.assign(schema.properties.feedback_id, { description: 'private-note', default: 'private-default', example: 'private-example' });
    doc.components = { schemas: { Feedback: schema } };
    op.requestBody.content[form].schema = { $ref: '#/components/schemas/Feedback' };
    op.responses[200].description = 'private-response';
  });
  const unverified = new Set();
  const next = reconcile(baseline(), rows, scan, unverified);
  assert.equal(unverified.size, 0);
  assert.equal(state(next), 'synced');
  assert.deepEqual(next[id].contract, fingerprintEndpoint(endpoint).contract);
  assert.doesNotMatch(JSON.stringify(next), /private-/);
});

const item = { type: 'string' };
const list = { type: 'array', items: item };
function withFields(properties, required = [], contentType = form) {
  return { ...endpoint, requestBody: { contentType, required: false,
    schema: { type: 'object', properties, required } } };
}
const indexed = { 'str[0]': item, 'str[1]': item };

test('历史表单数字下标和空下标均可表示数组，未声明必填时保持可选', () => {
  const local = withFields({ str: list });
  for (const fields of [indexed, { 'str[]': item }, { 'str[]': list }, { 'str[7]': item }]) {
    const saved = baseline(withFields(fields));
    const copy = structuredClone(saved);
    const row = project({ baseline: saved, currentScan: [local] }).byId.get(id);
    assert.equal(row.state, 'synced');
    assert.deepEqual(row.previous.contract.requestBody, row.contract.requestBody);
    assert.deepEqual(saved, copy);
  }
});

test('已有一个索引必填只说明数组必填，其他索引不是固定字段；真正的必填变化仍可见', () => {
  const local = withFields({ str: list });
  const saved = baseline(withFields(indexed, ['str[0]']));
  const optional = project({ baseline: saved, currentScan: [local] }).byId.get(id);
  assert.equal(optional.state, 'modified');
  assert.deepEqual(optional.previous.contract.requestBody.schema.required, ['str']);
  assert.deepEqual(optional.previous.contract.requestBody.schema.properties, [['str', list]]);
  const required = withFields({ str: list }, ['str']);
  assert.equal(project({ baseline: saved, currentScan: [required] }).byId.get(id).state, 'synced');
  assert.equal(project({ baseline: baseline(withFields(indexed)), currentScan: [required] }).byId.get(id).state, 'modified');
});

test('远端导出按下标展开时保留已确认的元素约束，类型变化仍提示', async t => {
  const local = withFields({ str: { type: 'array', items: { type: 'string', maxLength: 50 } } }, ['str']);
  const snapshot = baseline(local);
  const rows = await inventory(t, op => {
    op.requestBody.content[form].schema = withFields(indexed, ['str[0]']).requestBody.schema;
  });
  const current = { ...scan, endpoints: [local] };
  const next = reconcile(snapshot, rows, current);
  assert.deepEqual(next[id].contract, snapshot.confirmations[id].contract);
  const changed = withFields({ str: { type: 'array', items: { type: 'integer' } } }, ['str']);
  assert.equal(project({ baseline: { confirmations: next }, currentScan: [changed] }).byId.get(id).state, 'modified');
});

test('标量、JSON 字面键、混合类型及同名字段冲突不折叠，真实删除仍显示', () => {
  for (const [previous, current] of [
    [withFields(indexed), withFields({ str: item })],
    [withFields(indexed, [], json), withFields({ str: list }, [], json)],
    [withFields({ ...indexed, 'str[1]': { type: 'integer' } }), withFields({ str: list })],
    [withFields({ str: list, ...indexed }), withFields({ str: list })],
    [withFields({ 'str[key]': item }), withFields({ str: list })],
    [withFields(indexed), withFields({})],
  ]) {
    const saved = baseline(previous);
    const row = project({ baseline: saved, currentScan: [current] }).byId.get(id);
    assert.equal(row.state, 'modified');
    assert.deepEqual(row.previous.contract, saved.confirmations[id].contract);
  }
});

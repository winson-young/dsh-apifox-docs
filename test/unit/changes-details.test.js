import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';
import { fieldChanges } from '../../lib/changes/details.js';

const contract = (fields) => fingerprintEndpoint({ method: 'GET', path: '/orders', ...fields }).contract;

test('参数必填与请求体约束保留可读的旧值和新值', () => {
  const build = (required, minLength) => contract({
    params: [{ name: 'pageSize', in: 'query', required }],
    requestBody: { required, schema: { properties: { '用户.id': { minLength } } } },
  });
  assert.deepEqual(fieldChanges(build(false, 0), build(true, 1)), [
    { area: 'parameter', path: 'query.pageSize.required', operation: 'changed', before: 'false', after: 'true' },
    { area: 'requestBody', path: 'body.required', operation: 'changed', before: 'false', after: 'true' },
    { area: 'requestBody', path: 'body["用户.id"].minLength', operation: 'changed', before: '0', after: '1' },
  ]);
});

test('响应数组内的字段、必填和嵌套约束独立比较', () => {
  const build = (required, type, maximum) => contract({ responses: [{ status: 200, schema: {
    properties: { data: { type: 'array', items: { required, properties: {
      id: { type }, values: { additionalProperties: { not: { maximum } } },
    } } } },
  } }] });
  const changes = fieldChanges(build(['id'], 'string', 3), build([], 'integer', 5));
  assert.deepEqual(changes, [
    { area: 'response', path: '200.data[].id.required', operation: 'changed', before: 'true', after: 'false' },
    { area: 'response', path: '200.data[].id.type', operation: 'changed', before: 'string', after: 'integer' },
    { area: 'response', path: '200.data[].values.*.not.maximum', operation: 'changed', before: '3', after: '5' },
  ]);
});

test('接口新增、删除与空契约均可比较，处理器名不参与差异', () => {
  const item = contract({ name: 'list', params: [{ in: 'header', name: 'X-Id' }], responses: [{ status: 204 }] });
  assert.deepEqual(fieldChanges(null, undefined), []);
  assert.deepEqual(fieldChanges(item, { ...item, handler: 'other' }), []);
  const added = fieldChanges(null, item);
  assert.ok(added.some((change) => change.path === 'header["x-id"]'));
  assert.ok(added.some((change) => change.path === '204'));
  assert.ok(added.every((change) => change.operation === 'added'));
  assert.ok(fieldChanges(item, null).every((change) => change.operation === 'removed'));
});

test('注释、枚举、示例、媒体参数和扩展只显示变更，不输出摘要或原值', () => {
  const build = (value) => contract({ summary: value, tags: [value], description: value, requestBody: {
    contentType: 'application/json;charset=' + value, example: value,
    schema: { description: value, default: value, enum: [value], 'x-flag': value },
  } });
  const before = build('private-old');
  const after = build('private-new');
  const changes = fieldChanges(before, after);
  assert.equal(changes.length, 9);
  assert.ok(changes.every((row) => row.operation === 'changed' && !('before' in row) && !('after' in row)));
  assert.doesNotMatch(JSON.stringify([changes, fieldChanges(undefined, after)]), /private-|[a-f0-9]{32}/);
});

test('同一状态的多种媒体和排序后移动的组合分支只报告真实变化', () => {
  const build = (type) => contract({ responses: [
    { status: 200, contentType: 'text/plain', schema: { type: 'string' } },
    { status: 200, contentType: 'application/json', schema: { oneOf: [{ type }, { type: 'integer' }] } },
  ] });
  assert.deepEqual(fieldChanges(build('boolean'), build('string')), [
    { area: 'response', path: '200[application/json].oneOf[1].type', operation: 'changed', before: 'boolean', after: 'string' },
  ]);
});

test('详情补充变化类型与来源，区分没有旧值、零和布尔值，摘要字段不外泄', () => {
  const schema = (type, required, description, values, minimum) => contract({ requestBody: { required, schema: {
    type, description, enum: values, minimum,
  } } });
  const sourceRef = { file: 'app/Users.php', line: 12 };
  const changes = fieldChanges(schema('string', false, 'old doc', [1]), schema('number', true, 'new doc', [0], 0), { sourceRef });
  const byField = new Map(changes.map((change) => [change.path, change]));
  for (const name of ['required', 'type', 'description', 'enum']) {
    assert.equal(byField.get('body.' + name).changeType, name);
  }
  assert.ok(changes.every((change) => change.sourceRef === sourceRef));
  assert.equal(byField.get('body.required').before, 'false');
  assert.equal(byField.get('body.minimum').after, '0');
  assert.equal(Object.hasOwn(byField.get('body.minimum'), 'before'), false);
  assert.equal(byField.get('body.type').after, 'number');
  assert.equal(byField.get('body.description').redacted, true);
  assert.doesNotMatch(JSON.stringify(changes), /old doc|new doc|[a-f0-9]{32}/);
});

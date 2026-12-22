import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preserveSections } from '../../lib/changes/preserve.js';
import { generateOpenApi } from '../../lib/openapi.js';
import { validateOpenApi } from '../../lib/openapi-validate.js';

const json = 'application/json';
const path = '/users/{id}';
const id = { in: 'path', name: 'id', required: true, schema: { type: 'integer' } };
const auth = { in: 'header', name: 'AUTHORIZATION', schema: { type: 'string' }, example: 'omit-me' };
const mode = { in: 'query', name: 'mode', schema: { type: 'string' } };
const endpoint = { path, method: 'POST', summary: '本地标题', params: [id, mode],
  requestBody: { contentType: json, schema: { type: 'string' } }, responses: [{ status: 201 }] };
const responses = { default: { description: '远端响应' } };
const ref = name => ({ $ref: '#/components/' + name });
const local = () => generateOpenApi([endpoint, { ...endpoint, method: 'PUT' }], { title: 'test', version: '1' }).document;
const valid = document => assert.deepEqual(validateOpenApi(document), { valid: true, errors: [] });

test('操作参数覆盖路径继承的同名参数，头名不区分大小写；只过滤授权头，不改其他方法或其他段', () => {
  const document = local();
  const expected = structuredClone(document);
  const header = { in: 'header', name: 'X-Mode', schema: { type: 'integer' }, example: 42 };
  const query = { ...mode, name: 'Authorization', description: '普通参数' };
  const remote = { parameters: [ref('parameters/Id'), auth, { ...header, name: 'x-mode', example: 1 }],
    operation: { parameters: [header, query, ref('parameters/Auth')], responses, requestBody: { invalid: true } },
    components: { parameters: { Id: id, Auth: auth } } };
  expected.paths[path].post.parameters = [id, header, query];
  preserveSections(document, endpoint, remote, ['params']);
  assert.deepEqual(document, expected);
  assert.notEqual(document.paths[path].post.parameters[0].schema, id.schema);
  valid(document);
});

test('内联选中请求和响应的局部组件，保留多媒体、示例、约束和说明，不带入无关接口与组件', () => {
  const document = local();
  const before = structuredClone(document);
  const sample = { summary: '示例说明', value: { count: 7 } };
  const count = { type: 'integer', minimum: 1, example: 7 };
  const header = { schema: count, description: '计数' };
  const remote = { operation: { summary: 'omit-me', parameters: [auth], requestBody: ref('requestBodies/Input'),
    responses: { 200: ref('responses/OK'), '4XX': { description: '错误' }, ...responses } },
    components: {
      requestBodies: { Input: { description: '请求说明', required: true, content: {
        [json]: { schema: { allOf: [ref('schemas/Item')] }, examples: { sample: ref('examples/Sample') } },
        'text/plain': { example: '示例' },
      } } },
      examples: { Sample: sample }, headers: { Count: header },
      responses: { OK: { description: '成功', headers: { Count: ref('headers/Count') }, content: {
        [json]: { schema: { type: 'array', items: ref('schemas/Item') }, example: [sample.value] },
      } } },
      schemas: { Item: { type: 'object', properties: { count: ref('schemas/Count') }, additionalProperties: false },
        Count: count, Other: { description: 'omit-me' } },
    } };
  const original = structuredClone(remote);
  preserveSections(document, endpoint, remote, ['requestBody', 'responses']);
  const item = { type: 'object', properties: { count }, additionalProperties: false };
  const op = before.paths[path].post;
  op.requestBody = { description: '请求说明', required: true, content: {
    [json]: { schema: { allOf: [item] }, examples: { sample } }, 'text/plain': { example: '示例' },
  } };
  op.responses = { 200: { description: '成功', headers: { Count: header }, content: {
    [json]: { schema: { type: 'array', items: item }, example: [sample.value] },
  } }, '4XX': { description: '错误' }, ...responses };
  assert.deepEqual(document, before);
  assert.deepEqual(remote, original);
  valid(document);
});

test('远端明确无可选参数和请求体时不保留本地猜测字段', () => {
  const row = { ...endpoint, path: '/users', params: [mode] };
  const { document } = generateOpenApi([row], { title: 'test', version: '1' });
  preserveSections(document, row, { operation: { responses } }, ['params', 'requestBody']);
  const op = document.paths[row.path].post;
  assert.ok(!Object.hasOwn(op, 'parameters') && !Object.hasOwn(op, 'requestBody'));
  assert.deepEqual(Object.keys(op.responses), ['201']);
  valid(document);
});

function blocked(operation, components, keys = ['params', 'requestBody', 'responses']) {
  const document = local();
  const before = structuredClone(document);
  assert.throws(() => preserveSections(document, endpoint, { operation: { parameters: [id], ...operation }, components }, keys),
    /无法完整保留/);
  assert.deepEqual(document, before);
}

test('无有效响应、非法参数、缺失请求内容及不安全的引用均整次阻断，不产生部分修改', () => {
  blocked({}, {}, ['params']);
  for (const invalid of [null, {}, { 'x-note': 'missing' }, { 600: { description: '' } }, { 200: {} },
    { 200: { $ref: 'https://example.invalid/other' } }, { 200: { $ref: '#/paths/~1other/get/responses/200' } },
    { 200: ref('responses/missing') }, { 200: ref('responses/toString') }]) blocked({ responses: invalid }, { responses: {} });
  blocked({ responses: { 200: ref('schemas/NotAResponse') } }, { schemas: { NotAResponse: { description: 'omit-me' } } });
  blocked({ responses, parameters: [mode, mode] });
  blocked({ responses, parameters: {} });
  blocked({ responses, requestBody: { content: {} } });
  blocked({ responses, requestBody: { content: { [json]: { schema: { $ref: 'file:///other' } } } } });
});

test('不合规的路径参数和深层类型不能被本地修补而绕过最终文档校验', () => {
  for (const operation of [
    { responses, parameters: [mode] },
    { responses, parameters: [{ ...id, required: false }] },
    { responses, parameters: [id], requestBody: { content: { [json]: { schema: { type: 'invalid' } } } } },
  ]) {
    const document = local();
    preserveSections(document, endpoint, { operation }, ['params', 'requestBody']);
    assert.equal(validateOpenApi(document).valid, false);
  }
});

test('属性名不是引用，扩展不能借引用读取其他组件', () => {
  const document = local();
  const properties = { $ref: { type: 'string' }, ['__proto__']: { type: 'number' } };
  const body = { content: { [json]: { schema: { type: 'object', properties } } } };
  preserveSections(document, endpoint, { operation: { responses, requestBody: body } }, ['requestBody']);
  assert.deepEqual(document.paths[path].post.requestBody, body);
  blocked({ responses, requestBody: { ...body, 'x-data': ref('schemas/Other') } },
    { schemas: { Other: { description: 'omit-me' } } });
});

test('拒绝递归组件和高倍展开，包括重复大字符串，不依赖最终文档序列化', () => {
  const operation = { responses: { 200: { description: '成功', content: { [json]: { schema: ref('schemas/A') } } } } };
  blocked(operation, { schemas: { A: { type: 'array', items: ref('schemas/A') } } });
  const schemas = { A: ref('schemas/S0'), S15: { type: 'string' } };
  for (let i = 0; i < 15; i++) {
    const child = ref('schemas/S' + (i + 1));
    schemas['S' + i] = { properties: { left: child, right: child } };
  }
  blocked(operation, { schemas });
  blocked(operation, { schemas: { A: { allOf: Array(20).fill(ref('schemas/Large')) }, Large: { example: 'a'.repeat(64 * 1024) } } });
});

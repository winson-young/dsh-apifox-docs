import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { validateOpenApi } from '../../lib/openapi-validate.js';

function document(paths = {}) {
  return { openapi: '3.0.3', info: { title: 'Example API', version: '1.0.0' }, paths };
}

function operation(fields = {}) {
  return { responses: { '200': { description: 'OK' } }, ...fields };
}

function pathParameter(name, fields = {}) {
  return { name, in: 'path', required: true, schema: { type: 'string' }, ...fields };
}

test('验证 OpenAPI 3.0 文档且保持输入不变', () => {
  const input = document({
    '/pets/{id}': {
      parameters: [pathParameter('id')],
      get: operation({ operationId: 'findPet', parameters: [
        pathParameter('id', { description: 'Overrides the path item parameter' }),
        { name: 'id', in: 'query', schema: {} },
      ] }),
      delete: operation({ operationId: 'FindPet', responses: { '2XX': { description: 'Success' } } }),
    },
    '/pets/featured': { get: operation() },
    '/pets/{id}/photos': { get: operation({ parameters: [pathParameter('id')] }) },
  });
  const original = structuredClone(input);
  assert.deepEqual(validateOpenApi(input), { valid: true, errors: [] });
  assert.deepEqual(input, original);
});

test('以文档位置报告 OpenAPI 版本、字段、格式和响应结构错误', () => {
  const input = document({ '/pets': { get: { responses: { '200': {} } } } });
  input.openapi = '3.1.0';
  input.info.contact = { email: 'invalid-email' };
  delete input.info.title;
  const result = validateOpenApi(input);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.startsWith('#/openapi:')));
  assert.ok(result.errors.some((error) => error.startsWith('#/info/title:')));
  assert.ok(result.errors.some((error) => error.startsWith('#/info/contact/email:')));
  assert.ok(result.errors.some((error) => error.startsWith('#/paths/~1pets/get/responses/200/description:')));
  assert.equal(validateOpenApi(null).valid, false);
});

test('路径参数的 required 必须显式为 true', () => {
  const input = document({ '/pets/{id}': { get: operation({ parameters: [pathParameter('id', { required: false })] }) } });
  const result = validateOpenApi(input);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.startsWith('#/paths/~1pets~1{id}/get/parameters/0/required:')));
  delete input.paths['/pets/{id}'].get.parameters[0].required;
  assert.ok(validateOpenApi(input).errors.some((error) => error.startsWith('#/paths/~1pets~1{id}/get/parameters/0/required:')));
});

test('逐操作检查模板参数和多余的 path 参数', () => {
  const input = document({
    '/pets/{id}': {
      get: operation({ parameters: [pathParameter('id')] }),
      post: operation({ parameters: [pathParameter('unused'), { name: 'id', in: 'query', schema: {} }] }),
    },
    '/owners/{}': { get: operation() },
    '/owners/{id': { get: operation() },
  });
  const result = validateOpenApi(input);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.startsWith('#/paths/~1pets~1{id}/post: missing path parameter "id"')));
  assert.ok(result.errors.some((error) => error.includes('path parameter "unused" has no matching path template')));
  assert.equal(result.errors.filter((error) => error.includes('invalid path template')).length, 2);
});

test('识别重复参数、重复操作 ID、同模板异名路径和只有扩展字段的响应', () => {
  const input = document({
    '/pets/{id}': {
      parameters: [pathParameter('id'), pathParameter('id', { description: 'Different contents' })],
      get: operation({ operationId: 'find', responses: { 'x-metadata': true }, parameters: [
        { name: 'q', in: 'query', schema: {} },
        { name: 'q', in: 'query', schema: { type: 'string' } },
      ] }),
    },
    '/pets/{name}': { put: operation({ operationId: 'find', parameters: [pathParameter('name')] }) },
  });
  const result = validateOpenApi(input);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('/parameters/1: duplicate parameter "id" in path')));
  assert.ok(result.errors.some((error) => error.includes('/get/parameters/1: duplicate parameter "q" in query')));
  assert.ok(result.errors.some((error) => error.includes('/put/operationId: duplicate operationId "find"')));
  assert.ok(result.errors.some((error) => error.includes('identical path template to "/pets/{id}"')));
  assert.ok(result.errors.some((error) => error.includes('/get/responses: at least one HTTP response code')));
});

test('处理文档内参数引用、JSON Pointer 转义、目标类型和循环引用', () => {
  const input = document({ '/pets/{id}': { get: operation({ parameters: [{ $ref: '#/x-parameters/%E4%B8%AD~1~0' }] }) } });
  input['x-parameters'] = { '中/~': pathParameter('id') };
  assert.deepEqual(validateOpenApi(input), { valid: true, errors: [] });

  const parameters = input.paths['/pets/{id}'].get.parameters;
  parameters.push(pathParameter('id'));
  assert.ok(validateOpenApi(input).errors.some((error) => error.includes('duplicate parameter "id" in path')));
  parameters.pop();
  parameters[0].$ref = '#/info';
  assert.ok(validateOpenApi(input).errors.some((error) => error.includes('must identify a Parameter object')));
  parameters[0].$ref = '#/constructor';
  assert.ok(validateOpenApi(input).errors.some((error) => error.includes('must identify a Parameter object')));
  parameters[0].$ref = '#/x-parameters/self';
  input['x-parameters'].self = { $ref: '#/x-parameters/self' };
  assert.ok(validateOpenApi(input).errors.some((error) => error.includes('circular local reference')));
});

test('检查文档内路径项和回调，回调表达式单独处理', () => {
  const input = document({ '/pets/{id}': { $ref: '#/x-petPath' } });
  input['x-petPath'] = {
    parameters: [pathParameter('id')],
    get: operation({ operationId: 'find', callbacks: { notify: { $ref: '#/components/callbacks/Notify' } } }),
  };
  input.components = { callbacks: { Notify: {
    '{$request.body#/callbackUrl}': { post: operation({ operationId: 'notify' }) },
  } } };
  assert.deepEqual(validateOpenApi(input), { valid: true, errors: [] });
  input.components.callbacks.Notify['{$request.body#/callbackUrl}'].post.operationId = 'find';
  assert.ok(validateOpenApi(input).errors.some((error) => error.includes('/post/operationId: duplicate operationId "find"')));
});

test('HTTP、file 和相对外部引用不触发网络或文件读取', (t) => {
  const input = document({
    '/pets/{id}': { get: operation({
      parameters: [{ $ref: 'file:///nonexistent/other.yaml#/components/parameters/Id' }],
      responses: { '200': { $ref: 'https://example.invalid/api.json#/components/responses/Success' } },
    }) },
    '/external/{name}': { $ref: './nonexistent.yaml#/paths/~1pets' },
  });
  const forbidden = () => assert.fail('External reference attempted I/O');
  for (const [object, method] of [[globalThis, 'fetch'], [http, 'request'], [http, 'get'],
    [https, 'request'], [https, 'get'], [fs, 'readFile'], [fs, 'readFileSync'], [fs.promises, 'readFile']]) {
    t.mock.method(object, method, forbidden);
  }
  try {
    syncBuiltinESMExports();
    assert.deepEqual(validateOpenApi(input), { valid: true, errors: [] });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

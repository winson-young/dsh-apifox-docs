import assert from 'node:assert/strict';
import test from 'node:test';
import { generateOpenApi } from '../../lib/openapi.js';

const info = { title: '接口文档', version: '0.2.0' };
const endpoint = (method, path, extra = {}) => ({
  method, path, id: method + ' ' + path, params: [], responses: [{ status: '200' }],
  source: { file: 'routes.php', line: 2, framework: 'webman' }, confidence: 'certain', ...extra,
});
const generate = (endpoints) => generateOpenApi(endpoints, info);

const query = (name, schema, extra = {}) => ({ in: 'query', name, required: false, schema, ...extra });

test('仅转换传入接口，路径、方法和字段排序稳定，同一接口跨选择保持 operationId', () => {
  const first = endpoint('get', 'api/{sku}/', { summary: '查看型号' });
  const second = endpoint('POST', '/api/{sku}');
  const third = endpoint('GET', '/api-sku');
  const fourth = endpoint('GET', '/api_sku');
  const all = generate([fourth, second, third, first]);
  assert.equal(all.document.openapi, '3.0.3');
  assert.deepEqual(all.document.info, info);
  assert.deepEqual(Object.keys(all.document.paths), ['/api-sku', '/api/{sku}', '/api_sku']);
  assert.deepEqual(Object.keys(all.document.paths['/api/{sku}']), ['get', 'post']);
  assert.equal(all.document.paths['/api/{sku}'].get.summary, '查看型号');
  assert.doesNotMatch(JSON.stringify(all.document), /x-dsh-/);
  assert.equal(new Set(Object.values(all.document.paths).flatMap((item) => Object.values(item).map((op) => op.operationId))).size, 4);
  const selection = generate([{ ...first, path: '/api/{sku}', method: 'GET', name: 'renamed' }]);
  assert.deepEqual(Object.keys(selection.document.paths), ['/api/{sku}']);
  assert.equal(selection.document.paths['/api/{sku}'].get.operationId, all.document.paths['/api/{sku}'].get.operationId);
  assert.equal(JSON.stringify(all), JSON.stringify(generate([first, third, second, fourth])));
  assert.deepEqual(generate([]).document.paths, {});
});

test('保留业务注释和示例但不暴露内部诊断，并补全只能标为必填的可选路径参数', () => {
  const raw = '</script><?php file_put_contents("/tmp/never", "x"); ?>';
  const descriptor = endpoint('GET', '/products/:id?', {
    id: 'record-1', rawPath: raw, description: '# 原始说明\n' + raw, tags: ['商品', '商店'],
    confidence: 'uncertain', notes: [raw], params: [
      query('id', { type: 'integer' }),
      { in: 'path', name: 'id', required: false, description: raw, example: '<未知>', schema: { type: 'string', raw } },
    ],
  });
  const { document, warnings } = generate([descriptor]);
  const operation = document.paths['/products/{id}'].get;
  assert.equal(operation.description, descriptor.description);
  assert.deepEqual(operation.tags, descriptor.tags);
  assert.doesNotMatch(JSON.stringify(document), /x-dsh-/);
  assert.deepEqual(operation.parameters, [
    { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: raw, example: '<未知>' },
    { name: 'id', in: 'query', required: false, schema: { type: 'integer' } },
  ]);
  assert.deepEqual(warnings.map(({ code, endpointId }) => [code, endpointId]), [['OPTIONAL_PATH_PARAMETER', 'record-1']]);

  const missing = generate([endpoint('GET', '/other/{code?}')]);
  assert.deepEqual(missing.document.paths['/other/{code}'].get.parameters, [
    { name: 'code', in: 'path', required: true, schema: {} },
  ]);
  assert.deepEqual(missing.warnings.map(({ code }) => code), ['MISSING_PATH_PARAMETER', 'OPTIONAL_PATH_PARAMETER']);
});

test('导出不携带全局鉴权或插件标记，保留业务字段、示例、目录和其他扩展', () => {
  const item = endpoint('POST', '/orders', { rawPath: '/orders/', notes: ['internal'],
    params: [
      { in: 'header', name: 'AUTHORIZATION', schema: { type: 'string' } },
      { in: 'header', name: 'X-Platform', schema: { type: 'string' } },
      query('authorization', { type: 'string' }),
    ],
    requestBody: { contentType: 'multipart/form-data', schema: { type: 'object', properties: {
      'x-dsh-source': { type: 'string', raw: 'internal', 'x-dsh-raw': 'internal', 'x-business': true },
    }, example: { 'x-dsh-source': 'user data' } } },
  });
  const folders = new Map([[item.id, { path: '商城/订单' }]]);
  const { document } = generateOpenApi([item], { ...info, folders });
  const op = document.paths['/orders'].post;
  assert.equal(op['x-apifox-folder'], '商城/订单');
  assert.deepEqual(op.parameters.map(p => p.name), ['X-Platform', 'authorization']);
  const schema = op.requestBody.content['multipart/form-data'].schema;
  assert.deepEqual(schema.properties['x-dsh-source'], { type: 'string', 'x-business': true });
  assert.deepEqual(schema.example, { 'x-dsh-source': 'user data' });
  assert.doesNotMatch(JSON.stringify(document), /internal|routes.php|x-dsh-raw/);
  assert.equal(item.source.file, 'routes.php');
});

test('等价重复参数去重，拒绝冲突参数、重复方法路径或等价路径模板', () => {
  const trace = (name, schema) => ({ in: 'header', name, required: false, schema });
  const entries = [trace('x-trace', {}), trace('X-Trace', {})];
  const a = generate([endpoint('GET', '/orders', { params: entries })]);
  const b = generate([endpoint('GET', '/orders', { params: [...entries].reverse() })]);
  assert.deepEqual(a, b);
  assert.deepEqual(a.document.paths['/orders'].get.parameters, [{ name: 'X-Trace', in: 'header', required: false, schema: {} }]);
  assert.equal(a.warnings[0].code, 'DUPLICATE_PARAMETER');
  assert.throws(() => generate([endpoint('GET', '/orders', {
    params: [trace('x-trace', { type: 'string' }), trace('X-Trace', { type: 'number' })],
  })]), /GET \/orders.*header:x-trace.*冲突/);
  assert.throws(() => generate([endpoint('GET', '/orders', {
    params: [{ in: 'path', name: 'missing', required: true, schema: {} }],
  })]), /GET \/orders.*未在路径中声明/);
  assert.throws(() => generate([endpoint('GET', '/orders'), endpoint('get', 'orders/')]), /GET \/orders.*重复定义/);
  assert.throws(() => generate([endpoint('GET', '/orders/{first}'), endpoint('POST', '/orders/{second}')]), /路径模板.*等价/);
  assert.throws(() => generate([endpoint('CONNECT', '/orders')]), /CONNECT.*HTTP 方法无效/);
  assert.throws(() => generate([endpoint('GET', '/orders?limit=1')]), /路径无法规范化/);
});

test('排序对象属性并保持 OpenAPI 3.0 schema 约束，包括数值排他边界和空值', () => {
  const schema = {
    type: 'object', required: ['z', 'a'], minProperties: 1, additionalProperties: false,
    properties: {
      z: { type: 'string', nullable: true, minLength: 2, maxLength: 18, pattern: '^a+$', format: 'email', example: 'aa' },
      unknown: {},
      range: { type: 'integer', minimum: 1, exclusiveMinimum: 2, maximum: 9, exclusiveMaximum: true, multipleOf: 2 },
      null: { type: 'null' },
      a: { type: 'array', minItems: 1, uniqueItems: true, items: { anyOf: [{ type: 'boolean' }, { type: 'integer', enum: [1, 3] }] } },
    },
  };
  const result = generate([endpoint('POST', '/orders', { requestBody: { contentType: 'multipart/form-data', schema, required: true } })]);
  const body = result.document.paths['/orders'].post.requestBody;
  assert.equal(body.required, true);
  const mapped = body.content['multipart/form-data'].schema;
  assert.deepEqual(Object.keys(mapped.properties), ['a', 'null', 'range', 'unknown', 'z']);
  assert.deepEqual(mapped.required, ['a', 'z']);
  assert.equal(mapped.minProperties, 1);
  assert.equal(mapped.additionalProperties, false);
  assert.deepEqual(mapped.properties.z, schema.properties.z);
  assert.deepEqual(mapped.properties.a, schema.properties.a);
  assert.deepEqual(mapped.properties.unknown, {});
  assert.deepEqual(mapped.properties.null, { type: 'string', nullable: true, enum: [null] });
  assert.deepEqual(mapped.properties.range, { type: 'integer', minimum: 2, exclusiveMinimum: true, maximum: 9, exclusiveMaximum: true, multipleOf: 2 });
  assert.deepEqual(result.warnings, []);
  const rearranged = { ...schema, required: ['a', 'z'], properties: Object.fromEntries(Object.entries(schema.properties).reverse()) };
  assert.equal(JSON.stringify(result), JSON.stringify(generate([endpoint('POST', '/orders', {
    requestBody: { contentType: 'multipart/form-data', schema: rearranged, required: true },
  })])));
});

test('无效或递归 schema 局部降级，JSON 数据保留普通属性且不执行数据字段', () => {
  const cycle = { type: 'object', properties: {} };
  cycle.properties.cycle = cycle;
  const example = JSON.parse('{"__proto__":{"polluted":true},"name":"<script>alert(1)</script>"}');
  Object.defineProperty(example, 'toJSON', { value() { assert.fail('不应调用 toJSON'); } });
  const shared = { type: 'string' };
  let deep = { type: 'boolean' };
  for (let i = 0; i < 100; i++) deep = { type: 'array', items: deep };
  const { document, warnings } = generate([endpoint('GET', '/damaged', {
    params: [query('data', { type: 'object', properties: {
      cycle, damaged: { type: 'decimal', minimum: Infinity, maxLength: 'no', nullable: true, $ref: 'https://example.com/schema' },
      deep, shared1: shared, shared2: shared, array: { type: 'array' },
    } }, { example }), query('recursive-negation', { not: cycle })],
  })]);
  const [data, negation] = document.paths['/damaged'].get.parameters;
  assert.deepEqual(data.schema.properties.cycle.properties.cycle, {});
  assert.deepEqual(data.schema.properties.damaged, {});
  assert.deepEqual(data.schema.properties.array, { type: 'array', items: {} });
  assert.deepEqual(data.schema.properties.shared1, data.schema.properties.shared2);
  assert.deepEqual(negation.schema, {});
  assert.equal(Object.hasOwn(data.example, '__proto__'), true);
  assert.equal(data.example.name, example.name);
  assert.equal(Object.prototype.polluted, undefined);
  assert.doesNotThrow(() => JSON.stringify(document));
  assert.ok(warnings.some(({ message }) => message.includes('过深或循环引用')));
  assert.ok(warnings.every(({ code, endpointId }) => code === 'INVALID_SCHEMA' && endpointId === 'GET /damaged'));
});

test('GET、HEAD 和 DELETE 请求体省略并警告，POST 使用标准字段', () => {
  const requestBody = { contentType: 'application/json', required: false, schema: { type: 'string' } };
  const selected = ['GET', 'HEAD', 'DELETE', 'POST'].map((method) => endpoint(method, '/orders', { requestBody }));
  const { document, warnings } = generate(selected);
  const item = document.paths['/orders'];
  for (const method of ['get', 'head', 'delete']) {
    assert.equal(Object.hasOwn(item[method], 'requestBody'), false);
    assert.equal(Object.hasOwn(item[method], 'x-dsh-requestBody'), false);
  }
  assert.deepEqual(item.post.requestBody, { required: false, content: { 'application/json': { schema: { type: 'string' } } } });
  assert.deepEqual(warnings.map(({ code, endpointId }) => [code, endpointId]), [
    ['UNSUPPORTED_REQUEST_BODY', 'DELETE /orders'], ['UNSUPPORTED_REQUEST_BODY', 'GET /orders'], ['UNSUPPORTED_REQUEST_BODY', 'HEAD /orders'],
  ]);
});

test('保留状态码和媒体类型，同状态下合并 JSON、文本和多种 schema', () => {
  const responses = [
    { status: 100, description: '继续' },
    { status: '200', schema: { type: 'integer' } },
    { status: '200', schema: { type: 'string' } },
    { status: '200', contentType: 'text/plain; charset=utf-8', schema: { type: 'string' } },
    { status: '200', contentType: 'text/html' },
    { status: '204' }, { status: '1XX' }, { status: '2xx' }, { status: '3XX' }, { status: '4XX' }, { status: '5XX' },
    { status: 599 }, { status: 'default', description: '其他', contentType: 'application/problem+json', schema: {} },
  ];
  const result = generate([endpoint('GET', '/mixed', { responses })]);
  const mapped = result.document.paths['/mixed'].get.responses;
  assert.deepEqual(Object.keys(mapped), ['100', '200', '204', '599', '1XX', '2XX', '3XX', '4XX', '5XX', 'default']);
  assert.deepEqual(mapped['100'], { description: '继续' });
  assert.deepEqual(mapped['204'], { description: 'HTTP 204 响应' });
  assert.deepEqual(mapped['200'].content, {
    'application/json': { schema: { anyOf: [{ type: 'integer' }, { type: 'string' }] } },
    'text/html': {},
    'text/plain; charset=utf-8': { schema: { type: 'string' } },
  });
  assert.deepEqual(mapped.default, { description: '其他', content: { 'application/problem+json': { schema: {} } } });
  assert.deepEqual(result.warnings, []);
  assert.equal(JSON.stringify(result), JSON.stringify(generate([endpoint('GET', '/mixed', { responses: [...responses].reverse() })])));
});

test('状态未知使用 default，保留实际识别的内容并报告端点', () => {
  const unknowns = [
    { status: '99' },
    { status: '600' },
    { status: { toString() { assert.fail('不应将无效状态对象强制转换为字符串'); } } },
    { status: '?', description: '未知状态', contentType: 'text/plain', schema: { type: 'string' } },
  ];
  for (const responses of [unknowns, []]) {
    const { document, warnings } = generate([endpoint('GET', '/unknown', { responses })]);
    const mapped = document.paths['/unknown'].get.responses;
    assert.deepEqual(Object.keys(mapped), ['default']);
    if (responses.length) {
      assert.deepEqual(mapped.default, { description: '未知状态', content: { 'text/plain': { schema: { type: 'string' } } } });
    } else assert.equal(mapped.default.description, '默认响应');
    assert.deepEqual(warnings.map(({ code, endpointId }) => [code, endpointId]), [['UNKNOWN_RESPONSE_STATUS', 'GET /unknown']]);
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';

const endpoint = (overrides = {}) => ({
  id: 'POST /users/{id}', method: 'POST', path: '/users/{id}', rawPath: '/users/:id',
  name: 'create', summary: 'Create a user', description: 'Include an email address.\nNotify the user.',
  tags: ['users', 'onboarding'], source: { file: 'app/Users.php', line: 14, framework: 'laravel' },
  confidence: 'certain', params: [
    { in: 'path', name: 'id', required: true, schema: { type: 'integer' } },
    { in: 'header', name: 'X-Version', required: false, schema: { type: 'string', enum: ['v1', 'v2'] } },
  ],
  requestBody: {
    contentType: 'application/json', required: true,
    schema: { type: 'object', required: ['email', 'name'], properties: { email: { type: 'string', format: 'email' }, name: { type: 'string' } } },
  },
  responses: [{ status: '201', schema: { type: 'object', properties: { id: { type: 'integer' } } } }, { status: '400' }],
  ...overrides,
});
const fingerprint = (value) => fingerprintEndpoint(value).fingerprint;

test('规范化无关顺序、文档空白和扫描元数据', () => {
  const before = endpoint();
  const after = endpoint({
    id: 'scanner metadata', name: 'aDifferentControllerMethod',
    summary: '   Create\t a  user  ', description: 'Include  an email address. Notify the user.',
    tags: ['onboarding', 'users', 'onboarding'], rawPath: '/users/<id>',
    confidence: 'uncertain', notes: ['尚待核实'],
    source: { file: 'app/CreateUser.php', line: 119, framework: 'webman' },
    params: [
      { ...before.params[1], name: 'x-version', schema: { enum: ['v2', 'v1'], type: 'string', raw: 'source only', 'x-dsh-notes': ['local'], nullable: false } },
      before.params[0],
    ],
    requestBody: {
      ...before.requestBody,
      schema: { properties: { name: { type: 'string' }, email: { format: 'email', type: 'string' } }, required: ['name', 'email'], type: 'object' },
    },
    responses: [...before.responses].reverse(),
  });
  assert.match(fingerprint(before), /^[a-f0-9]{8}$/);
  assert.equal(fingerprint(before), fingerprint(after));
});

test('契约变化和文档语义变化会改变指纹', () => {
  const before = endpoint();
  for (const change of [
    { method: 'PUT' }, { path: '/people/{id}' }, { summary: 'Create an admin' }, { tags: ['admins'] },
    { description: 'Include an email address.\n\nNotify the user.' },
    { params: [before.params[0]] },
    { requestBody: { ...before.requestBody, schema: { type: 'object', properties: { age: { type: 'integer' } } } } },
    { responses: [{ status: '201', schema: { type: 'object', properties: { id: { type: 'string' } } } }, { status: '400' }] },
  ]) assert.notEqual(fingerprint(before), fingerprint(endpoint(change)), JSON.stringify(change));
  assert.notEqual(fingerprint(endpoint({ description: 'Use `A  B`.' })), fingerprint(endpoint({ description: 'Use `A B`.' })));
});

test('全局鉴权头不参与指纹，同名查询参数和其他请求头仍参与', () => {
  const base = endpoint();
  const auth = { in: 'header', name: 'AUTHORIZATION', required: true, schema: { type: 'string' } };
  const withParam = param => fingerprint(endpoint({ params: [...base.params, param] }));
  assert.equal(withParam(auth), fingerprint(base));
  assert.notEqual(withParam({ ...auth, in: 'query' }), fingerprint(base));
  assert.notEqual(withParam({ ...auth, name: 'X-Authorization' }), fingerprint(base));
});

test('契约索引经 JSON 往返后保留字段名和类型，敏感内容只用摘要表示', () => {
  const privateExample = { token: 'secret-token-value', payload: ['full request data', 2] };
  const value = endpoint({
    description: 'Do not publish secret-token-value.',
    params: [{ in: 'header', name: 'X-Custom', required: true, schema: { type: 'string' }, example: privateExample }],
    requestBody: { contentType: 'application/json', required: true, schema: {
      type: 'object', raw: 'raw source value', example: privateExample,
      properties: { token: { type: 'string', default: 'secret-token-value', enum: ['secret-token-value'] } },
    } },
    responses: [{ status: '200', schema: { type: 'object', example: privateExample } }],
  });
  const { contract } = fingerprintEndpoint(value);
  const serialized = JSON.stringify(contract);
  assert.deepEqual(JSON.parse(serialized), contract);
  assert.deepEqual(contract.requestBody.schema.properties.map(([name, field]) => [name, field.type]), [['token', 'string']]);
  assert.doesNotMatch(serialized, /secret-token-value|raw source value|full request data|app\/Users\.php|rawPath/);
  const reordered = structuredClone(value);
  reordered.params[0].example = { payload: ['full request data', 2], token: 'secret-token-value' };
  assert.equal(fingerprint(value), fingerprint(reordered));
  reordered.params[0].example.payload.reverse();
  assert.notEqual(fingerprint(value), fingerprint(reordered));
});

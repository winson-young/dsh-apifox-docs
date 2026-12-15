import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApifoxError, createApifoxClient } from '../../lib/apifox-client.js';

function respond(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function importDocument() {
  return { openapi: '3.0.3', info: { title: 't', version: '1.0.0' }, paths: {} };
}

test('提交导入请求并归一化计数', async () => {
  const calls = [];
  const client = createApifoxClient({
    token: 'secret-token',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return respond(200, { data: { counters: { endpointCreated: 2, endpointFailed: 'x' }, errors: [] } });
    },
    wait: async () => { throw new Error('不应重试'); },
  });
  const document = importDocument();
  const result = await client.importOpenApi({
    projectId: 42, document, options: { deleteUnmatchedResources: false },
  });
  assert.deepEqual(result.counters, {
    endpointCreated: 2, endpointUpdated: 0, endpointFailed: 0, endpointIgnored: 0,
    schemaCreated: 0, schemaUpdated: 0, schemaFailed: 0,
  });
  assert.deepEqual(result.errors, []);
  const [{ url, init }] = calls;
  assert.equal(url, 'https://api.apifox.com/v1/projects/42/import-openapi');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer secret-token');
  assert.equal(init.headers['X-Apifox-Api-Version'], '2024-03-28');
  assert.deepEqual(JSON.parse(init.body), {
    input: JSON.stringify(document), options: { deleteUnmatchedResources: false },
  });
});

test('认证失败不重试且错误不含令牌', async () => {
  let calls = 0;
  const client = createApifoxClient({
    token: 'secret-token',
    fetchImpl: async () => {
      calls++;
      return respond(401, { message: 'token secret-token 已失效' });
    },
    wait: async () => { throw new Error('不应重试'); },
  });
  await assert.rejects(
    client.importOpenApi({ projectId: 42, document: importDocument() }),
    (error) => error instanceof ApifoxError && error.code === 'AUTH_FAILED'
      && error.retryable === false && error.message.includes('***') && !error.message.includes('secret-token'),
  );
  assert.equal(calls, 1);
});

test('422 展示 Apifox 字段级错误', async () => {
  const client = createApifoxClient({
    token: 't',
    fetchImpl: async () => respond(422, { message: '路径 /a 缺少响应' }),
    wait: async () => {},
  });
  await assert.rejects(
    client.importOpenApi({ projectId: 42, document: importDocument() }),
    (error) => error.code === 'INVALID_DOCUMENT' && error.message.includes('路径 /a 缺少响应'),
  );
});

test('429 与 5xx 按 1s、3s 退避重试', async () => {
  const waits = [];
  let calls = 0;
  const client = createApifoxClient({
    token: 't',
    fetchImpl: async () => {
      calls++;
      return calls < 3 ? respond(429, { message: 'slow down' }) : respond(200, { data: { counters: { endpointCreated: 1 } } });
    },
    wait: async (ms) => { waits.push(ms); },
  });
  const result = await client.importOpenApi({ projectId: 42, document: importDocument() });
  assert.equal(result.counters.endpointCreated, 1);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [1000, 3000]);
});

test('重试耗尽后抛出可直接展示的错误', async () => {
  let calls = 0;
  const client = createApifoxClient({
    token: 't',
    fetchImpl: async () => {
      calls++;
      return respond(503, { message: 'maintenance' });
    },
    wait: async () => {},
  });
  await assert.rejects(
    client.importOpenApi({ projectId: 42, document: importDocument() }),
    (error) => error.code === 'SERVER_ERROR' && error.message.includes('maintenance'),
  );
  assert.equal(calls, 3);
});

test('请求超时被归类为可重试错误', async () => {
  let calls = 0;
  const client = createApifoxClient({
    token: 't',
    timeoutMs: 5,
    fetchImpl: (url, init) => {
      calls++;
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    },
    wait: async () => {},
  });
  await assert.rejects(
    client.importOpenApi({ projectId: 42, document: importDocument() }),
    (error) => error.code === 'TIMEOUT',
  );
  assert.equal(calls, 3);
});

test('网络错误被归类为可重试错误', async () => {
  let calls = 0;
  const client = createApifoxClient({
    token: 't',
    fetchImpl: async () => {
      calls++;
      throw new TypeError('fetch failed');
    },
    wait: async () => {},
  });
  await assert.rejects(
    client.importOpenApi({ projectId: 42, document: importDocument() }),
    (error) => error.code === 'NETWORK_ERROR',
  );
  assert.equal(calls, 3);
});

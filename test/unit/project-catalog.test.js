import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listApifoxProjects } from '../../lib/project-catalog.js';

const TOKEN = 'APS-example-token-private';

function responseWith(data) {
  return async () => Response.json({ success: true, data });
}

test('请求官方 CLI 的固定地址，并归一化跨团队项目', async () => {
  const signal = new AbortController().signal;
  let request;
  const result = await listApifoxProjects(`  ${TOKEN}  `, {
    signal,
    fetchImpl: async (url, options) => {
      request = { url, ...options };
      return Response.json({ success: true, data: [
        { id: '42', name: ' 库存 ', team: { id: 8, name: ' 后端 ' }, description: ' API 接口 ', other: TOKEN },
        { id: 21, name: '个人项目', description: '' },
      ] });
    },
  });
  assert.equal(request.url, 'https://api.apifox.com/api/v1/user-projects');
  assert.equal(request.method, 'GET');
  assert.equal(request.redirect, 'error');
  assert.equal(request.credentials, 'omit');
  assert.equal(request.cache, 'no-store');
  assert.ok(request.signal instanceof AbortSignal);
  assert.deepEqual(request.headers, {
    Authorization: `Bearer ${TOKEN}`,
    Accept: 'application/json',
    'X-Apifox-cli-version': '2.2.12',
    'X-Apifox-Api-Version': '2026-05-28',
  });
  assert.deepEqual(result, { projects: [
    { id: 42, name: '库存', teamName: '后端', description: 'API 接口' },
    { id: 21, name: '个人项目' },
  ] });
});

test('返回实际空列表并保护可展示字段中意外出现的令牌', async () => {
  assert.deepEqual(await listApifoxProjects(TOKEN, { fetchImpl: responseWith([]) }), { projects: [] });
  const data = [{ id: 3, name: TOKEN, description: `token: ${TOKEN}`, team: { name: TOKEN } }];
  assert.deepEqual(await listApifoxProjects(TOKEN, { fetchImpl: responseWith(data) }), {
    projects: [{ id: 3, name: '***', description: 'token: ***', teamName: '***' }],
  });
});

test('无令牌、无效令牌字符或预先取消时不发请求', async () => {
  let attempts = 0;
  const fetchImpl = async () => { attempts++; throw new Error(TOKEN); };
  await assert.rejects(listApifoxProjects(' ', { fetchImpl }), { code: 'TOKEN_MISSING' });
  await assert.rejects(listApifoxProjects(`${TOKEN}\nsecond`, { fetchImpl }), { code: 'AUTH_FAILED' });
  const controller = new AbortController();
  controller.abort(new Error(TOKEN));
  await assert.rejects(listApifoxProjects(TOKEN, { signal: controller.signal, fetchImpl }), { code: 'ABORTED' });
  assert.equal(attempts, 0);
});

function safeError(expectedCode) {
  return (error) => error.code === expectedCode && !error.message.includes(TOKEN)
    && !error.stack.includes(TOKEN) && !error.cause;
}

test('HTTP 和响应体错误转成稳定错误码，原始异常与错误内容不外传', async () => {
  for (const [status, code] of [
    [401, 'AUTH_FAILED'], [403, 'AUTH_FAILED'], [429, 'RATE_LIMITED'], [503, 'SERVICE_ERROR'], [404, 'INVALID_RESPONSE'],
  ]) {
    const fetchImpl = async () => Response.json({ message: TOKEN }, { status });
    await assert.rejects(listApifoxProjects(TOKEN, { fetchImpl }), safeError(code));
  }
  for (const [errorCode, code] of [
    ['401001', 'AUTH_FAILED'], ['403015', 'AUTH_FAILED'], ['500001', 'SERVICE_ERROR'], ['other', 'INVALID_RESPONSE'],
  ]) {
    const fetchImpl = async () => Response.json({ success: false, errorCode, message: TOKEN });
    await assert.rejects(listApifoxProjects(TOKEN, { fetchImpl }), safeError(code));
  }
  const fetchImpl = async () => { throw new Error(TOKEN); };
  await assert.rejects(listApifoxProjects(TOKEN, { fetchImpl }), safeError('NETWORK'));
});

test('取消中断响应体读取并隐藏调用方的取消原因', async () => {
  const controller = new AbortController();
  const fetchImpl = async (_url, { signal }) => new Response(new ReadableStream({
    start(stream) {
      signal.addEventListener('abort', () => stream.error(signal.reason), { once: true });
      queueMicrotask(() => controller.abort(new Error(TOKEN)));
    },
  }));
  await assert.rejects(listApifoxProjects(TOKEN, { signal: controller.signal, fetchImpl }),
    safeError('ABORTED'));
});

test('超时覆盖尚未收到响应头的请求', async () => {
  const fetchImpl = async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error(TOKEN)), { once: true });
  });
  await assert.rejects(listApifoxProjects(TOKEN, { timeoutMs: 5, fetchImpl }), safeError('TIMEOUT'));
});

test('拒绝超限响应和非 JSON 数据', async () => {
  const tooBig = 4 * 1024 * 1024 + 1;
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(tooBig)); },
    cancel() { cancelled = true; },
  });
  for (const response of [
    new Response('{}', { headers: { 'Content-Length': String(tooBig) } }),
    new Response(stream),
    new Response(new Uint8Array([0xff])),
    new Response('broken'),
    new Response(null, { status: 204 }),
  ]) {
    await assert.rejects(listApifoxProjects(TOKEN, { fetchImpl: async () => response }),
      safeError('INVALID_RESPONSE'));
  }
  assert.equal(cancelled, true);
});

test('拒绝与官方列表结构不符的结果和无效项目记录', async () => {
  const invalidData = [
    { projects: [] },
    [null],
    [{ id: 0, name: '无效项目' }],
    [{ id: '9007199254740993', name: '不安全 ID' }],
    [{ id: 12, name: ' ' }],
  ];
  for (const data of invalidData) {
    await assert.rejects(listApifoxProjects(TOKEN, { fetchImpl: responseWith(data) }), safeError('INVALID_RESPONSE'));
  }
});

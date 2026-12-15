import { setTimeout as delay } from 'node:timers/promises';

export const API_VERSION = '2024-03-28';
export const DEFAULT_BASE_URL = 'https://api.apifox.com';
const RETRY_DELAYS = [1000, 3000];
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const COUNTER_KEYS = [
  'endpointCreated', 'endpointUpdated', 'endpointFailed', 'endpointIgnored',
  'schemaCreated', 'schemaUpdated', 'schemaFailed',
];
const STATUS = {
  401: ['AUTH_FAILED', '无法通过 Apifox 认证，请检查访问令牌。'],
  403: ['AUTH_FAILED', '访问令牌没有该项目权限。'],
  404: ['PROJECT_NOT_FOUND', 'Apifox 项目不存在或访问令牌无权访问。'],
  422: ['INVALID_DOCUMENT', 'Apifox 拒绝了生成的 OpenAPI 文档。'],
  429: ['RATE_LIMITED', 'Apifox 接口请求过于频繁。'],
};

class RequestTimeout extends Error {}

export class ApifoxError extends Error {
  constructor(code, message, { status, retryable = false, details } = {}) {
    super(message);
    this.name = 'ApifoxError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.details = details;
  }
}

function sanitize(value, token) {
  const text = typeof value === 'string' ? value : '';
  // 过短的令牌会把普通文本误替换成掩码，真实令牌为长字符串。
  return token && token.length >= 8 ? text.split(token).join('***') : text;
}

export function counterObject(input) {
  const counters = {};
  for (const key of COUNTER_KEYS) {
    const value = input?.[key];
    counters[key] = Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }
  return counters;
}

export function errorList(input, token) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 50).map((item) => ({
    ...(typeof item?.code === 'string' ? { code: sanitize(item.code, token).slice(0, 64) } : {}),
    message: sanitize(typeof item?.message === 'string' ? item.message : String(item?.message ?? ''), token).slice(0, 300),
  }));
}

function classify(status, payload, token) {
  const known = STATUS[status]
    ?? (status >= 500 ? ['SERVER_ERROR', 'Apifox 服务暂时不可用。'] : ['HTTP_ERROR', 'Apifox 返回 HTTP ' + status + '。']);
  const [code, message] = known;
  const detail = payload?.message ?? payload?.error?.message ?? payload?.data?.message;
  const suffix = typeof detail === 'string' && detail.trim() ? ' ' + sanitize(detail.trim(), token).slice(0, 300) : '';
  return new ApifoxError(code, message + suffix, {
    status,
    retryable: status === 429 || status >= 500,
  });
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 创建只做 OpenAPI 导入的 Apifox 客户端。令牌只在本模块内组装请求头，
 * 不会进入错误消息、返回值或日志。
 */
export function createApifoxClient({
  baseUrl = DEFAULT_BASE_URL,
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retryDelays = RETRY_DELAYS,
  wait = delay,
} = {}) {
  if (typeof token !== 'string' || !token.trim()) throw new TypeError('Apifox 访问令牌不能为空。');
  if (typeof fetchImpl !== 'function') throw new TypeError('缺少 fetch 实现。');
  if (typeof wait !== 'function') throw new TypeError('缺少等待实现。');
  const root = String(baseUrl).replace(/\/+$/, '');

  async function request(path, body, signal) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new RequestTimeout()), timeoutMs);
    timer.unref?.();
    const forward = () => controller.abort(signal.reason ?? new Error('aborted'));
    signal?.addEventListener('abort', forward, { once: true });
    let response;
    try {
      response = await fetchImpl(root + path, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'X-Apifox-Api-Version': API_VERSION,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof RequestTimeout || controller.signal.reason instanceof RequestTimeout) {
        throw new ApifoxError('TIMEOUT', '请求 Apifox 超时。', { retryable: true });
      }
      throw new ApifoxError('NETWORK_ERROR', '无法连接 Apifox。', { retryable: true });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    }

    let text;
    try {
      text = await response.text();
    } catch {
      signal?.throwIfAborted();
      throw new ApifoxError('NETWORK_ERROR', '读取 Apifox 响应失败。', { retryable: true });
    }
    if (typeof text !== 'string') text = '';
    if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
      throw new ApifoxError('RESPONSE_TOO_LARGE', 'Apifox 响应超过 512 KiB 上限。');
    }
    const payload = parseJson(text);
    const data = payload?.data ?? payload;
    if (!response.ok) throw classify(response.status, data ?? payload, token);
    return { counters: counterObject(data?.counters), errors: errorList(data?.errors, token) };
  }

  async function importOpenApi({ projectId, document, options = {}, signal }) {
    if (!Number.isSafeInteger(projectId) || projectId <= 0) throw new TypeError('projectId 必须是正整数。');
    if (document == null || typeof document !== 'object' || Array.isArray(document)) throw new TypeError('document 必须是 OpenAPI 对象。');
    const path = '/v1/projects/' + projectId + '/import-openapi';
    for (let attempt = 0; ; attempt++) {
      try {
        return await request(path, { input: JSON.stringify(document), options }, signal);
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof ApifoxError) || !error.retryable || attempt >= retryDelays.length) throw error;
        await wait(retryDelays[attempt]);
      }
    }
  }

  return { importOpenApi };
}

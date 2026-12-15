// Match the account-scoped project discovery request in apifox-cli 2.2.12.
// This route is outside the Apifox public REST API catalog.
const PROJECT_URL = 'https://api.apifox.com/api/v1/user-projects';
const CLI_VERSION = '2.2.12';
const CLI_API_VERSION = '2026-05-28';
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const MESSAGES = {
  TOKEN_MISSING: '请先填写 Apifox 账号的 API 访问令牌。',
  AUTH_FAILED: 'Apifox 拒绝了访问令牌，请检查令牌是否有效、账号是否有访问权限。',
  NETWORK: '无法从 Apifox 读取项目列表，请检查网络连接后重试。',
  RATE_LIMITED: 'Apifox 请求过于频繁。',
  SERVICE_ERROR: 'Apifox 服务暂时异常。',
  TIMEOUT: '读取 Apifox 项目列表超时。',
  INVALID_RESPONSE: 'Apifox 未返回有效的项目列表。',
  ABORTED: '已取消读取 Apifox 项目列表。',
};

class ApifoxProjectCatalogError extends Error {
  constructor(code) {
    super(MESSAGES[code]);
    this.name = 'ApifoxProjectCatalogError';
    this.code = code;
  }
}

function projectText(value, token) {
  return typeof value === 'string' ? value.trim().replaceAll(token, '***') : '';
}

function normalizeProjects(payload, token) {
  if (payload?.success === false) {
    const code = typeof payload.errorCode === 'string' || typeof payload.errorCode === 'number' ? String(payload.errorCode) : '';
    if (/^(?:401|403)\d*$/.test(code)) throw new ApifoxProjectCatalogError('AUTH_FAILED');
    if (/^429\d*$/.test(code)) throw new ApifoxProjectCatalogError('RATE_LIMITED');
    if (/^5\d{2,}$/.test(code)) throw new ApifoxProjectCatalogError('SERVICE_ERROR');
  }
  if (payload?.success !== true || !Array.isArray(payload.data)) throw new ApifoxProjectCatalogError('INVALID_RESPONSE');
  return payload.data.map((project) => {
    const rawId = project?.id;
    const id = typeof rawId === 'string' && /^\d+$/.test(rawId) ? Number(rawId) : rawId;
    const name = projectText(project?.name, token);
    if (!Number.isSafeInteger(id) || id <= 0 || !name) throw new ApifoxProjectCatalogError('INVALID_RESPONSE');
    const teamName = projectText(project.team?.name, token);
    const description = projectText(project.description, token);
    return { id, name, ...(teamName && { teamName }), ...(description && { description }) };
  });
}

async function readBoundedJson(response) {
  const body = response.body;
  if (!body || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    void body?.cancel().catch(() => {});
    throw new ApifoxProjectCatalogError('INVALID_RESPONSE');
  }
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new ApifoxProjectCatalogError('INVALID_RESPONSE');
      try {
        chunks.push(decoder.decode(value, { stream: true }));
      } catch {
        throw new ApifoxProjectCatalogError('INVALID_RESPONSE');
      }
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  try {
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join(''));
  } catch {
    throw new ApifoxProjectCatalogError('INVALID_RESPONSE');
  }
}

export async function listApifoxProjects(accessToken, {
  signal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
} = {}) {
  const token = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (!token) throw new ApifoxProjectCatalogError('TOKEN_MISSING');
  if (/[^\x21-\x7e]/.test(token)) throw new ApifoxProjectCatalogError('AUTH_FAILED');
  if (signal?.aborted) throw new ApifoxProjectCatalogError('ABORTED');

  const timeLimit = new AbortController();
  const timer = setTimeout(() => timeLimit.abort(), timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeLimit.signal]) : timeLimit.signal;
  try {
    const response = await fetchImpl(PROJECT_URL, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Apifox-cli-version': CLI_VERSION,
        'X-Apifox-Api-Version': CLI_API_VERSION,
      },
      signal: requestSignal,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) throw new ApifoxProjectCatalogError('AUTH_FAILED');
      if (response.status === 429) throw new ApifoxProjectCatalogError('RATE_LIMITED');
      if (response.status >= 500) throw new ApifoxProjectCatalogError('SERVICE_ERROR');
      throw new ApifoxProjectCatalogError('INVALID_RESPONSE');
    }
    const payload = await readBoundedJson(response);
    requestSignal.throwIfAborted();
    return { projects: normalizeProjects(payload, token) };
  } catch (error) {
    if (signal?.aborted) throw new ApifoxProjectCatalogError('ABORTED');
    if (timeLimit.signal.aborted) throw new ApifoxProjectCatalogError('TIMEOUT');
    if (error instanceof ApifoxProjectCatalogError) throw error;
    throw new ApifoxProjectCatalogError('NETWORK');
  } finally {
    clearTimeout(timer);
  }
}

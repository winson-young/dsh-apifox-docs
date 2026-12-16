import { createHash } from 'node:crypto';

// apifox-cli 2.2.12 listHttpApis/getHttpApi/deleteHttpApi (outside the public REST catalog).
const PAGE_SIZE = 500;
function check(condition, code = 'DELETE_UNAVAILABLE') {
  if (!condition) throw Object.assign(new Error(code), { code });
}
const match = (condition) => check(condition, 'REMOTE_MISMATCH');
const positive = (id) => Number.isSafeInteger(id) && id > 0;

function client(config, signal) {
  const { projectId, branchId, moduleId, targetEndpointFolderId, accessToken } = config;
  check(positive(projectId) && [branchId, moduleId, targetEndpointFolderId].every(id => id === undefined || positive(id)));
  check(typeof accessToken === 'string' && /^[!-~]+$/.test(accessToken));
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'X-Apifox-cli-version': '2.2.12', 'X-Apifox-Api-Version': '2026-05-28',
    'X-Project-Id': String(projectId), ...(branchId && { 'X-Branch-Id': String(branchId) }),
  };
  return async (suffix, method = 'GET') => {
    let code = 'DELETE_UNAVAILABLE';
    try {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(20_000);
      // 请求发出后，断线、服务端异常或无法解析的响应都不能证明删除失败。
      if (method === 'DELETE') code = 'DELETE_UNCONFIRMED';
      const response = await fetch(`https://api.apifox.com/api/v1/projects/${projectId}/http-apis${suffix}`, {
        method, headers, credentials: 'omit', redirect: 'error', cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (method === 'DELETE' && response.status >= 400 && response.status < 500 && response.status !== 408) code = 'DELETE_FAILED';
      check(response.ok);
      const result = await response.json();
      if (method === 'DELETE' && result?.success === false) code = 'DELETE_FAILED';
      check(result?.success === true);
      return result;
    } catch {
      check(false, code);
    }
  };
}

function key(row) {
  check(positive(row?.id) && typeof row.method === 'string' && /^[a-z]+$/i.test(row.method)
    && typeof row.path === 'string' && row.path.length > 0);
  return `${row.method.toUpperCase()} ${row.path}`;
}

async function lookup(request, ids) {
  const found = new Map();
  const seen = new Set();
  let total;
  for (let page = 1; page <= 200; page++) {
    const { data, meta } = await request(`?page=${page}&perPage=${PAGE_SIZE}`);
    check(Array.isArray(data) && data.length <= PAGE_SIZE);
    for (const row of data) {
      const id = key(row);
      check(!seen.has(row.id));
      seen.add(row.id);
      if (!ids.has(id)) continue;
      match(!found.has(id));
      found.set(id, row);
    }
    // A short page alone does not establish uniqueness if the server caps page size.
    check(meta?.page === page && Number.isSafeInteger(meta.total) && meta.total >= seen.size);
    total ??= meta.total;
    check(total === meta.total);
    if (meta.nextPage === null) {
      check(total === seen.size && (meta.totalPages === undefined || meta.totalPages === page));
      match(found.size === ids.size);
      return found;
    }
    check(data.length && meta.nextPage === page + 1 && seen.size < total);
  }
  check(false);
}

export async function resolveRemote(config, ids, signal) {
  config = { ...config };
  check(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length);
  const wanted = new Set(ids);
  const request = client(config, signal);
  const rows = await lookup(request, wanted);
  const items = [];
  for (const id of wanted) {
    const row = rows.get(id);
    const { data } = await request(`/${row.id}`);
    match(key(data) === id && data.id === row.id);
    for (const [field, expected] of Object.entries({ projectId: config.projectId, branchId: config.branchId,
      moduleId: config.moduleId, folderId: config.targetEndpointFolderId })) {
      if (row[field] !== undefined && data[field] !== undefined) match(row[field] === data[field]);
      const actual = data[field] ?? row[field];
      if (expected !== undefined && actual !== undefined) match(expected === actual);
      if (expected !== undefined && ['moduleId', 'folderId'].includes(field)) match(expected === actual);
    }
    const version = createHash('sha256').update(JSON.stringify([config.projectId, config.branchId,
      config.moduleId, config.targetEndpointFolderId, row, data])).digest('hex');
    items.push({ id, remoteId: row.id, version });
  }
  return items;
}

export async function deleteRemote(config, item, signal) {
  config = { ...config };
  const { id, remoteId, version } = item;
  const [current] = await resolveRemote(config, [id], signal);
  match(current.remoteId === remoteId && current.version === version);
  check(!signal?.aborted);
  await client(config, signal)(`/${remoteId}`, 'DELETE');
  return true;
}

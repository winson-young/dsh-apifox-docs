import { incompleteSections, partialSections } from './partial-contract.js';
import { cleanText } from './changes/contract.js';
import { exportedOperation } from './changes/inventory.js';
import { preserveSections } from './changes/preserve.js';
import { isDeepStrictEqual } from 'node:util';
import { ApifoxError, counterObject, createApifoxClient } from './apifox-client.js';
import { createBaseline, readBaseline, withBaseline } from './baseline.js';
import { fingerprintEndpoint, reviewDigest } from './fingerprint.js';
import { recommendForUpload, resolveDestinations } from './folder-policy.js';
import { checkFolders, recheckBatch } from './folder-check.js';
import { persistMappingUpdate, validFolderChoices } from './folder-index/choices.js';
import { safeFolderPath } from './folder-index/path.js';
import { readIndexedInventory } from './folder-index/index.js';
import { normalizeRoutePath } from './normalize.js';
import { onePerPath, pathFromId } from './endpoint-state/methods.js';
import { activeConfirmations, hasPublished, isUnknownAttempt, project } from './endpoint-state/projector.js';
import { scanScope } from './auto/initialize.js';
import { summarize } from './ledger.js';
import { generateOpenApi } from './openapi.js';
import { validateOpenApi } from './openapi-validate.js';
import { saveReport } from './reports.js';
import { resolveBaselineIdentity, TARGET_FIELDS } from './project-identity.js';
import { runScan } from './scan.js';

const OUTPUT_LIMIT = 4096;
const BATCH_SIZE = 50;
const ERROR_LIMIT = 20;
const ID_LIMIT = 50;
const OVERWRITE = ['AUTO_MERGE', 'OVERWRITE_EXISTING', 'KEEP_EXISTING', 'CREATE_NEW'];
const DISABLED = { ok: false, code: 'DISABLED', message: 'Apifox 文档插件已停用。' };

function fail(code, message, extra = {}) {
  return { ok: false, code, message, ...extra };
}

function chunk(items, size) {
  const batches = [];
  for (let index = 0; index < items.length; index += size) batches.push(items.slice(index, index + size));
  return batches;
}

function mergeCounters(target, source) {
  for (const key of Object.keys(target)) target[key] += source[key] ?? 0;
}

function uploadOptions(args, config) {
  const settings = {
    endpointOverwriteBehavior: args.overwriteBehavior ?? config.overwriteBehavior ?? 'AUTO_MERGE',
    schemaOverwriteBehavior: args.overwriteBehavior ?? config.overwriteBehavior ?? 'AUTO_MERGE',
    targetEndpointFolderId: args.folderId ?? config.targetEndpointFolderId,
    targetSchemaFolderId: args.schemaFolderId ?? config.targetSchemaFolderId,
    targetBranchId: args.branchId ?? config.branchId,
    moduleId: args.moduleId ?? config.moduleId,
    updateFolderOfChangedEndpoint: false,
    prependBasePath: false,
    // 绝不删除 Apifox 中未被本次导入覆盖的资源。
    deleteUnmatchedResources: false,
  };
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
}

function byteSize(document) {
  return Buffer.byteLength(JSON.stringify(document));
}

async function limitResult(result, { storageHome, signal }) {
  if (Buffer.byteLength(JSON.stringify(result)) <= OUTPUT_LIMIT) return result;
  try {
    result.report = saveReport('sync', JSON.stringify(result, null, 2) + '\n', { storageHome, signal });
  } catch {
    signal?.throwIfAborted();
    result.exportWarning = '未能写入完整同步报告。';
  }
  result.truncated = true;
  if (result.previewFolders) {
    if (!result.report) return fail('STORAGE_ERROR', '目录预览过长且无法保存报告，本次未上传。');
    // A partial path list could be mistaken for a complete set of choices.
    const { rootIds, conflictIds, folderEditor, ...summary } = result;
    return { ...summary, rootCount: rootIds.length, conflictCount: conflictIds.length,
      editableCount: folderEditor?.items.length ?? 0 };
  }
  result.batches = result.batches.slice(0, 5);
  while (result.errors.length > 1 && byteSize(result) > OUTPUT_LIMIT) result.errors.pop();
  while (result.batches.length > 1 && byteSize(result) > OUTPUT_LIMIT) result.batches.pop();
  // A single escaped error plus a full directory path can exceed the tool budget.
  while (result.conflicts?.length && byteSize(result) > OUTPUT_LIMIT) result.conflicts.pop();
  if (result.errors.length && byteSize(result) > OUTPUT_LIMIT) result.errors[0].message = result.errors[0].message.slice(0, 80);
  if (byteSize(result) > OUTPUT_LIMIT) result.batches = [];
  return result;
}

const activeUploads = new Map();

export function isSyncBusy(identity) {
  return activeUploads.has(identity.key);
}

// The durable dispatch marker guards against a crash. While this process is still
// awaiting the response, show the last settled attempt for this batch only.
export function workbenchAttempts(identity, attempts) {
  const pending = activeUploads.get(identity.key);
  if (!pending) return attempts;
  const visible = { ...attempts };
  for (const [id, { marker, previous }] of pending) {
    if (!isDeepStrictEqual(attempts[id], marker)) continue;
    if (previous) visible[id] = previous;
    else delete visible[id];
  }
  return visible;
}

// Check the entire selection under the first write lock, then recheck each batch before sending.
function validateBatch(baseline, { expected, ids, first, verifiedRemote, presentIds }) {
  if (expected !== undefined) {
    const reset = !baseline || !expected || baseline.createdAt !== expected.createdAt
      || baseline.meta.scanScope !== expected.meta.scanScope || baseline.meta.initialized !== expected.meta.initialized
      || (first && (hasPublished(baseline) !== hasPublished(expected)
        || !isDeepStrictEqual(baseline.meta.initialIds, expected.meta.initialIds)));
    const conflicts = ids.filter((id) => reset || baseline.endpoints[id]?.fingerprint !== expected.endpoints[id]?.fingerprint
      || ['confirmations', 'ignores', 'attempts'].some((key) => !isDeepStrictEqual(baseline[key][id], expected[key][id])));
    if (conflicts.length) throw Object.assign(new Error('接口记录已变化，请重新预览。'), { code: 'PLAN_CHANGED', conflicts });
  }
  if (!baseline) return;
  // Verification releases only the reviewed method, never an unknown sibling.
  const retryId = verifiedRemote && expected && ids.length === 1 ? ids[0] : undefined;
  const unknownPaths = new Set();
  for (const [id, attempt] of Object.entries(baseline.attempts)) {
    if (id !== retryId && isUnknownAttempt(attempt)) unknownPaths.add(pathFromId(id));
  }
  const unknown = ids.filter((id) => unknownPaths.has(pathFromId(id)));
  if (unknown.length) throw Object.assign(new Error(UNKNOWN_MESSAGE), { code: UNKNOWN, conflicts: unknown });
  const active = activeConfirmations(baseline.confirmations, presentIds);
  const conflicts = ids.filter((id) => {
    const owner = active.get(pathFromId(id));
    return owner && (owner !== id || (baseline.confirmations[owner].remoteIdKey ?? owner) !== id);
  });
  if (conflicts.length) {
    throw Object.assign(new Error('同一路径已有其他请求方法，请核对已同步的接口。'), { code: 'PLAN_CHANGED', conflicts });
  }
}

async function recordBatch({ identity, scan, storageHome, checkBinding, operationId }, entries, code, signal, guard) {
  return withBaseline(identity, { storageHome, signal }, async ({ baseline, save }) => {
    if (guard) validateBatch(baseline, guard);
    const next = baseline ?? createBaseline(identity, scan);
    if (!baseline) next.meta.initialized = false;
    const now = new Date().toISOString();
    next.updatedAt = now;
    if (!hasPublished(next)) {
      // Reserve and validate the initial cohort before the first network request.
      const initial = new Set(next.meta.initialIds);
      for (const item of scan.endpoints) if (item.confidence === 'certain' || partialSections(item).length) initial.add(item.id);
      next.meta.initialIds = [...initial];
      if (!code) next.meta.hasPublished = true;
    }
    const pending = guard && new Map();
    for (const { id, fingerprint, contract, reviewDigest: reviewed, completeness, folderPath } of entries) {
      if (code) {
        const marker = { fingerprint, at: now, code, ...(operationId && { operationId }) };
        pending?.set(id, { marker, previous: next.attempts[id] });
        next.attempts[id] = marker;
      } else {
        next.confirmations[id] = { fingerprint, contract, confirmedAt: now, ...(folderPath && { folderPath }),
          ...(completeness && { completeness }),
          ...(reviewed && { reviewDigest: reviewed }), ...(operationId && { operationId }) };
        delete next.attempts[id];
      }
    }
    if (pending) activeUploads.set(identity.key, pending);
    await save(next, checkBinding);
    return next;
  });
}

const UNKNOWN = 'UNCONFIRMED_BATCH';
const UNKNOWN_MESSAGE = 'Apifox 未确认整批接口均已写入，请核对远端结果后再重试。';

async function sendBatch(client, request, size) {
  try {
    const { valid, counters, errors } = await client.importOpenApi(request);
    const written = counters.endpointCreated + counters.endpointUpdated;
    if (valid && written === size && !errors.length && !counters.endpointFailed
      && !counters.endpointIgnored && !counters.schemaFailed) return { counters, errors };
    if (valid && !written && counters.endpointFailed + counters.endpointIgnored === size) {
      const code = counters.endpointFailed ? 'IMPORT_FAILED' : 'IMPORT_IGNORED';
      return { code, counters, errors: errors.length ? errors : [{ code, message: '本批接口未写入。' }] };
    }
    return { code: UNKNOWN, counters, errors: [{ code: UNKNOWN, message: UNKNOWN_MESSAGE }, ...errors] };
  } catch (error) {
    if (error instanceof ApifoxError && error.status >= 400 && error.status < 500 && error.status !== 408) {
      return { code: error.code, errors: [{ code: error.code, message: error.message }] };
    }
    return { code: UNKNOWN, errors: [{ code: UNKNOWN, message: UNKNOWN_MESSAGE }] };
  }
}

// Resolve every protected operation before sending even the first batch. The export stays in
// memory: only generated local indexes and coverage go into the ledger, never remote examples.
function protectDocuments(batches, documents, inventory) {
  for (const [index, batch] of batches.entries()) {
    const { document } = documents[index];
    let changed = false;
    for (const endpoint of batch) {
      const keys = incompleteSections(endpoint);
      if (!keys.length) continue;
      if (!(inventory instanceof Map)) throw new Error('Missing inventory');
      if (!inventory.has(endpoint.id)) continue; // Proven new; keep the offline representation.
      const remote = exportedOperation(inventory, endpoint);
      if (!remote) throw new Error('Missing operation');
      preserveSections(document, endpoint, remote, keys);
      changed = true;
    }
    if (changed && !validateOpenApi(document).valid) throw new Error('Invalid merged document');
  }
}

function batchTarget({ source, folderId, path }) {
  if (source === 'fixed') return { kind: 'fixed', folderId };
  if (path) return { kind: 'path', path };
  return { kind: source === 'existing' ? 'existing' : 'root' };
}

// Local validation precedes even the export. Repack the already validated, protected
// path items (one selected method per path), never regenerate them from the scan.
function groupUploads(batches, documents, destinations, batchSize) {
  const groups = new Map();
  for (const [index, batch] of batches.entries()) {
    const { document } = documents[index];
    for (const endpoint of batch) {
      const target = batchTarget(destinations.get(endpoint.id));
      const key = JSON.stringify(target);
      if (!groups.has(key)) groups.set(key, []);
      const group = groups.get(key);
      let current = group.at(-1);
      if (!current || current.endpoints.length === batchSize) {
        current = { target, endpoints: [], document: { ...document, paths: {} } };
        group.push(current);
      }
      const path = normalizeRoutePath(endpoint.path).path;
      const operation = document.paths[path][endpoint.method.trim().toLowerCase()];
      if (target.kind === 'path') operation['x-apifox-folder'] = target.path;
      // Without an explicit path, Apifox may use tags to create subfolders.
      else delete operation.tags;
      current.endpoints.push(endpoint);
      current.document.paths[path] = document.paths[path];
    }
  }
  return [...groups.values()].flat();
}

function rootConfirmationRequired({ rootIds, conflictIds, destinations }, remoteCheck, token) {
  const sample = rootIds.slice(0, 5).map(id => cleanText(id, token));
  const reason = remoteCheck !== 'checked' ? '无法核对 Apifox 远端目录，请先检查导出权限和网络。'
    : conflictIds.length ? `${conflictIds.length} 个接口的目录依据冲突，未自动选择。`
    : rootIds.some(id => destinations.get(id).source === 'manual') ? '有接口手动选择了根目录。' : '未能匹配目录。';
  return fail('ROOT_CONFIRM_REQUIRED', reason + '本次未上传。请调整 folderChoices 或用 folderId 指定目录，或经用户明确同意后传入 confirmRoot=true 将这些新接口放入根目录。', {
    ...(conflictIds.length && { conflictCount: conflictIds.length }),
    remoteCheck, rootCount: rootIds.length, rootIds: sample.map(id => id.length > 120 ? id.slice(0, 119) + '…' : id),
    ...((rootIds.length > sample.length || sample.some(id => id.length > 120)) && { truncated: true }),
  });
}

export async function runSync(args, config, exec, options = {}) {
  const { bindingSignal } = options;
  const signal = bindingSignal && exec?.signal ? AbortSignal.any([bindingSignal, exec.signal]) : bindingSignal ?? exec?.signal;
  signal?.throwIfAborted();
  if (!config.enabled) return DISABLED;
  const { endpointIds, confirm, dryRun = false, previewFolders = false, folderChoices } = args;
  if (confirm !== true) return fail('CONFIRM_REQUIRED', '同步必须显式确认：请传入 confirm=true。');
  if (typeof previewFolders !== 'boolean' || (dryRun && (previewFolders || folderChoices !== undefined))) {
    return fail('INVALID_SYNC_OPTIONS', 'previewFolders 必须为布尔值，且 dryRun 不能与目录预览或手动选择同时使用。');
  }
  if (folderChoices !== undefined && !validFolderChoices(folderChoices)) {
    return fail('INVALID_TARGET', '目录选择格式无效，请重新预览。');
  }
  if (!Array.isArray(endpointIds) || endpointIds.length === 0 || endpointIds.length > 5000
    || endpointIds.some((value) => typeof value !== 'string' || !value.trim())) {
    return fail('INVALID_ENDPOINT_IDS', 'endpointIds 必须包含 1 至 5000 个非空接口 ID。');
  }
  if (args.overwriteBehavior !== undefined && !OVERWRITE.includes(args.overwriteBehavior)) {
    return fail('INVALID_SYNC_OPTIONS', 'overwriteBehavior 必须是 AUTO_MERGE、OVERWRITE_EXISTING、KEEP_EXISTING 或 CREATE_NEW。');
  }
  for (const key of ['title', 'version']) {
    if (args[key] !== undefined && (typeof args[key] !== 'string' || !args[key].trim() || Buffer.byteLength(args[key]) > 512)) {
      return fail('INVALID_SYNC_OPTIONS', key + ' 必须是长度不超过 512 字节的非空字符串。');
    }
  }
  if (!config.accessToken) {
    return fail('CONFIG_MISSING', '请先在「设置 → Apifox 文档」中连接 Apifox。');
  }
  if (!Number.isSafeInteger(config.projectId) || config.projectId <= 0) {
    return config.projectBindingUnavailable
      ? fail('PROJECT_NOT_AVAILABLE', '暂时无法验证当前绑定的项目。请在 Apifox 文档面板刷新项目列表。')
      : fail('CONFIG_MISSING', '请先在 Apifox 文档面板为当前目录绑定项目。');
  }

  for (const key of ['branchId', 'moduleId', 'folderId', 'schemaFolderId']) {
    if (args[key] !== undefined && (!Number.isSafeInteger(args[key]) || args[key] <= 0)) {
      return fail('INVALID_SYNC_OPTIONS', key + ' 必须为正整数。');
    }
  }
  let scan;
  try {
    scan = options.scan ?? await runScan(args, config, { agent: exec?.agent, signal }, {
      withProjectTitle: true, withBaselineCoverage: true,
    });
    signal?.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    return fail('SCAN_FAILED', error.code ? '无法访问扫描目录（' + error.code + '）。' : error.message);
  }
  if (!scan.adapter) return fail('NO_FRAMEWORK', '未确定受支持的 PHP 框架。');
  const available = new Map(scan.endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const requested = [...new Set(endpointIds)];
  const unknown = requested.filter((id) => !available.has(id));
  if (unknown.length) {
    const result = fail('INVALID_ENDPOINT_IDS', '本次扫描未找到部分接口，未发起上传。', {
      unknownEndpointIds: unknown.slice(0, ID_LIMIT).map(id => cleanText(id, config.accessToken)),
    });
    if (unknown.length > ID_LIMIT) result.truncated = true;
    return result;
  }
  const selection = structuredClone(requested.map((id) => available.get(id)));
  if (onePerPath(selection).length !== selection.length) {
    return fail('INVALID_ENDPOINT_IDS', '同一路径只能选择一种请求方法，未发起上传。');
  }
  const projected = project({ baseline: options.expectedBaseline, currentScan: scan.endpoints, completeness: scan.complete });
  const partialCount = selection.filter(endpoint => incompleteSections(endpoint).length).length;
  if (partialCount && !scan.sourceComplete) return fail('SOURCE_INCOMPLETE', '部分源码不可读取，无法安全确认接口。');
  // Fallback is not permission to bypass independent route or remote-identity checks.
  if (requested.some((id) => {
    const item = projected.byId.get(id);
    if (item?.state !== 'uncertain') return false;
    return !(scan.sourceComplete && options.expectedBaseline && item.reviewable && options.reviewedIds?.has(id));
  })) {
    return fail('UNCERTAIN_ENDPOINT', '所选接口无法唯一确认，请核对路由和契约后再同步。');
  }
  const title = args.title?.trim() || scan.projectTitle || '接口文档';
  const version = args.version?.trim() || '1.0.0';
  const batchSize = Number.isSafeInteger(options.batchSize) && options.batchSize > 0 ? options.batchSize : BATCH_SIZE;
  const batches = chunk(selection, batchSize);
  const settings = uploadOptions(args, config);

  const documents = [];
  try {
    // All batches target one API, so normalized path templates must agree across documents.
    const folders = dryRun && !settings.targetEndpointFolderId ? options.folders : undefined;
    const documentOptions = { title, version, folders, templates: new Map() };
    for (const batch of batches) documents.push(generateOpenApi(batch, documentOptions));
  } catch (error) {
    return fail('INVALID_OPENAPI', '无法生成 OpenAPI 文档。', { errors: [error.message] });
  }
  for (const [index, generated] of documents.entries()) {
    const validation = validateOpenApi(generated.document);
    if (!validation.valid) {
      return fail('INVALID_OPENAPI', '第 ' + (index + 1) + ' 批文档未通过 OpenAPI 3.0 校验。', {
        errors: validation.errors.slice(0, 10),
      });
    }
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      projectId: config.projectId,
      framework: scan.framework,
      endpointCount: selection.length,
      ...(partialCount && { partialCount }),
      operation: settings.endpointOverwriteBehavior,
      batches: documents.map((generated, index) => ({
        index: index + 1,
        endpointCount: batches[index].length,
        byteSize: byteSize(generated.document),
        warningCount: generated.warnings.length,
      })),
      byteSize: documents.reduce((total, generated) => total + byteSize(generated.document), 0),
    };
  }

  const target = {
    projectId: config.projectId, branchId: settings.targetBranchId, moduleId: settings.moduleId,
    targetEndpointFolderId: settings.targetEndpointFolderId, targetSchemaFolderId: settings.targetSchemaFolderId,
  };
  const identity = options.identity ?? await resolveBaselineIdentity(scan.projectRoot, { ...target, signal });
  if (TARGET_FIELDS.some((field) => identity[field] !== target[field])) {
    return fail('PLAN_CHANGED', '上传目标已变化，请重新预览。');
  }
  return withSyncLock(identity, async () => {
    const destinationConfig = { ...config, ...target };
    // Workbench commits already fetched the target export; direct tools fetch it here.
    let inventory = options.inventory, index;
    if (options.inventoryReader) {
      try {
        ({ inventory, index } = await readIndexedInventory(options.inventoryReader, destinationConfig, options.storageHome, signal));
      } catch { signal?.throwIfAborted(); inventory = undefined; }
    }
    if (!(inventory instanceof Map)) inventory = undefined;
    const remoteCheck = inventory ? 'checked' : 'unavailable';
    if (inventory) {
      const existing = new Set(Array.from(inventory.keys(), pathFromId));
      if (selection.some(({ path, id }) => existing.has(path) && !inventory.has(id))) {
        return fail('PLAN_CHANGED', 'Apifox 已有同路径的其他请求方法，请重新扫描后选择已同步的方法。');
      }
    }
    if (partialCount) {
      try { protectDocuments(batches, documents, inventory); }
      catch { return fail('REMOTE_PRESERVE_FAILED', '无法安全保留 Apifox 中未解析的内容，本次未上传。请检查导出权限和远端定义。'); }
    }
    const { baseline } = await readBaseline(identity, { storageHome: options.storageHome, signal }).catch(() => ({}));
    signal?.throwIfAborted();
    const planned = options.destinations instanceof Map ? options.destinations : undefined;
    const folders = planned ?? options.folders;
    const recommendations = folders instanceof Map ? { folders }
      : recommendForUpload(inventory, scan, baseline, destinationConfig, index);
    let resolved;
    try {
      resolved = resolveDestinations(requested, { inventory, ...recommendations, index, config: destinationConfig, baseline,
        targetEndpointFolderId: settings.targetEndpointFolderId, overwriteBehavior: settings.endpointOverwriteBehavior, folderChoices });
    } catch (error) {
      if (error.code === 'PLAN_CHANGED') return fail(error.code, '目录选择已失效，请重新预览。');
      if (error.code === 'INVALID_TARGET') return fail(error.code, '目录选择无效，同一前缀只能记住一个目录。');
      if (error.code === 'STORAGE_ERROR') return fail(error.code, '无法准备目录规则，请检查本地存储。本次未上传。');
      throw error;
    }
    for (const [id, destination] of resolved.destinations) {
      const expected = planned?.get(id);
      if ((destination.path && !safeFolderPath(destination.path, config.accessToken))
        || (planned && (!expected || !isDeepStrictEqual(batchTarget(expected), batchTarget(destination))))) {
        return fail('PLAN_CHANGED', '目录选择已失效，请重新预览。');
      }
      // The wire format cannot distinguish a manually selected root from a fallback root.
      if (expected) resolved.destinations.set(id, expected);
    }
    if (previewFolders || (resolved.rootIds.length && args.confirmRoot !== true)) {
      // Report ledger conflicts before asking for permission. The locked check still runs on dispatch.
      const cleanId = id => cleanText(id, config.accessToken);
      try {
        validateBatch(baseline, { expected: options.expectedBaseline, ids: requested, first: true,
          verifiedRemote: options.verifiedRemote === true, presentIds: available });
      } catch (error) {
        if (!error.conflicts) throw error;
        return fail(error.code, error.message, { conflicts: error.conflicts.slice(0, ID_LIMIT).map(cleanId) });
      }
      if (previewFolders) {
        // Paths and prefixes were checked against the token by the index and the shared policy.
        const { folderEditor, rootIds, conflictIds } = resolved;
        return limitResult({ ok: true, previewFolders, projectId: config.projectId, endpointCount: requested.length,
          remoteCheck, rootIds: rootIds.map(cleanId), conflictIds: conflictIds.map(cleanId),
          ...(folderEditor && { folderEditor: { paths: folderEditor.paths,
            items: folderEditor.items.map(item => ({ ...item, id: cleanId(item.id) })) } }),
        }, { storageHome: options.storageHome, signal });
      }
      return rootConfirmationRequired(resolved, remoteCheck, config.accessToken);
    }
    const uploads = groupUploads(batches, documents, resolved.destinations, batchSize);
    const send = (opts) => upload({ identity, scan, batches: uploads, settings, signal, config: destinationConfig,
      options: { ...opts, inventory, destinations: resolved.destinations, folders: resolved.folders, remoteCheck }, count: selection.length,
      mappingUpdate: options.mappingUpdate ?? resolved.mappingUpdate });
    // The publisher owns its journal and needs the original conflict IDs. Only tool output is clipped.
    if (options.operationId) return send(options);
    const limit = result => {
      if (result.conflicts) result.conflicts = result.conflicts.map(id => cleanText(id, config.accessToken));
      return limitResult(result, { storageHome: options.storageHome, signal: bindingSignal });
    };
    if (!options.history || !options.sessionId) return limit(await send(options));
    const op = await options.history.begin({ sessionId: options.sessionId, scopeKey: identity.key,
      kind: requested.every((id) => baseline?.attempts[id]) ? 'retry' : 'sync', token: config.accessToken,
      target: { ...target, projectName: config.projectName, branchName: identity.branch },
      items: selection.map((endpoint) => {
        const fingerprintBefore = baseline?.confirmations[endpoint.id]?.fingerprint;
        return { endpointId: endpoint.id, action: fingerprintBefore ? 'update' : 'create',
          underlyingKind: fingerprintBefore ? 'modified' : 'added', fingerprintBefore,
          destination: resolved.destinations.get(endpoint.id),
          fingerprintAfter: fingerprintEndpoint(endpoint).fingerprint };
      }),
    });
    try {
      let folderChecks;
      const result = await send({ ...options, operationId: op.operationId,
        onFolderChecks: checks => { folderChecks = checks; return options.onFolderChecks?.(checks); },
        onDispatch: ({ endpointIds }) => op.progress({ items: endpointIds.map((endpointId) => ({ endpointId, result: 'uncertain' })) }),
        onBatch: ({ succeeded, failed, code }) => op.progress({ items: [
          ...succeeded.map((endpointId) => ({ endpointId, result: 'success' })),
          ...failed.map((endpointId) => ({ endpointId, result: isUnknownAttempt({ code }) ? 'uncertain' : 'failed', code })),
        ] }),
      });
      const saved = await op.finish({ code: result.code, folderChecks });
      return limit({ ...result, operationId: op.operationId, ...(!saved && { historyWarning: true }) });
    } catch (error) {
      await op.finish({ cancelled: signal?.aborted, code: signal?.aborted ? 'CANCELLED' : 'SYNC_FAILED' });
      throw error;
    }
  });
}

export async function withSyncLock(identity, work) {
  if (isSyncBusy(identity)) return fail('SYNC_BUSY', '该目标正在同步，请稍后再试。');
  activeUploads.set(identity.key, null);
  try {
    return await work();
  } finally {
    activeUploads.delete(identity.key);
  }
}

async function upload({ identity, scan, batches, settings, signal, config, options, count, mappingUpdate }) {
  const { storageHome, beforeBatch, onBatch, expectedBaseline, bindingSignal, checkBinding } = options;
  const ledger = { identity, scan, storageHome, checkBinding, operationId: options.operationId };
  const allIds = batches.flatMap(({ endpoints }) => endpoints.map(({ id }) => id));
  const presentIds = new Set(scan.endpoints.map(({ id }) => id));
  const verifiedRemote = options.verifiedRemote === true && allIds.length === 1;
  const { projectId } = config;
  const client = createApifoxClient({
    token: config.accessToken, baseUrl: options.baseUrl, fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs,
  });
  const counters = counterObject();
  const errors = [];
  const batchResults = [];
  const successes = [];
  let failedCount = 0, code, settled, conflicts;
  for (const [i, { endpoints: batch, document, target }] of batches.entries()) {
    signal?.throwIfAborted();
    const index = i + 1;
    const entries = batch.map((endpoint) => {
      const entry = { id: endpoint.id, ...fingerprintEndpoint(endpoint) };
      const folderPath = options.folders?.get(endpoint.id)?.path;
      if (folderPath) entry.folderPath = folderPath;
      if (endpoint.reviewable) entry.reviewDigest = reviewDigest(endpoint, entry.contract);
      if (partialSections(endpoint).length) entry.completeness = endpoint.completeness;
      return entry;
    });
    const ids = entries.map(({ id }) => id);
    try {
      if (i > 0) await recheckBatch(batch, options, config, signal);
      await beforeBatch?.({ index, batchCount: batches.length, endpointIds: [...ids] });
    } catch (error) {
      signal?.throwIfAborted();
      code = error?.code ?? 'PLAN_CHANGED';
      errors.push({ batch: index, code, message: '发送前检查未通过，已停止上传。' });
      break;
    }
    // 发送前持久化未确认状态，进程中断后也不能自动重发。
    try {
      settled = await recordBatch(ledger, entries, UNKNOWN, signal, {
        expected: expectedBaseline, ids: i === 0 ? allIds : ids, first: i === 0, verifiedRemote, presentIds,
      });
    } catch (error) {
      signal?.throwIfAborted();
      code = ['BASELINE_LIMIT', 'PLAN_CHANGED', UNKNOWN].includes(error?.code) ? error.code : 'LEDGER_WRITE_FAILED';
      conflicts = error?.conflicts;
      errors.push({ batch: index, code, message: conflicts ? error.message : '无法保存上传记录，本批未发送。' });
      break;
    }
    signal?.throwIfAborted();
    await options.onDispatch?.({ endpointIds: ids });
    signal?.throwIfAborted();
    const response = await sendBatch(client, {
      projectId, document, options: settings, signal,
    }, ids.length);
    bindingSignal?.throwIfAborted();
    if (response.counters) mergeCounters(counters, response.counters);
    options.onResponse?.();
    for (const error of response.errors) errors.push({ batch: index, ...error });
    let batchCode = response.code;
    // 普通取消仍结算已返回的批次。换绑时在等锁和原子替换前检查绑定信号，保留发送前的未确认记录。
    if (batchCode !== UNKNOWN) {
      try {
        settled = await recordBatch(ledger, entries, batchCode, bindingSignal);
      } catch (error) {
        bindingSignal?.throwIfAborted();
        if (error?.code === 'PLAN_CHANGED') throw error;
        batchCode = 'LEDGER_WRITE_FAILED';
        errors.push({ batch: index, code: batchCode, message: '上传后本地结算失败，请先核对远端结果。' });
      }
    }
    bindingSignal?.throwIfAborted();
    batchResults.push({
      index, target, endpointCount: ids.length, ok: !batchCode, counters: response.counters,
      ...(batchCode && { code: batchCode }), errorCount: Math.max(Number(Boolean(batchCode)), response.errors.length),
    });
    if (batchCode) failedCount += ids.length;
    else for (const endpointId of ids) {
      successes.push({ endpointId, result: 'success', destination: options.destinations.get(endpointId) });
    }
    await onBatch?.({ succeeded: batchCode ? [] : ids, failed: batchCode ? ids : [], code: batchCode });
    signal?.throwIfAborted();
    if (batchCode) {
      code = batchCode;
      if (!['IMPORT_FAILED', 'IMPORT_IGNORED'].includes(batchCode)) break;
    }
  }
  const succeededCount = successes.length;
  const skippedCount = count - succeededCount - failedCount;
  const complete = scan.sourceComplete && scan.complete && (!settled?.meta.initialized || scanScope(scan, config) === settled.meta.scanScope);
  const counts = settled && summarize(settled, scan.endpoints, complete);
  const result = {
    ok: !code && succeededCount === count, ...(code && { code }),
    dryRun: false, projectId, framework: scan.framework, endpointCount: count,
    remoteCheck: options.remoteCheck, operation: settings.endpointOverwriteBehavior, counters, batches: batchResults,
    succeededCount, failedCount, skippedCount, errors: errors.slice(0, ERROR_LIMIT),
    ...(conflicts && { conflicts: conflicts.slice(0, ID_LIMIT), ...(conflicts.length > ID_LIMIT && { truncated: true }) }),
    counts, baseline: { updated: succeededCount },
    ...(skippedCount && { warnings: ['已停止发送，剩余 ' + skippedCount + ' 个接口未上传。'] }),
    ...(errors.length > ERROR_LIMIT && { truncated: true }),
  };
  if (result.ok && mappingUpdate) {
    checkBinding?.();
    if (!persistMappingUpdate(storageHome, config, mappingUpdate)) result.mappingWarning = true;
  }
  if (successes.length) {
    // Read-back is diagnostic only. Neither an export nor its progress callbacks can undo a write.
    try { await options.onCheckingFolders?.(); } catch { /* Progress is best effort. */ }
    try {
      const checks = await checkFolders(successes, config, signal, options.folderReader ?? options.inventoryReader);
      if (checks) {
        result.folderCheck = checks.summary;
        await options.onFolderChecks?.(checks);
      }
    } catch { /* Keep the settled upload outcome. */ }
  }
  return result;
}

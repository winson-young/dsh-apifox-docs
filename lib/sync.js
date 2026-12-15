import { ApifoxError, counterObject, createApifoxClient } from './apifox-client.js';
import { withBaseline } from './baseline.js';
import { fingerprintEndpoint } from './fingerprint.js';
import { generateOpenApi } from './openapi.js';
import { validateOpenApi } from './openapi-validate.js';
import { writeResultFile } from './preview-file.js';
import { resolveBaselineIdentity } from './project-identity.js';
import { runScan } from './scan.js';

const OUTPUT_LIMIT = 4096;
const BATCH_SIZE = 50;
const ERROR_LIMIT = 20;
const ID_LIMIT = 50;
const OVERWRITE = ['AUTO_MERGE', 'OVERWRITE_EXISTING', 'KEEP_EXISTING', 'CREATE_NEW'];
const FATAL = ['AUTH_FAILED', 'PROJECT_NOT_FOUND', 'INVALID_DOCUMENT'];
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
    result.file = await writeResultFile(JSON.stringify(result, null, 2) + '\n', {
      storageHome, signal, directory: 'sync', prefix: 'result',
    });
  } catch {
    signal?.throwIfAborted();
    result.exportWarning = '未能写入完整同步报告。';
  }
  result.truncated = true;
  result.batches = result.batches.slice(0, 5);
  while (result.errors.length > 1 && Buffer.byteLength(JSON.stringify(result)) > OUTPUT_LIMIT) result.errors.pop();
  while (result.batches.length > 1 && Buffer.byteLength(JSON.stringify(result)) > OUTPUT_LIMIT) result.batches.pop();
  return result;
}

function summarizeBaseline(updated, pending, missing) {
  return { updated, pending, ...(missing ? { missing: true } : {}) };
}

async function updateBaseline({ scan, config, selection, succeeded, failedIds, options, signal }) {
  const summary = summarizeBaseline(0, 0, false);
  try {
    const identity = await resolveBaselineIdentity(scan.projectRoot, {
      projectId: config.projectId, branchId: config.branchId, signal,
    });
    await withBaseline(identity, { storageHome: options.storageHome, signal }, async ({ baseline, save }) => {
      if (!baseline) {
        summary.missing = true;
        return;
      }
      const now = new Date().toISOString();
      const next = { ...baseline, updatedAt: now, endpoints: { ...baseline.endpoints } };
      let updated = 0;
      let pending = 0;
      for (const endpoint of selection) {
        const entry = next.endpoints[endpoint.id];
        if (succeeded.has(endpoint.id) && (entry || endpoint.confidence === 'certain')) {
          next.endpoints[endpoint.id] = {
            ...fingerprintEndpoint(endpoint), status: 'synced', source: endpoint.source,
            confidence: endpoint.confidence, syncedAt: now,
          };
          updated++;
        } else if (entry && failedIds.has(endpoint.id) && entry.status !== 'ignored') {
          next.endpoints[endpoint.id] = { ...entry, status: 'pending' };
          pending++;
        }
      }
      if (updated || pending) await save(next);
      summary.updated = updated;
      summary.pending = pending;
    });
  } catch (error) {
    signal?.throwIfAborted();
    summary.warning = '上传已完成，但未能更新本地基线：' + (error?.message ?? '未知错误');
  }
  return summary;
}

export async function runSync(args, config, exec, options = {}) {
  const signal = exec?.signal;
  signal?.throwIfAborted();
  if (!config.enabled) return DISABLED;
  const { endpointIds, confirm, dryRun = false } = args;
  if (confirm !== true) return fail('CONFIRM_REQUIRED', '同步必须显式确认：请传入 confirm=true。');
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
  if (!Number.isSafeInteger(config.projectId) || config.projectId <= 0) {
    return fail('CONFIG_MISSING', '请先在插件设置中填写 Apifox 项目 ID。');
  }
  if (!config.accessToken) {
    return fail('CONFIG_MISSING', '请先配置 Apifox 访问令牌（设置页或 APIFOX_ACCESS_TOKEN）。');
  }

  let scan;
  try {
    scan = await runScan(args, config, exec, { withProjectTitle: true, withBaselineCoverage: true });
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
      unknownEndpointIds: unknown.slice(0, ID_LIMIT),
    });
    if (unknown.length > ID_LIMIT) result.truncated = true;
    return result;
  }
  const selection = requested.map((id) => available.get(id));
  const title = args.title?.trim() || scan.projectTitle || '接口文档';
  const version = args.version?.trim() || '1.0.0';
  const batchSize = Number.isSafeInteger(options.batchSize) && options.batchSize > 0 ? options.batchSize : BATCH_SIZE;
  const batches = chunk(selection, batchSize);

  const documents = [];
  try {
    for (const batch of batches) documents.push(generateOpenApi(batch, { title, version }));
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
      operation: uploadOptions(args, config).endpointOverwriteBehavior,
      batches: documents.map((generated, index) => ({
        index: index + 1,
        endpointCount: batches[index].length,
        byteSize: byteSize(generated.document),
        warningCount: generated.warnings.length,
      })),
      byteSize: documents.reduce((total, generated) => total + byteSize(generated.document), 0),
    };
  }

  const client = createApifoxClient({
    token: config.accessToken,
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.wait ? { wait: options.wait } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  const settings = uploadOptions(args, config);
  const counters = counterObject();
  const errors = [];
  const batchResults = [];
  const succeeded = new Set();
  const failedIds = new Set();
  let fatalError = null;
  let sent = 0;

  for (const [index, batch] of batches.entries()) {
    signal?.throwIfAborted();
    if (fatalError) break;
    sent++;
    try {
      const result = await client.importOpenApi({
        projectId: config.projectId, document: documents[index].document, options: settings, signal,
      });
      mergeCounters(counters, result.counters);
      const clean = result.errors.length === 0
        && result.counters.endpointFailed === 0 && result.counters.endpointIgnored === 0;
      for (const endpoint of batch) (clean ? succeeded : failedIds).add(endpoint.id);
      for (const error of result.errors) errors.push({ batch: index + 1, ...error });
      batchResults.push({
        index: index + 1, endpointCount: batch.length, ok: clean,
        counters: result.counters, errorCount: result.errors.length,
      });
    } catch (error) {
      signal?.throwIfAborted();
      const code = error instanceof ApifoxError ? error.code : 'UPLOAD_FAILED';
      const message = error?.message ?? '上传失败。';
      for (const endpoint of batch) failedIds.add(endpoint.id);
      batchResults.push({ index: index + 1, endpointCount: batch.length, ok: false, code, message });
      errors.push({ batch: index + 1, code, message });
      if (error instanceof ApifoxError && FATAL.includes(error.code)) {
        fatalError = error;
        break;
      }
    }
  }

  const skipped = batches.length - sent;
  const baseline = await updateBaseline({
    scan, config, selection, succeeded, failedIds, options, signal,
  });
  const warnings = [];
  if (fatalError) {
    const uploaded = batches.slice(0, sent).reduce((total, batch) => total + batch.length, 0);
    warnings.push('遇到不可重试错误，剩余 ' + skipped + ' 批共 ' + (selection.length - uploaded) + ' 个接口未上传。');
  } else if (skipped > 0) {
    warnings.push('有 ' + skipped + ' 批未上传。');
  }
  if (baseline.missing) warnings.push('本地基线不存在，未更新同步状态；建议先运行 apifox_docs_diff。');
  if (baseline.warning) warnings.push(baseline.warning);
  if (!succeeded.size && errors.length) warnings.push('没有任何接口确认写入 Apifox，本地基线保持原状。');

  const completed = succeeded.size;
  const ok = !fatalError && skipped === 0 && errors.length === 0
    && counters.endpointFailed === 0 && counters.endpointIgnored === 0 && completed === selection.length;

  const result = {
    ok,
    dryRun: false,
    projectId: config.projectId,
    framework: scan.framework,
    endpointCount: selection.length,
    operation: settings.endpointOverwriteBehavior,
    counters,
    batches: batchResults,
    errors: errors.slice(0, ERROR_LIMIT),
    baseline: summarizeBaseline(baseline.updated, baseline.pending, baseline.missing),
    ...(baseline.warning ? { baselineWarning: baseline.warning } : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(errors.length > ERROR_LIMIT ? { truncated: true } : {}),
  };
  return limitResult(result, { storageHome: options.storageHome, signal });
}

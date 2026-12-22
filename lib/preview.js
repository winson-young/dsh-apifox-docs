import { generateOpenApi } from './openapi.js';
import { validateOpenApi } from './openapi-validate.js';
import { saveReport } from './reports.js';
import { runScan } from './scan.js';

const OUTPUT_LIMIT = 4096;
const METADATA_LIMIT = 512;

function summaryText(target, key) {
  const value = target[key];
  if (Buffer.byteLength(JSON.stringify(value)) <= METADATA_LIMIT) return;
  let remaining = METADATA_LIMIT - Buffer.byteLength(JSON.stringify('…'));
  let prefix = '';
  for (const char of value) {
    remaining -= Buffer.byteLength(JSON.stringify(char)) - 2;
    if (remaining < 0) break;
    prefix += char;
  }
  target[key] = prefix + '…';
  target.truncated = true;
}

function boundedList(result, key, entries, budget = OUTPUT_LIMIT) {
  result[key] = [];
  for (const entry of entries) {
    result[key].push(entry);
    if (Buffer.byteLength(JSON.stringify(result)) > budget) {
      result[key].pop();
      result.truncated = true;
      break;
    }
  }
}

function failure(code, message, key, entries) {
  const result = { ok: false, code, message };
  if (entries) boundedList(result, key, entries, OUTPUT_LIMIT - 32);
  return result;
}

function countSchemaFields(schema) {
  if (!schema) return 0;
  const properties = Object.values(schema.properties ?? {});
  const children = [schema.items, schema.additionalProperties, schema.not,
    ...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
  return properties.length + properties.concat(children).reduce((total, child) => total + countSchemaFields(child), 0);
}

function countContentFields(content) {
  return Object.values(content ?? {}).reduce((total, media) => total + countSchemaFields(media.schema), 0);
}

export function countFields(document) {
  let total = 0;
  for (const methods of Object.values(document.paths)) {
    for (const operation of Object.values(methods)) {
      for (const param of operation.parameters ?? []) total += 1 + countSchemaFields(param.schema);
      total += countContentFields(operation.requestBody?.content);
      for (const response of Object.values(operation.responses)) total += countContentFields(response.content);
    }
  }
  return total;
}

export async function runPreview(args, config, exec, { storageHome } = {}) {
  const signal = exec?.signal;
  signal?.throwIfAborted();
  if (!config.enabled) return failure('DISABLED', 'Apifox 文档插件已停用。');
  const { endpointIds, output = 'summary' } = args;
  if (output !== 'summary' && output !== 'sqlite') {
    return failure('INVALID_PREVIEW_OPTIONS', 'output 必须是 summary 或 sqlite。');
  }
  if (!Array.isArray(endpointIds) || endpointIds.length === 0
    || endpointIds.some((id) => typeof id !== 'string' || !id.trim())) {
    return failure('INVALID_ENDPOINT_IDS', 'endpointIds 必须包含至少一个非空接口 ID。');
  }
  for (const key of ['title', 'version']) {
    if (args[key] !== undefined && (typeof args[key] !== 'string' || !args[key].trim() || Buffer.byteLength(args[key]) > 512)) {
      return failure('INVALID_PREVIEW_OPTIONS', key + ' 必须是长度不超过 512 字节的非空字符串。');
    }
  }

  let scan;
  try {
    scan = await runScan(args, config, exec, { withProjectTitle: true });
  } catch (error) {
    signal?.throwIfAborted();
    return failure('SCAN_FAILED', error.code ? '无法访问扫描目录（' + error.code + '）。' : error.message);
  }
  const available = new Map(scan.endpoints.map((endpoint) => [endpoint.id, endpoint]));
  if (!available.size) return failure('NO_ENDPOINTS', '本次扫描没有找到可预览的接口。', 'diagnostics', scan.diagnostics);
  const requested = [...new Set(endpointIds)];
  const unknown = requested.filter((id) => !available.has(id));
  if (unknown.length) return failure('INVALID_ENDPOINT_IDS', '本次扫描未找到指定接口。', 'unknownEndpointIds', unknown);
  const selection = requested.map((id) => available.get(id));

  let document;
  let warnings;
  try {
    ({ document, warnings } = generateOpenApi(selection, {
      title: args.title?.trim() ?? scan.projectTitle,
      version: args.version?.trim() ?? '1.0.0',
    }));
  } catch (error) {
    return failure('INVALID_OPENAPI', '无法生成 OpenAPI 文档。', 'errors', [error.message]);
  }
  const validation = validateOpenApi(document);
  if (!validation.valid) return failure('INVALID_OPENAPI', '生成的文档未通过 OpenAPI 3.0 校验。', 'errors', validation.errors);
  const json = JSON.stringify(document, null, 2) + '\n';
  const paths = Object.keys(document.paths);
  const uncertain = selection.filter((endpoint) => endpoint.confidence === 'uncertain').map((endpoint) => endpoint.id).sort();
  const result = {
    ok: true,
    output,
    openapi: document.openapi,
    title: document.info.title,
    version: document.info.version,
    framework: scan.framework,
    complete: scan.complete,
    summary: {
      pathCount: paths.length,
      endpointCount: selection.length,
      fieldCount: countFields(document),
      byteSize: Buffer.byteLength(json),
      uncertainCount: uncertain.length,
      warningCount: warnings.length,
      diagnosticCount: scan.diagnostics.length,
    },
    validation: { valid: true },
  };
  // Keep the original metadata in the OpenAPI document.
  summaryText(result, 'title');
  summaryText(result, 'version');
  if (output === 'sqlite') {
    try {
      result.report = saveReport('preview', json, { storageHome, signal });
    } catch {
      signal?.throwIfAborted();
      return failure('WRITE_FAILED', '无法将 OpenAPI 预览保存到本地数据库。');
    }
  }

  boundedList(result, 'paths', paths, 1550);
  boundedList(result, 'uncertainEndpointIds', uncertain, 2200);
  boundedList(result, 'warnings', warnings, 3100);
  boundedList(result, 'diagnostics', scan.diagnostics, OUTPUT_LIMIT - 32);
  return result;
}

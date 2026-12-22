import { incompleteResponse } from '../partial-contract.js';
import { isGlobalAuthorization } from '../normalize.js';

// Only transfer documented scan fields. Internal parser data, extensions and raw source stay on the host.
const sensitive = /password|passwd|secret|token|authorization|cookie|api[-_]?key|private[-_]?key/i;
const masked = '[redacted]';
const scalarKeys = ['type', 'title', 'description', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties', 'format',
  'pattern', 'readOnly', 'writeOnly', 'nullable', 'deprecated', 'uniqueItems'];

export function cleanText(value, token) {
  if (typeof value !== 'string') return '';
  const text = token ? value.replaceAll(token, masked) : value;
  return text.replace(/\baf_[\w.-]+/gi, masked).replace(/\b(?:bearer|basic)\s+[^\s,;]+/gi, masked)
    .replace(/(?:password|passwd|secret|token|authorization|cookie|api[-_]?key)["']?\s*[:=]\s*[^\r\n]+/gi, masked);
}

export function sourceRef(source, token) {
  if (typeof source?.file !== 'string' || !Number.isSafeInteger(source.line) || source.line < 1) return;
  const file = source.file.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!file || file.length > 4096 || /[:\p{Cc}]/u.test(file) || file.split('/').some((part) => !part || part === '..' || part === '.')) return;
  if (cleanText(file, token) !== file) return;
  return { file, line: source.line };
}

export function currentContract(endpoint, token) {
  if (!endpoint) return null;
  const text = (value) => cleanText(value, token);
  const scalar = (value) => typeof value === 'string' ? text(value) : value;
  const pick = (record, keys) => Object.fromEntries(keys.flatMap((key) => {
    const value = record[key];
    return typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value) ? [[key, scalar(value)]] : [];
  }));
  function data(value, depth = 0) {
    if (!value || typeof value !== 'object') return scalar(value);
    if (depth >= 64) return masked;
    if (Array.isArray(value)) return value.map((item) => data(item, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [text(key), sensitive.test(key) ? masked : data(item, depth + 1)]));
  }
  function examples(record, hide) {
    return Object.fromEntries(['enum', 'default', 'example'].filter((key) => Object.hasOwn(record, key))
      .map((key) => [key, hide ? (key === 'enum' ? [masked] : masked) : data(record[key])]));
  }
  function schema(input, hide = false, depth = 0) {
    if (typeof input === 'boolean') return input;
    if (!input || depth >= 64) return {};
    const child = (item) => schema(item, hide, depth + 1);
    const result = { ...pick(input, scalarKeys), ...examples(input, hide) };
    if (Array.isArray(input.required)) result.required = input.required.map(text);
    if (input.properties) result.properties = Object.fromEntries(Object.entries(input.properties).map(([name, value]) =>
      [text(name), schema(value, hide || sensitive.test(name), depth + 1)]));
    for (const key of ['items', 'additionalProperties', 'not']) if (input[key] !== undefined) result[key] = child(input[key]);
    for (const key of ['oneOf', 'allOf', 'anyOf']) if (Array.isArray(input[key])) result[key] = input[key].map(child);
    return result;
  }
  function descriptor(record) {
    const hide = sensitive.test(record.name);
    return { ...pick(record, ['name', 'in', 'status', 'contentType', 'description', 'required']), ...examples(record, hide),
      ...(record.schema !== undefined && { schema: schema(record.schema, hide) }) };
  }
  return { ...pick(endpoint, ['id', 'method', 'path', 'name', 'summary', 'description']),
    ...(Array.isArray(endpoint.tags) && { tags: endpoint.tags.map(text) }),
    ...(endpoint.completeness && { completeness: {
      params: completeness(endpoint.completeness.params), requestBody: completeness(endpoint.completeness.requestBody),
      responses: completeness(endpoint.completeness.responses),
    } }),
    params: (endpoint.params ?? []).filter(param => !isGlobalAuthorization(param)).map(descriptor),
    ...(endpoint.requestBody && { requestBody: descriptor(endpoint.requestBody) }),
    responses: incompleteResponse(endpoint) ? [] : (endpoint.responses ?? []).map(descriptor) };
}

function completeness(value) {
  return value === 'complete' || value === 'partial' ? value : 'unknown';
}

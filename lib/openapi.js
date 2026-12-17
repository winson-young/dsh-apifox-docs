import { createHash } from 'node:crypto';
import { normalizeRoutePath } from './normalize.js';

const METHODS = new Set(['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH', 'TRACE']);
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const PARAMETER_LOCATIONS = new Set(['path', 'query', 'header', 'cookie']);
const SCHEMA_TYPES = new Set(['string', 'integer', 'number', 'boolean', 'array', 'object', 'null']);
const MAX_DEPTH = 64;
const INVALID_JSON = Symbol('invalid JSON value');
const compare = (a, b) => a < b ? -1 : Number(a > b);
const isString = (value) => typeof value === 'string';
const isBoolean = (value) => typeof value === 'boolean';
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isRecord = (value) => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const schemaFields = new Map([
  ...['title', 'description', 'format', 'pattern'].map((key) => [key, isString]),
  ...['nullable', 'uniqueItems', 'readOnly', 'writeOnly', 'deprecated'].map((key) => [key, isBoolean]),
  ...['minimum', 'maximum'].map((key) => [key, Number.isFinite]),
  ...['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties'].map((key) => [key, isCount]),
  ['multipleOf', (value) => Number.isFinite(value) && value > 0],
]);
const MEDIA_TYPE = /^[\w!#$%&'*+.^\x60|~-]+\/[\w!#$%&'*+.^\x60|~-]+(?:[ \t]*;[^\r\n\u0000-\u001f\u007f]+)*$/;

// Clone JSON as data, without invoking input accessors or toJSON methods.
function cloneJson(value, depth = 0, ancestors = new Set()) {
  if (value === null || isString(value) || isBoolean(value) || Number.isFinite(value)) return value;
  if (depth >= MAX_DEPTH || ancestors.has(value) || (!Array.isArray(value) && !isRecord(value))) {
    return INVALID_JSON;
  }
  ancestors.add(value);
  try {
    const array = Array.isArray(value);
    const keys = array ? Array.from({ length: value.length }, (_, index) => String(index)) : Object.keys(value).sort();
    const entries = [];
    for (const key of keys) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      const copy = cloneJson(property?.value, depth + 1, ancestors);
      if (copy === INVALID_JSON) return INVALID_JSON;
      entries.push([key, copy]);
    }
    return array ? entries.map(([, item]) => item) : Object.fromEntries(entries);
  } finally {
    ancestors.delete(value);
  }
}

function addJson(target, key, value, warn, label) {
  if (value === undefined) return;
  const copy = cloneJson(value);
  if (copy === INVALID_JSON) warn('INVALID_JSON_VALUE', label + '无法表示为 JSON，已省略。');
  else Object.defineProperty(target, key, { value: copy, enumerable: true, configurable: true, writable: true });
}

function applyExclusiveBound(source, target, bound, exclusive, stricter, warn) {
  const value = source[exclusive];
  if (value === undefined) return;
  // The scanner also emits numeric exclusive bounds, which OpenAPI 3.0 expresses as two fields.
  if (Number.isFinite(value)) {
    if (target[bound] === undefined || stricter(value, target[bound])) {
      target[bound] = value;
      target[exclusive] = true;
    }
  } else if (value === false || (value === true && target[bound] !== undefined)) {
    target[exclusive] = value;
  } else {
    warn(exclusive + ' 缺少有效的排他边界，已省略。');
  }
}

function convertSchema(root, warn, rootLabel) {
  const ancestors = new Set();
  let invalidCount = 0;

  function convert(source, label, depth) {
    const invalid = (message) => {
      invalidCount++;
      warn('INVALID_SCHEMA', label + '的 schema ' + message);
    };
    if (!isRecord(source) || depth >= MAX_DEPTH || ancestors.has(source)) {
      invalid('无法转换（格式无效、过深或循环引用），已使用不限制类型的 schema。');
      return {};
    }
    ancestors.add(source);
    try {
      const target = {};
      const knownType = SCHEMA_TYPES.has(source.type);
      if (knownType) target.type = source.type;
      for (const key of Object.keys(source).sort()) {
        const value = source[key];
        if (value === undefined) continue;
        if (schemaFields.has(key)) {
          if (schemaFields.get(key)(value)) target[key] = value;
          else invalid(key + ' 的值无效，已省略。');
          continue;
        }
        const child = (node, name) => convert(node, label + '/' + name, depth + 1);
        switch (key) {
          case 'type':
            if (!knownType) invalid('type 无效，已省略。');
            break;
          case 'items':
            target.items = child(value, key);
            break;
          case 'properties':
            if (!isRecord(value)) invalid('properties 格式无效，已省略。');
            else target.properties = Object.fromEntries(Object.keys(value).sort().map((name) => [name, child(value[name], name)]));
            break;
          case 'required':
            if (!Array.isArray(value) || !value.every(isString)) invalid('required 格式无效，已省略。');
            else if (value.length) target.required = [...new Set(value)].sort();
            break;
          case 'additionalProperties':
            if (isBoolean(value) || isRecord(value)) target[key] = isBoolean(value) ? value : child(value, key);
            else invalid(key + ' 格式无效，已省略。');
            break;
          case 'not': {
            const before = invalidCount;
            const converted = child(value, key);
            if (invalidCount === before) target[key] = converted;
            break;
          }
          case 'allOf':
          case 'anyOf':
          case 'oneOf': {
            if (!Array.isArray(value) || !value.length) {
              invalid(key + ' 必须是非空 schema 数组，已省略。');
              break;
            }
            const before = invalidCount;
            const converted = Array.from(value, (item, index) => child(item, key + '/' + index));
            if (key !== 'oneOf' || invalidCount === before) target[key] = converted;
            break;
          }
          case 'enum': {
            const copy = cloneJson(value);
            if (!Array.isArray(copy) || !copy.length) invalid('enum 格式无效，已省略。');
            else target.enum = copy;
            break;
          }
          case 'exclusiveMinimum':
          case 'exclusiveMaximum':
            break;
          case 'raw':
            addJson(target, 'x-dsh-raw', value, warn, label + '的原始表达');
            break;
          case 'default':
          case 'example':
            addJson(target, key, value, warn, label + '的 ' + key);
            break;
          default:
            if (key.startsWith('x-')) addJson(target, key, value, warn, label + '的 ' + key);
            else invalid(key + ' 不属于支持的 OpenAPI 3.0 schema 字段，已省略。');
        }
      }
      applyExclusiveBound(source, target, 'minimum', 'exclusiveMinimum', (a, b) => a >= b, invalid);
      applyExclusiveBound(source, target, 'maximum', 'exclusiveMaximum', (a, b) => a <= b, invalid);
      if (target.type === 'array' && target.items === undefined) target.items = {};
      if (target.type === 'null') {
        // OpenAPI 3.0 has no null type. A nullable scalar restricted to [null] matches only null.
        if (target.enum && !target.enum.includes(null)) target.not = {};
        target.type = 'string';
        target.nullable = true;
        target.enum = [null];
      } else if (!knownType && target.nullable !== undefined) {
        if (target.nullable) invalid('nullable 缺少同级 type，已省略这一无效约束。');
        delete target.nullable;
      }
      return target;
    } finally {
      ancestors.delete(source);
    }
  }

  return convert(root, rootLabel, 0);
}

function parameters(descriptors, pathParameters, warn, fail) {
  if (!Array.isArray(descriptors)) fail('params 必须为数组。');
  const expected = new Map(pathParameters.map((parameter) => [parameter.name, parameter]));
  const found = new Map();
  for (const raw of descriptors) {
    if (!isRecord(raw) || !PARAMETER_LOCATIONS.has(raw.in) || !isString(raw.name) || !raw.name.trim()) {
      fail('发现缺少有效位置或名称的参数。');
    }
    const { in: where, name } = raw;
    const parameter = { name, in: where, required: raw.required === true };
    const label = where + ' 参数「' + name + '」';
    if (where === 'path') {
      if (!expected.has(name)) fail(label + '未在路径中声明。');
      if (raw.required === false || !expected.get(name).required) parameter['x-dsh-required'] = false;
      parameter.required = true;
    }
    parameter.schema = convertSchema(raw.schema, warn, label);
    if (isString(raw.description)) parameter.description = raw.description;
    addJson(parameter, 'example', raw.example, warn, label + '的示例');
    const key = where + ':' + (where === 'header' ? name.toLowerCase() : name);
    const existing = found.get(key);
    if (existing) {
      // Header names are case-insensitive. Use a fixed casing choice for equivalent duplicates.
      if (JSON.stringify({ ...existing, name: key }) !== JSON.stringify({ ...parameter, name: key })) {
        fail('参数「' + key + '」重复且定义冲突。');
      }
      warn('DUPLICATE_PARAMETER', '参数「' + key + '」的等价重复定义已去重。');
      if (compare(existing.name, name) <= 0) continue;
    }
    found.set(key, parameter);
  }
  for (const parameter of pathParameters) {
    const key = 'path:' + parameter.name;
    if (!found.has(key)) {
      warn('MISSING_PATH_PARAMETER', '路径参数「' + parameter.name + '」缺少扫描描述，已根据路径模板补全。');
      found.set(key, {
        name: parameter.name, in: 'path', required: true,
        ...(!parameter.required && { 'x-dsh-required': false }), schema: {},
      });
    }
  }
  const sorted = [...found].sort(([a], [b]) => compare(a, b)).map(([, value]) => value);
  for (const parameter of sorted) {
    if (parameter['x-dsh-required'] === false) {
      warn('OPTIONAL_PATH_PARAMETER', '路径参数「' + parameter.name + '」在源码中可选，已按 OpenAPI 3.0 标为必填。');
    }
  }
  return sorted;
}

function mediaType(value) {
  return isString(value) && MEDIA_TYPE.test(value.trim()) ? value.trim() : undefined;
}

function requestBody(descriptor, warn) {
  const type = mediaType(descriptor?.contentType);
  if (!type) {
    warn('INVALID_REQUEST_CONTENT_TYPE', '请求体缺少有效的媒体类型，已省略请求体。');
    return undefined;
  }
  return {
    required: descriptor.required === true,
    content: { [type]: { schema: convertSchema(descriptor.schema, warn, '请求体') } },
  };
}

function responseStatus(value) {
  const key = isString(value) ? value.trim().toUpperCase() : Number.isInteger(value) ? String(value) : '';
  if (/^[1-5](?:\d{2}|XX)$/.test(key)) return key;
  return key === 'DEFAULT' ? 'default' : undefined;
}

function responses(descriptors, warn, fail) {
  if (!Array.isArray(descriptors)) fail('responses 必须为数组。');
  const groups = new Map();
  let unknownStatus = !descriptors.length;
  for (const descriptor of descriptors) {
    if (!isRecord(descriptor)) fail('发现无效的响应描述。');
    const status = responseStatus(descriptor.status);
    unknownStatus ||= status === undefined;
    const key = status ?? 'default';
    if (!groups.has(key)) groups.set(key, { descriptions: new Set(), media: new Map() });
    const group = groups.get(key);
    if (isString(descriptor.description) && descriptor.description) group.descriptions.add(descriptor.description);
    // PHP response analysis adds a schema only for returns it identifies as JSON.
    // Generic responses have neither a known schema nor an implicit media type.
    const type = descriptor.contentType === undefined
      ? (descriptor.schema !== undefined ? 'application/json' : undefined)
      : mediaType(descriptor.contentType);
    if (!type) {
      if (descriptor.contentType !== undefined) warn('INVALID_RESPONSE_CONTENT_TYPE', '响应 ' + key + ' 的媒体类型无效，已省略该内容。');
      continue;
    }
    if (!group.media.has(type)) group.media.set(type, new Map());
    const schema = descriptor.schema === undefined ? undefined : convertSchema(descriptor.schema, warn, '响应 ' + key + ' ' + type);
    group.media.get(type).set(JSON.stringify(schema), schema);
  }
  if (unknownStatus) warn('UNKNOWN_RESPONSE_STATUS', '未确定的 HTTP 响应状态使用 default 表示。');
  if (!groups.size) groups.set('default', { descriptions: new Set(), media: new Map() });
  return Object.fromEntries([...groups].sort(([a], [b]) => compare(a, b)).map(([key, group]) => {
    const description = [...group.descriptions].sort().join('\n\n')
      || (key === 'default' ? '默认响应' : 'HTTP ' + key + ' 响应');
    const response = { description };
    if (group.media.size) {
      response.content = Object.fromEntries([...group.media].sort(([a], [b]) => compare(a, b)).map(([type, variants]) => {
        if (variants.has(undefined)) return [type, {}];
        const schemas = [...variants].sort(([a], [b]) => compare(a, b)).map(([, schema]) => schema);
        return [type, { schema: schemas.length === 1 ? schemas[0] : { anyOf: schemas } }];
      }));
    }
    return [key, response];
  }));
}

function operationId(method, path) {
  const readable = path.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'root';
  const hash = createHash('sha256').update(JSON.stringify([method, path])).digest('hex').slice(0, 20);
  return method.toLowerCase() + '_' + readable + '_' + hash;
}

/** Convert selected EndpointDescriptors into an OpenAPI 3.0.3 document and endpoint-scoped warnings. */
export function generateOpenApi(endpoints, { title, version, folders }) {
  if (!Array.isArray(endpoints)) throw new TypeError('endpoints 必须为数组。');
  if (!isString(title) || !title.trim() || !isString(version) || !version.trim()) {
    throw new TypeError('OpenAPI 的 title 和 version 必须为非空字符串。');
  }
  const warnings = [];
  const selected = Array.from(endpoints, (endpoint) => {
    if (!isRecord(endpoint)) throw new TypeError('无效的接口描述。');
    const method = isString(endpoint.method) ? endpoint.method.trim().toUpperCase() : '';
    const { path, params } = normalizeRoutePath(endpoint.path);
    const endpointId = isString(endpoint.id) ? endpoint.id : method + ' ' + (path ?? (isString(endpoint.path) ? endpoint.path : ''));
    const fail = (message) => { throw new TypeError('接口「' + endpointId + '」' + message); };
    if (!METHODS.has(method)) fail('的 HTTP 方法无效。');
    if (path === null) fail('的路径无法规范化。');
    return { endpoint, endpointId, method, path, params, fail };
  }).sort((a, b) => compare(a.path, b.path) || compare(a.method, b.method) || compare(a.endpointId, b.endpointId));

  const paths = new Map();
  const templates = new Map();
  const ids = new Set();
  for (const { endpoint, endpointId, method, path, params, fail } of selected) {
    const warn = (code, message) => warnings.push({ code, message, endpointId });
    const template = path.replace(/\{[^{}]+\}/g, '{}');
    const otherPath = templates.get(template);
    if (otherPath !== undefined && otherPath !== path) fail('的路径模板「' + path + '」与「' + otherPath + '」等价。');
    templates.set(template, path);
    if (!paths.has(path)) paths.set(path, {});
    const pathItem = paths.get(path);
    const operationMethod = method.toLowerCase();
    if (Object.hasOwn(pathItem, operationMethod)) fail('的 ' + method + ' ' + path + ' 重复定义。');
    const id = operationId(method, path);
    if (ids.has(id)) fail('的 operationId 与另一接口冲突。');
    ids.add(id);
    const operation = { operationId: id };
    if (folders?.has(endpointId)) operation['x-apifox-folder'] = folders.get(endpointId).path;
    if (isString(endpoint.summary)) operation.summary = endpoint.summary;
    if (isString(endpoint.description)) operation.description = endpoint.description;
    if (Array.isArray(endpoint.tags) && endpoint.tags.every(isString)) operation.tags = [...endpoint.tags];
    const convertedParameters = parameters(endpoint.params, params, warn, fail);
    if (convertedParameters.length) operation.parameters = convertedParameters;
    if (endpoint.requestBody !== undefined) {
      const body = requestBody(endpoint.requestBody, warn);
      if (BODY_METHODS.has(method)) {
        if (body) operation.requestBody = body;
      } else {
        warn('UNSUPPORTED_REQUEST_BODY', method + ' 请求体无法在 OpenAPI 3.0 中可靠表达，已从标准请求体字段省略。');
        if (body) operation['x-dsh-requestBody'] = body;
      }
    }
    operation.responses = responses(endpoint.responses, warn, fail);
    addJson(operation, 'x-dsh-source', endpoint.source, warn, '接口来源');
    addJson(operation, 'x-dsh-confidence', endpoint.confidence, warn, '接口置信度');
    addJson(operation, 'x-dsh-notes', endpoint.notes, warn, '接口备注');
    const raw = endpoint.raw ?? endpoint.rawPath ?? (endpoint.path !== path ? endpoint.path : undefined);
    addJson(operation, 'x-dsh-raw', raw, warn, '接口原始路径');
    pathItem[operationMethod] = operation;
  }
  const document = { openapi: '3.0.3', info: { title, version }, paths: Object.fromEntries(paths) };
  warnings.sort((a, b) => compare(a.endpointId, b.endpointId) || compare(a.code, b.code) || compare(a.message, b.message));
  return { document, warnings };
}

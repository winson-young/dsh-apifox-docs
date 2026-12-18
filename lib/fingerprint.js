import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isGlobalAuthorization } from './normalize.js';

const compare = (a, b) => a < b ? -1 : Number(a > b);
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = (value) => hash(value).slice(0, 32);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const MAX_DEPTH = 64;

// Breaks between paragraphs, Markdown block markers and code whitespace can carry meaning.
function documentation(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const lines = value.replace(/\r\n?/g, '\n').trim().split('\n');
  const blocks = [];
  let prose = [];
  let fence;
  const flush = () => {
    if (prose.length) blocks.push(['text', prose.join(' ')]);
    prose = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    const marker = trimmed.match(/^(`{3,}|~{3,})/);
    if (fence) {
      blocks.push(['code', line]);
      if (marker?.[0][0] === fence[0] && marker[0].length >= fence.length && trimmed === marker[0]) fence = undefined;
      continue;
    }
    if (marker) {
      flush();
      fence = marker[0];
      blocks.push(['fence', trimmed]);
      continue;
    }
    if (!trimmed) {
      flush();
      if (blocks.length && blocks.at(-1)[0] !== 'paragraph') blocks.push(['paragraph']);
      continue;
    }
    const normalized = trimmed.split(/(`+[^`]+`+)/g)
      .map((part, index) => index % 2 ? part : part.replace(/[^\S\n]+/g, ' ')).join('');
    if (/^(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s|={2,}$|-{2,}$)/.test(trimmed)) {
      flush();
      blocks.push(['block', line.match(/^\s*/)[0].replace(/\t/g, '    '), normalized]);
    } else {
      prose.push(normalized);
    }
    if (/ {2,}$|\\$/.test(line)) {
      flush();
      blocks.push(['break']);
    }
  }
  flush();
  return digest(blocks);
}

// JSON data is used only as hash input. Object order is incidental, array order is data.
function canonicalJson(value, depth = 0, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (depth >= MAX_DEPTH || typeof value !== 'object' || ancestors.has(value)) return undefined;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return Array.from(value, (item) => canonicalJson(item, depth + 1, ancestors) ?? null);
    }
    return Object.fromEntries(Object.keys(value).sort().flatMap((key) => {
      const item = canonicalJson(Object.getOwnPropertyDescriptor(value, key).value, depth + 1, ancestors);
      return item === undefined ? [] : [[key, item]];
    }));
  } finally {
    ancestors.delete(value);
  }
}

function dataDigest(value) {
  const json = canonicalJson(value);
  return json === undefined ? undefined : digest(json);
}

const schemaTypes = new Set(['string', 'integer', 'number', 'boolean', 'array', 'object', 'null']);
const flags = ['nullable', 'uniqueItems', 'readOnly', 'writeOnly', 'deprecated'];
const bounds = ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties', 'multipleOf'];
const combinators = ['allOf', 'anyOf', 'oneOf'];
const orderByShape = (a, b) => compare(JSON.stringify(a), JSON.stringify(b));
const strings = (items) => Array.isArray(items) ? [...new Set(items.filter((item) => typeof item === 'string'))].sort() : [];

function schemaIndex(schema, depth = 0, ancestors = new Set()) {
  if (!isRecord(schema) || depth >= MAX_DEPTH || ancestors.has(schema)) return {};
  ancestors.add(schema);
  try {
    const index = {};
    const child = (value) => schemaIndex(value, depth + 1, ancestors);
    if (schemaTypes.has(schema.type)) index.type = schema.type;
    const properties = isRecord(schema.properties) ? Object.keys(schema.properties).sort() : [];
    if (properties.length) index.properties = properties.map((name) => [name, child(schema.properties[name])]);
    const required = strings(schema.required);
    if (required.length) index.required = required;
    if (isRecord(schema.items) || index.type === 'array') index.items = child(schema.items);
    if (isRecord(schema.additionalProperties)) index.additionalProperties = child(schema.additionalProperties);
    else if (typeof schema.additionalProperties === 'boolean') index.additionalProperties = schema.additionalProperties;
    if (isRecord(schema.not)) index.not = child(schema.not);
    for (const key of combinators) {
      if (Array.isArray(schema[key]) && schema[key].length) index[key] = Array.from(schema[key], child).sort(orderByShape);
    }
    for (const key of flags) if (schema[key] === true) index[key] = true;
    for (const key of bounds) if (Number.isFinite(schema[key])) index[key] = schema[key];
    for (const [key, bound, stricter] of [
      ['exclusiveMinimum', 'minimum', (a, b) => a >= b],
      ['exclusiveMaximum', 'maximum', (a, b) => a <= b],
    ]) {
      const value = schema[key];
      if (Number.isFinite(value) && (index[bound] === undefined || stricter(value, index[bound]))) {
        index[bound] = value;
        index[key] = true;
      } else if (value === true && index[bound] !== undefined) index[key] = true;
    }
    for (const key of ['title', 'description']) {
      const value = documentation(schema[key]);
      if (value !== undefined) index[key] = value;
    }
    for (const key of ['format', 'pattern', 'default', 'example']) {
      const value = dataDigest(key === 'format' && typeof schema[key] === 'string' ? schema[key].trim() : schema[key]);
      if (value !== undefined) index[key] = value;
    }
    if (Array.isArray(schema.enum) && schema.enum.length) {
      index.enum = digest([...new Set(schema.enum.map(dataDigest).filter((value) => value !== undefined))].sort());
    }
    const extensions = Object.keys(schema).filter((key) => key.startsWith('x-') && !key.startsWith('x-dsh-')).sort()
      .flatMap((key) => {
        const value = dataDigest(schema[key]);
        return value === undefined ? [] : [[key, value]];
      });
    if (extensions.length) index.extensions = extensions;
    return index;
  } finally {
    ancestors.delete(schema);
  }
}

function parameterIndex(param) {
  const { in: location, name } = param;
  return {
    in: location,
    name: location === 'header' ? name.toLowerCase() : name,
    required: param.required === true,
    schema: schemaIndex(param.schema),
    ...descriptiveFields(param),
  };
}

function descriptiveFields(descriptor) {
  const description = documentation(descriptor.description);
  const example = dataDigest(descriptor.example);
  return { ...(description && { description }), ...(example && { example }) };
}

function mediaType(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const [type, ...parameters] = value.trim().split(';');
  return type.trim().toLowerCase() + (parameters.length ? ';' + digest(parameters.map((param) => param.trim())) : '');
}

function responseIndex(response) {
  const contentType = mediaType(response.contentType) ?? (response.schema !== undefined ? 'application/json' : undefined);
  return {
    status: String(response.status ?? 'default').trim(),
    ...(contentType && { contentType }),
    ...descriptiveFields(response),
    ...(response.schema !== undefined && { schema: schemaIndex(response.schema) }),
  };
}

// Manual review covers the exact inferred contract and its diagnostics.
export function reviewDigest(endpoint, contract) {
  return digest([endpoint.id, endpoint.source?.file, endpoint.notes, contract]);
}

export function contractFingerprint({ handler, ...fields }) {
  return hash(fields).slice(0, 8);
}

const formTypes = new Set(['multipart/form-data', 'application/x-www-form-urlencoded']);

// PHP form names such as tags[0] represent array elements, not independent fields.
// Only fold them when the local contract confirms the array and the elements agree.
export function normalizeFormArrays(body, local) {
  const schema = body?.schema;
  if (!formTypes.has(body?.contentType?.split(';')[0]) || !formTypes.has(local?.contentType?.split(';')[0])
    || !Array.isArray(schema?.properties) || !Array.isArray(local?.schema?.properties)) return body;
  if (!schema.properties.some(pair => Array.isArray(pair) && typeof pair[0] === 'string' && pair[0].endsWith(']'))) return body;
  const expected = new Map(local.schema.properties);
  const fields = new Map(schema.properties);
  const groups = new Map();
  for (const [key, field] of fields) {
    const match = /^([^\[\]]+)\[(\d*)\]$/.exec(key);
    if (!match) continue;
    const [, name, index] = match;
    if (expected.get(name)?.type !== 'array' || fields.has(name) || expected.has(key)) continue;
    const array = !index && field.type === 'array' ? field : { type: 'array', items: field };
    if (!groups.has(name)) groups.set(name, { array, keys: [] });
    const group = groups.get(name);
    if (!isDeepStrictEqual(group.array, array)) group.conflict = true;
    group.keys.push(key);
  }
  const required = new Set(schema.required);
  let changed = false;
  for (const [name, { keys, array, conflict }] of groups) {
    if (conflict) continue;
    changed = true;
    fields.set(name, array);
    for (const key of keys) {
      fields.delete(key);
      if (required.delete(key)) required.add(name);
    }
  }
  if (!changed) return body;
  const result = { ...schema, properties: [...fields].sort(([a], [b]) => compare(a, b)) };
  if (required.size) result.required = [...required].sort();
  return { ...body, schema: result };
}

// Compare stored snapshots without rewriting the evidence used by history and deletion checks.
export function comparisonSnapshot(entry, local) {
  if (!entry?.contract) return entry;
  const { params, requestBody } = entry.contract;
  const body = normalizeFormArrays(requestBody, local?.requestBody);
  const skipAuth = Array.isArray(params) && params.some(isGlobalAuthorization);
  if (!skipAuth && body === requestBody) return entry;
  const contract = { ...entry.contract };
  if (skipAuth) contract.params = params.filter(param => !isGlobalAuthorization(param));
  if (body !== requestBody) contract.requestBody = body;
  return { ...entry, contract, fingerprint: contractFingerprint(contract) };
}

/** Build a serializable index for field comparison and a stable endpoint fingerprint. */
export function fingerprintEndpoint(endpoint) {
  const { method, path, requestBody } = endpoint;
  const summary = documentation(endpoint.summary);
  const description = documentation(endpoint.description);
  const tags = [...new Set((Array.isArray(endpoint.tags) ? endpoint.tags : []).map(documentation).filter(Boolean))].sort();
  const fields = {
    method, path,
    params: (endpoint.params ?? []).filter(param => !isGlobalAuthorization(param)).map(parameterIndex).sort(orderByShape),
    ...(requestBody && {
      requestBody: {
        ...(requestBody.contentType !== undefined && { contentType: mediaType(requestBody.contentType) ?? '' }),
        required: requestBody.required === true,
        schema: schemaIndex(requestBody.schema),
        ...descriptiveFields(requestBody),
      },
    }),
    responses: (endpoint.responses ?? []).map(responseIndex).sort(orderByShape),
    ...(summary && { summary }),
    ...(description && { description }),
    ...(tags.length && { tags }),
  };
  // M1's controller method name can corroborate a route move. It is not API content.
  const handler = typeof endpoint.name === 'string' && endpoint.name.trim() ? digest(endpoint.name.trim()) : undefined;
  return {
    fingerprint: contractFingerprint(fields),
    contract: { ...fields, ...(handler && { handler }) },
  };
}

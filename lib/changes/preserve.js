import { isGlobalAuthorization } from '../normalize.js';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const statusCode = /^(?:[1-5](?:[0-9]{2}|XX)|default)$/;

function check(condition) {
  if (!condition) throw new Error('无法完整保留 Apifox 的接口定义，已停止同步。');
}

// Only genuine Reference Object positions can pull in another component. In particular,
// never interpret an example, an extension or a property name as a component selector.
// * marks a name-to-object map and [] marks an array. Unlisted fields are plain JSON.
const parameter = { schema: 'schemas', content: '*media', examples: '*examples' };
const fields = {
  parameters: parameter, headers: parameter,
  requestBodies: { content: '*media' },
  responses: { content: '*media', headers: '*headers' },
  media: { schema: 'schemas', examples: '*examples', encoding: '*encoding' },
  encoding: { headers: '*headers' },
  schemas: { properties: '*schemas', items: 'schemas', additionalProperties: 'schemas', not: 'schemas',
    allOf: '[]schemas', anyOf: '[]schemas', oneOf: '[]schemas' },
};
const groups = new Set(['parameters', 'headers', 'schemas', 'requestBodies', 'responses', 'examples']);

function reader(components) {
  // Count every occurrence, not just distinct components: small DAGs can expand exponentially.
  let nodes = 16_384, chars = 1024 * 1024;
  function copy(value, kind = '', depth = 0) {
    check(depth < 64 && --nodes >= 0);
    if (typeof value === 'string') check((chars -= value.length) >= 0);
    if (typeof value === 'number') check(Number.isFinite(value));
    if (kind.startsWith('[]')) check(Array.isArray(value) && value.length);
    else if (kind) check(record(value));
    if (Array.isArray(value)) {
      check(value.length <= nodes);
      return value.map(item => copy(item, kind.slice(2), depth + 1));
    }
    if (!record(value)) return value;
    const map = kind.startsWith('*');
    const keys = Object.keys(value);
    check(keys.length <= nodes);
    if (!map && Object.hasOwn(value, '$ref')) {
      const ref = value.$ref;
      const prefix = `#/components/${kind}/`;
      check(groups.has(kind) && keys.length === 1 && typeof ref === 'string' && ref.startsWith(prefix));
      check((chars -= ref.length) >= 0);
      const name = ref.slice(prefix.length);
      check(/^[a-zA-Z0-9._-]+$/.test(name) && record(components?.[kind]) && Object.hasOwn(components[kind], name));
      return copy(components[kind][name], kind, depth + 1);
    }
    // Links can depend on unselected operations; discriminators can depend on named schemas.
    if (kind === 'responses') check(typeof value.description === 'string' && !Object.keys(value.links ?? {}).length);
    if (kind === 'schemas') check(!value.discriminator && (value.type !== 'array' || record(value.items)));
    if (kind === 'examples') check(value.externalValue === undefined);
    if (kind === 'requestBodies') check(record(value.content) && Object.keys(value.content).length);
    const children = fields[kind] ?? {};
    return Object.fromEntries(keys.map(key => {
      check((chars -= key.length) >= 0);
      let child = map ? kind.slice(1) : Object.hasOwn(children, key) ? children[key] : '';
      if (kind === 'schemas' && key === 'additionalProperties' && typeof value[key] === 'boolean') child = '';
      if (kind === '*responses' && key.startsWith('x-')) child = '';
      return [key, copy(value[key], child, depth + 1)];
    }));
  }
  return copy;
}

function parameters(remote, copy) {
  const merged = new Map();
  for (const list of [remote.parameters, remote.operation.parameters]) {
    if (list === undefined) continue;
    check(Array.isArray(list));
    const seen = new Set();
    for (const raw of list) {
      const item = copy(raw, 'parameters');
      check(['header', 'query', 'path', 'cookie'].includes(item.in) && typeof item.name === 'string' && item.name.trim());
      if (isGlobalAuthorization(item)) continue;
      check(record(item.schema) !== record(item.content));
      const key = item.in + ':' + (item.in === 'header' ? item.name.toLowerCase() : item.name);
      check(!seen.has(key));
      seen.add(key);
      merged.set(key, item);
    }
  }
  return [...merged.values()];
}

/** Replace only the selected sections, without attaching the rest of the export to the upload. */
export function preserveSections(document, endpoint, remote, keys) {
  if (!keys.length) return document;
  const method = endpoint.method.toLowerCase();
  const target = document.paths[endpoint.path]?.[method];
  const source = remote?.operation;
  check(record(target) && record(source) && record(source.responses));
  const codes = Object.keys(source.responses);
  check(codes.some(key => statusCode.test(key)) && codes.every(key =>
    key.startsWith('x-') || (statusCode.test(key) && record(source.responses[key]))));
  const copy = reader(remote.components);
  const patch = {};
  for (const key of keys) {
    if (key === 'params') {
      const list = parameters(remote, copy);
      patch.parameters = list.length ? list : undefined;
    } else if (key === 'requestBody') {
      patch.requestBody = source.requestBody === undefined ? undefined : copy(source.requestBody, 'requestBodies');
    } else {
      check(key === 'responses');
      patch.responses = copy(source.responses, '*responses');
    }
  }
  // Commit only after full expansion. The caller validates the final document before upload.
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
  return document;
}

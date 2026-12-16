import { isDeepStrictEqual } from 'node:util';
import { cleanText } from './contract.js';

const pathOf = (path, name) => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name)
  ? (path ? path + '.' : '') + name : path + '[' + JSON.stringify(name) + ']';
const keys = (a, b) => [...new Set([...a.keys(), ...b.keys()])].sort();
const media = (value) => value?.split(';', 1)[0];

// Cancel identical variants before pairing changes, even when sorting moved a branch.
function variants(before = [], after = [], key, visit) {
  const group = (items) => {
    const groups = new Map();
    for (const item of items) {
      const id = key(item);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(item);
    }
    return groups;
  };
  const indices = new Map([...before.entries(), ...after.entries()].map(([i, item]) => [item, i]));
  const old = group(before);
  const next = group(after);
  for (const id of keys(old, next)) {
    const left = old.get(id) ?? [];
    const right = next.get(id) ?? [];
    const counts = new Map();
    for (const item of right) {
      const text = JSON.stringify(item);
      counts.set(text, (counts.get(text) ?? 0) + 1);
    }
    const removed = left.filter((item) => {
      const text = JSON.stringify(item);
      if (!counts.get(text)) return true;
      counts.set(text, counts.get(text) - 1);
      return false;
    });
    const added = right.filter((item) => {
      const text = JSON.stringify(item);
      if (!counts.get(text)) return false;
      counts.set(text, counts.get(text) - 1);
      return true;
    });
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      const index = indices.get(added[i] ?? removed[i]);
      visit(removed[i], added[i], index);
    }
  }
}

/** Compare fingerprintEndpoint contracts. Only allowlisted plain values can reach the panel. */
export function fieldChanges(oldContract, newContract, options) {
  const details = [];
  function add(area, path, a, b, show = false) {
    if (isDeepStrictEqual(a, b)) return;
    const operation = a === undefined ? 'added' : b === undefined ? 'removed' : 'changed';
    const detail = { area, path, operation };
    if (show && a !== undefined) detail.before = cleanText(String(a), options?.token);
    if (show && b !== undefined) detail.after = cleanText(String(b), options?.token);
    if (options) {
      const field = path.split('.').at(-1);
      detail.changeType = operation === 'changed' && ['type', 'required', 'enum', 'description'].includes(field) ? field : operation;
      detail.sourceRef = options.sourceRef ?? null;
      detail.path = cleanText(path, options.token);
      if (!show) detail.redacted = true;
    }
    details.push(detail);
  }
  function fields(area, path, a, b, names, show = false) {
    for (const name of names) add(area, pathOf(path, name), a?.[name], b?.[name], show);
  }
  function schema(area, path, a, b) {
    if (!a && !b) return;
    const start = details.length;
    fields(area, path, a, b, ['type', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems',
      'minProperties', 'maxProperties', 'multipleOf', 'exclusiveMinimum', 'exclusiveMaximum', 'nullable',
      'uniqueItems', 'readOnly', 'writeOnly', 'deprecated'], true);
    fields(area, path, a, b, ['title', 'description', 'example', 'default', 'pattern', 'format', 'enum', 'extensions']);
    const prev = new Map(a?.properties);
    const next = new Map(b?.properties);
    const required = new Set(a?.required);
    const nowRequired = new Set(b?.required);
    for (const name of keys(required, nowRequired)) {
      add(area, pathOf(path, name) + '.required', a && required.has(name), b && nowRequired.has(name), true);
    }
    for (const name of keys(prev, next)) schema(area, pathOf(path, name), prev.get(name), next.get(name));
    schema(area, path + '[]', a?.items, b?.items);
    schema(area, path + '.not', a?.not, b?.not);
    const left = a?.additionalProperties;
    const right = b?.additionalProperties;
    if (typeof left === 'boolean' || typeof right === 'boolean') {
      const label = (value) => typeof value === 'object' ? 'schema' : value;
      add(area, path + '.additionalProperties', label(left), label(right), true);
    } else schema(area, path + '.*', left, right);
    for (const key of ['oneOf', 'anyOf', 'allOf']) {
      if (a?.[key] || b?.[key]) variants(a?.[key], b?.[key], () => key, (x, y, i) => {
        schema(area, path + '.' + key + '[' + i + ']', x, y);
      });
    }
    if (start === details.length && (!a || !b)) add(area, path, a, b);
  }
  function descriptor(area, path, a, b) {
    if (!a && !b) return;
    if (!a || !b) add(area, path, a, b);
    fields(area, path, a, b, ['required'], true);
    fields(area, path, a, b, ['description', 'example']);
    const left = a?.contentType;
    const right = b?.contentType;
    if (media(left) === media(right)) add(area, path + '.contentType.parameters', left, right);
    else add(area, path + '.contentType', media(left), media(right), true);
    if ((a && b) || Object.keys((a ?? b).schema ?? {}).length) schema(area, path, a?.schema, b?.schema);
  }
  const old = oldContract ?? {};
  const next = newContract ?? {};
  fields('endpoint', '', old, next, ['method', 'path'], true);
  fields('endpoint', '', old, next, ['summary', 'description', 'tags']);
  variants(old.params, next.params, (item) => pathOf(item.in, item.name), (a, b) => {
    const param = a ?? b;
    descriptor('parameter', pathOf(param.in, param.name), a, b);
  });
  descriptor('requestBody', 'body', old.requestBody, next.requestBody);
  const multiple = new Set();
  for (const responses of [old.responses, next.responses]) {
    const seen = new Set();
    for (const { status } of responses ?? []) {
      if (seen.has(status)) multiple.add(status);
      seen.add(status);
    }
  }
  const responseKey = ({ status, contentType }) => multiple.has(status)
    ? status + '[' + (media(contentType) ?? 'default') + ']' : status;
  variants(old.responses, next.responses, responseKey, (a, b) => {
    descriptor('response', responseKey(a ?? b), a, b);
  });
  return details;
}

import { isDeepStrictEqual } from 'node:util';
import { coversKnownSections } from '../contract-coverage.js';
import { contractFingerprint, fingerprintEndpoint, normalizeFormArrays } from '../fingerprint.js';
import { isGlobalAuthorization } from '../normalize.js';
import { generateOpenApi } from '../openapi.js';
import { partialSections } from '../partial-contract.js';
import { preserveSections } from './preserve.js';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const types = new Set(['string', 'integer', 'number', 'boolean', 'object', 'array']);
const sections = ['params', 'requestBody', 'responses'];
const media = value => value.split(';', 1)[0].trim().toLowerCase();

function complete(endpoint, key) {
  return endpoint.completeness ? endpoint.completeness[key] === 'complete' : endpoint.confidence === 'certain';
}

function check(ok) {
  if (!ok) throw new Error('Incomplete OpenAPI contract');
}

// Only follow local component references. Bound expansion even for shared or recursive schemas.
function reader(components, full = false) {
  let budget = 4096;
  function resolve(value, group) {
    check(object(value) && --budget >= 0);
    const seen = new Set();
    while (Object.hasOwn(value, '$ref')) {
      const prefix = `#/components/${group}/`;
      check(!seen.has(value));
      seen.add(value);
      check(--budget >= 0 && typeof value.$ref === 'string' && value.$ref.startsWith(prefix));
      const name = value.$ref.slice(prefix.length);
      check(object(components?.[group]) && Object.hasOwn(components[group], name));
      value = components[group][name];
      check(object(value));
    }
    return value;
  }
  function schema(value, depth = 0) {
    check(depth < 48);
    const node = resolve(value, 'schemas');
    check(node.type !== 'array' || node.items !== undefined);
    check(!['not', 'oneOf', 'allOf', 'anyOf'].some(key => Object.hasOwn(node, key)));
    const result = {};
    if (node.type !== undefined) { check(types.has(node.type)); result.type = node.type; }
    if (node.properties !== undefined) {
      check(object(node.properties));
      result.properties = Object.fromEntries(Object.entries(node.properties).map(([name, child]) => [name, schema(child, depth + 1)]));
    }
    if (node.required !== undefined) {
      check(Array.isArray(node.required) && node.required.every(name => typeof name === 'string'));
      result.required = node.required;
    }
    if (node.items !== undefined) result.items = schema(node.items, depth + 1);
    if (full) {
      for (const key of Object.keys(node)) {
        // OpenAPI defaults to allowing extra properties when omitted.
        if (key === 'additionalProperties' && node[key] === true) continue;
        if (!['properties', 'items', 'required'].includes(key) && !key.startsWith('x-') && key !== '__proto__') result[key] = node[key];
      }
    }
    return result;
  }
  return { resolve, schema, full };
}

function parameters(remote, read) {
  const byName = new Map();
  for (const group of [remote.parameters, remote.operation.parameters]) {
    if (group === undefined) continue;
    check(Array.isArray(group));
    const seen = new Set();
    for (const raw of group) {
      const p = read.resolve(raw, 'parameters');
      check(['query', 'path', 'header', 'cookie'].includes(p.in) && typeof p.name === 'string' && p.name);
      if (isGlobalAuthorization(p) || (p.in === 'header' && p.name.toLowerCase() === 'content-type')) continue;
      check(p.required === undefined || typeof p.required === 'boolean');
      const key = JSON.stringify([p.in, p.in === 'header' ? p.name.toLowerCase() : p.name]);
      check(!seen.has(key));
      seen.add(key);
      byName.set(key, { name: p.name, in: p.in, required: p.required, schema: read.schema(p.schema),
        ...(read.full && { description: p.description, example: p.example }) });
    }
  }
  return [...byName.values()];
}

function responses(remote, read) {
  const entries = Object.entries(remote.operation.responses);
  check(entries.length);
  return entries.flatMap(([status, raw]) => {
    check(/^(?:[1-5](?:[0-9]{2}|XX)|default)$/.test(status));
    const response = read.resolve(raw, 'responses');
    const base = { status, ...(read.full && { description: response.description }) };
    if (response.content === undefined) return [base];
    check(object(response.content));
    const content = Object.entries(response.content);
    if (!content.length) return [base];
    return content.map(([type, item]) => ({ ...base, contentType: media(type), schema: read.schema(item.schema),
      ...(read.full && { example: item.example }) }));
  });
}

// Unlike reconciliation, recovery must not fill gaps from the previous or local contract.
// Compare the actual wire document on both sides, including constraints and documentation.
function wireContract(remote, skip = []) {
  const { operation } = remote;
  const read = reader(remote.components, true);
  const { summary, description, tags } = operation;
  const endpoint = { summary, description, tags };
  if (!skip.includes('params')) endpoint.params = parameters(remote, read);
  if (!skip.includes('responses')) endpoint.responses = responses(remote, read);
  if (!skip.includes('requestBody') && operation.requestBody !== undefined) {
    const body = read.resolve(operation.requestBody, 'requestBodies');
    const formats = Object.keys(body.content);
    check(formats.length === 1 && (body.required === undefined || typeof body.required === 'boolean'));
    endpoint.requestBody = { contentType: media(formats[0]), required: body.required, description: body.description,
      schema: read.schema(body.content[formats[0]].schema) };
  }
  return fingerprintEndpoint(endpoint).contract;
}

// Reconciliation may deliberately keep the old fingerprint on drift. Sign what the
// upload can replace instead. Sections copied from Apifox are read fresh at commit.
export function planContract(remote, endpoint, refs) {
  const skip = partialSections(endpoint);
  try {
    return wireContract(remote, skip);
  } catch {
    // Multiple media types and complex schemas need a raw fallback. Collect reachable
    // components once for the entire selection, even for recursive or shared references.
    const operation = { ...remote.operation };
    if (skip.includes('params')) delete operation.parameters;
    if (skip.includes('requestBody')) delete operation.requestBody;
    if (skip.includes('responses')) delete operation.responses;
    const pathParams = skip.includes('params') ? undefined : remote.parameters;
    const stack = [operation, pathParams];
    while (stack.length) {
      const value = stack.pop();
      if (!value || typeof value !== 'object') continue;
      for (const item of Object.values(value)) if (item && typeof item === 'object') stack.push(item);
      const ref = value.$ref;
      if (typeof ref !== 'string' || refs.has(ref)) continue;
      const match = /^#\/components\/([\w.-]+)\/([\w.-]+)$/.exec(ref);
      if (!match) continue;
      const group = remote.components?.[match[1]];
      if (!object(group) || !Object.hasOwn(group, match[2])) continue;
      const item = group[match[2]];
      refs.set(ref, item);
      stack.push(item);
    }
    return [operation, pathParams];
  }
}

export function uploadDifference(endpoint, remote) {
  if (endpoint.confidence !== 'certain' || !sections.every(key => complete(endpoint, key))) return 'checkIncomplete';
  try {
    const { document } = generateOpenApi([endpoint], { title: 'Check', version: '1' });
    const operation = document.paths[endpoint.path][endpoint.method.toLowerCase()];
    const expected = wireContract({ operation });
    const actual = wireContract(remote);
    if (actual.requestBody) actual.requestBody = normalizeFormArrays(actual.requestBody, expected.requestBody);
    if (!isDeepStrictEqual(expected.params, actual.params)) return 'checkParams';
    const body = expected.requestBody;
    const other = actual.requestBody;
    if (!isDeepStrictEqual(body, other)) {
      if (body && other && body.contentType !== other.contentType) return 'checkFormat';
      if (body && other && body.required !== other.required) return 'checkRequired';
      if (body && other && !isDeepStrictEqual(body.schema.required, other.schema.required)) return 'checkFields';
      return 'checkBody';
    }
    if (!isDeepStrictEqual(expected.responses, actual.responses)) {
      const withoutDescriptions = rows => rows.map(({ description, ...row }) => row);
      return isDeepStrictEqual(withoutDescriptions(expected.responses), withoutDescriptions(actual.responses))
        ? 'checkResponseText' : 'checkResponse';
    }
    if (!isDeepStrictEqual(expected.tags, actual.tags)) return 'checkTags';
    return isDeepStrictEqual(expected, actual) ? null : 'checkText';
  } catch { return 'checkIncomplete'; }
}

// Compare only structural fields. Descriptions, examples, extensions and defaults never come from the export.
function structure(value) {
  if (Array.isArray(value)) return value.map(structure);
  if (!object(value)) return value;
  const result = {};
  for (const key of ['in', 'name', 'status', 'contentType', 'schema', 'required', 'type', 'items', 'properties']) {
    if (Object.hasOwn(value, key)) result[key] = structure(value[key]);
  }
  return result;
}

const contentTypes = new Set(['multipart/form-data', 'application/json', 'application/x-www-form-urlencoded', 'application/octet-stream', 'text/plain']);

// Keep documentation and constraints from the previous local snapshot. Do not import remote text or examples.
function updateShape(previous, current, exported) {
  // A type omitted by the scanner is unknown, not a request to remove a remote type.
  if (object(current) && object(previous) && !current.type && !previous.type && exported?.type) {
    exported = { ...exported };
    delete exported.type;
  }
  if (isDeepStrictEqual(structure(previous), exported)) return previous;
  if (isDeepStrictEqual(structure(current), exported) && isDeepStrictEqual(previous, structure(previous))
      && isDeepStrictEqual(current, structure(current))) return current;
  if (Array.isArray(exported)) {
    if (!Array.isArray(current)) return previous;
    return exported.map(item => {
      const same = candidate => candidate.in === item.in && candidate.name === item.name && candidate.status === item.status;
      return updateShape(previous?.find(same), current.find(same), item);
    });
  }
  if (!object(exported)) return exported;
  const result = { ...previous };
  for (const key of ['in', 'name', 'status', 'contentType', 'required', 'type']) {
    if (Object.hasOwn(exported, key)) result[key] = exported[key];
    else if (key === 'required' || key === 'contentType') delete result[key];
  }
  for (const key of ['schema', 'items']) {
    if (exported[key]) result[key] = updateShape(previous?.[key], current?.[key], exported[key]);
  }
  if (exported.properties) {
    const old = new Map(previous?.properties);
    const local = new Map(current?.properties);
    result.properties = exported.properties.map(([name, item]) => [name, updateShape(old.get(name), local.get(name), item)]);
  } else if (exported.type === 'object') delete result.properties;
  return result;
}

export function reconcileContract(entry, endpoint, remote, verified = []) {
  const skipped = partialSections(endpoint);
  if (!entry.observedRemote && endpoint.confidence !== 'certain' && !skipped.length) return false;
  // Check only this operation. A broken export cannot stand in for an unparsed local section.
  if (skipped.length) {
    try {
      const { document } = generateOpenApi([endpoint], { title: 'Check', version: '1' });
      preserveSections(document, endpoint, remote, skipped);
    } catch { return false; }
  }
  const read = reader(remote.components);
  const { operation } = remote;
  const local = fingerprintEndpoint(endpoint).contract;
  const old = entry.contract;
  const next = { ...old };
  function compare(key, parse) {
    if (!complete(endpoint, key)) return;
    try {
      const remoteIndex = fingerprintEndpoint({ [key]: parse() }).contract[key];
      const body = key === 'requestBody';
      const previous = body ? normalizeFormArrays(next[key], local[key]) : next[key];
      const exported = body ? normalizeFormArrays(remoteIndex, local[key]) : remoteIndex;
      const updated = updateShape(previous, local[key], exported);
      // Missing schema/type information can leave old fields in place. Keeping them
      // is safer than inventing a deletion, but is not evidence of a successful check.
      if (!isDeepStrictEqual(structure(updated), exported)) return;
      next[key] = updated;
      verified.push(key);
    } catch { /* Keep the last usable section and continue with independent ones. */ }
  }
  compare('params', () => parameters(remote, read));
  if (complete(endpoint, 'requestBody') && operation.requestBody !== undefined) {
    try {
      const body = read.resolve(operation.requestBody, 'requestBodies');
      check(object(body.content));
      const formats = Object.keys(body.content);
      check(formats.length === 1);
      const type = media(formats[0]);
      check(contentTypes.has(type) && object(body.content[formats[0]]));
      check(body.required === undefined || typeof body.required === 'boolean');
      if (entry.observedRemote && old.requestBody) next.requestBody = { ...old.requestBody, contentType: type };
      compare('requestBody', () => ({ contentType: type, required: body.required, schema: read.schema(body.content[formats[0]].schema) }));
    } catch { /* An unsupported body cannot verify a match. */ }
  } else if (complete(endpoint, 'requestBody') && !local.requestBody && !old.requestBody) verified.push('requestBody');
  compare('responses', () => responses(remote, read));
  if (!isDeepStrictEqual(next, old)) {
    // A partial comparison may flag drift, but never rewrite a real upload or manual review.
    if (entry.completeness || (skipped.length && (!entry.observedRemote || entry.operationId || entry.reviewDigest))) {
      // Recovered uploads are also observations. No new evidence applies to their retained version.
      verified.length = 0;
      return false;
    }
    entry.contract = next;
    entry.fingerprint = contractFingerprint(next);
  }
  return endpoint.confidence === 'certain' ? verified.length === sections.length : coversKnownSections(endpoint, verified);
}

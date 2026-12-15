import { openapiV3 } from '@apidevtools/openapi-schemas';
import Ajv from 'ajv-draft-04';
import addFormats from 'ajv-formats';

const ajv = new Ajv({ allErrors: true, strict: false, strictNumbers: true, ownProperties: true });
addFormats(ajv);
const checkDocument = ajv.compile(openapiV3);
const referenceTargets = Object.fromEntries(['Parameter', 'PathItem', 'Callback'].map((kind) => [
  kind, ajv.getSchema(openapiV3.id + '#/definitions/' + kind),
]));

const METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const TEMPLATE = /\{([^{}\/]+)\}/g;
const RESPONSE_CODE = /^(?:default|[1-5](?:\d{2}|XX))$/;

function at(location, key) {
  return location + '/' + String(key).replaceAll('~', '~0').replaceAll('/', '~1');
}

function schemaError({ instancePath, keyword, params, message }) {
  let location = '#' + instancePath;
  if (keyword === 'required') location = at(location, params.missingProperty);
  if (keyword === 'additionalProperties') location = at(location, params.additionalProperty);
  if (keyword === 'enum') message += ' (' + JSON.stringify(params.allowedValues) + ')';
  return location + ': ' + message;
}

function localTarget(document, ref) {
  let pointer;
  try {
    pointer = decodeURIComponent(ref.slice(1));
  } catch {
    return undefined;
  }
  if (pointer === '') return document;
  if (!pointer.startsWith('/')) return undefined;
  let value = document;
  for (const part of pointer.slice(1).split('/')) {
    if (/~(?![01])/.test(part)) return undefined;
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    if (Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(key)) return undefined;
    value = value[key];
  }
  return value;
}

function checkSemantics(document, errors) {
  const operationIds = new Map();
  const pathShapes = new Map();
  const visitedCallbacks = new WeakSet();
  const report = (location, message) => errors.push(location + ': ' + message);

  function resolve(value, kind, location) {
    const seen = new Set();
    // Path Items can carry fields alongside $ref. Reference Objects ignore siblings.
    const pathItems = [];
    const pathFields = (target) => Object.assign(Object.create(null), target, ...pathItems.reverse());
    while (typeof value?.$ref === 'string') {
      const ref = value.$ref;
      if (kind === 'PathItem') pathItems.push(value);
      if (!ref.startsWith('#')) {
        // External document contents are intentionally opaque to offline validation.
        return { value: kind === 'PathItem' ? pathFields() : undefined, external: true };
      }
      if (seen.has(ref)) {
        report(at(location, '$ref'), 'circular local reference ' + JSON.stringify(ref));
        return {};
      }
      seen.add(ref);
      value = localTarget(document, ref);
      if (value === null || typeof value !== 'object' || Array.isArray(value) ||
          ((kind === 'PathItem' || typeof value.$ref !== 'string') && !referenceTargets[kind](value))) {
        report(at(location, '$ref'), 'local reference ' + JSON.stringify(ref) + ' must identify a ' + kind + ' object');
        return {};
      }
    }
    return { value: pathItems.length ? pathFields(value) : value };
  }

  function checkParameters(parameters, location, templateNames) {
    const pathNames = new Set();
    const keys = new Set();
    let external = false;
    for (const [index, entry] of (parameters ?? []).entries()) {
      const parameterLocation = at(location, index);
      const resolved = resolve(entry, 'Parameter', parameterLocation);
      external ||= Boolean(resolved.external);
      if (!resolved.value) continue;
      const parameter = resolved.value;
      const key = JSON.stringify([parameter.name, parameter.in]);
      if (keys.has(key)) {
        report(parameterLocation, 'duplicate parameter ' + JSON.stringify(parameter.name) + ' in ' + parameter.in);
      }
      keys.add(key);
      if (parameter.in === 'path') {
        pathNames.add(parameter.name);
        if (templateNames && !templateNames.has(parameter.name)) {
          report(parameterLocation, 'path parameter ' + JSON.stringify(parameter.name) + ' has no matching path template');
        }
      }
    }
    return { pathNames, external };
  }

  function checkTemplate(location, templateNames, inherited, local) {
    for (const name of templateNames) {
      if (!inherited.pathNames.has(name) && !local?.pathNames.has(name)) {
        report(location, 'missing path parameter ' + JSON.stringify(name) + ' for {' + name + '}');
      }
    }
  }

  function checkPathItem(rawItem, location, templateNames) {
    const resolved = resolve(rawItem, 'PathItem', location);
    if (!resolved.value) return;
    const item = resolved.value;
    const inherited = checkParameters(item.parameters, at(location, 'parameters'), templateNames);
    const operations = Object.entries(item).filter(([key]) => METHODS.has(key));
    if (templateNames && operations.length === 0 && !resolved.external && !inherited.external) {
      checkTemplate(location, templateNames, inherited);
    }
    for (const [method, operation] of operations) {
      const operationLocation = at(location, method);
      if (typeof operation.operationId === 'string') {
        const id = operation.operationId;
        const idLocation = at(operationLocation, 'operationId');
        if (operationIds.has(id)) {
          report(idLocation, 'duplicate operationId ' + JSON.stringify(id) + ' (first at ' + operationIds.get(id) + ')');
        } else {
          operationIds.set(id, idLocation);
        }
      }
      const local = checkParameters(operation.parameters, at(operationLocation, 'parameters'), templateNames);
      if (templateNames && !resolved.external && !inherited.external && !local.external) {
        checkTemplate(operationLocation, templateNames, inherited, local);
      }
      if (!Object.keys(operation.responses).some((key) => RESPONSE_CODE.test(key))) {
        report(at(operationLocation, 'responses'), 'at least one HTTP response code or default response is required');
      }
      for (const [name, rawCallback] of Object.entries(operation.callbacks ?? {})) {
        const callbackLocation = at(at(operationLocation, 'callbacks'), name);
        const { value: callback } = resolve(rawCallback, 'Callback', callbackLocation);
        if (!callback || visitedCallbacks.has(callback)) continue;
        visitedCallbacks.add(callback);
        for (const [expression, callbackItem] of Object.entries(callback)) {
          if (!expression.startsWith('x-')) checkPathItem(callbackItem, at(callbackLocation, expression));
        }
      }
    }
  }

  for (const [path, item] of Object.entries(document.paths)) {
    if (!path.startsWith('/')) continue;
    const location = at('#/paths', path);
    const templateNames = new Set(Array.from(path.matchAll(TEMPLATE), (match) => match[1]));
    const shape = path.replace(TEMPLATE, '{}');
    if (/[{}]/.test(path.replace(TEMPLATE, ''))) {
      report(location, 'invalid path template ' + JSON.stringify(path));
      continue;
    }
    if (pathShapes.has(shape)) {
      report(location, 'identical path template to ' + JSON.stringify(pathShapes.get(shape)));
    } else {
      pathShapes.set(shape, path);
    }
    checkPathItem(item, location, templateNames);
  }
}

/** Validate a JSON OpenAPI 3.0 document with the bundled schema and local semantic rules. */
export function validateOpenApi(document) {
  if (!checkDocument(document)) return { valid: false, errors: checkDocument.errors.map(schemaError) };
  const errors = [];
  checkSemantics(document, errors);
  return { valid: errors.length === 0, errors };
}

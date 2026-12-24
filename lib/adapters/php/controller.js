import { isDeepStrictEqual } from 'node:util';
import { argument, arrayEntries, callInfo, literal, phpName, readRespectInput, readRespectValidation, readRuleMap, shortName, variableName } from './validation.js';
import { phpType, readResponses } from './response.js';
import { returnShape } from './phpdoc-shape.js';

const scopes = new Set(['function', 'method', 'closure', 'arrowfunc', 'class', 'interface', 'trait', 'enum']);
const reads = new Map(Object.entries({ query: 'query', get: 'query', post: 'body',
  cookie: 'cookie', header: 'header', file: 'body', json: 'body', route: 'path', param: 'mixed',
  input: 'mixed', all: 'mixed', only: 'mixed', except: 'mixed', validated: 'mixed',
}));
const superglobals = new Map([['_GET', 'query'], ['_POST', 'body'], ['_COOKIE', 'cookie'], ['_FILES', 'body']]);
const thinkInputs = new Map(Object.entries({ get: 'query', post: 'body', put: 'body', patch: 'body', delete: 'body',
  route: 'path', cookie: 'cookie', header: 'header', file: 'body', param: 'mixed', request: 'mixed',
}));
const requestClasses = new Set(['request', 'illuminate\\http\\request', 'illuminate\\support\\facades\\request',
  'symfony\\component\\httpfoundation\\request', 'think\\request', 'think\\facade\\request',
  'support\\request', 'webman\\http\\request', 'workerman\\protocols\\http\\request']);
const noNamedField = new Set(['all', 'only', 'except', 'validated']);

function descendants(root) {
  if (!root) return [];
  const nodes = [];
  const pending = [root];
  const seen = new Set();
  while (pending.length) {
    const node = pending.pop();
    if (!node?.kind || seen.has(node)) continue;
    seen.add(node);
    if (scopes.has(node.kind)) continue;
    nodes.push(node);
    const children = Object.values(node).flatMap((value) => Array.isArray(value) ? value : [value]);
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child && typeof child === 'object' && child.kind) pending.push(child);
    }
  }
  return nodes;
}

function qualify(name, scope) {
  if (!name) return '';
  if (name.startsWith('\\')) return name.slice(1);
  const parts = name.split('\\');
  if (parts[0].toLowerCase() === 'namespace') return [scope.namespace, ...parts.slice(1)].filter(Boolean).join('\\');
  const imported = scope.aliases.get(parts[0].toLowerCase());
  return imported ? [imported, ...parts.slice(1)].join('\\') : [scope.namespace, name].filter(Boolean).join('\\');
}

function scopeFor(nodes, namespace = '') {
  const aliases = new Map();
  const importedFunctions = new Set();
  for (const node of nodes) {
    if (node.kind !== 'usegroup') continue;
    for (const item of node.items ?? []) {
      const name = phpName(item.name);
      if (!name) continue;
      const alias = phpName(item.alias)?.toLowerCase() ?? shortName(name);
      if ((item.type ?? node.type) === 'function') importedFunctions.add(alias);
      if (item.type || node.type) continue;
      aliases.set(alias, [phpName(node.name), name].filter(Boolean).join('\\').replace(/^\\/, ''));
    }
  }
  return { namespace, aliases, importedFunctions };
}

const loc = (node) => node?.loc?.start?.offset;

function bindingsFor(handler, nodes) {
  const assignments = new Map();
  const direct = new Set((handler.body?.children ?? []).map((node) => node.expression));
  for (const node of nodes) {
    if (!['assign', 'assignref', 'pre', 'post', 'unset', 'foreach'].includes(node.kind)) continue;
    const targets = node.kind === 'unset' ? node.variables ?? []
      : node.kind === 'foreach' ? [node.key, node.value]
      : [node.left ?? node.what, ...(node.kind === 'assignref' ? [node.right] : [])];
    for (let target of targets) {
      while (['offsetlookup', 'propertylookup'].includes(target?.kind)) target = target.what;
      const names = target?.kind === 'list' || target?.kind === 'array'
        ? descendants(target).map(variableName).filter(Boolean) : [variableName(target)].filter(Boolean);
      for (const name of names) {
        const previous = assignments.get(name);
        const simple = target === node.left && node.kind === 'assign' && node.operator === '=' && direct.has(node);
        assignments.set(name, !previous && simple ? { value: node.right, at: loc(node) } : { ambiguous: true });
      }
    }
  }
  return (node) => {
    const seen = new Set();
    let name = variableName(node);
    while (name && !seen.has(name)) {
      const assignment = assignments.get(name);
      if (!assignment?.value || !(assignment.at < loc(node))) break;
      seen.add(name);
      node = assignment.value;
      name = variableName(node);
    }
    return node;
  };
}

function docFor(handler) {
  const doc = handler.leadingComments?.findLast((comment) => comment.value?.startsWith('/**'));
  if (!doc) return { params: new Map() };
  const lines = doc.value.slice(3, -2).split(/\r?\n/).map((line) => line.trim().replace(/^\*\s?/, ''));
  const body = [];
  const params = new Map();
  let tags = false;
  for (const line of lines) {
    if (line.startsWith('@')) tags = true;
    const param = /^@param\s+(\S+)\s+\$([\p{L}\p{N}_]+)(?:\s+(.*))?$/u.exec(line);
    if (param) params.set(param[2], { type: param[1], description: param[3] });
    if (!tags) body.push(line);
  }
  while (!body[0] && body.length) body.shift();
  while (!body.at(-1) && body.length) body.pop();
  const summary = body.shift();
  const description = body.join('\n').trim();
  return { params, ...(summary && { summary }), ...(description && { description }) };
}

function schemaFromDoc(type) {
  if (!type) return undefined;
  if (type.endsWith('[]')) return { type: 'array', items: schemaFromDoc(type.slice(0, -2)) ?? {} };
  if (type.startsWith('?')) {
    const schema = phpType(type.slice(1));
    return schema && { ...schema, nullable: true };
  }
  if (type.includes('|')) return phpType({ kind: 'uniontype', types: type.split('|') });
  return phpType(type);
}

function requestAccess(node, context) {
  node = context.resolve(node);
  const variable = variableName(node);
  if (superglobals.has(variable)) return { location: superglobals.get(variable) };
  if (node?.kind === 'offsetlookup') {
    const parent = requestAccess(node.what, context);
    if (!parent) return undefined;
    const name = literal(context.resolve(node.offset));
    if (typeof name !== 'string' && !Number.isInteger(name)) return { ...parent, dynamic: true };
    return { ...parent, name: parent.name ? parent.name + '.' + name : String(name) };
  }
  const call = callInfo(node);
  if (!call?.name) {
    if (node?.kind === 'call' && ['propertylookup', 'nullsafepropertylookup'].includes(node.what?.kind)
        && context.isRequest(node.what.what)) return { dynamic: true };
    return undefined;
  }
  const { args, name, receiver } = call;
  let location;
  let file = false;
  if (!receiver && name === 'input' && context.framework === 'thinkphp') location = 'mixed';
  else if (!receiver && ['request', 'cookie'].includes(name) && context.framework === 'laravel' && args.length) {
    location = name === 'cookie' ? 'cookie' : 'mixed';
  } else if (receiver && context.isRequest(receiver, call.static)) {
    location = reads.get(name);
    file = name === 'file';
    if (name === 'get' && context.framework === 'laravel' && !call.static) location = 'mixed';
    if (['put', 'patch', 'delete'].includes(name) && context.framework === 'thinkphp') location = 'body';
  } else if (receiver?.kind === 'propertylookup' && context.isRequest(receiver.what) && ['get', 'all'].includes(name)) {
    location = new Map([['query', 'query'], ['request', 'body'], ['headers', 'header'], ['cookies', 'cookie']])
      .get(phpName(receiver.offset)?.toLowerCase());
  }
  if (!location) return undefined;

  const key = context.resolve(argument(args, 0, 'key', 'name', 'field', 'index'));
  if (!key || noNamedField.has(name)) return { location };
  let field = literal(key);
  if (field === null || field === '') return { location };
  if (typeof field !== 'string') return { location, dynamic: true };
  let schema;
  if (context.framework === 'thinkphp') {
    if (!receiver && name === 'input') {
      const dot = field.indexOf('.');
      const prefix = dot >= 0 && field.slice(0, dot).toLowerCase();
      if (thinkInputs.has(prefix)) {
        location = thinkInputs.get(prefix);
        file = prefix === 'file';
        field = field.slice(dot + 1);
      }
    }
    const cast = /\/([adfbs])$/.exec(field);
    if (cast) {
      schema = phpType(({ a: 'array', d: 'int', f: 'float', b: 'bool', s: 'string' })[cast[1]]);
      field = field.slice(0, -2);
    }
  }
  const defaultType = !schema && !file;
  if (!schema) {
    const value = literal(context.resolve(argument(args, 1, 'default')));
    if (file) schema = { type: 'string', format: 'binary' };
    else if (typeof value === 'number') schema = { type: Number.isInteger(value) ? 'integer' : 'number' };
    else if (typeof value === 'boolean' || typeof value === 'string') schema = { type: typeof value };
  }
  return { location, defaultType: defaultType && !!schema, ...(field && { name: field }), ...(schema && { schema }) };
}

function addSchema(previous, next, note, name) {
  // file('images') tells us the item format; validation determines whether it is a list.
  if (previous.format === 'binary' && next.type === 'array') {
    return { ...next, items: { type: 'string', format: 'binary', ...next.items } };
  }
  // Do not silently narrow a mixed enum to a single type or overwrite a different union.
  if ((previous.anyOf && next.type) || (next.anyOf && previous.type)
      || (previous.anyOf && next.anyOf && !isDeepStrictEqual(previous.anyOf, next.anyOf))) {
    note('字段「' + name + '」存在互相冲突的类型', undefined, name);
    return previous;
  }
  if (previous.type && next.type && previous.type !== next.type) {
    note('字段「' + name + '」存在互相冲突的类型', undefined, name);
    return { anyOf: [previous, next] };
  }
  return { ...previous, ...next };
}

// Apply the display default only after validation and nested-field merging.
function completeField(schema) {
  if (!schema) return;
  if (!schema.type && !schema.anyOf && !schema.oneOf && !schema.allOf) schema.type = 'string';
  for (const child of Object.values(schema.properties ?? {})) completeField(child);
  if (schema.type === 'array') completeField(schema.items ??= {});
  for (const child of schema.anyOf ?? []) completeField(child);
}

function bodySchema(fields, note) {
  const root = { children: new Map(), schema: {} };
  for (const field of fields) {
    const parts = field.name.split('.');
    if (parts.some((part) => !part) || parts.length > 32 || parts[0] === '*') {
      note('请求体字段「' + field.name + '」的嵌套结构无法确定');
      continue;
    }
    let node = root;
    for (const part of parts) {
      if (!node.children.has(part)) node.children.set(part, { children: new Map(), schema: {} });
      node = node.children.get(part);
    }
    node.schema = addSchema(node.schema, field.schema, note, field.name);
    node.required ||= field.required;
  }
  function render(node, name) {
    const schema = { ...node.schema };
    const children = [...node.children].map(([key, child]) => [key, render(child, name ? name + '.' + key : key)]);
    if (!children.length) return { schema: schema.type === 'array' ? { items: {}, ...schema } : schema, required: node.required };
    const wildcard = children.find(([key]) => key === '*');
    if (schema.anyOf || (wildcard && children.length > 1) || (schema.type && schema.type !== (wildcard ? 'array' : 'object'))) {
      note('请求体字段「' + name + '」的嵌套结构与字段类型不一致', undefined, name);
      return { schema, required: node.required };
    }
    if (wildcard) return { schema: { ...schema, type: 'array', items: wildcard[1].schema }, required: node.required };
    const properties = Object.fromEntries(children.map(([key, child]) => [key, child.schema]));
    const required = children.filter(([, child]) => child.required).map(([key]) => key);
    return { schema: { ...schema, type: 'object', properties, ...(required.length && { required }) }, required: node.required || !!required.length };
  }
  return render(root, '');
}

function propertyOf(owner, name) {
  return owner?.node.body?.flatMap((part) => part.kind === 'propertystatement' ? part.properties : [])
    .find((property) => phpName(property.name) === name);
}

function validatorName(node) {
  if (node?.kind === 'staticlookup' && phpName(node.offset)?.toLowerCase() === 'class') return phpName(node.what);
  if (node?.kind === 'new') return phpName(node.what);
  const value = literal(node);
  return typeof value === 'string' ? value : undefined;
}

function frameworkRuleLocation(framework, method) {
  if (framework === 'webman') return undefined;
  return ['GET', 'HEAD', 'OPTIONS'].includes(method) ? 'query' : 'body';
}

export function createControllerIndex(sources) {
  const full = new Map();
  const simple = new Map();
  const functions = new Map();
  const fileScopes = new Map();
  function index(nodes, file, scope, range, rootScope) {
    rootScope.push({ ...scope, ...range });
    for (const node of nodes) {
      if (node.kind === 'namespace') {
        const children = node.children ?? [];
        index(children, file, scopeFor(children, phpName(node.name) ?? ''), {
          start: node.loc?.start?.line ?? 1, end: node.loc?.end?.line ?? Infinity,
        }, rootScope);
      }
      if (node.kind === 'function' && phpName(node.name)) {
        const key = [scope.namespace, phpName(node.name)].filter(Boolean).join('\\').toLowerCase();
        functions.set(key, functions.has(key) ? null : { node, scope });
      }
      if (node.kind !== 'class' || !phpName(node.name)) continue;
      const name = phpName(node.name);
      const key = [scope.namespace, name].filter(Boolean).join('\\').toLowerCase();
      const record = { node, file, scope, key };
      for (const [table, id] of [[full, key], [simple, name.toLowerCase()]]) {
        if (!table.has(id)) table.set(id, []);
        table.get(id).push(record);
      }
    }
  }
  for (const [file, { ast }] of sources) {
    const children = ast?.children ?? [];
    const scopes = [];
    index(children, file, scopeFor(children), { start: 1, end: Infinity }, scopes);
    fileScopes.set(file, scopes);
  }
  function scopeAt(file, line) {
    return fileScopes.get(file)?.findLast((scope) => scope.start <= line && scope.end >= line) ?? scopeFor([]);
  }
  function findClass(name, scope, framework, routeTarget = false) {
    if (typeof name !== 'string' || !name) return undefined;
    const normalized = name.replace(/^\\/, '').replaceAll('/', '\\');
    const candidates = (routeTarget ? [normalized, qualify(name, scope)] : [qualify(name, scope), normalized]).map((entry) => entry.toLowerCase());
    for (const candidate of new Set(candidates)) {
      if (full.has(candidate)) return full.get(candidate).length === 1 ? full.get(candidate)[0] : undefined;
    }
    if (routeTarget && framework === 'thinkphp') {
      const pieces = normalized.toLowerCase().split('\\');
      if (pieces.length > 1) {
        const suffix = [...pieces.slice(0, -1), 'controller', pieces.at(-1)].join('\\');
        const matches = [...full].filter(([key]) => key === suffix || key.endsWith('\\' + suffix)).flatMap(([, records]) => records);
        if (matches.length) return matches.length === 1 ? matches[0] : undefined;
      }
    }
    if (!name.includes('\\') && !name.includes('/')) {
      const matches = simple.get(normalized.toLowerCase());
      return matches?.length === 1 ? matches[0] : undefined;
    }
    return undefined;
  }
  function ancestry(owner) {
    const list = [];
    const visited = new Set();
    while (owner && !visited.has(owner)) {
      visited.add(owner);
      list.push(owner);
      owner = findClass(phpName(owner.node.extends), owner.scope);
    }
    return list;
  }
  function methodIn(owner, name) {
    for (const record of ancestry(owner)) {
      const handler = record.node.body?.find((node) => node.kind === 'method' && phpName(node.name)?.toLowerCase() === name.toLowerCase());
      if (handler) return { handler, owner: record };
    }
    return undefined;
  }
  function extendsClass(owner, targets) {
    for (const record of ancestry(owner)) {
      const base = phpName(record.node.extends ?? null);
      const resolved = qualify(base, record.scope).toLowerCase();
      if (targets.has(resolved) || targets.has(base?.toLowerCase())) return true;
    }
    return false;
  }

  // Resolve only the class PHP names here. A same-named class elsewhere is not evidence.
  function staticReturnType(call, scope) {
    const name = phpName(call.receiver);
    if (!name || !call.name || call.args.some((arg) => arg.kind === 'variadicplaceholder')) return;
    const records = full.get(qualify(name, scope).toLowerCase());
    if (records?.length !== 1) return;
    const methods = records[0].node.body.filter((member) => member.kind === 'method'
      && phpName(member.name)?.toLowerCase() === call.name);
    const [method] = methods;
    if (methods.length !== 1 || !method.isStatic || method.isAbstract
      || (method.visibility && method.visibility !== 'public')) return;
    const schema = phpType(method.type);
    if (!method.type || schema?.type === 'array') {
      const shape = returnShape(method);
      if (!shape) return;
      if (method.nullable || schema?.nullable) shape.nullable = true;
      else if (method.type && shape.nullable) return;
      return shape;
    }
    if (!['string', 'integer', 'number', 'boolean'].includes(schema?.type)) return;
    return method.nullable ? { ...schema, nullable: true } : schema;
  }

  function makeContext(handler, scope, owner, base) {
    const nodes = descendants(handler.body);
    const resolve = bindingsFor(handler, nodes);
    // Track whole input bags separately: validating into the same variable or trimming
    // one key does not change where the original request came from.
    const inputOrigins = new Map();
    const statements = new Set((handler.body?.children ?? []).map(stmt => stmt.expression));
    for (const node of nodes) {
      if (node.kind !== 'assign' || !variableName(node.left)) continue;
      const key = variableName(node.left);
      if (!inputOrigins.has(key)) inputOrigins.set(key, []);
      inputOrigins.get(key).push({ at: node.loc?.end?.offset, value: statements.has(node) && node.operator === '=' ? node.right : undefined });
    }
    const resolveClass = (name) => {
      if (name?.toLowerCase() === 'self' && owner) return owner.key;
      const resolved = qualify(name, scope);
      if (name && !name.includes('\\') && !scope.aliases.has(name.toLowerCase()) && !full.has(resolved.toLowerCase())) return name;
      return resolved;
    };
    const formClasses = new Set(['illuminate\\foundation\\http\\formrequest', 'formrequest']);
    const injections = new Map();
    const parameterTypes = new Map();
    const requestVars = new Set();
    for (const param of handler.arguments ?? []) {
      const name = phpName(param.name);
      const type = phpName(param.type);
      if (!name) continue;
      if (type) parameterTypes.set(name, type);
      const assigned = findClass(type, scope);
      if (assigned && base.framework === 'laravel' && extendsClass(assigned, formClasses)) {
        injections.set(name, assigned);
        requestVars.add(name);
      } else if (requestClasses.has(resolveClass(type).toLowerCase()) || (!type && /^(req|request)$/i.test(name))) {
        requestVars.add(name);
      }
    }
    const context = {
      ...base, nodes, resolve, resolveClass, scope, injections,
      validationInput(node) {
        const prior = inputOrigins.get(variableName(node))?.findLast(item => item.at < loc(node));
        const target = prior ? prior.value : node;
        return context.requestField(target) ? target : undefined;
      },
      respectRuleReturn(name) {
        // Resolve self only in the declaring class, never via inheritance or a short-name fallback.
        if (!owner || full.get(owner.key)?.length !== 1) return;
        const matches = owner.node.body.filter(member => member.kind === 'method'
          && phpName(member.name)?.toLowerCase() === name);
        const [method] = matches;
        if (matches.length !== 1 || !method.isStatic || method.isAbstract || method.byref || method.arguments.length) return;
        const statements = method.body?.children;
        if (statements?.length === 1 && statements[0].kind === 'return') return statements[0].expr;
      },
      constantValue(node, declaring = owner) {
        const symbol = node.what?.kind === 'selfreference' ? 'self' : phpName(node.what);
        const key = phpName(node.offset);
        if (!symbol || !key || node.offset.kind !== 'identifier') return;
        const target = symbol.toLowerCase() === 'self' ? declaring?.key : qualify(symbol, declaring?.scope ?? scope);
        const records = full.get(target?.toLowerCase());
        if (records?.length !== 1) return;
        const [record] = records;
        const matches = record.node.body.flatMap(part =>
          part.kind === 'classconstant' && (record === declaring || !part.visibility || part.visibility === 'public')
            ? part.constants.filter(item => phpName(item.name) === key) : []);
        if (matches.length === 1) return { value: matches[0].value, owner: record };
      },
      isBuiltin(target) {
        const raw = phpName(target);
        if (raw?.startsWith('\\')) return true;
        const name = raw?.toLowerCase();
        return !!name && !scope.importedFunctions.has(name)
          && !functions.has([scope.namespace, name].filter(Boolean).join('\\').toLowerCase());
      },
      globalJsonHelper(target) {
        const raw = phpName(target);
        const name = raw?.replace(/^\\/, '').toLowerCase();
        if (!name || name.includes('\\') || functions.has('json')) return;
        if (!raw.startsWith('\\') && (scope.importedFunctions.has(name)
          || (scope.namespace && functions.has(scope.namespace.toLowerCase() + '\\' + name)))) return;
        const helper = functions.get(name);
        if (helper && !helper.scope.importedFunctions.has('json')) return helper.node;
      },
      isRequest(node, isStatic = false) {
        node = resolve(node);
        if (isStatic) return requestClasses.has(resolveClass(phpName(node)).toLowerCase());
        if (requestVars.has(variableName(node))) return true;
        if (node?.kind === 'propertylookup' && variableName(node.what) === 'this' && phpName(node.offset)?.toLowerCase() === 'request') return true;
        const call = callInfo(node);
        return call?.name === 'request' && !call.receiver && call.args.length === 0;
      },
      knownType(node) {
        if (node?.kind === 'staticlookup') {
          const value = literal(context.constantValue(node)?.value);
          if (typeof value === 'number') return { type: Number.isInteger(value) ? 'integer' : 'number' };
          if (typeof value === 'string' || typeof value === 'boolean') return { type: typeof value };
        }
        const requestType = requestAccess(node, context)?.schema;
        if (requestType) return requestType;
        const call = callInfo(node);
        if (call?.static) return staticReturnType(call, scope);
        const variable = variableName(node);
        if (variable) return base.knownParams.get(variable) ?? phpType(parameterTypes.get(variable));
        if (!['propertylookup', 'nullsafepropertylookup'].includes(node?.kind)) return undefined;
        const receiver = resolve(node.what);
        const receiverType = receiver?.kind === 'new' ? phpName(receiver.what) : parameterTypes.get(variableName(receiver));
        const record = variableName(receiver) === 'this' ? owner : findClass(receiverType, scope);
        const name = phpName(node.offset);
        for (const item of ancestry(record)) {
          const property = propertyOf(item, name);
          const type = phpType(property?.type);
          if (type) return { ...type, ...(property.nullable && { nullable: true }) };
          const doc = [...(property?.leadingComments ?? []), ...(item.node.leadingComments ?? [])].map((comment) => comment.value).join('\n');
          for (const match of doc.matchAll(/@property(?:-read)?\s+(\S+)\s+\$([^\s*]+)/g)) {
            if (match[2] === name) return schemaFromDoc(match[1]);
          }
        }
        return undefined;
      },
      requestField(node) { return requestAccess(node, context); },
    };
    return context;
  }

  function rulesForClass(record, context, scene) {
    const ruleMethod = methodIn(record, 'rules') ?? methodIn(record, 'rule');
    const methodNodes = ruleMethod ? descendants(ruleMethod.handler.body) : [];
    const returns = methodNodes.filter((node) => node.kind === 'return' && node.expr);
    let ruleContext = context;
    let expression;
    if (ruleMethod) {
      if (returns.length !== 1 || !(ruleMethod.handler.body?.children ?? []).includes(returns[0])) {
        context.note('验证类的规则方法存在动态分支或无法确定返回值');
        return [];
      }
      ruleContext = makeContext(ruleMethod.handler, ruleMethod.owner.scope, ruleMethod.owner, context);
      expression = returns[0].expr;
    } else {
      const declaring = ancestry(record).find((owner) => propertyOf(owner, 'rule') || propertyOf(owner, 'rules'));
      if (declaring) {
        expression = (propertyOf(declaring, 'rule') ?? propertyOf(declaring, 'rules')).value;
        ruleContext = { ...context, resolve: (value) => value, resolveClass: (name) => qualify(name, declaring.scope) };
      }
    }
    let fields = readRuleMap(expression, ruleContext);
    if (scene) {
      const declaring = ancestry(record).find((owner) => propertyOf(owner, 'scene'));
      const scenes = propertyOf(declaring, 'scene')?.value;
      const entry = scenes?.kind === 'array' && arrayEntries(scenes).find((item) => literal(item.key) === scene);
      const selected = entry?.value?.kind === 'array' && arrayEntries(entry.value).map((item) => literal(item.value));
      if (!selected || selected.some((field) => typeof field !== 'string')) {
        context.note('验证场景「' + scene + '」无法静态读取');
        return [];
      }
      fields = fields.filter((field) => selected.includes(field.name));
    }
    return fields;
  }

  function rulesFromInput(arg, context, scene) {
    const node = context.resolve(arg);
    const symbol = validatorName(node);
    if (symbol) {
      const dot = symbol.indexOf('.');
      const name = dot >= 0 ? symbol.slice(0, dot) : symbol;
      const owner = findClass(name, context.scope);
      if (owner) return rulesForClass(owner, context, scene ?? (dot >= 0 ? symbol.slice(dot + 1) : undefined));
      context.note('无法定位验证类「' + name + '」');
      return [];
    }
    return readRuleMap(node, context);
  }

  function thinkValidation(call, context) {
    let receiver = context.resolve(call.receiver);
    let scene;
    for (let wrapper = callInfo(receiver); wrapper?.receiver && ['scene', 'failexception', 'batch', 'message'].includes(wrapper.name); wrapper = callInfo(receiver)) {
      if (wrapper.name === 'scene' && scene === undefined) {
        scene = literal(context.resolve(argument(wrapper.args, 0, 'scene')));
        if (typeof scene !== 'string') {
          context.note('ThinkValidate 的场景名称无法静态确定');
          return { fields: [] };
        }
      }
      receiver = context.resolve(wrapper.receiver);
    }
    const helper = callInfo(receiver);
    const input = argument(call.args, 0, 'data', 'input');
    if (helper?.name === 'validate' && !helper.receiver) {
      return { input, fields: rulesFromInput(argument(helper.args, 0, 'validate', 'rules'), context, scene) };
    }
    if (receiver?.kind === 'new') {
      const symbol = phpName(receiver.what);
      const record = findClass(symbol, context.scope);
      const parentTypes = new Set(['think\\validate', 'think\\validator', 'validate']);
      if (record && extendsClass(record, parentTypes)) return { input, fields: rulesForClass(record, context, scene) };
      if (parentTypes.has(context.resolveClass(symbol).toLowerCase())) {
        return { input, fields: rulesFromInput(argument(receiver.arguments ?? [], 0, 'rule', 'rules'), context, scene) };
      }
    }
    return undefined;
  }

  function validationAt(node, context) {
    const call = callInfo(node);
    if (!call?.name) return undefined;
    const { name, receiver, args } = call;
    if (['validate', 'assert', 'check'].includes(name) && receiver && !call.static) {
      const respect = readRespectValidation(call, context);
      if (respect) return respect;
    }
    if (name === 'validate' && receiver && !call.static) {
      if (context.isRequest(receiver)) return { fields: rulesFromInput(argument(args, 0, 'rules'), context) };
      if (variableName(receiver) === 'this') {
        const input = argument(args, 0, 'data', 'request', 'input');
        const rules = argument(args, 1, 'validate', 'rules');
        return { input, fields: rulesFromInput(rules, context) };
      }
    }
    const facade = call.static && context.resolveClass(phpName(receiver)).toLowerCase();
    if (name === 'input' && facade === 'respect\\validation\\validator') {
      const input = context.validationInput(argument(args, 0, 'input', 'data'));
      if (input) return { input, fields: readRespectInput(call, {
        ...context, note: context.noteFor(context.requestField(input)?.location),
      }) };
    }
    if (name === 'validate' && shortName(facade || '') === 'basevalidator') {
      const input = context.validationInput(argument(args, 0, 'data'));
      if (input) return { input, fields: readRuleMap(argument(args, 1, 'rules'), {
        ...context, baseValidator: true, note: context.noteFor(context.requestField(input)?.location),
      }) };
    }
    if ((name === 'make' && ['validator', 'illuminate\\support\\facades\\validator', 'illuminate\\validation\\factory', 'support\\validation\\validator'].includes(facade))
        || (name === 'validator' && !receiver)) {
      return { input: argument(args, 0, 'data', 'input'), fields: rulesFromInput(argument(args, 1, 'rules'), context) };
    }
    if (['thinkphp', 'webman'].includes(context.framework) && name === 'check' && receiver) return thinkValidation(call, context);
    return undefined;
  }

  function analyze(route, pathParams, framework) {
    const path = (pathParams ?? []).map((param) => ({ ...param, schema: { ...param.schema } }));
    const notes = new Set();
    // Track affected sections at the source rather than interpreting translated text.
    const diagnosticCodes = new Set();
    const diagnosticFields = new Map();
    const incomplete = new Set();
    const report = (fallback, ...sections) => (message, code = fallback, field) => {
      notes.add(message);
      diagnosticCodes.add(code);
      if (field) {
        if (!diagnosticFields.has(code)) diagnosticFields.set(code, new Set());
        diagnosticFields.get(code).add(field);
      }
      for (const section of sections) incomplete.add(section);
    };
    const note = report('request_unknown', 'params', 'requestBody');
    const paramNote = report('parameter_unknown', 'params');
    const bodyNote = report('body_unknown', 'requestBody');
    const noteFor = location => !location || location === 'mixed' ? note : location === 'body' ? bodyNote : paramNote;
    const handlerNote = report('handler_unknown', 'params', 'requestBody', 'responses');
    const result = { params: path, responses: [] };
    try {
      let handler = route.handler;
      let scope = scopeAt(route.file, route.line);
      let owner;
      if (route.target) {
        const { className, method } = route.target;
        if (method) result.name = method;
        const record = findClass(className, scope, framework, true);
        const found = method && methodIn(record, method);
        if (found) {
          ({ handler, owner } = found);
          scope = owner.scope;
          result.source = { file: owner.file, line: handler.loc?.start?.line ?? 1 };
        } else handlerNote('无法唯一定位控制器方法「' + className + '::' + method + '」');
      }
      if (!handler?.body) {
        if (!notes.size) handlerNote('无法静态读取路由处理器');
      } else {
        const { params: docParams, ...documentation } = docFor(handler);
        Object.assign(result, documentation);
        const paths = new Map(path.map((param) => [param.name, param]));
        const positions = new Map();
        const body = new Map();
        const knownParams = new Map();
        const resolvedFields = new Map();
        const defaults = new Map();
        let hasBody = false;
        const noteSource = (field) => note('请求字段' + (field ? '「' + field + '」' : '') + '的来源无法在查询参数和请求体之间静态区分');
        const add = (location, name, schema = {}, required = false, defaultType = false) => {
          if (location === 'body') hasBody = true;
          if (!name) return;
          const position = location === 'header' ? name.toLowerCase() : name;
          if (location === 'path') {
            const existing = paths.get(position);
            if (existing) existing.schema = { ...existing.schema, ...schema };
            else paramNote('请求读取了路由未声明的路径参数「' + name + '」');
            return;
          }
          if (!['query', 'header', 'cookie', 'body'].includes(location)) {
            noteSource(name);
            return;
          }
          const key = location === 'body' ? position : location + ':' + position;
          const table = location === 'body' ? body : positions;
          const existing = table.get(key);
          if (defaultType) {
            defaults.set(key, schema.type);
            schema = {};
          }
          if (existing) {
            existing.schema = addSchema(existing.schema, schema, noteFor(location), name);
            existing.required ||= required;
          } else table.set(key, { ...(location !== 'body' && { in: location }), name, schema, required });
          if (!resolvedFields.has(name)) resolvedFields.set(name, new Set());
          resolvedFields.get(name).add(location);
        };
        for (const param of handler.arguments ?? []) {
          const name = phpName(param.name);
          const schema = phpType(param.type) ?? schemaFromDoc(docParams.get(name)?.type);
          if (schema) knownParams.set(name, { ...schema, ...(param.nullable && { nullable: true }) });
        }
        for (const [name, param] of paths) {
          const schema = knownParams.get(name) ?? schemaFromDoc(docParams.get(name)?.type);
          if (schema) param.schema = { ...param.schema, ...schema };
          if (docParams.get(name)?.description) param.description = docParams.get(name).description;
        }
        const context = makeContext(handler, scope, owner, { framework, note, noteFor, knownParams });
        const mixedReads = new Set();
        for (const node of context.nodes) {
          if (node.kind === 'call' || node.kind === 'offsetlookup') {
            const access = context.requestField(node);
            if (!access) continue;
            const { location, name, schema, dynamic } = access;
            if (dynamic) noteFor(location)('请求字段名或读取方法无法静态确定');
            if (location === 'mixed') {
              if (name && paths.has(name) && framework === 'thinkphp') add('path', name, schema);
              else mixedReads.add(name);
            } else if (location) add(location, name, schema, false, access.defaultType);
          }
        }
        const inferred = frameworkRuleLocation(framework, route.method);
        const ruled = new Set();
        const mergeValidation = (fields, input, suggested) => {
          const access = context.requestField(input);
          for (const field of fields) {
            const explicit = resolvedFields.get(field.name);
            const location = field.location !== 'mixed' && field.location
              || access?.location !== 'mixed' && access?.location
              || (explicit?.size === 1 ? [...explicit][0] : undefined)
              || (paths.has(field.name) && framework === 'thinkphp' ? 'path' : undefined)
              || (explicit?.size ? undefined : suggested);
            if (location || explicit?.size === 1) ruled.add(field.name);
            if (explicit?.size > 1 && !access?.location && !field.location) noteSource(field.name);
            if (location) {
              add(location, field.name, field.schema, field.required);
            } else noteSource(field.name);
          }
        };
        for (const record of context.injections.values()) mergeValidation(rulesForClass(record, context), undefined, inferred);
        for (const node of context.nodes) {
          const validation = validationAt(node, context);
          if (validation) mergeValidation(validation.fields, validation.input, inferred);
          const call = callInfo(node);
          if (node.kind === 'isset' || node.kind === 'empty' || (!call?.receiver && ['isset', 'empty', 'array_key_exists'].includes(call?.name))) {
            const checks = descendants(node).filter((child) => child.kind === 'offsetlookup' && !context.requestField(child));
            if (checks.length) note('存在手工输入检查，无法确认静态验证约束');
          }
        }
        for (const field of mixedReads) {
          if (framework === 'webman' || !field || (!ruled.has(field) && !resolvedFields.has(field))) noteSource(field);
        }
        for (const table of [body, positions]) {
          for (const [key, { schema }] of table) {
            if (!schema.type && !schema.anyOf && defaults.has(key)) schema.type = defaults.get(key);
          }
        }
        result.params = [...path, ...positions.values()];
        if (hasBody) {
          const rendered = bodySchema(body.values(), bodyNote);
          result.requestBody = {
            contentType: 'multipart/form-data',
            schema: body.size ? rendered.schema : { type: 'object' },
            required: Boolean(rendered.required),
          };
        }
        result.responses = readResponses(handler, { ...context, note: report('response_schema_unknown', 'responses') });
      }
    } catch {
      handlerNote('控制器中有无法安全读取的 PHP 语法，已保留已识别的信息', 'handler_incomplete');
    }
    for (const param of result.params) completeField(param.schema ??= {});
    completeField(result.requestBody?.schema);
    for (const response of result.responses) completeField(response.schema);
    const coverage = (section, known) => !incomplete.has(section) ? 'complete' : known ? 'partial' : 'unknown';
    result.completeness = {
      params: coverage('params', result.params.length),
      requestBody: coverage('requestBody', result.requestBody?.schema?.properties),
      responses: coverage('responses', result.responses.length),
    };
    if (notes.size) {
      result.notes = [...notes];
      result.diagnosticCodes = [...diagnosticCodes].sort();
      if (diagnosticFields.size) result.diagnosticFields = Object.fromEntries(
        [...diagnosticFields].map(([code, fields]) => [code, [...fields]]));
    }
    return result;
  }
  return { analyze };
}

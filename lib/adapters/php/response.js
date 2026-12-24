import { argument, arrayEntries, callInfo, literal, phpName, shortName } from './validation.js';

const statusConstants = new Map(Object.entries({
  HTTP_CONTINUE: 100, HTTP_OK: 200, HTTP_CREATED: 201, HTTP_ACCEPTED: 202,
  HTTP_NO_CONTENT: 204, HTTP_MOVED_PERMANENTLY: 301, HTTP_FOUND: 302,
  HTTP_NOT_MODIFIED: 304, HTTP_BAD_REQUEST: 400, HTTP_UNAUTHORIZED: 401,
  HTTP_FORBIDDEN: 403, HTTP_NOT_FOUND: 404, HTTP_METHOD_NOT_ALLOWED: 405,
  HTTP_CONFLICT: 409, HTTP_GONE: 410, HTTP_UNPROCESSABLE_ENTITY: 422,
  HTTP_UNPROCESSABLE_CONTENT: 422, HTTP_TOO_MANY_REQUESTS: 429,
  HTTP_INTERNAL_SERVER_ERROR: 500, HTTP_BAD_GATEWAY: 502, HTTP_SERVICE_UNAVAILABLE: 503,
}));

export function phpType(node) {
  const raw = phpName(node)?.toLowerCase();
  const type = {
    int: 'integer', integer: 'integer', float: 'number', double: 'number', real: 'number',
    bool: 'boolean', boolean: 'boolean', false: 'boolean', true: 'boolean', string: 'string',
    binary: 'string', array: 'array', object: 'object', null: 'null',
  }[raw];
  if (typeof type === 'string') return { type, ...(type === 'array' ? { items: {} } : {}) };
  if (node?.kind === 'uniontype') {
    const branches = node.types.map(phpType);
    if (branches.some((branch) => !branch)) return undefined;
    const types = [...new Set(branches.map((branch) => branch.type))];
    if (types.length === 1) return branches[0];
    if (types.length === 2 && types.includes('null')) return { ...branches.find((branch) => branch.type !== 'null'), nullable: true };
    return { anyOf: [...new Map(branches.map((branch) => [branch.type, branch])).values()] };
  }
  return undefined;
}

function valueStatus(node, context) {
  const value = context.resolve(node);
  let number = literal(value);
  if (value?.kind === 'staticlookup') {
    const type = shortName(phpName(value.what));
    if (['response', 'jsonresponse'].includes(type)) number = statusConstants.get(phpName(value.offset));
  }
  if (typeof number === 'string' && /^\d{3}$/.test(number)) number = Number(number);
  return Number.isInteger(number) && number >= 100 && number <= 599 ? String(number) : undefined;
}

function castSchema(node, context, field, depth, visited) {
  const type = phpType(node.type);
  if (type?.type === 'array' || type?.type === 'object') {
    if (context.resolve(node.expr)?.kind === 'array') {
      const schema = schemaFromValue(node.expr, context, field, depth + 1, visited);
      if (type.type === schema.type) return schema;
    }
    return type;
  }
  return type;
}

function noteField(context, field, message) {
  context.note('响应「' + field + '」' + message, undefined, field.replace(/^响应体\.?/, ''));
}

function recordSchema(node, context, field, depth, visited) {
  const entries = new Map();
  let nextKey = 0;
  let unknownKey = false;
  for (const entry of arrayEntries(node)) {
    if (entry.unpack || entry.byRef) {
      unknownKey ||= Boolean(entry.unpack);
      noteField(context, field, '含数组展开或引用');
      if (entry.unpack) continue;
    }
    let key = entry.key ? literal(entry.key) : nextKey;
    if (entry.key && key === undefined) {
      noteField(context, field, '含动态字段名');
      unknownKey = true;
      continue;
    }
    if (key === null) key = '';
    if (typeof key === 'boolean') key = Number(key);
    if (typeof key === 'number') key = Math.trunc(key);
    if (typeof key === 'string' && /^(?:0|-?[1-9]\d*)$/.test(key) && Number.isSafeInteger(Number(key))) key = Number(key);
    if (typeof key === 'number' && key >= nextKey) nextKey = key + 1;
    entries.set(key, entry.value);
  }
  const isList = [...entries.keys()].every((key, index) => key === index);
  if (isList && !unknownKey) {
    const schemas = [...entries.values()].map((value, index) => schemaFromValue(value, context, field + '[' + index + ']', depth + 1, visited));
    return { type: 'array', items: mergeSchemas(schemas) ?? {} };
  }
  const properties = [...entries].filter(([key]) => !unknownKey || typeof key === 'string')
    .map(([key, value]) => [key, schemaFromValue(value, context, field + '.' + key, depth + 1, visited)]);
  if (unknownKey && isList && !properties.length) return {};
  return { type: 'object', properties: Object.fromEntries(properties), ...(properties.length && { required: properties.map(([name]) => String(name)) }) };
}

function mergeSchemas(schemas) {
  const unique = [...new Map(schemas.map((schema) => [JSON.stringify(schema), schema])).values()];
  if (unique.length === 1) return unique[0];
  if (unique.length > 1) return { anyOf: unique };
  return undefined;
}

function schemaFromValue(node, context, field = '响应体', depth = 0, visited = new Set()) {
  node = context.resolve(node);
  if (!node || depth > 32 || visited.has(node)) {
    noteField(context, field, '类型未知');
    return {};
  }
  const next = new Set(visited).add(node);
  if (node.kind === 'array') return recordSchema(node, context, field, depth, next);
  if (node.kind === 'cast') {
    const schema = castSchema(node, context, field, depth, next);
    if (schema) return schema;
  }
  const value = literal(node);
  if (value === null) return { type: 'null' };
  if (typeof value === 'number') {
    const expression = node.kind === 'unary' ? node.what : node;
    const numericSource = String(expression.value);
    const isFloat = !/^0[xob]/i.test(numericSource) && /[.e]/i.test(numericSource);
    return { type: Number.isInteger(value) && !isFloat ? 'integer' : 'number' };
  }
  if (typeof value === 'string' || typeof value === 'boolean') return { type: typeof value };
  if (node.kind === 'encapsed' || (node.kind === 'bin' && node.type === '.')) return { type: 'string' };
  const call = callInfo(node);
  if (!call?.receiver && call?.name && ['intval', 'floatval', 'doubleval', 'strval', 'boolval'].includes(call.name)) {
    return phpType(call.name.slice(0, -3));
  }
  const known = context.knownType(node);
  if (known) return known;
  noteField(context, field, '类型未知');
  return {};
}

function responseRecord(status, data, context, description) {
  return { status, ...(description && { description }), ...(data && { schema: schemaFromValue(data, context) }) };
}

// Only inline a single, unconditional Webman json() return. Keep caller and
// helper variables separate, and never mutate the cached PHP syntax tree.
function wrappedJson(helper, args, context, status) {
  const statements = helper?.body?.children;
  if (statements?.length !== 1 || statements[0].kind !== 'return') return;
  const json = callInfo(statements[0].expr);
  if (json?.name !== 'json' || json.receiver || json.args.length !== 1) return;
  const data = argument(json.args, 0, 'data');
  if (data?.kind !== 'array') return;

  const params = helper.arguments ?? [];
  const supplied = new Map();
  for (const [index, arg] of args.entries()) {
    if (['variadic', 'variadicplaceholder'].includes(arg.kind)) return;
    const named = arg.kind === 'namedargument';
    const name = named ? arg.name : phpName(params[index]?.name);
    if (!name || supplied.has(name)) return;
    supplied.set(name, named ? arg.value : arg);
  }
  const bindings = new Map();
  for (const param of params) {
    const name = phpName(param.name);
    const value = supplied.get(name) ?? param.value;
    if (!value || param.variadic || param.byref) return;
    supplied.delete(name);
    const scalar = !param.nullable && param.value?.kind !== 'nullkeyword'
      && ['integer', 'number', 'string', 'boolean'].includes(phpType(param.type)?.type);
    bindings.set(name, scalar ? { kind: 'cast', type: param.type, expr: value } : value);
  }
  if (supplied.size) return;

  function bind(node) {
    if (node?.kind === 'variable') return bindings.get(node.name);
    if (node?.kind === 'cast') {
      const expr = bind(node.expr);
      return expr && { ...node, expr };
    }
    if (node?.kind !== 'array') return literal(node) === undefined ? undefined : node;
    const items = [];
    for (const entry of arrayEntries(node)) {
      if (entry.unpack || entry.byRef || (entry.key && literal(entry.key) === undefined)) return;
      const value = bind(entry.value);
      if (!value) return;
      items.push({ ...entry, kind: 'entry', value });
    }
    return { ...node, items };
  }
  const body = bind(data);
  if (body) return responseRecord(status, body, context);
}

// Laravel fixes download() at HTTP 200. Only trust an explicit literal MIME header,
// never a file extension, action name or an opaque service return.
function downloadResponse(call, context) {
  const factory = callInfo(call.receiver);
  if (context.framework !== 'laravel' || call.static || factory?.name !== 'response' || factory.receiver
    || factory.args.length || !context.isBuiltin(call.receiver.what) || !argument(call.args, 0, 'file')) return;
  const headers = context.resolve(argument(call.args, 2, 'headers'));
  if (headers?.kind !== 'array') return;
  let contentType;
  for (const entry of arrayEntries(headers)) {
    const key = literal(entry.key);
    if (entry.unpack || typeof key !== 'string') return;
    if (key.toLowerCase() !== 'content-type') continue;
    const value = literal(context.resolve(entry.value));
    if (contentType || typeof value !== 'string' || !/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(value)) return;
    contentType = value.toLowerCase();
  }
  if (contentType) return { status: '200', contentType, schema: { type: 'string', format: 'binary' } };
}

function readResponse(node, context, defaultStatus) {
  node = context.resolve(node);
  if (!node || node.kind === 'nullkeyword') return undefined;
  const call = callInfo(node);
  if (!call) {
    if (node.kind === 'new' && shortName(phpName(node.what)) === 'jsonresponse') {
      const args = node.arguments ?? [];
      const code = argument(args, 1, 'status', 'statusCode');
      return responseRecord(code ? valueStatus(code, context) : defaultStatus, argument(args, 0, 'data'), context);
    }
    if (node.kind === 'array' && context.framework === 'laravel') return responseRecord(defaultStatus, node, context);
    return undefined;
  }
  if (call.name === 'download') return downloadResponse(call, context);
  if (call.name === 'json') {
    const factory = callInfo(call.receiver);
    const facade = phpName(call.receiver);
    if (!call.receiver || (call.static && shortName(facade) === 'response') || (factory?.name === 'response' && !factory.receiver)) {
      // webman json() takes JSON encoding flags as the second argument.
      const positionalCode = context.framework === 'webman' && !call.receiver ? -1 : 1;
      const code = argument(call.args, positionalCode, 'status', 'statusCode', 'code');
      return responseRecord(code ? valueStatus(code, context) : defaultStatus, argument(call.args, 0, 'data'), context);
    }
  }
  if (['withstatus', 'setstatuscode', 'code'].includes(call.name) && call.receiver && !call.static) {
    const record = readResponse(call.receiver, context, defaultStatus);
    if (!record) return undefined;
    return { ...record, status: valueStatus(argument(call.args, 0, 'status', 'statusCode', 'code'), context) };
  }
  if (call.name === 'response' && !call.receiver) {
    const data = argument(call.args, 0, 'data', 'content', 'body');
    const code = argument(call.args, 1, 'status', 'statusCode', 'code');
    // The generic response helper may return HTML or other content types.
    if (data || code) return responseRecord(code ? valueStatus(code, context) : defaultStatus, undefined, context);
  }
  if (['success', 'error'].includes(call.name) && context.framework === 'thinkphp' && (!call.receiver || call.receiver?.name === 'this')) {
    context.note('ThinkPHP ' + call.name + ' 响应格式取决于应用配置');
    return responseRecord(defaultStatus, undefined, context, call.name === 'success' ? '成功响应' : '错误响应');
  }
  if (context.framework === 'webman' && !call.receiver) {
    return wrappedJson(context.globalJsonHelper(node.what), call.args, context, defaultStatus);
  }
  return undefined;
}

export function readResponses(handler, context) {
  const records = new Map();
  const add = (record) => {
    if (!record.status) {
      context.note('HTTP 响应状态码无法静态确定');
      return;
    }
    const { status, description, schema, contentType } = record;
    const key = contentType ? `${status}:${contentType}` : status;
    const previous = records.get(key);
    if (previous) {
      if (schema) previous.schemas.push(schema);
    } else records.set(key, { status, ...(description && { description }), ...(contentType && { contentType }),
      schemas: schema ? [schema] : [] });
  };
  let defaultStatus = '200';
  const defaultAt = (lineOffset) => {
    let status = '200';
    for (const setter of statusSetters) {
      if (setter.at >= lineOffset) break;
      status = setter.status;
    }
    return status;
  };
  const statusSetters = [];
  const defaults = new Set();
  for (const statement of handler?.body?.children ?? []) {
    const call = callInfo(statement.expression);
    if (call?.name === 'http_response_code' && !call.receiver && call.args.length) defaults.add(statement.expression);
  }
  const returned = [];
  for (const node of context.nodes) {
    if (node.kind === 'return') {
      if (node.expr) returned.push({ expr: node.expr, at: node.loc?.start?.offset ?? Infinity });
    }
    const call = callInfo(node);
    if (!call?.name || call.receiver) continue;
    const code = argument(call.args, ['abort_if', 'abort_unless'].includes(call.name) ? 1 : 0, 'status', 'code');
    if (['abort', 'abort_if', 'abort_unless'].includes(call.name)) {
      add(responseRecord(valueStatus(code, context), undefined, context, '错误响应'));
    } else if (call.name === 'http_response_code' && code) {
      const status = valueStatus(code, context);
      if (defaults.has(node)) {
        defaultStatus = status;
        statusSetters.push({ at: node.loc?.start?.offset ?? 0, status });
        if (!status) context.note('HTTP 响应状态码无法静态确定');
      } else {
        add(responseRecord(status, undefined, context));
        context.note('条件设置的 HTTP 响应状态无法静态关联到返回值');
      }
    }
  }
  if (handler?.kind === 'arrowfunc') returned.push({ expr: handler.body, at: Infinity });
  for (const { expr, at } of returned) {
    const record = readResponse(expr, context, defaultAt(at));
    if (record) add(record);
    else if (context.resolve(expr)?.kind !== 'nullkeyword') {
      const line = expr.loc?.start?.line;
      const location = line ? `第 ${line} 行` : '当前接口';
      const call = callInfo(context.resolve(expr));
      const download = call?.name === 'download' && callInfo(call.receiver)?.name === 'response';
      const message = download ? `${location}返回下载文件，请核对文件类型和响应状态码`
        : `${location}的返回格式无法自动识别，请核对返回值和响应状态码`;
      context.note(message, download ? 'download_type_unknown' : 'response_format_unknown');
    }
  }
  if (!returned.length && statusSetters.length) add(responseRecord(defaultStatus, undefined, context));
  return [...records.values()].map(({ schemas, ...record }) => {
    const schema = mergeSchemas(schemas);
    return schema ? { ...record, schema } : record;
  });
}

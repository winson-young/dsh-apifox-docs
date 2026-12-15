// Read only static PHP syntax. Every value from the target project remains data.
export function phpName(node) {
  if (typeof node === 'string') return node;
  return ['identifier', 'name', 'typereference'].includes(node?.kind) && typeof node.name === 'string'
    ? node.name : undefined;
}

export function variableName(node) {
  return node?.kind === 'variable' && typeof node.name === 'string' ? node.name : undefined;
}

export function shortName(name) {
  return (name ?? '').split('\\').at(-1).toLowerCase();
}

export function callInfo(node) {
  if (node?.kind !== 'call') return undefined;
  const args = node.arguments ?? [];
  const target = node.what;
  if (['propertylookup', 'nullsafepropertylookup', 'staticlookup'].includes(target?.kind)) {
    return { receiver: target.what, name: phpName(target.offset)?.toLowerCase(), args, static: target.kind === 'staticlookup' };
  }
  return { name: phpName(target)?.replace(/^\\/, '')?.toLowerCase(), args, static: false };
}

export function argument(args, position, ...names) {
  const named = args.find((arg) => arg.kind === 'namedargument' && names.includes(arg.name));
  return named?.value ?? args.filter((arg) => arg.kind !== 'namedargument')[position];
}

export function literal(node) {
  if (node?.kind === 'string' || node?.kind === 'boolean') return node.value;
  if (node?.kind === 'nullkeyword') return null;
  if (node?.kind === 'number') {
    const text = String(node.value).replaceAll('_', '');
    const value = /^0[0-7]+$/.test(text) ? Number.parseInt(text, 8) : Number(text);
    return Number.isFinite(value) ? value : undefined;
  }
  if (node?.kind === 'unary' && ['-', '+'].includes(node.type)) {
    const value = literal(node.what);
    if (typeof value === 'number') return node.type === '-' ? -value : value;
  }
  return undefined;
}

export function arrayEntries(node) {
  return (node?.items ?? []).map((item) => item.kind === 'entry' ? item : { key: null, value: item });
}

const types = new Map(Object.entries({
  int: 'integer', integer: 'integer', float: 'number', double: 'number', numeric: 'number',
  decimal: 'number', number: 'number', bool: 'boolean', boolean: 'boolean', string: 'string',
  array: 'array', list: 'array', object: 'object', file: 'string', image: 'string',
  alpha: 'string', alphanum: 'string', alpha_num: 'string', alphadash: 'string', alpha_dash: 'string',
}));
const formats = new Map(Object.entries({
  date: 'date', dateformat: 'date', date_format: 'date', email: 'email', uuid: 'uuid',
  url: 'uri', active_url: 'uri', ip: 'ip', ipv4: 'ipv4', ipv6: 'ipv6', file: 'binary', image: 'binary',
}));
const flags = new Set(['required', 'require', 'nullable', 'sometimes', 'bail']);

function splitRules(text) {
  const rules = [];
  let start = 0;
  for (let end = 0; end <= text.length; end++) {
    const prefix = /^\s*(?:regex|not_regex):\s*([^\w\s\\])/.exec(text.slice(start));
    if (prefix && end === start) {
      const delimiter = prefix[1];
      const close = ({ '(': ')', '{': '}', '[': ']', '<': '>' })[delimiter] ?? delimiter;
      for (end = start + prefix[0].length; end < text.length; end++) {
        if (text[end] === '\\') end++;
        else if (text[end] === close) break;
      }
      while (end < text.length && text[end] !== '|') end++;
    }
    if (end >= text.length || text[end] === '|') {
      rules.push(text.slice(start, end).trim());
      start = end + 1;
    }
  }
  return rules.filter(Boolean);
}

function setBound(schema, kind, value, note, field) {
  const limit = Number(value);
  if (value == null || value === '' || !Number.isFinite(limit)) {
    note('字段「' + field + '」的长度或数值边界无法静态确定');
    return;
  }
  const keys = {
    string: ['minLength', 'maxLength'], integer: ['minimum', 'maximum'],
    number: ['minimum', 'maximum'], array: ['minItems', 'maxItems'],
  }[schema.type];
  if (!keys) {
    note('字段「' + field + '」的规则 ' + kind + ' 缺少明确的字段类型');
    return;
  }
  if (kind === 'min' || kind === 'max') schema[keys[kind === 'min' ? 0 : 1]] = limit;
  if (kind === 'size') {
    schema[keys[0]] = limit;
    schema[keys[1]] = limit;
  }
}

function enumValue(value, type) {
  if (typeof value === 'string' && ['integer', 'number'].includes(type) && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  if (type === 'boolean' && (value === 'true' || value === 'false')) return value === 'true';
  return value;
}

function parseFieldRules(field, node, context) {
  const { note, resolve, resolveClass } = context;
  node = resolve(node);
  const rules = [];
  const strings = (text) => {
    for (const rule of splitRules(text)) {
      const at = rule.indexOf(':');
      rules.push(at < 0 ? [rule.toLowerCase()] : [rule.slice(0, at).toLowerCase(), rule.slice(at + 1)]);
    }
  };
  const add = (rule) => {
    const value = literal(rule);
    if (typeof value === 'string') {
      strings(value);
      return;
    }
    const call = callInfo(rule);
    const target = call?.static && resolveClass(phpName(call.receiver));
    if (target && ['illuminate\\validation\\rule', 'rule'].includes(target.toLowerCase()) && call.name === 'in') {
      const choices = resolve(argument(call.args, 0, 'values'));
      const options = choices?.kind === 'array' && arrayEntries(choices).map((entry) => literal(entry.value));
      if (options && options.every((option) => option !== undefined)) {
        rules.push(['in', options]);
        return;
      }
    }
    note('字段「' + field + '」存在动态或未支持的验证规则');
  };
  if (node?.kind === 'array') {
    for (const entry of arrayEntries(node)) {
      if (entry.unpack) note('字段「' + field + '」存在动态展开的验证规则');
      else add(entry.value);
    }
  } else add(node);

  const schema = {};
  for (const [name] of rules) {
    const type = types.get(name) ?? (formats.has(name) ? 'string' : undefined);
    if (type && schema.type && schema.type !== type) {
      note('字段「' + field + '」存在不同类型的验证规则');
    } else if (type) schema.type = type;
    if (formats.has(name)) schema.format = formats.get(name);
  }
  for (const [name, value] of rules) {
    if (name === 'nullable') schema.nullable = true;
    else if (['min', 'max', 'size'].includes(name)) setBound(schema, name, value, note, field);
    else if (['egt', 'elt', 'gt', 'lt'].includes(name) && ['integer', 'number'].includes(schema.type)
        && value !== '' && value != null && Number.isFinite(Number(value))) {
      const limit = Number(value);
      if (name === 'egt') schema.minimum = limit;
      else if (name === 'elt') schema.maximum = limit;
      else if (name === 'gt') schema.exclusiveMinimum = limit;
      else schema.exclusiveMaximum = limit;
    }
    else if (['alphanum', 'alphadash', 'alpha', 'alpha_num', 'alpha_dash'].includes(name)) {
      note('字段「' + field + '」的字符范围规则 ' + name + ' 需按框架设置核对');
    }
    else if (name === 'in' && value != null) {
      schema.enum = (Array.isArray(value) ? value : value.split(',')).map((item) => enumValue(item, schema.type));
    } else if (name === 'regex' && value) {
      const boundary = /^([^\w\s\\])([\s\S]*)\1([a-z]*)$/i.exec(value);
      schema.raw = value;
      if (boundary && !boundary[3]) schema.pattern = boundary[2];
      else note('字段「' + field + '」的 PHP 正则需人工核对');
    } else if (!flags.has(name) && !types.has(name) && !formats.has(name)) {
      note('字段「' + field + '」的验证规则 ' + name + ' 未支持');
    }
  }
  const keys = new Set(rules.map(([key]) => key));
  return { name: field, schema, required: !keys.has('sometimes') && (keys.has('required') || keys.has('require')) };
}

export function readRuleMap(node, context) {
  node = context.resolve(node);
  if (node?.kind !== 'array') {
    context.note('验证规则无法静态读取');
    return [];
  }
  const fields = new Map();
  for (const entry of arrayEntries(node)) {
    const key = literal(entry.key);
    if (entry.unpack || typeof key !== 'string' || !key) {
      context.note('验证规则包含动态字段或数组展开');
      continue;
    }
    fields.set(key, parseFieldRules(key, entry.value, context));
  }
  return Array.from(fields.values());
}

function respectChain(node, context) {
  const chain = [];
  let call = callInfo(node);
  while (call?.name) {
    chain.push(call);
    if (call.static) {
      const symbol = phpName(call.receiver);
      if (!symbol) return undefined;
      const resolved = context.resolveClass(symbol).toLowerCase();
      if (resolved !== 'respect\\validation\\validator' && !['v', 'validator'].includes(resolved)) return undefined;
      return chain.reverse();
    }
    call = callInfo(context.resolve(call.receiver));
  }
  return undefined;
}

const respectTypes = new Map(Object.entries({
  intval: 'integer', inttype: 'integer', floatval: 'number', floattype: 'number', number: 'number',
  numericval: 'number', boolval: 'boolean', booltype: 'boolean', stringtype: 'string', arraytype: 'array',
  objecttype: 'object', alnum: 'string', digit: 'string', email: 'string', date: 'string', uuid: 'string',
}));

function schemaFromRespect(field, chain, context) {
  const schema = {};
  let required = false;
  for (const { name } of chain) {
    const type = respectTypes.get(name);
    if (type && schema.type && schema.type !== type) context.note('字段「' + field + '」的 Respect 规则类型冲突');
    else if (type) schema.type = type;
    if (['email', 'date', 'uuid'].includes(name)) schema.format = name;
  }
  for (const { name, args } of chain) {
    const first = literal(argument(args, 0, 'min', 'value', 'values', 'pattern'));
    const second = literal(argument(args, 1, 'max'));
    if (['notempty', 'notblank'].includes(name)) required = true;
    else if (['min', 'max'].includes(name)) setBound(schema, name, first, context.note, field);
    else if (['between', 'length'].includes(name)) {
      if (name === 'length' && !schema.type) schema.type = 'string';
      if (first != null) setBound(schema, 'min', first, context.note, field);
      if (second != null) setBound(schema, 'max', second, context.note, field);
    } else if (name === 'regex' && typeof first === 'string') {
      schema.raw = first;
      context.note('字段「' + field + '」的 PHP 正则需人工核对');
    } else if (name === 'in') {
      const node = context.resolve(argument(args, 0, 'haystack', 'values'));
      const values = node?.kind === 'array' && arrayEntries(node).map((entry) => literal(entry.value));
      if (values && values.every((item) => item !== undefined)) schema.enum = values;
      else context.note('字段「' + field + '」的 Respect 枚举无法静态确定');
    } else if (!respectTypes.has(name) && name !== 'create') context.note('字段「' + field + '」的 Respect 规则 ' + name + ' 未支持');
  }
  return { name: field, schema, required };
}

export function readRespectValidation(call, context) {
  const chain = respectChain(context.resolve(call.receiver), context);
  if (!chain) return undefined;
  const input = argument(call.args, 0, 'input', 'value');
  const fields = [];
  const keys = chain.flatMap((step) => step.name === 'keyset'
    ? step.args.flatMap((node) => respectChain(context.resolve(node), context) ?? [])
    : step);
  for (const step of keys.filter((step) => step.name === 'key')) {
    const name = literal(argument(step.args, 0, 'reference', 'name', 'key'));
    const fieldRules = respectChain(context.resolve(argument(step.args, 1, 'referenceValidator', 'validator')), context);
    if (typeof name !== 'string' || !name || !fieldRules) {
      context.note('Respect 验证含动态字段或字段规则');
      continue;
    }
    const mandatory = argument(step.args, 2, 'mandatory');
    if (mandatory && typeof literal(mandatory) !== 'boolean') context.note('字段「' + name + '」的 Respect 必填状态未知');
    fields.push({ ...schemaFromRespect(name, fieldRules, context), required: !mandatory || literal(mandatory) === true });
  }
  if (fields.length || keys.some((step) => step.name === 'key')) return { input, fields };
  const field = context.requestField(input);
  if (!field?.name) {
    context.note('Respect 验证目标无法与静态请求字段关联');
    return { input, fields };
  }
  return { input, fields: [{ ...schemaFromRespect(field.name, chain, context), location: field.location }] };
}

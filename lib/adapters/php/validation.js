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

// Evaluate only bounded, literal validation data. Never load PHP classes or execute user code.
function staticValue(node, context) {
  let budget = 512;
  function read(expr, depth, declaring) {
    if (!expr || depth > 16 || --budget < 0) return;
    if (!declaring) expr = context.resolve(expr);
    if (expr?.kind === 'staticlookup') {
      const constant = context.constantValue?.(expr, declaring);
      return constant && read(constant.value, depth + 1, constant.owner);
    }
    const scalar = literal(expr);
    if (scalar !== undefined) return typeof scalar === 'string' && scalar.length > 4096 ? undefined : scalar;
    const child = item => read(item, depth + 1, declaring);
    if (expr?.kind === 'array') {
      if (expr.items.length > budget) return;
      const values = [];
      for (const entry of arrayEntries(expr)) {
        if (entry.unpack || entry.key) return;
        const value = child(entry.value);
        if (value === undefined || Array.isArray(value)) return;
        values.push(value);
      }
      return values;
    }
    if (expr?.kind === 'bin' && expr.type === '.') {
      const left = child(expr.left);
      const right = child(expr.right);
      if (![left, right].every(v => typeof v === 'string' || typeof v === 'number')) return;
      const value = String(left) + right;
      return value.length <= 4096 ? value : undefined;
    }
    const call = callInfo(expr);
    if (!call || call.receiver || declaring || !context.isBuiltin?.(expr.what)) return;
    if (call.name === 'array_merge' && call.args.length <= budget) {
      const arrays = call.args.map(child);
      if (arrays.every(Array.isArray)) return arrays.flat();
      return;
    }
    if (call.name !== 'implode' || call.args.length !== 2) return;
    const sep = child(argument(call.args, 0, 'separator'));
    const values = child(argument(call.args, 1, 'array'));
    if (typeof sep !== 'string' || !Array.isArray(values) || !values.every(v => ['number', 'string'].includes(typeof v))) return;
    const value = values.join(sep);
    return value.length <= 4096 ? value : undefined;
  }
  return read(node, 0);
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
    const value = staticValue(rule, context);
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
    if (rule?.kind === 'bin' && rule.type === '.') {
      // Keep complete rules before a dynamic suffix, never turn a partial list into an enum.
      let prefix = rule;
      for (let i = 0; i < 16 && prefix?.kind === 'bin' && prefix.type === '.'; i++) prefix = prefix.left;
      const text = staticValue(prefix, context);
      if (typeof text === 'string' && text.includes('|')) strings(text.slice(0, text.lastIndexOf('|')));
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
  const keys = new Set(rules.map(([key]) => key));
  if (keys.has('digits') || keys.has('digits_between')) schema.type = 'string';
  if (!schema.type && context.baseValidator && ['min', 'max', 'size'].some(key => keys.has(key))) schema.type = 'string';
  for (const [name, value] of rules) {
    if (name === 'nullable') schema.nullable = true;
    else if (name === 'digits' || name === 'digits_between') {
      const bounds = String(value).split(',').map(Number);
      const [min, max] = name === 'digits' ? [bounds[0], bounds[0]] : bounds;
      if (bounds.length === (name === 'digits' ? 1 : 2) && Number.isSafeInteger(min) && Number.isSafeInteger(max) && min > 0 && max >= min) {
        schema.minLength = min;
        schema.maxLength = max;
        schema.pattern = '^[0-9]+$';
      } else note('字段「' + field + '」的数字位数无法静态确定');
    }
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
      const choices = Array.isArray(value) ? value : value.split(',');
      if (!schema.type && choices.length && choices.every(item => /^-?(0|[1-9][0-9]*)$/.test(item) && Number.isSafeInteger(Number(item)))) {
        schema.type = 'integer';
      }
      schema.enum = choices.map(item => enumValue(item, schema.type));
    } else if (name === 'regex' && value) {
      const boundary = /^([^\w\s\\])([\s\S]*)\1([a-z]*)$/i.exec(value);
      schema.raw = value;
      if (boundary && !boundary[3]) schema.pattern = boundary[2];
      else note('字段「' + field + '」的 PHP 正则需人工核对');
    } else if (!flags.has(name) && !types.has(name) && !formats.has(name)) {
      note('字段「' + field + '」的验证规则 ' + name + ' 未支持');
    }
  }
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
  while (call?.name && chain.length < 64) {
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
  stringval: 'string', arrayval: 'array', file: 'string', image: 'string', mimetype: 'string',
  regex: 'string', json: 'string', datetime: 'string', mobile: 'string',
  objecttype: 'object', alnum: 'string', digit: 'string', email: 'string', date: 'string', uuid: 'string',
}));

function schemaFromRespect(field, chain, context, inputRule = false, state = { remaining: 256 }, depth = 0) {
  const schema = {};
  let required = inputRule;
  const warn = message => context.note(`字段「${field}」${message}`, undefined, field);
  if (!chain || depth > 12 || (state.remaining -= chain.length) < 0) {
    warn('的验证规则无法静态确定');
    return { name: field, schema, required: false };
  }
  const nested = (node, name) => schemaFromRespect(name, respectChain(context.resolve(node), context), context, true, state, depth + 1);
  const children = new Map();
  for (const { name, args } of chain) {
    if (name === 'optional' || name === 'nullable') {
      const inner = nested(argument(args, 0, 'rule', 'validator'), field);
      Object.assign(schema, inner.schema);
      if (name === 'nullable') schema.nullable = true;
      required = false;
    }
    const type = respectTypes.get(name);
    if (type && schema.type && schema.type !== type) warn('的 Respect 规则类型冲突');
    else if (type) schema.type = type;
    if (['email', 'date', 'uuid'].includes(name)) schema.format = name;
    if (['file', 'image', 'mimetype'].includes(name)) schema.format = 'binary';
  }
  for (const { name, args } of chain) {
    const arg = argument(args, 0, 'min', 'value', 'values', 'pattern', 'haystack', 'name', 'reference');
    const first = staticValue(arg, context);
    const second = argument(args, 1, 'max', 'referenceValidator', 'validator');
    if (name === 'setname') {
      const label = field.endsWith('.*') ? field.slice(0, -2) : field;
      if (typeof first === 'string' && first && first !== label && first !== field && !first.endsWith('.' + label)) schema.description = first;
    } else if (['notempty', 'notblank'].includes(name)) required = true;
    else if (name === 'positive') {
      schema.type ??= 'number';
      if (schema.type === 'integer') schema.minimum = Math.max(1, schema.minimum ?? 1);
      else if (schema.type === 'number') schema.exclusiveMinimum = 0;
    } else if (['min', 'max'].includes(name)) setBound(schema, name, first, context.note, field);
    else if (['between', 'length'].includes(name)) {
      schema.type ??= name === 'length' ? 'string' : 'number';
      const max = staticValue(second, context);
      if (first != null) setBound(schema, 'min', first, context.note, field);
      if (max != null) setBound(schema, 'max', max, context.note, field);
    } else if (name === 'regex' && typeof first === 'string') {
      schema.raw = first;
      warn('的 PHP 正则需人工核对');
    } else if (name === 'in') {
      if (schema.anyOf) {
        warn('存在多个枚举约束，无法静态确定交集');
        delete schema.anyOf;
        continue;
      }
      if (!Array.isArray(first) || !first.length) { warn('的 Respect 枚举无法静态确定'); continue; }
      const typeOf = value => Number.isInteger(value) ? 'integer' : typeof value;
      const types = new Set(first.map(typeOf));
      if (types.size === 1 && !types.has('object')) {
        schema.type ??= [...types][0];
        schema.enum = [...new Set(first.map(value => enumValue(value, schema.type)))];
      } else if (!types.has('object') && args.length === 2
          && staticValue(argument(args, 1, 'compareIdentical'), context) === true
          && !first.some(value => Number.isInteger(value) && !Number.isSafeInteger(value))) {
        // Loose PHP comparison can accept values not present in the literal list.
        schema.anyOf = Array.from(types, type => ({ type, enum: [...new Set(first.filter(v => typeOf(v) === type))] }));
      } else warn('的枚举类型不统一');
    } else if (name === 'each') {
      schema.type = 'array';
      schema.items = nested(arg, field + '.*').schema;
    } else if (name === 'key') {
      if (typeof first !== 'string' || !first) { warn('含动态子字段'); continue; }
      const child = nested(second, first);
      if (literal(argument(args, 2, 'mandatory')) === false) child.required = false;
      children.set(first, child);
    } else if (!respectTypes.has(name) && !['create', 'optional', 'nullable'].includes(name)) {
      warn('的 Respect 规则 ' + name + ' 未支持');
    }
  }
  if (children.size) {
    schema.type = 'object';
    schema.properties = Object.fromEntries([...children].map(([key, child]) => [key, child.schema]));
    const keys = [...children.values()].filter(child => child.required).map(child => child.name);
    if (keys.length) schema.required = keys;
  }
  if (schema.anyOf && schema.type) {
    warn('的混合枚举与其他 Respect 规则类型冲突');
    delete schema.anyOf;
  } else if (schema.anyOf && schema.nullable) {
    // OpenAPI 3.0 nullable has no effect without a sibling type.
    delete schema.nullable;
    if (!schema.anyOf.some(branch => branch.type === 'null')) schema.anyOf.push({ type: 'null' });
  }
  return { name: field, schema, required };
}

function expandRespectRules(expression, context) {
  const fields = new Map();
  const active = new Set();
  // A helper has a single return statement and no parameters. It shares class constants
  // and imports with the controller, but cannot read the caller’s local bindings.
  const helper = { ...context, resolve: node => node };
  let remaining = 512;
  const stop = (message, code) => { context.note(message, code); return false; };
  const limit = () => stop('校验规则嵌套过深或数量过多，请核对未展开的字段', 'validation_rules_limit');

  function visit(node, scope, depth) {
    if (depth > 16 || --remaining < 0) return limit();
    node = scope.resolve(node);
    if (node?.kind === 'bin' && node.type === '+') {
      // PHP array union keeps the first value. An unknown left operand may shadow
      // every rule on the right, so only the known prefix is safe to report.
      return visit(node.left, scope, depth + 1) && visit(node.right, scope, depth + 1);
    }
    if (node?.kind === 'array') {
      const local = new Map();
      // If the literal is too large, read its tail: skipped earlier keys cannot override it.
      const start = Math.max(0, node.items.length - remaining);
      let complete = start ? limit() : true;
      for (let i = start; i < node.items.length; i++) {
        remaining--;
        const entry = node.items[i];
        const key = entry.key?.kind === 'string' && entry.key.value;
        if (!key || entry.unpack) {
          complete = stop('校验规则包含动态字段或数组展开，请核对字段名称与约束', 'validation_rules_key');
          continue;
        }
        // Within one literal the last occurrence wins, unlike the + operator.
        local.set(key, entry.value);
      }
      for (const [name, value] of local) {
        if (!fields.has(name)) fields.set(name, { value, scope });
      }
      return complete;
    }
    const call = callInfo(node);
    if (call?.static && call.receiver?.kind === 'selfreference' && node.what.offset?.kind === 'identifier' && call.name) {
      const result = !call.args.length && context.respectRuleReturn?.(call.name);
      if (!result) return stop('无法展开公共校验规则：请确认当前控制器中的无参静态方法只包含一条直接返回语句', 'validation_rules_method');
      if (active.has(call.name)) return stop('公共校验规则存在循环调用，请核对未展开的字段', 'validation_rules_cycle');
      active.add(call.name);
      const complete = visit(result, helper, depth + 1);
      active.delete(call.name);
      return complete;
    }
    return stop('验证规则无法静态读取，请核对动态部分的字段与约束', 'validation_rules_dynamic');
  }
  visit(expression, context, 0);
  return fields;
}

export function readRespectInput(call, context) {
  const rules = expandRespectRules(argument(call.args, 1, 'rules'), context);
  const fields = [];
  for (const [name, { value, scope }] of rules) {
    const chain = respectChain(scope.resolve(value), scope);
    fields.push(schemaFromRespect(name, chain, scope, true));
  }
  return fields;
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

import { posix } from 'node:path';
import { normalizeRoutePath } from '../../normalize.js';

const HTTP = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const FACADES = {
  thinkphp: 'think\\facade\\route',
  laravel: 'illuminate\\support\\facades\\route',
  webman: 'webman\\route',
};
const LOOKUP = 'propertylookup';
const CLOSURES = new Set(['closure', 'arrowfunc']);
const GROUP_MODIFIERS = new Set(['middleware', 'withoutmiddleware', 'name', 'as', 'where', 'pattern', 'option', 'append']);
const SAFE_MODIFIERS = new Set([...GROUP_MODIFIERS, 'wherenumber', 'wherealpha', 'wherealphanumeric', 'whereuuid', 'whereulid', 'wherein', 'defaults', 'validate', 'model', 'bind', 'scopebindings', 'withoutscopedbindings', 'missing', 'completematch', 'allowcrossdomain', 'https']);

function nodeName(node) {
  return typeof node === 'string' ? node : typeof node?.name === 'string' ? node.name : undefined;
}

function stringValue(node) {
  if (node?.kind === 'string') return node.value;
  if (node?.kind === 'bin' && node.type === '.') {
    const left = stringValue(node.left);
    const right = stringValue(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  return undefined;
}

function arg(args, position, ...names) {
  return args.find((node) => node.kind === 'namedargument' && names.includes(node.name))?.value
    ?? (args[position]?.kind === 'namedargument' ? undefined : args[position]);
}

function sequence(node) {
  if (node?.kind !== 'array' || node.items.some((item) => !item || item.key || item.unpack)) return undefined;
  return node.items.map((item) => item.value);
}

function fields(node) {
  if (node?.kind !== 'array') return undefined;
  const map = new Map();
  for (const item of node.items) {
    const key = stringValue(item?.key);
    if (key === undefined || item.unpack) return undefined;
    map.set(key, item.value);
  }
  return map;
}

function methodList(node, separator) {
  const list = sequence(node)?.map(stringValue) ?? stringValue(node)?.split(separator ?? /$^/);
  if (!list?.length || list.some((value) => !value?.trim())) return undefined;
  const result = [...new Set(list.map((value) => value.trim().toUpperCase()))];
  return result.every((value) => HTTP.includes(value)) ? result : undefined;
}

function lineOf(node) {
  return node?.loc?.start?.line ?? 1;
}

function joinPath(...parts) {
  return '/' + parts.map((part) => part.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
}

function environments(ast, namespace = '') {
  const children = ast?.children ?? [];
  const imports = new Map();
  for (const node of children) {
    if (node.kind !== 'usegroup' || node.type) continue;
    for (const item of node.items) {
      if (item.type) continue;
      const name = [nodeName(node.name), nodeName(item.name)].filter(Boolean).join('\\');
      const alias = nodeName(item.alias) ?? name.split('\\').at(-1);
      if (alias) imports.set(alias.toLowerCase(), name.replace(/^\\/, ''));
    }
  }
  const direct = children.filter((node) => node.kind !== 'namespace' && node.kind !== 'usegroup');
  return [{ namespace, imports, children: direct }, ...children.flatMap((node) =>
    node.kind === 'namespace' ? environments(node, nodeName(node.name) ?? '') : [])];
}

function resolveName(value, env) {
  const name = nodeName(value);
  if (!name) return undefined;
  if (name.startsWith('\\')) return name.slice(1);
  if (name.toLowerCase().startsWith('namespace\\')) return [env.namespace, name.slice(10)].filter(Boolean).join('\\');
  const parts = name.split('\\');
  const alias = env.imports.get(parts[0].toLowerCase());
  return alias ? [alias, ...parts.slice(1)].join('\\') : [env.namespace, name].filter(Boolean).join('\\');
}

function classReference(node, env) {
  if (node?.kind === 'staticlookup' && nodeName(node.offset)?.toLowerCase() === 'class') {
    const what = nodeName(node.what);
    return what && !/^(self|parent|static)$/i.test(what) ? resolveName(node.what, env) : undefined;
  }
  return undefined;
}

function stringClass(name, env) {
  return name.includes('/') ? name : name.replace(/^\\/, '').includes('\\') || name.startsWith('\\')
    ? name.replace(/^\\/, '') : env.imports.get(name.toLowerCase()) ?? name;
}

function controllerTarget(node, framework, env, context) {
  const array = sequence(node);
  const pair = array?.length === 2 && [classReference(array[0], env) ?? stringValue(array[0]), stringValue(array[1])];
  if (pair && pair[0] && pair[1]) return { className: pair[0], method: pair[1] };
  const className = classReference(node, env);
  if (className && framework === 'laravel') return { className, method: '__invoke' };
  const value = stringValue(node);
  if (!value) return undefined;
  if (context.controller && /^[\w\x80-\uFFFF]+$/.test(value)) return { className: context.controller, method: value };
  const parts = framework === 'thinkphp' ? /^(.*)\/([^/]+)$/.exec(value) : /^(.*?)(?:@|::)([^@:]+)$/.exec(value);
  if (parts?.[1] && parts[2]) {
    const name = context.controllerNamespace && framework === 'laravel' && !parts[1].startsWith('\\')
      ? context.controllerNamespace + '\\' + parts[1] : stringClass(parts[1], env);
    return { className: name, method: parts[2] };
  }
  if (framework === 'laravel' && /^\\?[\w\\]+$/.test(value)) return { className: stringClass(value, env), method: '__invoke' };
  return undefined;
}

function callChain(node) {
  if (node?.kind !== 'call') return undefined;
  const lookup = node.what;
  if (lookup?.kind === 'staticlookup') return [{ node, facade: lookup.what, name: nodeName(lookup.offset)?.toLowerCase(), args: node.arguments }];
  if (lookup?.kind !== LOOKUP) return undefined;
  const chain = callChain(lookup.what);
  return chain && [...chain, { node, name: nodeName(lookup.offset)?.toLowerCase(), args: node.arguments }];
}

function isFacade(node, framework, env) {
  if (node?.kind !== 'name' && node?.kind !== 'identifier') return false;
  const name = resolveName(node, env)?.toLowerCase();
  return name === FACADES[framework] || name === 'route';
}

function* descend(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) yield* descend(child);
    return;
  }
  if (!node.kind) return;
  yield node;
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'loc' && key !== 'leadingComments' && key !== 'trailingComments') yield* descend(value);
  }
}

function report(diagnostics, file, node, note, code = 'routeUnresolved') {
  const call = code === 'routeUnsupported' && node.what?.offset?.kind === 'identifier' ? `Route::${node.what.offset.name}` : null;
  diagnostics.push({ level: 'warn', file, line: lineOf(node), code, ...(call && { call }), message: note, confidence: 'uncertain', notes: [note] });
}

function emit(result, file, node, methods, rawPath, action) {
  const { path, params } = normalizeRoutePath(rawPath);
  if (path === null) {
    report(result.diagnostics, file, node, '无法静态确定可记录的 HTTP 方法或路由路径。');
    return;
  }
  for (const method of methods) {
    result.routes.push({ id: method + ' ' + path, method, path, rawPath, params, file, line: lineOf(node), ...action });
  }
}

const LARAVEL_RESOURCE = [
  ['index', ['GET'], ''], ['create', ['GET'], '/create'], ['store', ['POST'], ''],
  ['show', ['GET'], '/{param}'], ['edit', ['GET'], '/{param}/edit'],
  ['update', ['PUT', 'PATCH'], '/{param}'], ['destroy', ['DELETE'], '/{param}'],
];
const THINK_RESOURCE = [
  ['index', ['GET'], ''], ['create', ['GET'], '/create'], ['save', ['POST'], ''],
  ['read', ['GET'], '/{param}'], ['edit', ['GET'], '/{param}/edit'],
  ['update', ['PUT'], '/{param}'], ['delete', ['DELETE'], '/{param}'],
];
const COMMON_SINGULARS = new Map(Object.entries({ people: 'person', children: 'child', men: 'man', women: 'woman', mice: 'mouse', news: 'news', series: 'series', species: 'species', status: 'status' }));

function singular(value) {
  return (COMMON_SINGULARS.get(value) ?? value.replace(/([^aeiou])ies$/, '$1y')
    .replace(/(ss|sh|ch|x|z|o|us)es$/, '$1').replace(/(?<![su])s$/, '')).replaceAll('-', '_');
}

function registerResource(call, modifiers, file, env, context, result) {
  const framework = context.framework;
  const laravel = framework === 'laravel';
  let resource = stringValue(arg(call.args, 0, 'name'));
  const target = arg(call.args, 1, 'controller', 'route');
  const targetLiteral = stringValue(target);
  const className = classReference(target, env) ?? (targetLiteral ? stringClass(targetLiteral, env) : undefined);
  const options = arg(call.args, 2, 'options');
  const optionFields = fields(options);
  let only;
  let except;
  let parameters;
  const fail = () => report(result.diagnostics, file, call.node, '无法静态确定资源路由名称、控制器或选项。');
  if (framework === 'webman' || !resource || !className || (options && (!laravel || !optionFields))) return fail();
  if (optionFields) {
    if ([...optionFields.keys()].some((key) => !['only', 'except', 'parameters', 'names', 'middleware'].includes(key))) return fail();
    only = sequence(optionFields.get('only'))?.map(stringValue);
    except = sequence(optionFields.get('except'))?.map(stringValue);
    parameters = fields(optionFields.get('parameters'));
    if ((optionFields.has('only') && !only) || (optionFields.has('except') && !except) || (optionFields.has('parameters') && !parameters)) return fail();
  }
  for (const mod of modifiers) {
    if (mod.name === 'only' || mod.name === 'except') {
      const values = (sequence(mod.args[0]) ?? mod.args).map(stringValue);
      if (values.some((value) => value === undefined)) return fail();
      if (mod.name === 'only') only = values;
      else except = values;
    } else if (mod.name === (laravel ? 'parameters' : 'vars')) {
      parameters = fields(mod.args[0]);
      if (!parameters) return fail();
    } else if (!SAFE_MODIFIERS.has(mod.name) && mod.name !== 'names') return fail();
  }
  if ([...(only ?? []), ...(except ?? [])].includes(undefined)) return fail();
  if (parameters && [...parameters.values()].some((value) => stringValue(value) === undefined)) return fail();
  resource = resource.replace(/^\/+|\/+$/g, '');
  if (!/^[\w-]+(?:[./][\w-]+)*$/.test(resource)) return fail();
  const pieces = resource.split('/');
  const names = pieces.pop().split('.');
  const last = names.pop();
  const member = stringValue(parameters?.get(last)) ?? (laravel ? singular(last) : 'id');
  const resourcePath = joinPath(context.prefix, ...pieces, ...names.map((name) => name + '/{' + (stringValue(parameters?.get(name)) ?? (laravel ? singular(name) : name + '_id')) + '}'), last);
  const defaults = laravel ? LARAVEL_RESOURCE : THINK_RESOURCE;
  for (const [method, verbs, suffix] of defaults) {
    if (only && !only.includes(method) || except?.includes(method) || call.name === 'apiresource' && ['create', 'edit'].includes(method)) continue;
    emit(result, file, call.node, verbs, resourcePath + suffix.replace('{param}', '{' + member + '}'), { target: { className, method } });
  }
}

function registerChain(chain, file, env, context, result) {
  const call = chain[0];
  const framework = context.framework;
  const fail = (note, code) => report(result.diagnostics, file, call.node, note, code);
  const groupIndex = chain.findIndex((link) => link.name === 'group');
  if (context.uncertain) return fail(context.uncertain);
  if (groupIndex >= 0) {
    const group = chain[groupIndex];
    const prefixModifiers = chain.slice(0, groupIndex);
    const suffixModifiers = chain.slice(groupIndex + 1);
    let prefix = '';
    let controller = context.controller;
    let controllerNamespace = context.controllerNamespace;
    let callback = group.args.at(-1);
    let uncertain;
    if (framework === 'laravel' && group.args.length === 2) {
      const options = fields(group.args[0]);
      if (!options) uncertain = 'Laravel 分组属性无法静态确定。';
      else {
        for (const [name, value] of options) prefixModifiers.push({ name: name.toLowerCase(), args: [value] });
      }
    } else if (framework !== 'laravel' && group.args.length === 2) {
      prefix = stringValue(group.args[0]);
      if (prefix === undefined) uncertain = '路由分组前缀是动态表达式。';
    } else if (group.args.length !== 1) {
      uncertain = '未支持的路由分组调用。';
    }
    if (callback?.kind === 'namedargument') callback = callback.value;
    for (const mod of [...prefixModifiers, ...suffixModifiers]) {
      const value = mod.args[0];
      if (framework === 'laravel' && mod.name === 'prefix') {
        const part = stringValue(value);
        if (part === undefined) uncertain = '路由分组前缀是动态表达式。';
        else prefix = joinPath(prefix ?? '', part);
      } else if (framework === 'laravel' && mod.name === 'controller') {
        controller = classReference(value, env) ?? stringValue(value);
        if (controller === undefined) uncertain = '路由分组控制器无法静态确定。';
      } else if (framework === 'laravel' && mod.name === 'namespace') {
        const part = stringValue(value);
        if (part === undefined) uncertain = '路由分组命名空间无法静态确定。';
        else controllerNamespace = part.startsWith('\\') ? part.slice(1) : [controllerNamespace, part].filter(Boolean).join('\\');
      } else if (!GROUP_MODIFIERS.has(mod.name)) {
        uncertain = '未支持的路由分组修饰器 ' + (mod.name ?? '（动态）') + '。';
      }
    }
    const groupPrefix = framework === 'webman' ? context.prefix + (prefix ?? '') : joinPath(context.prefix, prefix ?? '');
    const nested = { ...context, prefix: groupPrefix, controller, controllerNamespace, uncertain };
    if (context.mount && uncertain) return fail(uncertain);
    if (!CLOSURES.has(callback?.kind)) {
      if (!context.mount) return fail('路由分组的回调不是可静态分析的闭包。');
      return context.mount(callback, group.node, nested);
    }
    if (uncertain) fail(uncertain);
    return walkCallback(callback, file, env, nested, result);
  }
  // Webman stores the fallback handler separately; it has no HTTP method or path.
  if (framework === 'webman' && chain.length === 1 && call.node.what.offset?.kind === 'identifier') {
    if (call.name === 'disabledefaultroute') return;
    if (call.name === 'fallback' && call.args.length <= 2 && arg(call.args, 0, 'callback')) return;
  }
  if (framework === 'laravel' && ['singularresourceparameters', 'resourceparameters'].includes(call.name)) return;
  const modifiers = chain.slice(1);
  if (call.name === 'resource' || framework === 'laravel' && call.name === 'apiresource') {
    return registerResource(call, modifiers, file, env, context, result);
  }
  if (modifiers.some((mod) => !SAFE_MODIFIERS.has(mod.name))) return fail('未支持的路由修饰器可能改变路由。');
  let methods;
  let uri = arg(call.args, 0, 'uri', 'path', 'rule');
  let handler = arg(call.args, 1, 'action', 'callback', 'route');
  if (HTTP.includes(call.name?.toUpperCase())) methods = [call.name.toUpperCase()];
  else if (call.name === 'any') methods = HTTP;
  else if (framework === 'laravel' && call.name === 'match' || framework === 'webman' && call.name === 'add') {
    methods = methodList(arg(call.args, 0, 'methods', 'method'));
    uri = arg(call.args, 1, 'uri', 'path');
    handler = arg(call.args, 2, 'action', 'callback');
  } else if (framework === 'thinkphp' && call.name === 'rule') {
    const method = arg(call.args, 2, 'method');
    methods = !method || stringValue(method) === '*' ? HTTP : methodList(method, '|');
  } else return fail('未支持的路由调用 Route::' + (call.name ?? '（动态）') + '。', 'routeUnsupported');
  const path = stringValue(uri);
  if (path === undefined || !methods) return fail('路由路径或 HTTP 方法不是受支持的静态值。', 'routeDynamic');
  const fullPath = framework === 'webman' ? context.prefix + path
    : joinPath(context.prefix).replace(/\/$/, '') + '/' + path.replace(/^\/+/, '');
  const target = controllerTarget(handler, framework, env, context);
  const action = target ? { target } : CLOSURES.has(handler?.kind)
    ? { handler, notes: ['路由使用闭包处理器。'] }
    : { notes: ['无法静态确定路由处理器。'] };
  emit(result, file, call.node, methods, fullPath, action);
}

function walkCallback(callback, file, env, context, result) {
  if (callback.kind === 'closure') walkStatements(callback.body?.children, file, env, context, result);
  else walkExpression(callback.body ?? callback.expression, file, env, context, result);
}

function walkExpression(node, file, env, context, result) {
  const chain = callChain(node);
  if (chain && isFacade(chain[0].facade, context.framework, env)) {
    if (context.mount && chain.some((link) => link.node.what.offset?.kind !== 'identifier')) {
      return report(result.diagnostics, file, node, 'Laravel then 使用动态路由调用。');
    }
    registerChain(chain, file, env, context, result);
    return;
  }
  // A custom bootstrap callback can load entire route files without a visible Route call.
  if (context.mount) {
    if (node?.kind === 'include') return context.mount(node.target, node, context);
    if (node && node.kind !== 'noop') report(result.diagnostics, file, node, 'Laravel then 包含无法静态确认的路由注册语句。');
    return;
  }
  // Find dynamic registration sites without treating arbitrary nested PHP as executed.
  const uncertain = context.uncertain ?? '路由由条件、循环、函数或动态表达式注册，无法确认是否生效。';
  for (const child of descend(node)) {
    if (child.kind === 'call' && child.what?.kind === 'staticlookup' && isFacade(child.what.what, context.framework, env)) {
      registerChain(callChain(child), file, env, { ...context, uncertain }, result);
    }
  }
}

function walkStatements(children, file, env, context, result) {
  for (const child of children ?? []) {
    if (child.kind === 'block') walkStatements(child.children, file, env, context, result);
    else if (child.kind === 'expressionstatement') walkExpression(child.expression, file, env, context, result);
    else if (child.kind === 'return') {
      walkExpression(child.expr, file, env, context, result);
      break;
    } else walkExpression(child, file, env, context, result);
  }
}

function projectPath(node, file, anchored = false) {
  const dir = '/' + posix.dirname(file);
  const value = (part, requireRoot = false) => {
    const text = stringValue(part);
    if (text !== undefined) return requireRoot ? undefined : text;
    if (part?.kind === 'magic' && part.value?.toUpperCase() === '__DIR__') return dir;
    if (part?.kind === 'bin' && part.type === '.') {
      const left = value(part.left, requireRoot);
      const right = value(part.right);
      if (left !== undefined && right !== undefined) return left + right;
    }
    if (part?.kind === 'call' && part.what?.kind === 'name' && part.arguments.length === 1) {
      const name = nodeName(part.what)?.replace(/^\\/, '').toLowerCase();
      if (name === 'base_path') {
        const relative = stringValue(part.arguments[0]);
        if (relative !== undefined) return '/' + relative;
      }
      if (name === 'dirname' && part.arguments[0]?.kind === 'magic') {
        if (anchored && part.arguments[0].value?.toUpperCase() !== '__DIR__') return undefined;
        return posix.dirname(dir);
      }
    }
    return undefined;
  };
  const path = value(node, anchored);
  if (!path || !path.startsWith('/') || path.includes('\\')) return undefined;
  // Keep escaping '..' segments instead of resolving them against a virtual filesystem root.
  if (anchored) return posix.normalize(path.replace(/^[/]+/, ''));
  return posix.normalize(path).slice(1);
}

function phpConfig(sources, file) {
  const ast = sources.get(file)?.ast;
  if (!ast) return { fields: new Map(), dynamic: false };
  const rows = ast.children?.filter((node) => node.kind !== 'declare' && node.kind !== 'usegroup') ?? [];
  const returned = rows.find((node) => node.kind === 'return')?.expr;
  if (returned?.kind !== 'array' || rows.some((node) => !['return', 'noop'].includes(node.kind))) {
    return { fields: new Map(), dynamic: true };
  }
  const map = fields(returned);
  return { fields: map ?? new Map(), dynamic: !map };
}

function laravelEntries(sources, result) {
  const entries = new Map();
  const bootstrap = 'bootstrap/app.php';
  const provider = 'app/Providers/RouteServiceProvider.php';
  const bootstrapAst = sources.get(bootstrap)?.ast;
  const providerAst = sources.get(provider)?.ast;
  const registrations = [...descend(bootstrapAst)].filter((node) => node.kind === 'call' && node.what?.kind === LOOKUP && nodeName(node.what.offset)?.toLowerCase() === 'withrouting');
  if (registrations.length) {
    const registration = registrations[0];
    const env = environments(bootstrapAst).find(({ children }) => children.some((child) =>
      callChain(child.expr ?? child.expression)?.some(({ node }) => node === registration)));
    if (registrations.length !== 1 || !env) {
      report(result.diagnostics, bootstrap, registration, 'Laravel 路由入口注册存在条件或重复配置。');
      return entries;
    }
    const using = arg(registration.arguments, 0, 'using');
    if (using && !(using.kind === 'nullkeyword')) {
      report(result.diagnostics, bootstrap, registration, 'Laravel withRouting(using: …) 使用自定义路由注册。');
      return entries;
    }
    const addEntry = (file, node, attributes) => {
      if (entries.has(file)) {
        report(result.diagnostics, bootstrap, node, 'Laravel 同一个路由文件有多种注册方式。');
        entries.set(file, { uncertain: 'Laravel 路由文件存在多个前缀。' });
      } else entries.set(file, attributes);
    };
    const apiPrefix = arg(registration.arguments, 7, 'apiPrefix');
    const prefix = apiPrefix ? stringValue(apiPrefix) : 'api';
    for (const [name, position] of [['web', 1], ['api', 2]]) {
      const registered = arg(registration.arguments, position, name);
      if (!registered || registered.kind === 'nullkeyword') continue;
      const files = (sequence(registered) ?? [registered]).map((node) => projectPath(node, bootstrap));
      if (files.some((path) => !path) || name === 'api' && prefix === undefined) {
        report(result.diagnostics, bootstrap, registration, 'Laravel ' + name + ' 路由文件或前缀无法静态确定。');
        continue;
      }
      for (const file of files) addEntry(file, registration, { prefix: name === 'api' ? prefix : '' });
    }
    const then = arg(registration.arguments, 8, 'then');
    if (!then || then.kind === 'nullkeyword') return entries;
    if (!CLOSURES.has(then.kind)) {
      report(result.diagnostics, bootstrap, then, 'Laravel withRouting(then: …) 的回调无法静态确定。');
      return entries;
    }
    const mount = (expr, node, { prefix, controller, controllerNamespace }) => {
      const file = projectPath(expr, bootstrap, true);
      if (!file || !sources.has(file)) {
        return report(result.diagnostics, bootstrap, node, 'Laravel then 路由文件无法静态确定或不在扫描范围内。');
      }
      addEntry(file, node, { prefix, controller, controllerNamespace });
    };
    walkCallback(then, bootstrap, env, { framework: 'laravel', prefix: '', mount }, result);
    return entries;
  }
  if (providerAst) {
    for (const env of environments(providerAst)) {
      const nodes = [...descend(env.children)];
      const conditional = new Set();
      const runtimeBranches = new Set(['if', 'switch', 'foreach', 'for', 'while', 'do', 'try', 'retif', 'match']);
      for (const branch of nodes.filter((node) => runtimeBranches.has(node.kind))) {
        for (const node of descend(branch)) conditional.add(node);
      }
      for (const node of nodes) {
        if (node.kind !== 'call' || nodeName(node.what?.offset)?.toLowerCase() !== 'group') continue;
        const chain = callChain(node);
        if (!chain || !isFacade(chain[0].facade, 'laravel', env)) continue;
        const path = projectPath(arg(node.arguments, node.arguments.length - 1, 'routes'), provider);
        if (!path) continue;
        const mods = chain.slice(0, -1);
        const settings = node.arguments.length === 2 ? fields(node.arguments[0]) : new Map();
        const prefixArg = settings?.get('prefix') ?? mods.find(({ name }) => name === 'prefix')?.args[0];
        const namespaceArg = settings?.get('namespace') ?? mods.find(({ name }) => name === 'namespace')?.args[0];
        const prefix = prefixArg ? stringValue(prefixArg) : '';
        const existing = entries.get(path);
        if (existing || conditional.has(node) || prefix === undefined || !settings || mods.some(({ name }) => !GROUP_MODIFIERS.has(name) && !['prefix', 'namespace'].includes(name))) {
          entries.set(path, { uncertain: 'Laravel 路由提供者使用重复或动态的路由文件注册。' });
        } else entries.set(path, { prefix, controllerNamespace: stringValue(namespaceArg) });
      }
    }
  } else if (!bootstrapAst) {
    entries.set('routes/web.php', { prefix: '' });
  }
  if (sources.has('routes/api.php') && !entries.has('routes/api.php')) {
    entries.set('routes/api.php', { uncertain: '未找到 Laravel API 路由文件的静态注册及前缀。' });
  }
  if (sources.has('routes/web.php') && !entries.has('routes/web.php')) {
    entries.set('routes/web.php', { uncertain: '未找到 Laravel Web 路由文件的静态注册。' });
  }
  return entries;
}

function webmanDisable(file, ast, state, result) {
  for (const env of environments(ast)) {
    const direct = new Set(env.children.flatMap((node) => (callChain(node.expression ?? node.expr) ?? []).map((item) => item.node)));
    for (const node of descend(env.children)) {
      if (node.kind !== 'call' || node.what?.kind !== 'staticlookup' || nodeName(node.what.offset)?.toLowerCase() !== 'disabledefaultroute' || !isFacade(node.what.what, 'webman', env)) continue;
      const subject = arg(node.arguments, 0, 'plugin');
      const appArg = arg(node.arguments, 1, 'app');
      const app = !appArg || appArg.kind === 'nullkeyword' ? '*' : stringValue(appArg);
      const target = sequence(subject);
      const literal = stringValue(subject);
      const className = classReference(subject, env) ?? (literal?.includes('\\') ? literal.replace(/^\\/, '') : undefined);
      const actionClass = classReference(target?.[0], env) ?? stringValue(target?.[0]);
      const action = stringValue(target?.[1]);
      if (!direct.has(node)) state.unknown = true;
      else if (actionClass && action) state.actions.add((actionClass + '::' + action).toLowerCase());
      else if (className) state.classes.add(className.toLowerCase());
      else if ((!subject || literal === '') && app !== undefined) state.apps.add(app.toLowerCase());
      else if (!literal || !/^\w+$/.test(literal)) state.unknown = true;
      else continue; // A named plugin does not affect app/ controllers.
      if (state.unknown) report(result.diagnostics, file, node, 'webman 的默认路由禁用配置无法静态确定。');
    }
  }
}

function atLeastVersion(constraint, major, minor, patch) {
  if (typeof constraint !== 'string') return false;
  const required = major * 1e6 + minor * 1e3 + patch;
  return constraint.trim().split(/\s*\|\|?\s*/).every((part) => {
    const match = /^\s*(?:\^|~|>=|>|=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.\*)?(?=$|[ ,*])/.exec(part);
    if (!match) return false;
    return Number(match[1]) * 1e6 + Number(match[2] ?? 0) * 1e3 + Number(match[3] ?? 0) >= required;
  });
}

function routeAttributes(node, env) {
  const prefix = 'support\\annotation\\route\\';
  return (node.attrGroups ?? []).flatMap((group) => group.attrs ?? []).flatMap((attr) => {
    const name = resolveName(attr.name, env)?.toLowerCase();
    return name?.startsWith(prefix) ? [{ attr, name: name.slice(prefix.length) }] : [];
  });
}

function isAction(node) {
  return node.kind === 'method' && node.body && (!node.visibility || node.visibility === 'public') && !nodeName(node.name)?.startsWith('__');
}

function controllerInfo(file, env, declaration, framework) {
  const basename = posix.basename(file, '.php');
  const name = nodeName(declaration.name);
  if (declaration.isAbstract || name?.toLowerCase() !== basename.toLowerCase()) return undefined;
  const className = [env.namespace, name].filter(Boolean).join('\\');
  if (framework === 'thinkphp') {
    const match = /^app\/(?:(\w+)\/)?controller\/[\w]+\.php$/.exec(file);
    if (!match) return undefined;
    return { className, name, app: match[1] ?? '' };
  }
  const match = /^app\/((?:[\w-]+\/)*)controller\/((?:[\w-]+\/)*)[\w-]+\.php$/.exec(file);
  if (!match || className.toLowerCase() !== file.slice(0, -4).replaceAll('/', '\\').toLowerCase()) return undefined;
  const left = match[1].split('/').filter(Boolean);
  return { className, name, app: left[0] ?? '', left, right: match[2].split('/').filter(Boolean) };
}

function collectWebmanController(file, env, node, info, config, settings, disabled, result) {
  const applicable = atLeastVersion(config.frameworkVersion, 2, 2, 0);
  const classAttrs = routeAttributes(node, env);
  const describedSuffix = settings.fields.get('controller_suffix');
  const suffix = describedSuffix ? stringValue(describedSuffix) : settings.present ? '' : /Controller$/i.test(info.name) ? 'Controller' : '';
  const controller = suffix === undefined || !info.name.toLowerCase().endsWith(suffix.toLowerCase()) ? undefined : info.name.slice(0, info.name.length - suffix.length);
  const group = classAttrs.find(({ name }) => name === 'routegroup')?.attr;
  const prefix = group ? stringValue(arg(group.args, 0, 'prefix')) : '';
  const classKey = info.className.toLowerCase();
  const classDisabled = disabled.apps.has('*') || disabled.apps.has(info.app.toLowerCase()) || disabled.classes.has(classKey) || classAttrs.some(({ name }) => name === 'disabledefaultroute');
  for (const method of node.body.filter(isAction)) {
    const methodName = nodeName(method.name);
    const target = { className: info.className, method: methodName };
    const actionAttrs = routeAttributes(method, env);
    let defaultMethods = [];
    let dynamicDefault = false;
    for (const { attr, name } of actionAttrs) {
      if (name === 'disabledefaultroute') continue;
      if (name !== 'route' && name !== 'any' && !HTTP.includes(name.toUpperCase())) continue;
      if (!applicable) {
        report(result.diagnostics, file, attr, 'Composer 约束不能确认 webman-framework ≥ 2.2.0 的官方属性路由。');
        dynamicDefault = true;
        continue;
      }
      const pathArg = arg(attr.args, 0, 'path');
      const declaredMethods = arg(attr.args, 1, 'methods');
      const methods = name === 'any' ? HTTP : name !== 'route' ? [name.toUpperCase()] : declaredMethods ? methodList(declaredMethods) : HTTP;
      if (!pathArg || pathArg.kind === 'nullkeyword') {
        if (methods) defaultMethods.push(...methods);
        else {
          dynamicDefault = true;
          report(result.diagnostics, file, attr, 'webman 属性声明的默认路由方法无法静态确定。');
        }
        continue;
      }
      const path = stringValue(pathArg);
      if (!methods || path === undefined || prefix === undefined || path === '' && prefix === '') {
        report(result.diagnostics, file, attr, 'webman 属性路由的路径、前缀或方法无法静态确定。');
        continue;
      }
      emit(result, file, attr, methods, joinPath(prefix, path), { target });
    }
    if (classDisabled || disabled.actions.has((classKey + '::' + methodName).toLowerCase()) || actionAttrs.some(({ name }) => name === 'disabledefaultroute')) continue;
    if (disabled.unknown || settings.dynamic || suffix === undefined || dynamicDefault) {
      report(result.diagnostics, file, method, 'webman 默认路由的启用状态、控制器后缀或方法无法静态确定。');
      continue;
    }
    if (!controller) continue;
    const prefixPath = joinPath(...info.left, ...info.right, controller).toLowerCase();
    const primary = joinPath(prefixPath, methodName.toLowerCase());
    const methods = defaultMethods.length ? [...new Set(defaultMethods)] : HTTP;
    emit(result, file, method, methods, primary, { target, convention: true });
    if (methodName.toLowerCase() === 'index') {
      emit(result, file, method, methods, prefixPath, { target, convention: true });
      if (controller.toLowerCase() === 'index') emit(result, file, method, methods, joinPath(...info.left, ...info.right).toLowerCase(), { target, convention: true });
    }
  }
}

function truthMode(state, key) {
  const value = state.fields.get(key);
  if (!value) return state.dynamic ? 'dynamic' : 'absent';
  return value.kind === 'boolean' ? value.value ? 'true' : 'false' : 'dynamic';
}

function thinkScope(sources, app) {
  return [phpConfig(sources, 'config/app.php'), phpConfig(sources, 'config/route.php'), ...(app ? [phpConfig(sources, 'app/' + app + '/config/app.php'), phpConfig(sources, 'app/' + app + '/config/route.php')] : [])];
}

function latestSetting(settings, key) {
  return settings.findLast((state) => state.dynamic || state.fields.has(key)) ?? { fields: new Map(), dynamic: false };
}

function thinkAppPrefix(settings, app) {
  if (!app) return '';
  const appMap = latestSetting(settings, 'app_map').fields.get('app_map');
  if (!appMap) return app;
  const mapping = fields(appMap);
  if (!mapping || [...mapping.values()].some((value) => stringValue(value) === undefined)) return undefined;
  const aliases = [...mapping].filter(([, value]) => stringValue(value) === app).map(([key]) => key);
  if (aliases.length > 1 || mapping.has('*') || !aliases.length && mapping.has(app)) return undefined;
  return aliases[0] ?? app;
}

function collectThinkController(file, node, info, config, sources, result) {
  const settings = thinkScope(sources, info.app);
  const mustRoute = truthMode(latestSetting(settings, 'url_route_must'), 'url_route_must');
  if (mustRoute === 'true') return;
  const prefix = thinkAppPrefix(settings, info.app);
  const special = ['app_express', 'domain_bind', 'controller_suffix', 'action_suffix', 'url_convert', 'deny_app_list'];
  const custom = special.some((key) => {
    const state = latestSetting(settings, key);
    const value = state.fields.get(key);
    return state.dynamic || (value && !(value.kind === 'string' && !value.value || value.kind === 'array' && !value.items.length || value.kind === 'boolean' && (key === 'url_convert' ? value.value : !value.value)));
  });
  if (mustRoute === 'dynamic' || prefix === undefined || custom || info.app && config.thinkMultiApp === false) {
    report(result.diagnostics, file, node, 'ThinkPHP 默认路由的应用映射、配置或多应用扩展无法静态验证。');
    return;
  }
  const controller = info.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  for (const method of node.body) {
    const methodName = nodeName(method.name);
    if (!isAction(method) || method.isStatic) continue;
    const path = joinPath(prefix, controller, methodName);
    emit(result, file, method, HTTP, path, { target: { className: info.className, method: methodName }, convention: true });
  }
}

export function collectRoutes({ framework, sources, config = {} }) {
  const result = { routes: [], diagnostics: [] };
  if (!Object.hasOwn(FACADES, framework)) return result;
  const laravel = framework === 'laravel' ? laravelEntries(sources, result) : new Map();
  const disabled = { apps: new Set(), classes: new Set(), actions: new Set(), unknown: false };
  const webmanSettings = { ...phpConfig(sources, 'config/app.php'), present: sources.has('config/app.php') };
  for (const [file, { ast }] of sources) {
    let registration;
    if (framework === 'laravel') registration = laravel.get(file);
    if (framework === 'webman' && /^config\/route\.php$/.test(file)) {
      registration = { prefix: '' };
      webmanDisable(file, ast, disabled, result);
    }
    if (framework === 'thinkphp') {
      const match = /^(?:app\/(\w+)\/)?route\/[^/]+\.php$/.exec(file);
      if (match) {
        const app = match[1] ?? '';
        const settings = thinkScope(sources, app);
        const mode = truthMode(latestSetting(settings, 'with_route'), 'with_route');
        const prefix = thinkAppPrefix(settings, app);
        if (mode !== 'false') registration = { prefix, uncertain: mode === 'dynamic' || prefix === undefined || app && config.thinkMultiApp === false ? 'ThinkPHP 路由或多应用配置无法静态验证。' : undefined };
      }
    }
    if (registration) {
      for (const env of environments(ast)) {
        walkStatements(env.children, file, env, { prefix: '', framework, ...registration }, result);
      }
    }
  }
  if (framework !== 'laravel') {
    for (const [file, { ast }] of sources) {
      if (!file.startsWith('app/')) continue;
      for (const env of environments(ast)) {
        for (const node of env.children) {
          if (node.kind !== 'class' || !node.name) continue;
          const info = controllerInfo(file, env, node, framework);
          if (!info) continue;
          if (framework === 'webman') collectWebmanController(file, env, node, info, config, webmanSettings, disabled, result);
          else collectThinkController(file, node, info, config, sources, result);
        }
      }
    }
  }
  const explicit = new Set(result.routes.filter((route) => !route.convention).map((route) => route.id));
  result.routes = result.routes.filter((route) => !route.convention || !explicit.has(route.id))
    .map(({ convention, ...route }) => route);
  return result;
}

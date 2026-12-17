import Parser from 'php-parser';
import parserPackage from 'php-parser/package.json' with { type: 'json' };
import { normalizeRoutePath } from '../../normalize.js';
import { loadProjectSources, listProjectSources, readProjectFile } from '../../project-files.js';
import { createControllerIndex } from './controller.js';
import { detectPhp } from './detect.js';
import { collectRoutes } from './routes.js';

const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

function routeDiagnostic(route, message) {
  return { level: 'warn', file: route.file, line: route.line, message, confidence: 'uncertain', notes: [message] };
}

function buildEndpoints(routes, sources, detection, signal) {
  const controllers = createControllerIndex(sources);
  const endpoints = new Map();
  const actions = new Map();
  const conflicts = new Set();
  const diagnostics = [];
  for (const route of routes) {
    signal?.throwIfAborted();
    const method = route.method?.toUpperCase();
    if (!methods.has(method)) {
      diagnostics.push(routeDiagnostic(route, '无法确定受支持的 HTTP 方法。'));
      continue;
    }
    try {
      const { path, params } = normalizeRoutePath(route.path);
      if (!path) {
        diagnostics.push(routeDiagnostic(route, '路由路径无法静态规范化。'));
        continue;
      }
      const id = method + ' ' + path;
      const source = { file: route.file, line: route.line, framework: detection.framework };
      const previous = endpoints.get(id);
      const target = route.target;
      const action = target?.className && target.method ? `${target.className}::${target.method}` : undefined;
      if (previous) {
        diagnostics.push(routeDiagnostic(route, '相同方法和路径的路由重复注册，需核对运行时分发。'));
        previous.confidence = 'uncertain';
        delete previous.reviewable;
        conflicts.add(id);
        if (action) actions.get(id).add(action);
        continue;
      }
      actions.set(id, new Set(action ? [action] : []));
      const result = controllers.analyze(route, params, detection.framework);
      const { notes: controllerNotes, source: controllerSource, ...fields } = result;
      const notes = [...new Set([
        ...(detection.inferred ? ['框架由项目结构推断。'] : []),
        ...(route.notes ?? []),
        ...(controllerNotes ?? []),
      ])];
      endpoints.set(id, {
        ...fields,
        id, method, path,
        ...((route.rawPath ?? route.path) !== path ? { rawPath: route.rawPath ?? route.path } : {}),
        params: fields.params ?? params,
        responses: fields.responses ?? [],
        source: controllerSource ? { ...controllerSource, framework: source.framework } : source,
        confidence: notes.length ? 'uncertain' : 'certain',
        ...(notes.length ? { notes } : {}),
        ...(notes.length && (controllerSource || route.handler) && { reviewable: true }),
      });
    } catch (error) {
      signal?.throwIfAborted();
      diagnostics.push(routeDiagnostic(route, '无法生成接口描述：' + error.message));
    }
  }
  for (const id of conflicts) {
    const endpoint = endpoints.get(id);
    const names = [...actions.get(id)].sort().join('、');
    const message = names ? `同方法同路径的路由重复注册，请核对 ${names}。` : '同方法同路径的路由重复注册。';
    endpoint.notes = [message, ...(endpoint.notes ?? [])];
  }
  return { endpoints: [...endpoints.values()].sort((a, b) => a.id < b.id ? -1 : Number(a.id > b.id)), diagnostics };
}

export const phpAdapter = {
  id: 'php',
  syntaxVersion: `php-parser@${parserPackage.version}:extractDoc:withPositions:1`,
  displayName: 'PHP (ThinkPHP / Laravel / webman)',
  fileExtensions: ['.php'],
  async detect(root, options) {
    const listed = await listProjectSources(root, options);
    const result = await detectPhp(root, listed.paths, options.signal);
    return { ...result, paths: listed.paths, diagnostics: [...listed.diagnostics, ...result.diagnostics], complete: listed.complete };
  },
  async meetsThreshold(projectRoot, detection, threshold, signal) {
    const { paths, framework, readLaravelBootstrap } = detection;
    if (paths.length >= threshold) return true;
    // Laravel's implicit bootstrap file isn't normally in include. Only probe it at the boundary.
    if (paths.length !== threshold - 1 || framework !== 'laravel' || !readLaravelBootstrap || paths.includes('bootstrap/app.php')) return false;
    try {
      await readProjectFile(projectRoot, 'bootstrap/app.php', signal);
      return true;
    } catch {
      signal?.throwIfAborted();
      return false;
    }
  },
  async scan({ projectRoot, signal, cache, metrics }, detection) {
    const parser = new Parser({ parser: { extractDoc: true }, ast: { withPositions: true } });
    const paths = new Set(detection.paths);
    if (detection.framework === 'laravel' && detection.readLaravelBootstrap) paths.add('bootstrap/app.php');
    const fresh = (text, file) => {
      if (metrics) metrics.parsedFiles++;
      return parser.parseCode(text, file);
    };
    // Only per-file syntax is reusable. All route, controller, inheritance and
    // validation lookups below are rebuilt against this exact source set.
    const parse = cache ? (text, file) => cache.parse(text, file, fresh, metrics) : fresh;
    const loaded = await loadProjectSources(projectRoot, [...paths].sort(), parse, signal, { prefetch: !!cache });
    if (detection.framework === 'laravel') {
      const index = loaded.diagnostics.findIndex((item) => item.file === 'bootstrap/app.php' && item.message.includes('ENOENT'));
      if (index >= 0) {
        loaded.diagnostics.splice(index, 1);
        loaded.complete = loaded.diagnostics.length === 0;
      }
    }
    signal?.throwIfAborted();
    const output = collectRoutes({ framework: detection.framework, sources: loaded.sources, config: detection });
    const aggregated = buildEndpoints(output.routes, loaded.sources, detection, signal);
    return {
      endpoints: aggregated.endpoints,
      diagnostics: [...loaded.diagnostics, ...output.diagnostics, ...aggregated.diagnostics],
      sourceComplete: detection.complete && loaded.complete && detection.diagnostics.length === 0,
      complete: detection.complete && loaded.complete && output.diagnostics.length === 0 && aggregated.diagnostics.length === 0,
    };
  },
};

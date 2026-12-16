import { basename } from 'node:path';
import picomatch from 'picomatch';
import { selectAdapter } from './adapters/index.js';
import { resolveConfig } from './config.js';
import { scanWithFragments } from './incremental/index.js';
import { projectDiagnostic, resolveProjectRoot } from './project-files.js';

const AUTO_INCREMENTAL_THRESHOLD = 100;

function sessionWorkspace(exec) {
  if (!exec?.agent) return process.cwd();
  const cwd = exec.agent.session?.header?.cwd;
  if (typeof cwd === 'string' && cwd) return cwd;
  throw new Error('当前 DSH 会话没有项目目录。');
}

export function resolveScanRoot(root, exec) {
  return resolveProjectRoot(sessionWorkspace(exec), root, exec?.signal);
}

export async function scanProject({ workspace, root, adapter, include, exclude, signal, withProjectTitle = false,
  withBaselineCoverage = false, incremental, storageHome, cacheLimits, canWriteCache, verifyScan }) {
  const started = performance.now();
  const metrics = { parsedFiles: 0, cacheHits: 0 };
  const measured = () => incremental === undefined ? {} : { metrics: { ...metrics, durationMs: performance.now() - started } };
  const config = resolveConfig({}, {});
  const options = {
    include: include ?? config.include,
    exclude: exclude ?? config.exclude,
    signal,
  };
  const projectRoot = await resolveProjectRoot(workspace, root, signal);
  const selected = await selectAdapter(projectRoot, adapter ?? 'auto', options);
  if (!selected.adapter) {
    return {
      adapter: null,
      framework: null,
      ...measured(),
      ...(withBaselineCoverage ? { projectRoot, sourceComplete: false } : {}),
      endpoints: [],
      diagnostics: [...selected.diagnostics, projectDiagnostic('info', '未确定受支持的 PHP 框架。')],
      complete: !selected.diagnostics.some(({ level }) => level === 'warn' || level === 'error'),
    };
  }
  const { detection } = selected;
  const context = {
    ...detection,
    readLaravelBootstrap: !picomatch(options.exclude)('bootstrap/app.php'),
  };
  const scan = (cache, counters) => selected.adapter.scan({ projectRoot, signal, cache, metrics: counters }, context);
  const useCache = incremental === true || incremental === 'shadow'
    || (incremental === 'auto' && await selected.adapter.meetsThreshold(projectRoot, context, AUTO_INCREMENTAL_THRESHOLD, signal));
  const result = useCache
    ? await scanWithFragments({ projectRoot, storageHome, signal, cacheLimits, canWriteCache, verifyScan, incremental,
      settings: [selected.adapter.id, selected.adapter.syntaxVersion, detection.framework, detection.frameworkVersion,
        options.include, options.exclude, context.readLaravelBootstrap] }, scan, metrics)
    : await scan(undefined, metrics);
  return {
    adapter: selected.adapter.id,
    ...measured(),
    framework: detection.framework,
    ...(withBaselineCoverage ? { projectRoot, sourceComplete: result.sourceComplete === true } : {}),
    ...(withProjectTitle ? { projectTitle: detection.projectName ?? (basename(projectRoot) || '项目接口') } : {}),
    endpoints: result.endpoints,
    diagnostics: [...selected.diagnostics, ...result.diagnostics],
    complete: result.complete,
  };
}

export async function detectScanFramework(config, exec, requestedRoot) {
  const root = await resolveScanRoot(requestedRoot, exec);
  const selected = await selectAdapter(root, config.adapter, {
    include: config.include,
    exclude: config.exclude,
    signal: exec?.signal,
  });
  return { adapter: selected.adapter?.id ?? config.adapter, framework: selected.detection?.framework ?? null };
}

export function runScan(args, config, exec, { withProjectTitle = false, withBaselineCoverage = false } = {}) {
  return scanProject({
    workspace: sessionWorkspace(exec),
    root: args.root,
    adapter: args.adapter ?? config.adapter,
    include: config.include,
    exclude: config.exclude,
    signal: exec?.signal,
    withProjectTitle,
    withBaselineCoverage,
  });
}

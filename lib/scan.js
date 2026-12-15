import { basename } from 'node:path';
import picomatch from 'picomatch';
import { selectAdapter } from './adapters/index.js';
import { resolveConfig } from './config.js';
import { projectDiagnostic, resolveProjectRoot } from './project-files.js';

function sessionWorkspace(exec) {
  if (!exec?.agent) return process.cwd();
  const cwd = exec.agent.session?.header?.cwd;
  if (typeof cwd === 'string' && cwd) return cwd;
  throw new Error('当前 DSH 会话没有项目目录。');
}

export function resolveScanRoot(root, exec) {
  return resolveProjectRoot(sessionWorkspace(exec), root, exec?.signal);
}

export async function scanProject({ workspace, root, adapter, include, exclude, signal, withProjectTitle = false, withBaselineCoverage = false }) {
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
      ...(withBaselineCoverage ? { projectRoot, sourceComplete: false } : {}),
      endpoints: [],
      diagnostics: [...selected.diagnostics, projectDiagnostic('info', '未确定受支持的 PHP 框架。')],
      complete: !selected.diagnostics.some(({ level }) => level === 'warn' || level === 'error'),
    };
  }
  const { detection } = selected;
  const result = await selected.adapter.scan({ projectRoot, signal }, {
    ...detection,
    readLaravelBootstrap: !picomatch(options.exclude)('bootstrap/app.php'),
  });
  return {
    adapter: selected.adapter.id,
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

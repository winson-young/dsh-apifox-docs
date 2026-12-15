import { projectDiagnostic, readProjectFile } from '../../project-files.js';

const packages = {
  thinkphp: ['topthink/framework', 'topthink/think'],
  laravel: ['laravel/framework'],
  webman: ['workerman/webman-framework', 'webman/webman'],
};
const has = (source, path) => source.has(path);

export async function detectPhp(projectRoot, paths, signal) {
  let composer;
  let missingComposer = false;
  const diagnostics = [];
  try {
    composer = JSON.parse(await readProjectFile(projectRoot, 'composer.json', signal));
    if (!composer || typeof composer !== 'object' || Array.isArray(composer)) throw new SyntaxError();
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'ENOENT') missingComposer = true;
    else diagnostics.push(projectDiagnostic('warn', '无法读取或解析 Composer 项目清单。', 'composer.json'));
  }
  const require = composer?.require;
  const matches = Object.entries(packages).flatMap(([framework, names]) => {
    const name = names.find((item) => require && Object.hasOwn(require, item) && typeof require[item] === 'string');
    return name ? [{ framework, name, frameworkVersion: framework !== 'webman' || name === 'workerman/webman-framework' ? require[name] : undefined }] : [];
  });
  const result = { applicable: false, language: 'php', evidence: [], diagnostics };
  if (matches.length > 1) {
    result.evidence = matches.map(({ name }) => 'composer.json requires ' + name);
    diagnostics.push(projectDiagnostic('warn', '检测到多个受支持框架的直接依赖，无法唯一确定扫描框架。', 'composer.json'));
    return result;
  }
  if (matches.length === 1) {
    const { framework, name, frameworkVersion } = matches[0];
    return {
      ...result, applicable: true, framework, frameworkVersion,
      projectName: typeof composer.name === 'string' && composer.name.trim() ? composer.name.trim() : undefined,
      thinkMultiApp: framework === 'thinkphp' && Object.hasOwn(require, 'topthink/think-multi-app'),
      evidence: ['composer.json requires ' + name],
    };
  }
  if (!missingComposer) return result;

  const source = new Set(paths);
  const webman = has(source, 'config/route.php') && paths.some((file) => /^app\/(?:[^/]+\/)?controller\/[^/]+\.php$/i.test(file));
  if (webman) {
    try {
      const start = await readProjectFile(projectRoot, 'start.php', signal);
      if (/support\\App::run|Webman\\App/.test(start)) {
        return { ...result, applicable: true, framework: 'webman', inferred: true, evidence: ['config/route.php + Webman 启动入口'] };
      }
    } catch {
      signal?.throwIfAborted();
    }
  }
  if (paths.some((file) => /^app\/[^/]+\/controller\/[^/]+\.php$/i.test(file))) {
    return { ...result, applicable: true, framework: 'thinkphp', inferred: true, evidence: ['app/{module}/controller/*.php 目录约定'] };
  }
  return result;
}

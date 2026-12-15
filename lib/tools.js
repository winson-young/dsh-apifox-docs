import { defineTool } from '@deepseek-ai/dsh-tools';
import { describeConfig } from './config.js';
import { runPreview } from './preview.js';
import { formatScan } from './scan-result.js';
import { detectScanFramework, runScan } from './scan.js';

const endpointIds = { type: 'array', items: { type: 'string' } };
const id = { type: 'integer' };
const root = { type: 'string', description: '项目根目录' };
const pending = (milestone, extra = {}) => ({
  ok: false,
  code: 'NOT_IMPLEMENTED',
  message: '该操作将在 ' + milestone + ' 阶段实现。',
  ...extra,
});

export function registerTools(ctx, readConfig, readPreviewConfig) {
  function register(suffix, description, parameters, execute) {
    ctx.tools.register(defineTool({
      name: 'apifox_docs_' + suffix,
      description,
      parameters,
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute,
    }));
  }

  register('status', '查看 Apifox 文档插件的配置与运行状态。', {}, async (_args, exec) => {
    const config = readConfig();
    let detected = { framework: null };
    if (config.enabled && exec?.agent) {
      try {
        detected = await detectScanFramework(config, exec);
      } catch {
        exec.signal?.throwIfAborted();
      }
    }
    return {
      ...describeConfig(config),
      ...detected,
      baseline: { endpoints: 0, synced: 0, pending: 0, ignored: 0 },
      watcher: 'stopped',
    };
  });

  register('scan', '静态扫描当前工作区内的 ThinkPHP、Laravel 或 webman 接口。', {
    root,
    adapter: { type: 'string', enum: ['auto', 'php'] },
    full: { type: 'boolean', description: '导出完整扫描报告' },
  }, async (args, exec) => {
    const config = readConfig();
    if (!config.enabled) return { ok: false, code: 'DISABLED', message: 'Apifox 文档插件已停用。' };
    try {
      const result = await runScan(args, config, exec);
      return await formatScan(result, { full: args.full, signal: exec?.signal });
    } catch (error) {
      exec?.signal?.throwIfAborted();
      const message = error.code ? '无法访问扫描目录（' + error.code + '）。' : error.message;
      return { ok: false, code: 'SCAN_FAILED', message };
    }
  });

  register('diff', '比较接口与基线（M0 占位）。', {
    root,
    includeUncertain: { type: 'boolean' },
  }, () => pending('M3', { changes: [] }));

  register('preview', '为选中的扫描接口生成 OpenAPI 3.0 摘要或本地文件。', {
    endpointIds: { ...endpointIds, required: true },
    output: { type: 'string', enum: ['summary', 'file'] },
    root,
    title: { type: 'string', description: 'OpenAPI 文档标题（默认使用项目名称）' },
    version: { type: 'string', description: 'OpenAPI 文档中的 API 版本（默认 1.0.0）' },
  }, (args, exec) => runPreview(args, readPreviewConfig(), exec));

  register('sync', '确认后同步所选接口（M0 占位）。', {
    endpointIds: { ...endpointIds, required: true },
    confirm: { type: 'boolean', const: true, required: true },
    dryRun: { type: 'boolean' },
    overwriteBehavior: { type: 'string', enum: ['AUTO_MERGE', 'OVERWRITE_EXISTING'] },
    folderId: id,
    branchId: id,
    moduleId: id,
  }, ({ confirm, endpointIds: ids }) => {
    if (confirm !== true) throw new TypeError('同步要求 confirm 为 true。');
    if (!Array.isArray(ids) || ids.length === 0 || ids.some((value) => typeof value !== 'string' || !value.trim())) {
      throw new TypeError('endpointIds 必须包含至少一个非空接口 ID。');
    }
    return pending('M4');
  });

  register('baseline', '管理接口基线（M0 占位）。', {
    action: { type: 'string', enum: ['show', 'reset', 'ignore', 'unignore'], required: true },
    endpointIds,
  }, () => pending('M3'));
}

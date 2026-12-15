import { defineTool } from '@deepseek-ai/dsh-tools';
import { describeConfig } from './config.js';

const endpointIds = { type: 'array', items: { type: 'string' } };
const id = { type: 'integer' };
const root = { type: 'string', description: '项目根目录' };
const pending = (milestone, extra = {}) => ({
  ok: false,
  code: 'NOT_IMPLEMENTED',
  message: '该操作将在 ' + milestone + ' 阶段实现。',
  ...extra,
});

export function registerTools(ctx, readConfig) {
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

  register('status', '查看 Apifox 文档插件的配置与运行状态。', {}, () => ({
    ...describeConfig(readConfig()),
    framework: null,
    baseline: { endpoints: 0, synced: 0, pending: 0, ignored: 0 },
    watcher: 'stopped',
  }));

  register('scan', '扫描项目接口（M0 占位）。', {
    root,
    adapter: { type: 'string', enum: ['auto', 'php'] },
    full: { type: 'boolean' },
  }, () => pending('M1', { endpoints: [], diagnostics: [] }));

  register('diff', '比较接口与基线（M0 占位）。', {
    root,
    includeUncertain: { type: 'boolean' },
  }, () => pending('M3', { changes: [] }));

  register('preview', '预览所选接口的 OpenAPI（M0 占位）。', {
    endpointIds: { ...endpointIds, required: true },
    output: { type: 'string', enum: ['summary', 'file'] },
  }, () => pending('M2'));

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

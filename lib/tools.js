import { defineTool } from '@deepseek-ai/dsh-tools';
import { describeConfig } from './config.js';
import { historyToolArgs } from './history/request.js';
import { readBaselineStatus, runBaseline, runDiff } from './baseline-tools.js';
import { summarize } from './ledger.js';
import { runPreview } from './preview.js';
import { readReport, saveReport } from './reports.js';
import { validMappingParams } from './folder-index/service.js';
import { localMethods, validLocalParams } from './project-rpc.js';
import { localIssues, localKinds } from './local-changes/filters.js';
import { formatScan } from './scan-result.js';
import { resolveScanRoot } from './scan.js';
import { runSync } from './sync.js';

const endpointIds = { type: 'array', items: { type: 'string' } };
const id = { type: 'integer' };
const root = { type: 'string', description: '项目根目录' };

const outputLimit = 4096;
const fits = (value) => Buffer.byteLength(JSON.stringify(value)) <= outputLimit;
const panelHint = '内容过长，请在会话面板的「本地变化」中查看完整信息。';

// Read-only tools should not write a report. Resume at the first path that did not fit.
function localOutput(result, offset = 0) {
  if (fits(result)) return result;
  if (result.items) {
    const page = { ...result, items: [], truncated: true, nextOffset: offset + result.items.length };
    for (const item of result.items) {
      page.items.push(item);
      if (!fits(page)) { page.items.pop(); break; }
    }
    if (page.items.length) return { ...page, nextOffset: offset + page.items.length };

    // Keep the exact id/version pair or omit the row, never return a shortened target.
    const { id, version, kind, syncState } = result.items[0];
    page.message = panelHint;
    if (offset + 1 < result.total) page.nextOffset = offset + 1;
    else delete page.nextOffset;
    page.items.push({ id, version, kind, syncState });
    if (!fits(page)) { page.items.pop(); page.omitted = 1; }
    return page;
  }
  const summary = { ...result, details: [], detailCount: result.details.length, truncated: true, message: panelHint };
  delete summary.currentContract;
  if (!fits(summary)) return { ok: true, detailCount: summary.detailCount, truncated: true, message: panelHint };
  for (const field of result.details) {
    summary.details.push(field);
    if (!fits(summary)) { summary.details.pop(); break; }
  }
  return summary;
}

export function registerTools(ctx, readConfig, readPreviewConfig, readBaselineConfig, readSyncConfig, watcher, defaultRoot, afterTool, runtime) {
  const lastScan = new WeakMap();
  function register(suffix, description, parameters, execute) {
    ctx.tools.register(defineTool({
      name: 'apifox_docs_' + suffix,
      description,
      parameters,
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        const token = parameters.root && runtime.toolToken?.(exec);
        // With no automatic job, manual watching remains available until a binding takes over.
        const current = () => runtime.toolToken?.(exec) === token;
        let selected, result;
        try {
          if (parameters.root && args.root === undefined) {
            selected = await defaultRoot(exec);
            if (token && !current()) throw Object.assign(new Error('目录绑定已变化。'), { code: 'BINDING_CHANGED' });
          }
          result = await execute(selected ? { ...args, root: selected } : args, exec, current);
        } catch (error) {
          exec?.signal?.throwIfAborted();
          if (!['BINDING_CORRUPT', 'PROJECT_ROOT_INVALID', 'DISCOVERY_LIMIT', 'BINDING_CHANGED'].includes(error.code)) throw error;
          return { ok: false, code: error.code, message: '无法确认当前目录绑定，请在会话面板核对项目。' };
        }
        const changed = (suffix === 'sync' && !args.dryRun && (result.succeededCount || result.failedCount))
          || (suffix === 'baseline' && result.ok && args.action !== 'show')
          || (suffix === 'watch' && result.ok && args.action === 'start')
          || (suffix === 'diff' && result.initialized);
        if (changed) afterTool(exec, args.root ?? selected ?? '.', args.action ?? suffix, token);
        return result;
      },
    }));
  }

  register('status', '查看 Apifox 文档插件的配置与运行状态。', { root }, async (args, exec) => {
    const config = await readConfig(exec, args);
    const cached = lastScan.get(exec?.agent);
    const state = runtime.status(exec);
    const local = state?.root === (args.root ?? '.') ? state : undefined;
    let baseline = { counts: summarize(null) };
    if (config.enabled) {
      try {
        baseline = await readBaselineStatus(args, config, exec, runtime);
      } catch {
        exec?.signal?.throwIfAborted();
        baseline = { warning: '无法读取当前项目的本地基线。' };
      }
    }
    const watchStatus = await watcher.status(args, exec, baseline);
    return {
      ...describeConfig(config),
      framework: local?.framework ?? (cached?.root === (args.root ?? '.') ? cached.framework : null),
      ...(local && { monitoring: local.phase }),
      counts: baseline.counts,
      baseline,
      watcher: watchStatus.phase,
      watchStatus,
    };
  });

  register('scan', '静态扫描当前工作区内的 ThinkPHP、Laravel 或 webman 接口。', {
    root,
    adapter: { type: 'string', enum: ['auto', 'php'] },
    full: { type: 'boolean', description: '在本地 SQLite 保存完整扫描报告' },
  }, async (args, exec) => {
    const config = readPreviewConfig();
    if (!config.enabled) return { ok: false, code: 'DISABLED', message: 'Apifox 文档插件已停用。' };
    try {
      const result = await runtime.scanShared({
        projectRoot: await resolveScanRoot(args.root, exec), config: { ...config, adapter: args.adapter ?? config.adapter }, signal: exec?.signal,
      });
      if (exec?.agent) lastScan.set(exec.agent, { root: args.root ?? '.', framework: result.framework });
      return await formatScan(result, { storageHome: runtime.storageHome, full: args.full, signal: exec?.signal });
    } catch (error) {
      exec?.signal?.throwIfAborted();
      const message = error.code ? '无法访问扫描目录（' + error.code + '）。' : error.message;
      return { ok: false, code: 'SCAN_FAILED', message };
    }
  });

  register('diff', '比较当前接口与本地基线，首次完整读取源码时建立基线。', {
    root,
    includeUncertain: { type: 'boolean', description: '同时列出静态分析不确定的接口' },
  }, async (args, exec, current) => {
    const result = await runDiff(args, await readBaselineConfig(exec, args), exec, runtime);
    if (result.ok && result.baseline.exists && current()) {
      const started = await watcher.schedule(args, exec, { automatic: true });
      if (started.ok && result.unignored && current()) await watcher.refreshAfterChange(args, exec);
    }
    return result;
  });

  register('preview', '为选中的扫描接口生成 OpenAPI 3.0 摘要或本地 SQLite 报告。', {
    endpointIds: { ...endpointIds, required: true },
    output: { type: 'string', enum: ['summary', 'sqlite'] },
    root,
    title: { type: 'string', description: 'OpenAPI 文档标题（默认使用项目名称）' },
    version: { type: 'string', description: 'OpenAPI 文档中的 API 版本（默认 1.0.0）' },
  }, (args, exec) => runPreview(args, readPreviewConfig(), exec, runtime));

  register('report', '分段读取本地扫描、差异、预览、目录映射或同步报告。按顺序拼接 text 得到完整 JSON。', {
    key: { type: 'string', required: true, description: '工具返回的 report.key' },
    offset: { type: 'integer', description: '首页省略；后续传 nextOffset，直到不再返回' },
  }, args => readPreviewConfig().enabled ? readReport(args, runtime.storageHome)
    : { ok: false, code: 'DISABLED', message: 'Apifox 文档插件已停用。' });

  register('sync', '预览目录或确认上传所选接口，每个路径只选一种请求方法；默认合并，且不会删除远端资源。', {
    endpointIds: { ...endpointIds, required: true },
    confirm: { type: 'boolean', const: true, required: true },
    confirmRoot: { type: 'boolean', description: '仅经用户明确同意将 rootIds 放入根目录后传 true（含手动选择根或远端核对失败）' },
    dryRun: { type: 'boolean', description: '离线校验，不与 previewFolders 或 folderChoices 混用' },
    previewFolders: { type: 'boolean', description: '读取远端清单，返回 folderEditor、rootIds 和 conflictIds，不上传' },
    folderChoices: { type: 'array', description: '仅传要调整或记住的新接口；path 取自 folderEditor.paths，空串选根',
      items: { type: 'object', additionalProperties: false, properties: {
        id: { type: 'string', required: true }, path: { type: 'string', required: true },
        remember: { type: 'boolean', description: '经用户同意后，全部上传成功时替换该 prefix 的目录规则，不支持根目录' },
      } } },
    root,
    title: { type: 'string', description: 'OpenAPI 文档标题（默认使用项目名称）' },
    version: { type: 'string', description: 'OpenAPI 文档中的 API 版本（默认 1.0.0）' },
    overwriteBehavior: { type: 'string', enum: ['AUTO_MERGE', 'OVERWRITE_EXISTING', 'KEEP_EXISTING', 'CREATE_NEW'] },
    folderId: { ...id, description: '为新接口指定目标目录 ID，已有接口不移动' },
    schemaFolderId: id,
    branchId: id,
    moduleId: id,
  }, async (args, exec, current) => {
    const config = await readSyncConfig(exec, args);
    const result = await runSync(args, config, exec, { history: runtime.history, sessionId: exec?.agent?.session?.header?.id,
      storageHome: runtime.storageHome, bindingSignal: config.bindingSignal, inventoryReader: runtime.inventoryReader });
    if (!args.dryRun && (result.succeededCount || result.failedCount) && current()) {
      await watcher.refreshAfterChange(args, exec);
    }
    return result;
  });

  register('baseline', '查看、重置本地接口基线，或按接口 ID 忽略和解除忽略。', {
    action: { type: 'string', enum: ['show', 'reset', 'ignore', 'unignore'], required: true },
    root,
    endpointIds,
  }, async (args, exec, current) => {
    const result = await runBaseline(args, await readBaselineConfig(exec, args), exec, runtime);
    if (result.ok && args.action !== 'show' && (result.changed || args.action === 'reset') && current()) {
      await watcher.refreshAfterChange(args, exec);
    }
    return result;
  });

  const historyParams = {
    action: { type: 'string', enum: ['list', 'detail', 'verify', 'checkFolders', 'summarize'], required: true },
    folderId: id, schemaFolderId: id, branchId: id, moduleId: id,
    operationId: { type: 'string' }, cursor: { type: 'string' },
    offset: { type: 'integer', description: 'list：从第几条开始，按 0 计数，不与 cursor 同时使用' },
    limit: { type: 'integer', description: 'list：每页 1–100 条，默认 20' },
    status: { type: 'array', items: { type: 'string' } }, kind: { type: 'array', items: { type: 'string' } },
    from: { type: 'string' }, to: { type: 'string' },
  };
  register('history', '查看当前会话与项目的同步记录。临时目标须传入与同步相同的目标 ID。verify 仅查本地；checkFolders 按 operationId 读取远端目录，更新成功项的目录核对，不重发或改写上传结果。', historyParams, async (args, exec) => {
    const methods = { list: 'historyList', detail: 'historyDetail', verify: 'historyVerify',
      checkFolders: 'historyCheckFolders', summarize: 'historySummarize' };
    const params = historyToolArgs(args);
    if (!params || !Object.hasOwn(methods, args.action) || Object.keys(args).some(key => !Object.hasOwn(historyParams, key))) {
      return { ok: false, code: 'INVALID_TARGET' };
    }
    return runtime.historyRequest(methods[args.action], params, exec);
  });

  register('folder_mappings', '管理当前绑定的本地目录映射，仅影响新接口，固定目录 ID 优先。不会上传或移动已有接口。', {
    action: { type: 'string', enum: ['list', 'refresh', 'add', 'edit', 'remove'], required: true,
      description: 'list 查本地；refresh 读取远端目录和学习结果；仅经用户要求增删改。新增和编辑会重新核对远端目录' },
    mappingRevision: { type: 'string', description: '增删改必传最近返回的 mappingRevision（初始为 empty）' },
    prefix: { type: 'string', description: '增删改必传静态路径前缀，如 /api/orders；编辑时传新值' },
    originalPrefix: { type: 'string', description: '仅 edit 必传修改前的前缀' },
    path: { type: 'string', description: 'add、edit 必传 refresh 返回的 directories 中的完整目录路径' },
  }, async (args, exec) => {
    if (!validMappingParams(args)) return { ok: false, code: 'INVALID_TARGET' };
    const result = await runtime.folderRequest('folderMappings', args, exec);
    const json = JSON.stringify(result);
    if (!result.ok || Buffer.byteLength(json) <= outputLimit) return result;
    // Never return partial rule or directory lists as actionable choices.
    const { mappings, directories, learned, ...summary } = result;
    const output = { ...summary, truncated: true, mappingCount: mappings.length, directoryCount: directories.length, learnedCount: learned.length };
    try {
      output.report = saveReport('folders', json, { storageHome: runtime.storageHome, signal: exec?.signal });
      if (!fits(output)) delete output.report.database;
    } catch {
      exec?.signal?.throwIfAborted();
      output.exportWarning = '操作已成功，但未能写入完整目录报告。请在会话面板查看目录映射。';
    }
    return output;
  });

  register('local_changes', '按路径查看本地变化。未同步路径的其他方法见 variants，可按 method 筛选。dismiss 关闭该路径当前版本的全部方法，不同步、不全局忽略。', {
    action: { type: 'string', enum: Object.keys(localMethods), description: '默认 list；仅在用户要求处理时用 dismiss' },
    offset: { type: 'integer', description: '翻页传 nextOffset' },
    limit: { type: 'integer', description: '每页 1–100 条路径，默认 30，可能提前分页' },
    expectedVersion: { type: 'string', description: '翻页传列表顶层 version，并保持相同筛选条件' },
    query: { type: 'string', description: 'list：搜索请求方法或路径，最多 200 字符' },
    method: { type: 'string', description: 'list：大写请求方法，如 GET' },
    kind: { type: 'string', enum: localKinds, description: 'list：本地变化类型' },
    issue: { type: 'string', enum: localIssues, description: 'list：请求、响应或其他解析问题' },
    id: { type: 'string', description: 'detail 和 dismiss 传条目 id' },
    version: { type: 'string', description: '与 id 配对的条目 version' },
  }, async ({ action = 'list', ...args }, exec) => {
    const method = localMethods[action];
    if (!validLocalParams(method, args)) return { ok: false, code: 'INVALID_TARGET' };
    return localOutput(await runtime.localRequest(method, args, exec), args.offset);
  });

  register('watch', '开启、停止或查看当前会话的接口监听。check 立即请求检查，status 查看进度和结果。', {
    action: { type: 'string', enum: ['start', 'stop', 'status', 'check'], required: true },
    root,
  }, async (args, exec) => {
    const state = runtime.status(exec);
    const selected = state?.projectId && state.root === (args.root ?? '.');
    if (args.action === 'check' && selected) {
      const result = runtime.checkNow(exec, state.projectId, state.revision);
      if (!result || result.code === 'BINDING_CHANGED') return { ok: false, code: 'CHECK_FAILED', message: '当前项目未就绪或已暂停。' };
      return { ok: true, watcher: result };
    }
    if (args.action === 'status' && selected && state.scan) {
      const physical = await watcher.status(args, exec);
      // Automatic watching may be off while a one-off check is running.
      const latest = runtime.status(exec);
      if (latest?.revision !== state.revision || !latest?.scan) return { ok: true, watcher: physical };
      return { ok: true, watcher: { ...physical, scan: latest.scan, lastCheckedAt: latest.lastCheckedAt,
        counts: latest.counts, pendingCount: latest.counts?.pending } };
    }
    return watcher.call(args, exec);
  });
}

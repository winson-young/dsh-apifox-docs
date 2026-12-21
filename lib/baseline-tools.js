import { relative } from 'node:path';
import { assertScanIdentity, InitializationError, saveObserved, scanScope } from './auto/initialize.js';
import { readBaseline, withBaseline } from './baseline.js';
import { diffEndpoints } from './diff.js';
import { summarize } from './ledger.js';
import { project } from './endpoint-state/projector.js';
import { resolveBaselineIdentity } from './project-identity.js';
import { writeResultFile } from './preview-file.js';
import { resolveScanRoot, runScan } from './scan.js';

const OUTPUT_LIMIT = 4096;
const LIST_LIMIT = 50;
const DISABLED = { ok: false, code: 'DISABLED', message: 'Apifox 文档插件已停用。' };
const NO_FRAMEWORK = { ok: false, code: 'NO_FRAMEWORK', message: '未确定受支持的 PHP 框架。' };

function describeBaseline(identity, baseline, warning, counts = summarize(baseline)) {
  return {
    exists: Boolean(baseline?.meta.initialized),
    key: identity.key,
    mode: identity.mode,
    ...(identity.branch ? { branch: identity.branch } : {}),
    ...(baseline ? { version: baseline.version, createdAt: baseline.createdAt, updatedAt: baseline.updatedAt } : {}),
    ...(baseline?.meta?.lastFullScanAt ? { lastFullScanAt: baseline.meta.lastFullScanAt } : {}),
    counts,
    ...(warning ? { warning } : {}),
  };
}

function failure(code, message, exec) {
  exec?.signal?.throwIfAborted();
  return { ok: false, code, message };
}

async function scanInScope(args, config, exec, identity, { scan: supplied, scanShared } = {}) {
  const scan = supplied !== undefined ? supplied : scanShared
    ? await scanShared({ projectRoot: identity.projectRoot, config, signal: exec?.signal })
    : await runScan(args, config, exec, { withBaselineCoverage: true });
  exec?.signal?.throwIfAborted();
  assertScanIdentity(scan, identity);
  const current = await resolveBaselineIdentity(scan.projectRoot, {
    ...config, signal: exec?.signal,
  });
  if (relative(identity.projectRoot, current.projectRoot) || identity.key !== current.key) {
    return { error: failure('PROJECT_CHANGED', '扫描期间项目目录或 Git 分支发生变化，请重试。', exec) };
  }
  if (!scan.adapter) return { error: NO_FRAMEWORK };
  return { scan, scope: scanScope(scan, config) };
}

async function resolveIdentity(args, config, exec) {
  return resolveBaselineIdentity(await resolveScanRoot(args.root, exec), {
    ...config, signal: exec?.signal,
  });
}

function assessCoverage(scan, scope, baseline) {
  const inScope = !baseline?.meta.initialized || baseline.meta.scanScope === scope;
  return {
    canDelete: scan.sourceComplete && scan.complete && inScope,
    canExpire: scan.sourceComplete && inScope,
    messages: [
      ...(!inScope ? ['扫描范围或框架与基线不同，本次不判断删除，也不自动解除忽略。'] : []),
      ...(!scan.sourceComplete ? ['部分源码不可读取或无法解析，本次不建立基线、不判断删除，也不自动解除忽略。']
        : !scan.complete ? ['存在无法静态确定的路由，本次不判断删除。'] : []),
    ],
  };
}

function compare(scan, baseline, coverage, args) {
  return diffEndpoints(scan.endpoints, baseline, {
    includeUncertain: args.includeUncertain === true,
    complete: coverage.canDelete,
    canExpireIgnores: coverage.canExpire,
  });
}

async function formatDiff(result, opts) {
  const { changes } = result;
  if (changes.length <= LIST_LIMIT && Buffer.byteLength(JSON.stringify(result)) <= OUTPUT_LIMIT) return result;
  const output = { ...result, changes: [], truncated: true };
  try {
    output.file = await writeResultFile(JSON.stringify(result, null, 2) + '\n', {
      ...opts, directory: 'diff', prefix: 'changes',
    });
  } catch {
    opts.signal?.throwIfAborted();
    output.exportWarning = '未能写入完整差异报告。';
  }
  for (const { kind, underlyingKind, id, confidence, reasons } of changes.slice(0, LIST_LIMIT)) {
    const change = { kind, underlyingKind, id, confidence, reasons: reasons?.slice(0, 2) };
    output.changes.push(change);
    if (Buffer.byteLength(JSON.stringify(output)) > OUTPUT_LIMIT) output.changes.pop();
  }
  return output;
}

// Inspect an existing baseline without creating, expiring, or writing entries.
export async function inspectWatchDiff(projectRoot, config, { storageHome, signal, scan: supplied } = {}) {
  const exec = { agent: { session: { header: { cwd: projectRoot } } }, signal };
  const identity = await resolveIdentity({}, config, exec);
  if (relative(projectRoot, identity.projectRoot)) throw new Error('项目根目录已变化。');
  const opts = { storageHome, signal };
  const initial = await readBaseline(identity, opts);
  if (!initial.baseline?.meta.initialized) return { identity, baselineExists: false, counts: summarize(initial.baseline), warning: initial.warning };
  const { scan, scope, error } = await scanInScope({}, config, exec, identity, { scan: supplied });
  if (error) throw new InitializationError(error.code, error.message);
  const { baseline, warning } = await readBaseline(identity, opts);
  if (!baseline?.meta.initialized) return { identity, baselineExists: false, counts: summarize(baseline), framework: scan.framework, warning };
  const coverage = assessCoverage(scan, scope, baseline);
  const { changes, summary, counts, projection } = compare(scan, baseline, coverage, {});
  const result = { identity, baselineExists: true, counts, canRetryUpload: projection.canRetryUpload,
    framework: scan.framework, changes, summary, warning: warning ?? coverage.messages[0] };
  return Object.defineProperties(result, { scan: { value: scan }, projection: { value: projection } });
}

export async function runDiff(args, config, exec, { storageHome, scanShared } = {}) {
  if (!config.enabled) return DISABLED;
  const opts = { storageHome, signal: exec?.signal };
  try {
    const identity = await resolveIdentity(args, config, exec);
    const { scan, scope, error } = await scanInScope(args, config, exec, identity, { scanShared });
    if (error) return error;
    const makeResult = (baseline, warning, coverage, { changes, summary, counts }, initialized = false, unignored = 0) => ({
      ok: true, framework: scan.framework, complete: coverage.canDelete, sourceComplete: scan.sourceComplete,
      initialized, unignored, baseline: describeBaseline(identity, baseline, warning, counts), counts, changes, summary,
      warnings: coverage.messages,
    });
    const applyDiff = async ({ baseline, warning, save }) => {
      if (warning) throw new InitializationError('BASELINE_INVALID', warning);
      const coverage = assessCoverage(scan, scope, baseline);
      if (!baseline?.meta.initialized && !scan.sourceComplete) {
        return makeResult(baseline, warning, coverage, compare(scan, baseline, coverage, args));
      }
      if (!baseline?.meta.initialized) {
        const next = await saveObserved({ identity, baseline, scan, scope, save, signal: exec?.signal,
          resolveCurrent: () => resolveIdentity(args, config, exec) });
        const rebuilt = compare(scan, next, coverage, args);
        return makeResult(next, warning, coverage, rebuilt, true);
      }
      const result = compare(scan, baseline, coverage, args);
      if (result.expiredIgnores.length) {
        const next = { ...baseline, updatedAt: new Date().toISOString(), ignores: { ...baseline.ignores } };
        for (const id of result.expiredIgnores) delete next.ignores[id];
        await save(next);
        return makeResult(next, warning, coverage, result, false, result.expiredIgnores.length);
      }
      return makeResult(baseline, warning, coverage, result);
    };
    const current = await readBaseline(identity, opts);
    const coverage = assessCoverage(scan, scope, current.baseline);
    const needsBaseline = !current.baseline?.meta.initialized && scan.sourceComplete;
    const needsExpiry = current.baseline && coverage.canExpire && Object.keys(current.baseline.ignores).length > 0;
    const result = needsBaseline || needsExpiry
      ? await withBaseline(identity, opts, applyDiff)
      : await applyDiff(current);
    return await formatDiff(result, opts);
  } catch (error) {
    if (error instanceof InitializationError || error.code === 'BASELINE_LIMIT') return failure(error.code, error.message, exec);
    return failure('DIFF_FAILED', error.code ? '无法比较接口或读取基线（' + error.code + '）。' : error.message, exec);
  }
}

export async function readBaselineStatus(args, config, exec, opts = {}) {
  const identity = await resolveIdentity(args, config, exec);
  const { baseline, warning } = await readBaseline(identity, { ...opts, signal: exec?.signal });
  if (opts.metadataOnly || !baseline || (!baseline.meta.initialized && !Object.keys(baseline.confirmations).length
    && !Object.keys(baseline.attempts).length)) return describeBaseline(identity, baseline, warning);
  const { scan, scope, error } = await scanInScope(args, config, exec, identity, opts);
  if (error) return describeBaseline(identity, baseline, error.message, summarize(baseline, [], false));
  const coverage = assessCoverage(scan, scope, baseline);
  return describeBaseline(identity, baseline, coverage.messages[0], summarize(baseline, scan.endpoints, coverage.canDelete));
}

function validateAction(action, endpointIds) {
  if (!['show', 'reset', 'ignore', 'unignore'].includes(action)) throw new TypeError('未知 baseline action。');
  if (action === 'ignore' || action === 'unignore') {
    if (!Array.isArray(endpointIds) || !endpointIds.length || endpointIds.length > 5000
      || endpointIds.some((id) => typeof id !== 'string' || !id.trim())) {
      throw new TypeError('endpointIds 必须包含 1 至 5000 个非空接口 ID。');
    }
  } else if (endpointIds !== undefined) {
    throw new TypeError('show 和 reset 不接受 endpointIds。');
  }
}

export async function runBaseline(args, config, exec, { storageHome, scanShared, history } = {}) {
  const { action, endpointIds } = args;
  validateAction(action, endpointIds);
  if (!config.enabled) return DISABLED;
  const opts = { storageHome, signal: exec?.signal };
  try {
    if (action === 'show') return { ok: true, action, baseline: await readBaselineStatus(args, config, exec, { ...opts, scanShared }) };
    const identity = await resolveIdentity(args, config, exec);
    const scanned = action === 'reset' ? {} : await scanInScope(args, config, exec, identity, { scanShared });
    if (scanned.error) return scanned.error;
    return await withBaseline(identity, opts, async ({ baseline, warning, save, clear }) => {
      const coverage = scanned.scan ? assessCoverage(scanned.scan, scanned.scope, baseline) : {};
      const result = (next, changed) => ({
        ok: true, action, changed, baseline: describeBaseline(identity, next, warning,
          summarize(next, scanned.scan?.endpoints, coverage.canDelete)),
      });
      if (action === 'reset') {
        if (warning) await clear();
        if (!baseline?.meta.initialized) return result(baseline, 0);
        const { lastFullScanAt, scanScope, initialIds, ...meta } = baseline.meta;
        const next = { ...baseline, endpoints: {}, updatedAt: new Date().toISOString(), meta: { ...meta, initialized: false } };
        await save(next);
        return result(next, Object.keys(baseline.endpoints).length);
      }
      if (!baseline?.meta.initialized) return { ok: false, code: 'NO_BASELINE', message: '请先运行 apifox_docs_diff 建立本地基线。', ...(warning ? { warning } : {}) };
      const { byId } = project({ baseline, currentScan: scanned.scan.endpoints, completeness: coverage.canDelete });
      if (action === 'ignore' && baseline.meta.scanScope !== scanned.scope) {
        return { ok: false, code: 'SCAN_SCOPE_CHANGED', message: '扫描范围或框架与基线不同，无法更新忽略快照。' };
      }
      const ids = [...new Set(endpointIds)];
      let changed = 0;
      const ignores = Object.assign(Object.create(null), baseline.ignores);
      const now = new Date().toISOString();
      for (const id of ids) {
        opts.signal?.throwIfAborted();
        const item = byId.get(id);
        if (!item) {
          return { ok: false, code: 'UNKNOWN_ENDPOINT', message: '至少一个接口 ID 不在本次扫描或基线中，本次未修改基线。' };
        }
        if (action === 'unignore') {
          if (!ignores[id]) continue;
          delete ignores[id];
          changed++;
          continue;
        }
        if (item.state === 'uncertain' || !scanned.scan.sourceComplete) {
          return { ok: false, code: 'UNCERTAIN_ENDPOINT', message: '至少一个接口无法从扫描中确认，本次未修改基线。' };
        }
        const { fingerprint } = item;
        if (ignores[id]?.fingerprint === fingerprint) continue;
        ignores[id] = { fingerprint, ignoredAt: now };
        changed++;
      }
      if (!changed) return result(baseline, 0);
      const next = { ...baseline, updatedAt: now, ignores };
      await save(next);
      const sessionId = exec?.agent?.session?.header?.id;
      if (!history || !sessionId || !identity.projectId) return result(next, changed);
      const items = ids.filter((id) => baseline.ignores[id] !== ignores[id]).map((endpointId) => ({
        endpointId, action, underlyingKind: byId.get(endpointId).underlyingKind,
        fingerprintBefore: baseline.ignores[endpointId]?.fingerprint, fingerprintAfter: ignores[endpointId]?.fingerprint,
      }));
      const op = await history.begin({ sessionId, scopeKey: identity.key, kind: action, items,
        target: { ...identity, projectName: config.projectName, branchName: identity.branch } });
      const saved = await op.finish({ items: items.map(({ endpointId }) => ({ endpointId, result: 'success' })) });
      return { ...result(next, changed), operationId: op.operationId, ...(!saved && { historyWarning: true }) };
    });
  } catch (error) {
    return failure('BASELINE_FAILED', error.code ? '无法管理基线（' + error.code + '）。' : error.message, exec);
  }
}

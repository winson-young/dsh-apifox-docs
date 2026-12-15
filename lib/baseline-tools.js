import { createHash } from 'node:crypto';
import { relative } from 'node:path';
import { createBaseline, readBaseline, withBaseline } from './baseline.js';
import { diffEndpoints } from './diff.js';
import { fingerprintEndpoint } from './fingerprint.js';
import { resolveBaselineIdentity } from './project-identity.js';
import { writeResultFile } from './preview-file.js';
import { resolveScanRoot, runScan } from './scan.js';

const OUTPUT_LIMIT = 4096;
const LIST_LIMIT = 50;
const DISABLED = { ok: false, code: 'DISABLED', message: 'Apifox 文档插件已停用。' };
const NO_FRAMEWORK = { ok: false, code: 'NO_FRAMEWORK', message: '未确定受支持的 PHP 框架。' };

function summarize(baseline) {
  const summary = { endpoints: 0, synced: 0, pending: 0, ignored: 0 };
  for (const { status } of Object.values(baseline?.endpoints ?? {})) {
    summary.endpoints++;
    summary[status]++;
  }
  return summary;
}

function describeBaseline(identity, baseline, warning) {
  return {
    exists: Boolean(baseline),
    key: identity.key,
    mode: identity.mode,
    ...(identity.branch ? { branch: identity.branch } : {}),
    ...(baseline ? { version: baseline.version, createdAt: baseline.createdAt, updatedAt: baseline.updatedAt } : {}),
    ...(baseline?.meta?.lastFullScanAt ? { lastFullScanAt: baseline.meta.lastFullScanAt } : {}),
    ...summarize(baseline),
    ...(warning ? { warning } : {}),
  };
}

function scanScope(scan, config) {
  return createHash('sha256').update(JSON.stringify([scan.adapter, scan.framework, config.include, config.exclude])).digest('hex');
}

function snapshot(endpoint, status) {
  const { source, confidence } = endpoint;
  return { ...fingerprintEndpoint(endpoint), status, source, confidence };
}

function markPending(entry) {
  const { ignoredAt, ignoredBy, previousStatus, ...rest } = entry;
  return { ...rest, status: 'pending' };
}

function failure(code, message, exec) {
  exec?.signal?.throwIfAborted();
  return { ok: false, code, message };
}

async function scanInScope(args, config, exec, identity) {
  const scan = await runScan(args, config, exec, { withBaselineCoverage: true });
  const current = await resolveBaselineIdentity(scan.projectRoot, {
    projectId: config.projectId, branchId: config.branchId, signal: exec?.signal,
  });
  if (relative(identity.projectRoot, scan.projectRoot) || identity.key !== current.key) {
    return { error: failure('PROJECT_CHANGED', '扫描期间项目目录或 Git 分支发生变化，请重试。', exec) };
  }
  if (!scan.adapter) return { error: NO_FRAMEWORK };
  return { scan, scope: scanScope(scan, config) };
}

async function resolveIdentity(args, config, exec) {
  return resolveBaselineIdentity(await resolveScanRoot(args.root, exec), {
    projectId: config.projectId, branchId: config.branchId, signal: exec?.signal,
  });
}

function assessCoverage(scan, scope, baseline) {
  const inScope = !baseline || baseline.meta.scanScope === scope;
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
  return diffEndpoints(scan.endpoints, baseline?.endpoints ?? {}, {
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
  for (const { kind, id, confidence, reasons } of changes.slice(0, LIST_LIMIT)) {
    const change = { kind, id, confidence, reasons: reasons?.slice(0, 2) };
    output.changes.push(change);
    if (Buffer.byteLength(JSON.stringify(output)) > OUTPUT_LIMIT) output.changes.pop();
  }
  return output;
}

// Inspect an existing baseline without creating, expiring, or writing entries.
export async function inspectWatchDiff(projectRoot, config, { storageHome, signal } = {}) {
  const exec = { agent: { session: { header: { cwd: projectRoot } } }, signal };
  const identity = await resolveIdentity({}, config, exec);
  if (relative(projectRoot, identity.projectRoot)) throw new Error('项目根目录已变化。');
  const opts = { storageHome, signal };
  const initial = await readBaseline(identity, opts);
  if (!initial.baseline) return { identity, baselineExists: false, warning: initial.warning };
  const { scan, scope, error } = await scanInScope({}, config, exec, identity);
  if (error) throw new Error(error.message);
  const { baseline, warning } = await readBaseline(identity, opts);
  if (!baseline) return { identity, baselineExists: false, framework: scan.framework, warning };
  const coverage = assessCoverage(scan, scope, baseline);
  const { changes, summary } = compare(scan, baseline, coverage, {});
  return { identity, baselineExists: true, framework: scan.framework, changes, summary, warning: warning ?? coverage.messages[0] };
}

export async function runDiff(args, config, exec, { storageHome } = {}) {
  if (!config.enabled) return DISABLED;
  const opts = { storageHome, signal: exec?.signal };
  try {
    const identity = await resolveIdentity(args, config, exec);
    const { scan, scope, error } = await scanInScope(args, config, exec, identity);
    if (error) return error;
    const makeResult = (baseline, warning, coverage, { changes, summary }, initialized = false, unignored = 0) => ({
      ok: true, framework: scan.framework, complete: coverage.canDelete, sourceComplete: scan.sourceComplete,
      initialized, unignored, baseline: describeBaseline(identity, baseline, warning), changes, summary,
      warnings: coverage.messages,
    });
    const applyDiff = async ({ baseline, warning, save }) => {
      const coverage = assessCoverage(scan, scope, baseline);
      if (!baseline && !scan.sourceComplete) {
        return makeResult(null, warning, coverage, { changes: [], summary: { added: 0, modified: 0, removed: 0, uncertain: 0, total: 0 } });
      }
      if (!baseline) {
        const next = createBaseline(identity, scan);
        next.meta.lastFullScanAt = next.createdAt;
        next.meta.scanScope = scope;
        for (const endpoint of scan.endpoints) {
          if (endpoint.confidence === 'certain') next.endpoints[endpoint.id] = snapshot(endpoint, 'synced');
        }
        await save(next);
        const unchanged = compare(scan, next, coverage, { includeUncertain: false });
        return makeResult(next, warning, coverage, unchanged, true);
      }
      const result = compare(scan, baseline, coverage, args);
      if (result.expiredIgnores.length) {
        const next = { ...baseline, updatedAt: new Date().toISOString(), endpoints: { ...baseline.endpoints } };
        for (const id of result.expiredIgnores) next.endpoints[id] = markPending(next.endpoints[id]);
        await save(next);
        return makeResult(next, warning, coverage, result, false, result.expiredIgnores.length);
      }
      return makeResult(baseline, warning, coverage, result);
    };
    const current = await readBaseline(identity, opts);
    const coverage = assessCoverage(scan, scope, current.baseline);
    const needsBaseline = !current.baseline && scan.sourceComplete;
    const needsExpiry = current.baseline && coverage.canExpire && summarize(current.baseline).ignored > 0;
    const result = needsBaseline || needsExpiry
      ? await withBaseline(identity, opts, applyDiff)
      : await applyDiff(current);
    return await formatDiff(result, opts);
  } catch (error) {
    return failure('DIFF_FAILED', error.code ? '无法比较接口或读取基线（' + error.code + '）。' : error.message, exec);
  }
}

export async function readBaselineStatus(args, config, exec, opts = {}) {
  const identity = await resolveIdentity(args, config, exec);
  const { baseline, warning } = await readBaseline(identity, { ...opts, signal: exec?.signal });
  return describeBaseline(identity, baseline, warning);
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

export async function runBaseline(args, config, exec, { storageHome } = {}) {
  const { action, endpointIds } = args;
  validateAction(action, endpointIds);
  if (!config.enabled) return DISABLED;
  const opts = { storageHome, signal: exec?.signal };
  try {
    if (action === 'show') return { ok: true, action, baseline: await readBaselineStatus(args, config, exec, opts) };
    const identity = await resolveIdentity(args, config, exec);
    const scanned = action === 'ignore' ? await scanInScope(args, config, exec, identity) : {};
    if (scanned.error) return scanned.error;
    return await withBaseline(identity, opts, async ({ baseline, warning, save, clear }) => {
      const result = (next, changed) => ({ ok: true, action, changed, baseline: describeBaseline(identity, next, warning) });
      if (action === 'reset') {
        await clear();
        return result(null, summarize(baseline).endpoints);
      }
      if (!baseline) return { ok: false, code: 'NO_BASELINE', message: '请先运行 apifox_docs_diff 建立本地基线。', ...(warning ? { warning } : {}) };
      const current = new Map(scanned.scan?.endpoints.map((endpoint) => [endpoint.id, endpoint]));
      const coverage = scanned.scan ? assessCoverage(scanned.scan, scanned.scope, baseline) : {};
      if (action === 'ignore' && baseline.meta.scanScope !== scanned.scope) {
        return { ok: false, code: 'SCAN_SCOPE_CHANGED', message: '扫描范围或框架与基线不同，无法更新忽略快照。' };
      }
      const ids = [...new Set(endpointIds)];
      let changed = 0;
      const endpoints = Object.assign(Object.create(null), baseline.endpoints);
      const now = new Date().toISOString();
      for (const id of ids) {
        opts.signal?.throwIfAborted();
        const old = endpoints[id];
        const endpoint = current.get(id);
        if (!old && !endpoint) {
          return { ok: false, code: 'UNKNOWN_ENDPOINT', message: '至少一个接口 ID 不在本次扫描或基线中，本次未修改基线。' };
        }
        if (action === 'unignore') {
          if (old.status === 'ignored') { endpoints[id] = markPending(old); changed++; }
          continue;
        }
        if ((!endpoint && !coverage.canDelete) || endpoint?.confidence === 'uncertain' || !scanned.scan.sourceComplete) {
          return { ok: false, code: 'UNCERTAIN_ENDPOINT', message: '至少一个接口无法从扫描中确认，本次未修改基线。' };
        }
        const entry = endpoint ? snapshot(endpoint, 'ignored') : old;
        if (old?.status === 'ignored' && entry.fingerprint === old.fingerprint) continue;
        endpoints[id] = { ...entry, status: 'ignored', ignoredAt: now, ignoredBy: 'user' };
        changed++;
      }
      if (!changed) return result(baseline, 0);
      const next = { ...baseline, updatedAt: now, endpoints };
      await save(next);
      return result(next, changed);
    });
  } catch (error) {
    return failure('BASELINE_FAILED', error.code ? '无法管理基线（' + error.code + '）。' : error.message, exec);
  }
}

import { partialSections } from '../partial-contract.js';
import { createHash } from 'node:crypto';
import { isAbsolute, relative } from 'node:path';
import { createBaseline, readBaseline, withBaseline } from '../baseline.js';
import { snapshot } from '../ledger.js';
import { hasPublished, project } from '../endpoint-state/projector.js';
import { resolveProjectRoot } from '../project-files.js';
import { resolveBaselineIdentity } from '../project-identity.js';
import { scanProject } from '../scan.js';

export function scanScope(scan, config) {
  return createHash('sha256').update(JSON.stringify([scan.adapter, scan.framework, config.include, config.exclude])).digest('hex');
}

export class InitializationError extends Error {
  constructor(code, message, diagnostic) {
    super(message);
    this.code = code;
    if (diagnostic) this.diagnostic = diagnostic;
  }
}

function assertCurrent(signal, isCurrent) {
  signal?.throwIfAborted();
  if (isCurrent && !isCurrent()) throw new InitializationError('PROJECT_CHANGED', '项目或绑定已变化，请重试。');
}

export function assertScanIdentity(scan, identity) {
  if (typeof scan?.projectRoot !== 'string' || !isAbsolute(scan.projectRoot)
    || relative(identity.projectRoot, scan.projectRoot)
    || (Object.hasOwn(scan, 'branch') && (scan.branch ?? null) !== (identity.branch ?? null))) {
    throw new InitializationError('PROJECT_CHANGED', '扫描期间项目目录或 Git 分支发生变化，请重试。');
  }
}

// Both manual diff and automatic initialization call this only for an empty, locked snapshot.
export async function saveObserved({ identity, baseline, scan, scope, save, resolveCurrent, signal, isCurrent, diagnose }) {
  assertCurrent(signal, isCurrent);
  if (!scan.adapter) throw new InitializationError('NO_FRAMEWORK', '未确定受支持的 PHP 框架。');
  if (!scan.sourceComplete) throw new InitializationError('SOURCE_INCOMPLETE', '部分源码不可读取或无法解析，未建立基线。', diagnose?.(scan));
  const next = createBaseline(identity, scan);
  if (baseline) {
    next.confirmations = baseline.confirmations;
    next.ignores = { ...baseline.ignores };
    next.attempts = { ...baseline.attempts };
  }
  next.meta.initialized = true;
  next.meta.hasPublished = hasPublished(baseline);
  next.meta.lastFullScanAt = next.createdAt;
  next.meta.scanScope = scope;
  for (const endpoint of scan.endpoints) {
    if (endpoint.confidence !== 'certain' && !partialSections(endpoint).length) continue;
    const { id } = endpoint;
    const entry = snapshot(endpoint);
    next.endpoints[id] = entry;
    if (next.ignores[id] && next.ignores[id].fingerprint !== entry.fingerprint) {
      delete next.ignores[id];
    }
  }
  if (!Object.keys(next.endpoints).length && !scan.endpoints.some((item) => item.reviewable)) {
    throw new InitializationError('NO_ENDPOINTS', '尚未找到可确定的接口，未建立基线。', diagnose?.(scan));
  }
  next.meta.initialIds = Object.keys(next.endpoints);
  await save(next, async () => {
    assertCurrent(signal, isCurrent);
    const current = await resolveCurrent();
    if (current.key !== identity.key || relative(identity.projectRoot, current.projectRoot)
      || relative(identity.projectRoot, scan.projectRoot)) {
      throw new InitializationError('PROJECT_CHANGED', '扫描期间项目目录或 Git 分支发生变化，请重试。');
    }
    assertCurrent(signal, isCurrent);
  });
  return next;
}

export async function initialize({ workspace, root = '.', config, signal, storageHome, isCurrent, scanShared, diagnose }) {
  assertCurrent(signal, isCurrent);
  if (config.enabled === false) throw new InitializationError('DISABLED', 'Apifox 文档插件已停用。');
  const opts = { storageHome, signal };
  const resolveCurrent = async () => resolveBaselineIdentity(await resolveProjectRoot(workspace, root, signal), {
    ...config, signal,
  });
  try {
    const identity = await resolveCurrent();
    const result = (baseline, initialized, scan) => {
      const projection = project({ baseline, currentScan: scan?.endpoints, completeness: scan?.complete });
      const { counts, canRetryUpload } = projection;
      return Object.defineProperty({
        counts, canRetryUpload, branch: identity.branch, key: identity.key, initialized,
        framework: baseline.meta.framework, createdAt: baseline.createdAt, lastFullScanAt: baseline.meta.lastFullScanAt,
      }, 'projection', { value: projection });
    };
    const initial = await readBaseline(identity, opts);
    assertCurrent(signal, isCurrent);
    if (initial.warning) throw new InitializationError('BASELINE_INVALID', initial.warning);
    if (initial.baseline?.meta.initialized) return result(initial.baseline, false);
    const scan = scanShared
      ? await scanShared({ projectRoot: identity.projectRoot, config, signal })
      : await scanProject({ workspace, root, adapter: config.adapter, include: config.include,
        exclude: config.exclude, signal, withBaselineCoverage: true });
    assertCurrent(signal, isCurrent);
    assertScanIdentity(scan, identity);
    const scope = scanScope(scan, config);
    return await withBaseline(identity, opts, async ({ baseline, warning, save }) => {
      assertCurrent(signal, isCurrent);
      if (warning) throw new InitializationError('BASELINE_INVALID', warning);
      if (baseline?.meta.initialized) return Object.defineProperty(result(baseline, false, scan), 'scan', { value: scan });
      const next = await saveObserved({ identity, baseline, scan, scope, save, resolveCurrent, signal, isCurrent, diagnose });
      const summary = result(next, true, scan);
      return Object.defineProperty(summary, 'scan', { value: scan });
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof InitializationError) throw error;
    if (error.code === 'BASELINE_LIMIT') throw new InitializationError('BASELINE_LIMIT', error.message);
    throw new InitializationError('BASELINE_FAILED', '无法读取项目或保存本地基线，请检查目录和存储后重试。');
  }
}

import { scanScope } from '../auto/initialize.js';
import { diffEndpoints } from '../diff.js';
import { noticeFacts } from '../notifications/coordinator.js';
import { digest } from '../publish/plan.js';
import { fieldChanges } from './details.js';

const PAGE_SIZE = 20;
const dailyKinds = ['added', 'modified', 'removed', 'failed'];
export const listKinds = ['all', 'pending', 'catalog', ...dailyKinds, 'ignored', 'uncertain'];

export function buildView({ scan, baseline, identity, config }) {
  const scope = scanScope(scan, config);
  const covered = scan.sourceComplete === true && baseline.meta.scanScope === scope;
  const complete = covered && scan.complete === true;
  const { changes, expiredIgnores, counts, projection } = diffEndpoints(scan.endpoints, baseline, {
    includeUncertain: true, complete, canExpireIgnores: covered,
  });
  const expired = new Set(expiredIgnores);
  const messages = new Map(changes.map(({ id, reasons }) => [id, reasons]));

  const { projectId, branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior } = config;
  const context = digest([identity, scope, baseline.createdAt, scan.projectTitle, projectId, branchId,
    moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior]);
  const details = new Map();
  const items = [];
  const catalog = [];
  for (const { id, state: kind, underlyingKind, endpoint, contract } of projection.items) {
    catalog.push({ id, kind, summary: endpoint?.summary ?? '' });
    if (kind !== 'ignored' && !messages.has(id)) continue;
    const observed = baseline.endpoints[id];
    const confirmed = baseline.confirmations[id];
    const location = endpoint?.source ?? observed?.source;
    const source = location ? { file: location.file, line: location.line } : undefined;
    const removed = underlyingKind === 'removed';
    const reasons = kind === 'ignored' ? [removed ? '已忽略删除' : '已忽略'] : [...messages.get(id)];
    if (expired.has(id)) reasons.unshift('接口已变化，原忽略已过期');
    const canSync = covered && Boolean(endpoint) && (kind === 'added' || kind === 'modified' || (kind === 'failed' && !removed));
    const canDelete = complete && Boolean(confirmed) && !endpoint && removed && (kind === 'removed' || kind === 'failed');
    const canIgnore = canSync || canDelete;
    const canUnignore = kind === 'ignored';
    // 失败可沿用同一选择显式重试，提交时仍会核对本次计划中的尝试记录。
    const version = digest([context, id, endpoint, observed, confirmed, baseline.ignores[id], underlyingKind, canSync, canDelete, canUnignore]);
    items.push({ id, version, kind, underlyingKind, summary: endpoint?.summary ?? '', ...(source && { source }),
      reasons, canSync, canIgnore, canUnignore, canDelete });
    details.set(id, { reasons, ...(source && { source }),
      details: !endpoint && !removed ? [] : fieldChanges(confirmed?.contract, endpoint && contract) });
  }
  return { scopeKey: identity.key, version: digest([context, counts, items, catalog]), counts, catalog, canRetryUpload: projection.canRetryUpload,
    facts: noticeFacts({ changes, counts }), allCount: changes.length, items, details };
}

export function listView(view, { page = 1, kind = 'all', query = '', knownVersion, selected = [] } = {}) {
  const { version, scopeKey, counts, allCount } = view;
  const needle = query.trim().toLowerCase();
  const start = (page - 1) * PAGE_SIZE;
  const unchanged = knownVersion === version;
  const items = [];
  const wanted = new Map(selected.map(({ id, version }) => [id, version]));
  const validSelected = [];
  let total = 0;
  for (const item of view.items) {
    if (wanted.get(item.id) === item.version && (item.canSync || item.canIgnore || item.canUnignore)) {
      validSelected.push({ id: item.id, version: item.version, kind: item.kind });
    }
    if (kind === 'catalog') continue;
    if (needle && ![item.id, item.summary, item.source?.file, ...item.reasons]
      .some((text) => text?.toLowerCase().includes(needle))) continue;
    const matches = kind === 'all' ? item.kind !== 'ignored'
      : kind === 'pending' ? dailyKinds.includes(item.kind) : kind === item.kind;
    if (!matches) continue;
    if (!unchanged && total >= start && items.length < PAGE_SIZE) items.push(item);
    total++;
  }
  // The read-only list carries no action versions. Validate any earlier selection against the full change set above.
  if (kind === 'catalog') {
    for (const item of view.catalog) {
      if (needle && ![item.id, item.summary].some((text) => text.toLowerCase().includes(needle))) continue;
      if (!unchanged && total >= start && items.length < PAGE_SIZE) items.push(item);
      total++;
    }
  }
  return { ok: true, version, scopeKey, total, counts, allCount, items, validSelected, ...(unchanged && { unchanged }) };
}

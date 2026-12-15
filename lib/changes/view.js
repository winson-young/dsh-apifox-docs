import { scanScope } from '../auto/initialize.js';
import { diffEndpoints } from '../diff.js';
import { fingerprintEndpoint } from '../fingerprint.js';
import { statusOf } from '../ledger.js';
import { digest } from '../publish/plan.js';
import { fieldChanges } from './details.js';

const PAGE_SIZE = 20;

export function buildView({ scan, baseline, identity, config }) {
  const scope = scanScope(scan, config);
  const covered = scan.sourceComplete === true && baseline.meta.scanScope === scope;
  const complete = covered && scan.complete === true;
  const { changes, expiredIgnores } = diffEndpoints(scan.endpoints, baseline, {
    includeUncertain: true, complete, canExpireIgnores: covered,
  });
  const expired = new Set(expiredIgnores);
  const current = new Map(scan.endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const rows = new Map(changes.map((change) => [change.id, change]));
  for (const id of Object.keys(baseline.ignores)) {
    if (expired.has(id) || rows.has(id)) continue;
    const reasons = [baseline.ignores[id].fingerprint.startsWith('removed:') ? '已忽略删除' : '已忽略'];
    rows.set(id, { id, kind: 'ignored', reasons });
  }

  const { projectId, branchId, moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior } = config;
  const context = digest([identity, scope, baseline.createdAt, scan.projectTitle, projectId, branchId,
    moduleId, targetEndpointFolderId, targetSchemaFolderId, overwriteBehavior]);
  const details = new Map();
  const items = [];
  for (const id of [...rows.keys()].sort()) {
    const { kind, reasons: messages, currentFingerprint } = rows.get(id);
    const endpoint = current.get(id);
    const observed = baseline.endpoints[id];
    const confirmed = baseline.confirmations[id];
    const before = (confirmed ?? observed)?.contract;
    const location = endpoint?.source ?? observed?.source;
    const source = location ? { file: location.file, line: location.line } : undefined;
    const failed = Boolean(currentFingerprint && statusOf(baseline, id, currentFingerprint) === 'failed');
    const reasons = [...messages];
    if (expired.has(id)) reasons.unshift('接口已变化，原忽略已过期');
    if (failed && kind === 'added') reasons.push('上次上传未确认，请重试');
    const canSync = covered && (kind === 'added' || kind === 'modified');
    const canIgnore = canSync || kind === 'removed';
    const canUnignore = kind === 'ignored';
    const canDelete = kind === 'removed' && Boolean(confirmed);
    // Attempts are rechecked at commit. A failed upload leaves the same selection available for retry.
    const version = digest([context, id, endpoint, observed, confirmed, baseline.ignores[id], kind, canSync]);
    items.push({ id, version, kind, summary: endpoint?.summary ?? '', ...(source && { source }),
      reasons, canSync, canIgnore, canUnignore, canDelete, failed });
    details.set(id, { reasons, ...(source && { source }),
      details: !endpoint && !complete ? [] : fieldChanges(before, endpoint && fingerprintEndpoint(endpoint).contract) });
  }
  return { scopeKey: identity.key, version: digest([context, items]), items, details };
}

export function listView(view, { page = 1, kind = 'all', query = '', knownVersion, selected = [] } = {}) {
  const { version, scopeKey } = view;
  const counts = { all: 0, added: 0, modified: 0, removed: 0, uncertain: 0, ignored: 0, failed: 0 };
  const needle = query.trim().toLowerCase();
  const start = (page - 1) * PAGE_SIZE;
  const unchanged = knownVersion === version;
  const items = [];
  const wanted = new Map(selected.map(({ id, version }) => [id, version]));
  const validSelected = [];
  let total = 0;
  for (const item of view.items) {
    if (wanted.get(item.id) === item.version && (item.canSync || item.canIgnore || item.canUnignore)) {
      validSelected.push({ id: item.id, version: item.version });
    }
    if (needle && ![item.id, item.summary, item.source?.file, ...item.reasons]
      .some((text) => text?.toLowerCase().includes(needle))) continue;
    counts[item.kind]++;
    if (item.kind !== 'ignored') counts.all++;
    if (item.failed) counts.failed++;
    const matches = kind === 'all' ? item.kind !== 'ignored' : kind === 'failed' ? item.failed : kind === item.kind;
    if (!matches) continue;
    if (!unchanged && total >= start && items.length < PAGE_SIZE) items.push(item);
    total++;
  }
  return { ok: true, version, scopeKey, total, counts, items, validSelected, ...(unchanged && { unchanged }) };
}

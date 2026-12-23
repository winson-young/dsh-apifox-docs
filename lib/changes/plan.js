import { onePerPath } from '../endpoint-state/methods.js';
import { states } from '../endpoint-state/projector.js';
import { digest, requireState } from '../publish/plan.js';

const actions = { sync: 'canSync', ignore: 'canIgnore', unignore: 'canUnignore', delete: 'canDelete' };
const valid = (x) => typeof x?.id === 'string' && x.id.length > 0 && x.id.length <= 4096
  && typeof x.version === 'string' && /^[a-f0-9]{64}$/.test(x.version);

export function validateSelection(selected) {
  requireState(Array.isArray(selected) && selected.length <= 5000 && selected.every(valid)
    && new Set(selected.map((x) => x.id)).size === selected.length, 'INVALID_TARGET');
}

export function parseAction({ action, selected, reason, verifiedRemote = false, expectedVersion, folderChoices }) {
  requireState(typeof action === 'string' && Object.hasOwn(actions, action), 'INVALID_TARGET');
  validateSelection(selected);
  requireState(selected.length > 0, 'INVALID_TARGET');
  requireState(typeof verifiedRemote === 'boolean' && (!verifiedRemote || (action === 'sync' && selected.length === 1)), 'INVALID_TARGET');
  if (reason !== undefined) requireState(action === 'ignore' && typeof reason === 'string' && reason.length <= 200
    && !/[\x00-\x1f\x7f]/.test(reason), 'INVALID_TARGET');
  return { action, selected: selected.map(({ id, version }) => ({ id, version })),
    verifiedRemote, reason: reason?.trim(), expectedVersion, ...(folderChoices && { folderChoices: structuredClone(folderChoices) }) };
}

export function selectItems(request, { view, scan, baseline }) {
  const { action, verifiedRemote } = request;
  const items = [];
  const conflicts = [];
  for (const { id, version } of request.selected) {
    const item = view.byId.get(id);
    const allowed = verifiedRemote ? item?.uncertainResult && item.canRetryVerified : item?.[actions[action]];
    if (!allowed || item.version !== version
      || (action === 'delete' && (!scan.complete || !baseline.confirmations[id]))) conflicts.push(id);
    else items.push({ id, kind: item.kind, ...(item.remoteOnly && { remoteOnly: true }),
      ...(action === 'sync' && item.partialSections && { partialSections: item.partialSections }),
      ...(item.remoteUnverified && { remoteUnverified: true }) });
  }
  if (conflicts.length) {
    throw Object.assign(new Error('PLAN_CHANGED'), { code: 'PLAN_CHANGED', conflicts });
  }
  if (action === 'sync') requireState(onePerPath(items).length === items.length, 'INVALID_TARGET');
  requireState(items.length, 'NO_ENDPOINTS');
  return items;
}

export function describePlan(plan, counts, expiresAt) {
  const summary = { added: 0, modified: 0, unpublished: 0, failed: 0, removed: 0 };
  const excluded = Object.fromEntries(states.map((kind) => [kind, counts[kind]]));
  for (const { kind } of plan.items) {
    excluded[kind]--;
    if (kind === 'uncertain') summary.uncertain = (summary.uncertain ?? 0) + 1;
    else if (Object.hasOwn(summary, kind)) summary[kind]++;
  }
  return { ...plan, counts, summary, excluded, expiresAt };
}

export function signatureFor(plan, request, { identity, scan, baseline }, config) {
  return digest([plan, identity, request.selected, config.include, config.exclude, digest(config.accessToken ?? null),
    plan.ids.map((id) => [baseline.confirmations[id], baseline.ignores[id], baseline.attempts[id]]),
    plan.action === 'sync' ? scan.projectTitle : null]);
}

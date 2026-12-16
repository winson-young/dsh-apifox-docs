import { states } from '../endpoint-state/projector.js';
import { digest, requireState } from '../publish/plan.js';

const actions = { sync: 'canSync', ignore: 'canIgnore', unignore: 'canUnignore', delete: 'canDelete' };
const valid = (x) => typeof x?.id === 'string' && x.id.length > 0 && x.id.length <= 4096
  && typeof x.version === 'string' && /^[a-f0-9]{64}$/.test(x.version);

export function validateSelection(selected) {
  requireState(Array.isArray(selected) && selected.length <= 5000 && selected.every(valid)
    && new Set(selected.map((x) => x.id)).size === selected.length, 'INVALID_TARGET');
}

export function parseAction({ action, intent, selected = [], reason, verifiedRemote = false, expectedVersion }) {
  if (intent !== undefined) {
    requireState(['sync-safe', 'sync-selected'].includes(intent) && (action === undefined || action === 'sync'), 'INVALID_TARGET');
    action = 'sync';
  }
  requireState(typeof action === 'string' && Object.hasOwn(actions, action), 'INVALID_TARGET');
  validateSelection(selected);
  const safe = intent === 'sync-safe';
  requireState(safe ? !selected.length : selected.length, 'INVALID_TARGET');
  requireState(typeof verifiedRemote === 'boolean' && (!verifiedRemote || (action === 'sync' && selected.length === 1)), 'INVALID_TARGET');
  if (verifiedRemote) requireState(typeof expectedVersion === 'string', 'PLAN_CHANGED');
  if (reason !== undefined) requireState(action === 'ignore' && typeof reason === 'string' && reason.length <= 200
    && !/[\x00-\x1f\x7f]/.test(reason), 'INVALID_TARGET');
  return { action, selected: selected.map(({ id, version }) => ({ id, version })),
    safe, verifiedRemote, reason: reason?.trim(), expectedVersion };
}

export function selectItems(request, { view, scan, baseline }) {
  const { action, verifiedRemote, expectedVersion } = request;
  // Freeze the server selection once. Commit checks the same IDs, never a new default selection.
  if (request.safe && !request.selected.length) {
    request.selected = view.safeSelection.map(({ id, version }) => ({ id, version }));
    validateSelection(request.selected);
  }
  const items = [];
  const conflicts = [];
  for (const { id, version } of request.selected) {
    const item = view.byId.get(id);
    const allowed = verifiedRemote ? item?.uncertainResult && item.canRetryVerified : item?.[actions[action]];
    if (!allowed || item.version !== version
      || (request.safe && !['added', 'modified'].includes(item.kind))
      || (action === 'delete' && (!scan.complete || !baseline.confirmations[id]))) conflicts.push(id);
    else items.push({ id, kind: item.kind });
  }
  if (conflicts.length || (expectedVersion !== undefined && view.version !== expectedVersion)) {
    throw Object.assign(new Error('PLAN_CHANGED'), { code: 'PLAN_CHANGED', conflicts });
  }
  requireState(items.length, 'NO_ENDPOINTS');
  return items;
}

export function describePlan(plan, counts, expiresAt) {
  const summary = { added: 0, modified: 0, unpublished: 0, failed: 0, removed: 0 };
  const excluded = Object.fromEntries(states.map((kind) => [kind, counts[kind]]));
  for (const { kind } of plan.items) {
    excluded[kind]--;
    if (Object.hasOwn(summary, kind)) summary[kind]++;
  }
  return { ...plan, counts, summary, excluded, expiresAt };
}

export function signatureFor(plan, request, { identity, scan, baseline }, config) {
  return digest([plan, identity, request.selected, config.include, config.exclude, digest(config.accessToken ?? null),
    plan.ids.map((id) => [baseline.confirmations[id], baseline.ignores[id], baseline.attempts[id]]),
    plan.action === 'sync' ? scan.projectTitle : null]);
}

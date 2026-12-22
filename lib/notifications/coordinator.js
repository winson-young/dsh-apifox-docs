import { createHash, randomUUID } from 'node:crypto';
import { createNoticeStore } from './store.js';
import { pathFromId } from '../endpoint-state/methods.js';

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const kinds = new Set(['added', 'modified', 'removed', 'failed']);

function noticeSignature(tokens, covered) {
  if (covered?.length) return hash([tokens, covered]);
  return tokens.length ? hash(tokens) : null;
}

export function noticeFacts({ changes, counts, projection }) {
  const { added, modified, removed, failed } = counts;
  const operations = new Map();
  const pendingPaths = new Set();
  const failures = new Set();
  for (const item of changes) {
    if (!kinds.has(item.kind)) continue;
    // Preserve v1 daily tokens, including failed attempts as a distinct state.
    operations.set(item.id, hash([item.id, item.kind, item.underlyingKind, item.currentFingerprint ?? item.previousFingerprint]));
    pendingPaths.add(pathFromId(item.id));
    if (item.kind === 'failed') failures.add(operations.get(item.id));
  }
  for (const item of projection?.items ?? []) {
    if (item.state === 'unpublished') pendingPaths.add(pathFromId(item.id));
  }
  const tokens = [...operations.values()].sort();
  return { tokens, signature: noticeSignature(tokens), summary: { added, modified, removed, failed },
    operations, pendingPaths, failures, pending: counts.pending };
}

// The two lists have separate lifetimes. Only their notification is deduplicated.
export function mergeNoticeFacts(daily, rows) {
  if (!daily || !rows?.length) return daily;
  const tokens = daily.tokens.slice();
  const summary = { ...daily.summary };
  const paths = new Set(daily.pendingPaths);
  const local = new Set();
  const groups = new Map();
  const covered = new Map();
  const reviews = new Set();
  for (const { id, kind, signature } of rows) {
    const path = pathFromId(id);
    paths.add(path);
    local.add(path);
    const token = hash(['local', id, kind === 'localRemoved', signature]);
    if (daily.operations.has(id)) {
      // 128-bit aliases keep even 10,000 overlapping operations inside the v1 size limit.
      const alias = token.slice(0, 32);
      covered.set(daily.operations.get(id), alias);
      if (kind === 'reviewRequired') reviews.add(alias);
      continue;
    }
    tokens.push(token);
    if (!groups.has(kind)) groups.set(kind, new Set());
    groups.get(kind).add(path);
  }
  for (const [kind, group] of groups) summary[kind] = group.size;
  tokens.sort();
  return { tokens, signature: noticeSignature(tokens, [...covered.values()].sort()), summary, covered, reviews, failures: daily.failures,
    pending: daily.pending, localPending: local.size, badgeCount: paths.size, initialKind: daily.tokens.length ? 'mixed' : 'local' };
}

// Track unclaimed changes separately from unread state. A change may survive under
// either its daily token or its local alias when the other list shrinks.
function pendingChanges(record, facts, covered) {
  const seen = new Set(), waiting = new Set();
  // A pending v1 receipt without per-item flags can only be carried across an unchanged token list.
  const legacy = record?.unread && record.lastSignature === null && !record.queued
    && noticeSignature(record.tokens) === noticeSignature(facts.tokens);
  const previous = [...(record?.tokens ?? []), ...(record?.covered ?? [])];
  previous.forEach((value, index) => {
    const key = value.slice(0, 32);
    seen.add(key);
    if (legacy || record.queued?.[index] === '1') waiting.add(key);
  });
  const next = new Set();
  let newItem = false;
  for (const token of facts.tokens) {
    const key = token.slice(0, 32);
    const alias = facts.covered?.get(token);
    // A category switch alone is silent, but new failures and review problems are not.
    const fresh = !seen.has(key) && (!seen.has(alias) || facts.failures?.has(token));
    const issue = facts.reviews?.has(alias) && !seen.has(alias);
    if (fresh || issue) newItem = true;
    // Carry to a new presentation, not back to a previously delivered one.
    if (fresh || waiting.has(key) || (!seen.has(key) && waiting.has(alias))) next.add(key);
    if (alias && (issue || waiting.has(alias) || (!seen.has(alias) && next.has(key)))) next.add(alias);
  }
  const queued = next.size ? [...facts.tokens, ...covered].map(value => next.has(value.slice(0, 32)) ? '1' : '0').join('') : '';
  return { newItem, queued };
}

// One persistent receipt per local directory and remote target. Serialize claims from all windows.
export function createNoticeCoordinator({ storageHome, store = createNoticeStore(storageHome), now = Date.now,
  notify = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const sessions = new Map();
  const scopes = new Map();
  let disposed = false;
  function enqueue(group, fn) {
    const result = group.tail.then(fn);
    group.tail = result.catch(() => {});
    return result;
  }
  function release(id) {
    const group = sessions.get(id)?.group;
    if (!group) return;
    sessions.delete(id);
    group.members.delete(id);
    if (!group.members.size) {
      clearTimer(group.timer);
      scopes.delete(group.key);
    }
  }
  function wake(group) {
    for (const id of group.members) notify(id);
  }
  function schedule(group) {
    clearTimer(group.timer);
    const record = group.record;
    const wait = record.cooldownUntil - now();
    if (record.unread && record.lastSignature === null && wait > 0 && !disposed) {
      group.timer = setTimer(() => wake(group), Math.min(wait, 3_600_000));
      group.timer?.unref?.();
    }
  }
  async function save(group) {
    try { await store.write(group.key, group.record); group.error = null; }
    catch { group.error = 'STORAGE_ERROR'; }
  }
  function observe(id, target, facts, config) {
    if (disposed || !target || target.signal.aborted || !facts) return;
    const key = hash([target.rootKey, target.key, target.projectId]);
    const old = sessions.get(id);
    if (old && old.target !== target) release(id);
    const group = scopes.get(key) ?? { key, members: new Set(), tail: Promise.resolve() };
    scopes.set(key, group);
    group.members.add(id);
    // A duplicate observation must not invalidate the only claim while its reservation is being saved.
    const enabled = config.askOnChange === true;
    const cooldown = config.watchCooldownMs ?? 45000;
    const reuse = old?.target === target && old.facts.signature === facts.signature
      && old.enabled === enabled && old.cooldown === cooldown;
    const member = reuse ? old : { target, group, enabled, cooldown, client: old?.target === target ? old.client : undefined };
    member.facts = facts;
    sessions.set(id, member);
    return enqueue(group, async () => {
      const previous = group.record ?? await store.read(key).catch(() => null);
      if (disposed || sessions.get(id) !== member || target.signal.aborted) return;
      const record = previous?.scopeKey === key ? previous : null;
      const { tokens, signature, summary } = facts;
      if (record && signature === noticeSignature(record.tokens, record.covered)
        && (member.enabled || !record.unread || record.lastSignature !== null)) {
        group.record = record;
        schedule(group);
        return;
      }
      const covered = [...(facts.covered?.values() ?? [])].sort();
      const { newItem, queued } = pendingChanges(record, facts, covered);
      group.record = { version: 1, sessionKey: hash(id), scopeKey: key, tokens, lastSummary: summary,
        ...(covered.length && { covered }),
        ...(member.enabled && queued && { queued }),
        lastSignature: member.enabled && queued ? null : signature,
        lastNotifiedAt: record?.lastNotifiedAt ?? 0, cooldownUntil: record?.cooldownUntil ?? 0,
        unread: !!signature && (newItem || !!record?.unread) };
      group.delivery = undefined;
      if (tokens.length || record) await save(group);
      schedule(group);
      wake(group);
    });
  }

  function diagnostics(id) {
    const member = sessions.get(id);
    const group = member?.group;
    // Clients refresh on a 20s heartbeat. Expire a disconnected window after two missed beats.
    const recent = member?.client && now() - member.client.at < 45000;
    const capability = !recent ? 'none' : member.enabled && member.client.desktop ? 'desktop' : 'badge';
    return { capability, lastDeliveryResult: group?.delivery?.result ?? (recent ? 'badge' : 'none'),
      lastFailureCode: group?.error ?? group?.delivery?.failure ?? null };
  }

  async function request(method, args, target, state) {
    const { sessionId: id } = args;
    const member = sessions.get(id);
    const valid = () => !disposed && member && sessions.get(id) === member && member.target === target
      && !target.signal.aborted && state?.projectId === target.projectId && ['watching', 'ready', 'waiting'].includes(state.phase);
    const stale = { ok: false, code: 'NOTICE_EXPIRED' };
    if (!valid()) return stale;
    const { group, facts } = member;
    return enqueue(group, async () => {
      if (!valid() || !group.record) return stale;
      const record = group.record;
      const current = facts.signature === noticeSignature(record.tokens, record.covered);
      const route = { sessionId: id, projectId: target.projectId, revision: state.revision, scopeKey: group.key, signature: facts.signature };
      if (method !== 'noticeStatus' && (args.scopeKey !== group.key || args.projectId !== target.projectId
        || args.revision !== state.revision)) return stale;
      if (method === 'noticeOpen') {
        const expired = !current || args.signature !== facts.signature;
        if (!expired && record.unread) {
          record.unread = false;
          record.lastSignature = facts.signature;
          delete record.queued;
          clearTimer(group.timer);
          await save(group);
          wake(group);
        }
        return { ok: true, expired, route, ...(facts.initialKind && { initialKind: facts.initialKind }) };
      }
      if (method === 'noticeAck') {
        if (group.delivery?.id !== id || group.delivery.claim !== args.claim || !current) return stale;
        group.delivery.result = args.delivered;
        group.delivery.failure = args.delivered === 'desktop' ? null : 'DESKTOP_UNAVAILABLE';
        return { ok: true };
      }
      member.client = { at: now(), desktop: args.desktop === true };
      const eligible = current && record.unread && !record.lastSignature && member.enabled && !state.scan?.outdated;
      let claim;
      if (eligible && args.active && args.desktop && now() >= record.cooldownUntil) {
        // Reserve before crossing the bridge. A lost response must not create duplicate pop-ups.
        record.lastSignature = facts.signature;
        delete record.queued;
        record.sessionKey = hash(id);
        record.lastNotifiedAt = now();
        record.cooldownUntil = now() + member.cooldown;
        await save(group);
        if (!valid()) return stale;
        if (!group.error) {
          claim = randomUUID();
          group.delivery = { id, claim, result: 'reserved' };
        }
      }
      const pending = facts.pending ?? state.counts?.pending ?? 0;
      return { ok: true, route, unread: current && record.unread, pending,
        localPending: facts.localPending ?? 0, badgeCount: facts.badgeCount ?? pending,
        summary: facts.summary, ...(claim && { claim }), ...diagnostics(id) };
    });
  }
  return { observe, request, release, diagnostics, dispose() {
    disposed = true;
    for (const id of sessions.keys()) release(id);
  } };
}

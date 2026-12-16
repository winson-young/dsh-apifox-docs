import { createHash, randomUUID } from 'node:crypto';
import { createNoticeStore } from './store.js';

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const kinds = new Set(['added', 'modified', 'removed', 'failed']);

export function noticeFacts({ changes, counts }) {
  const { added, modified, removed, failed } = counts;
  const tokens = changes.filter(({ kind }) => kinds.has(kind)).map((item) => hash([
    item.id, item.kind, item.underlyingKind, item.currentFingerprint ?? item.previousFingerprint,
  ])).sort();
  return { tokens, signature: tokens.length ? hash(tokens) : null, summary: { added, modified, removed, failed } };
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
    const member = { target, group, facts, enabled: config.askOnChange === true, cooldown: config.watchCooldownMs ?? 45000,
      client: old?.target === target ? old.client : undefined };
    sessions.set(id, member);
    return enqueue(group, async () => {
      const previous = group.record ?? await store.read(key).catch(() => null);
      if (disposed || sessions.get(id) !== member || target.signal.aborted) return;
      const record = previous?.scopeKey === key ? previous : null;
      const { tokens, signature, summary } = facts;
      const seen = new Set(record?.tokens);
      const newItem = tokens.some((token) => !seen.has(token));
      const different = !record || hash(record.tokens) !== hash(tokens);
      if (!different && (member.enabled || !record.unread || record.lastSignature !== null)) {
        group.record = record;
        schedule(group);
        return;
      }
      // Removing an item, including by ignoring or syncing it, never generates an alert.
      group.record = { version: 1, sessionKey: hash(id), scopeKey: key, tokens, lastSummary: summary,
        lastSignature: newItem && member.enabled ? null : signature,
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
      const current = facts.signature === (record.tokens.length ? hash(record.tokens) : null);
      const route = { sessionId: id, projectId: target.projectId, revision: state.revision, scopeKey: group.key, signature: facts.signature };
      if (method !== 'noticeStatus' && (args.scopeKey !== group.key || args.projectId !== target.projectId
        || args.revision !== state.revision)) return stale;
      if (method === 'noticeOpen') {
        const expired = !current || args.signature !== facts.signature;
        if (!expired && record.unread) {
          record.unread = false;
          record.lastSignature = facts.signature;
          clearTimer(group.timer);
          await save(group);
          wake(group);
        }
        return { ok: true, expired, route };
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
      return { ok: true, route, unread: current && record.unread, pending: state.counts?.pending ?? 0,
        summary: facts.summary, ...(claim && { claim }), ...diagnostics(id) };
    });
  }
  return { observe, request, release, diagnostics, dispose() {
    disposed = true;
    for (const id of sessions.keys()) release(id);
  } };
}

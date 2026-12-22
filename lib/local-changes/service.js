import { partialSections } from '../partial-contract.js';
import { isDeepStrictEqual } from 'node:util';
import { scanScope, assertScanIdentity } from '../auto/initialize.js';
import { readBaseline } from '../baseline.js';
import { cleanText, currentContract, sourceRef } from '../changes/contract.js';
import { pathFromId } from '../endpoint-state/methods.js';
import { isRemoteUnverified, parseIssue, pathCount, project } from '../endpoint-state/projector.js';
import { rootKeyOf } from '../project-bindings.js';
import { digest, identify } from '../publish/plan.js';
import { scanGeneration } from '../watch/scans.js';
import { mergeNoticeFacts } from '../notifications/coordinator.js';
import { compareLocal, dismissLocal, localDetails, validLocalState } from './compare.js';
import { validLocalFilters } from './filters.js';
import { createLocalStore } from './store.js';

const stale = { ok: false, code: 'PLAN_CHANGED' };
const unavailable = { ok: false, code: 'NOT_READY' };
const failure = error => ({ ok: false, code: error?.code === 'LOCAL_LIMIT' ? 'LOCAL_LIMIT' : 'LOCAL_STORAGE' });

function validate(record, parserVersion, token) {
  if (!record) return;
  if (record.parserVersion > parserVersion || !Number.isSafeInteger(record.epoch + 1)
    || !validLocalState(record.state, token)) throw new Error('LOCAL_STORAGE');
}

function advance(previous, scopeKey, parserVersion, scan, confirmations, token) {
  // A different parser starts a fresh comparison window, never a diff against its predecessor.
  const start = previous?.parserVersion === parserVersion ? previous : null;
  const epoch = (previous?.epoch ?? 0) + 1;
  const state = compareLocal(start?.state, scan.endpoints, { confirmations, epoch, token });
  if (start && isDeepStrictEqual(start.state, state)) return start;
  return { version: 1, scopeKey, parserVersion, epoch, state, startedAt: start?.startedAt ?? new Date().toISOString() };
}

function pendingRows(record) {
  return record ? Object.values(record.state.pending) : [];
}

// A sibling method's ignore can also hide a row. Keep this signal separate from
// the source epoch so a status change neither invalidates paging nor dismisses edits.
function metadata(record, code, baseline, rows = pendingRows(record)) {
  const status = { startedAt: record?.startedAt ?? null,
    version: digest([record?.scopeKey, record?.startedAt, record?.epoch]), ...(code && { code }) };
  if (baseline && rows.length) {
    const paths = new Set(rows.map(row => pathFromId(row.id)));
    const relevant = entries => Object.keys(entries ?? {}).filter(id => paths.has(pathFromId(id))).sort();
    status.syncVersion = digest([
      relevant(baseline.ignores).map(id => [id, baseline.ignores[id].fingerprint]),
      relevant(baseline.attempts).map(id => [id, baseline.attempts[id].fingerprint, baseline.attempts[id].code]),
      relevant(baseline.confirmations).map(id => {
        const { fingerprint, remoteMissing, remoteIdKey, remoteVerified, remoteSections } = baseline.confirmations[id];
        return [id, fingerprint, remoteMissing, remoteIdKey, remoteVerified, remoteSections];
      }),
    ]);
  }
  return status;
}

function summary(record, code, baseline) {
  const rows = pendingRows(record);
  return { ...metadata(record, code, baseline, rows), total: pathCount(rows), operations: rows.length };
}

// Expose one actionable location, not raw parser errors, source excerpts or absolute paths.
const scanCodes = new Set(['routeUnsupported', 'routeDynamic', 'routeDuplicate', 'routeUnresolved', 'sourceSyntax', 'sourceLimit', 'sourceRead']);
function scanDiagnostic(scan, token) {
  const issue = scan.diagnostics?.find(item => item.level === 'warn' || item.level === 'error');
  if (!issue) return;
  const code = scanCodes.has(issue.code) ? issue.code : scan.sourceComplete ? 'routeUnresolved' : 'sourceRead';
  const source = sourceRef({ file: issue.file, line: issue.line ?? 1 }, token);
  const diagnostic = { code };
  if (source) {
    diagnostic.file = source.file;
    if (issue.line) diagnostic.line = source.line;
  }
  if (code === 'routeUnsupported' && typeof issue.call === 'string' && /^Route::[a-z_][a-z0-9_]{0,63}$/i.test(issue.call)
    && cleanText(issue.call, token) === issue.call) diagnostic.call = issue.call;
  return diagnostic;
}

// Match the detail rows: a newly added/removed parameter includes its type and required flag.
function fieldSummary(state, id, token) {
  if (!state.pending[id]?.base || !state.observations[id]) return;
  const counts = { added: 0, removed: 0, changed: 0 };
  const parameters = new Map();
  for (const { area, operation, path } of localDetails(state, id, { token })) {
    if (area === 'parameter' && operation !== 'changed') {
      const parent = path.replace(/\.(required|type)$/, '');
      if (parent !== path && parameters.get(parent) === operation) continue;
      parameters.set(path, operation);
    }
    counts[operation]++;
  }
  if (counts.added || counts.removed || counts.changed) return counts;
}

function present(method, args, record, scan, baseline, status, token) {
  const { state } = record;
  const byId = scan ? project({ baseline, currentScan: scan.endpoints, completeness: scan.complete }).byId : new Map();
  const issueFor = ({ id, kind }) => kind === 'reviewRequired' ? parseIssue(state.observations[id]) : undefined;
  function item(row) {
    const { id, kind, version } = row;
    const partial = partialSections(state.observations[id]);
    const issue = issueFor(row);
    const split = id.indexOf(' ');
    const fields = method === 'localList' && fieldSummary(state, id, token);
    return { id, method: id.slice(0, split), path: id.slice(split + 1), kind,
      ...(partial.length && { partialSections: partial }),
      version: digest([record.scopeKey, record.startedAt, record.parserVersion, version]), syncState: byId.get(id)?.state ?? 'none',
      ...(fields && { fieldSummary: fields }), ...(issue && { issue }),
      reasons: state.observations[id]?.diagnosticCodes ?? [] };
  }
  if (method === 'localList') {
    const { offset = 0, limit = 30, expectedVersion, query = '', method: verb, kind, issue } = args;
    if (expectedVersion !== undefined && expectedVersion !== status.version) return stale;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100 || !validLocalFilters(args)) {
      return { ok: false, code: 'INVALID_TARGET' };
    }
    const search = query.trim().toLowerCase();
    const methods = new Set();
    const rows = pendingRows(record).filter(row => {
      const name = row.id.slice(0, row.id.indexOf(' '));
      methods.add(name);
      return (!verb || name === verb) && (!kind || row.kind === kind) && (!issue || issueFor(row) === issue)
        && (!search || row.id.toLowerCase().includes(search));
    });
    rows.sort((a, b) => a.id < b.id ? -1 : Number(a.id > b.id));
    return { ok: true, ...status, total: pathCount(rows), operations: rows.length, methods: [...methods].sort(),
      items: rows.slice(offset, offset + limit).map(item),
      ...(offset + limit < rows.length && { nextOffset: offset + limit }) };
  }
  const { id } = args;
  if (typeof id !== 'string' || !Object.hasOwn(state.pending, id)) return stale;
  const row = item(state.pending[id]);
  if (row.version !== args.version) return stale;
  if (method === 'localDismiss') return { ok: true };
  const endpoint = scan?.endpoints.find(entry => entry.id === id);
  const source = sourceRef(endpoint?.source, token);
  const confirmed = baseline.confirmations[id];
  return { ok: true, ...row, ...(source && { source }), currentContract: currentContract(endpoint, token),
    details: localDetails(state, id, { token, sourceRef: source }), baseFingerprint: state.pending[id].baseFingerprint ?? null,
    confirmedFingerprint: confirmed && !confirmed.remoteMissing && !isRemoteUnverified(confirmed) ? confirmed.fingerprint : null };
}

// Only accepted scans advance the record. The queue also serializes dismiss against scans from other sessions.
export function createLocalChanges({ storageHome, store = createLocalStore({ storageHome }), parserVersion = 1,
  getBinding, readToken = () => undefined, resolveIdentity = identify, loadBaseline = readBaseline } = {}) {
  const sessions = new Map();
  const diagnose = scan => scanDiagnostic(scan, readToken());
  const scopes = new Map();
  function enqueue(group, run) {
    const result = group.tail.then(run);
    group.tail = result.catch(() => {});
    return result;
  }
  // Publish the daily projection and local pending rows as one revision to all windows.
  // Keep internal operation IDs out of the public autoStatus payload.
  function update(group, status, daily, record) {
    group.status = status;
    group.daily = daily;
    if (record) {
      group.rows = pendingRows(record).map(({ id, kind, removed }) => ({
        id, kind, signature: (record.state.observations[id] ?? removed).signature,
      }));
    }
    group.facts = mergeNoticeFacts(daily, group.rows);
    for (const member of group.members) if (member.current()) member.publish(status, group.facts);
  }
  async function resolve(member, signal) {
    const { workspace, scope, config } = member;
    if (getBinding) {
      const binding = await getBinding(member.id);
      if (!binding || binding.paused || binding.revision !== member.revision || binding.workspaceRoot !== workspace
        || binding.id !== scope.projectId || binding.localRoot !== scope.root || binding.rootKey !== member.rootKey) return;
    }
    const identity = await resolveIdentity({ workspace, root: scope.root, config, signal });
    if (identity.key !== scope.key || rootKeyOf(identity.projectRoot) !== member.rootKey) return;
    return identity;
  }
  function save(member, record, signal, current, previous) {
    const valid = async () => current() && Boolean(await resolve(member, signal)) && current();
    return store.write(member.group.key, record, valid, previous);
  }
  function join(member, scan) {
    const { id, scope, config, signal } = member;
    const rootKey = scope.rootKey ?? rootKeyOf(scan.projectRoot);
    const key = digest([rootKey, scope.key, scanScope(scan, config)]);
    const old = sessions.get(id);
    if (old?.group.key === key && old.signal === signal) return old;
    old?.leave();
    const group = scopes.get(key) ?? { key, members: new Set(), tail: Promise.resolve(), generation: 0 };
    scopes.set(key, group);
    const entry = { ...member, group, rootKey, leave() {
      signal.removeEventListener('abort', entry.leave);
      sessions.delete(id);
      group.members.delete(entry);
      if (!group.members.size) {
        void group.tail.then(() => { if (!group.members.size && scopes.get(key) === group) scopes.delete(key); });
      }
    } };
    sessions.set(id, entry);
    group.members.add(entry);
    signal.addEventListener('abort', entry.leave, { once: true });
    if (group.status) entry.publish(group.status, group.facts);
    return entry;
  }

  async function accept(context, scan, isLatest, generation = scanGeneration(scan)) {
    if (!context.current() || !isLatest() || generation < 0) return;
    const member = join(context, scan);
    const { group, signal } = member;
    if (generation < group.generation) return;
    group.generation = generation;
    const current = () => !signal.aborted && sessions.get(member.id) === member && member.current()
      && generation === group.generation && isLatest();
    return enqueue(group, async () => {
      if (!current()) return;
      // A shared scan may be reused after ignoring an operation changed the daily set.
      if (group.scan === scan && !group.status?.code && context.daily && group.daily?.signature === context.daily.signature) {
        member.publish(group.status, group.facts);
        return;
      }
      try {
        const identity = await resolve(member, signal);
        if (!identity || !current()) return;
        assertScanIdentity(scan, identity);
        const previous = await store.read(group.key);
        validate(previous, parserVersion, readToken());
        if (!current()) return;
        if (!scan.sourceComplete || !scan.complete) {
          const active = previous?.parserVersion === parserVersion ? previous : null;
          const status = summary(active, 'LOCAL_INCOMPLETE');
          const diagnostic = diagnose(scan);
          if (diagnostic) status.diagnostic = diagnostic;
          update(group, status, context.daily, active);
          return;
        }
        const { baseline, warning } = await loadBaseline(identity, { storageHome, signal });
        if (!current() || warning || !baseline?.meta.initialized) return;
        const record = advance(previous, group.key, parserVersion, scan, baseline.confirmations, readToken());
        if (record !== previous && !await save(member, record, signal, current, previous)) return;
        group.scan = scan;
        update(group, summary(record, undefined, baseline), context.daily, record);
      } catch (error) {
        if (current()) update(group, { ...(group.status ?? summary()), code: failure(error).code }, context.daily);
      }
    });
  }

  async function request(method, args, workspace, signal) {
    const member = sessions.get(args.sessionId);
    if (!member) return unavailable;
    const { group, scope } = member;
    if (!['localList', 'localDetail', 'localDismiss'].includes(method)) return { ok: false, code: 'INVALID_TARGET' };
    if (args.revision !== member.revision || scope.key !== args.scopeKey || scope.projectId !== args.projectId
      || workspace !== member.workspace) return stale;
    const dismiss = method === 'localDismiss';
    const generation = group.generation;
    const current = () => !signal?.aborted && sessions.get(member.id) === member && member.current()
      && generation === group.generation && (!dismiss || member.stable());
    return enqueue(group, async () => {
      if (!current()) return stale;
      try {
        const identity = await resolve(member, signal);
        if (!identity || !current()) return stale;
        const record = await store.read(group.key);
        validate(record, parserVersion, readToken());
        const code = group.status?.code;
        const diagnostic = code === 'LOCAL_INCOMPLETE' ? group.status.diagnostic : undefined;
        if (code && (dismiss || record?.parserVersion !== parserVersion)) return { ok: false, code, ...(diagnostic && { diagnostic }) };
        if (!record || record.parserVersion !== parserVersion) return unavailable;
        const { baseline, warning } = await loadBaseline(identity, { storageHome, signal });
        if (!current() || warning || !baseline?.meta.initialized) return stale;
        const status = { ...metadata(record, code, baseline), ...(diagnostic && { diagnostic }) };
        const result = present(method, args, record, group.scan, baseline, status, readToken());
        if (!result.ok || !dismiss) return result;
        const { id } = args;
        const state = dismissLocal(record.state, id, record.state.pending[id].version);
        if (!state) return stale;
        const next = { ...record, state, epoch: record.epoch + 1 };
        if (!await save(member, next, signal, current, record)) return stale;
        update(group, summary(next, undefined, baseline), group.daily, next);
        return { ok: true };
      } catch (error) {
        signal?.throwIfAborted();
        return current() ? failure(error) : stale;
      }
    });
  }
  return { accept, request, diagnose };
}

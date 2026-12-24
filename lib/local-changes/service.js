import { partialSections } from '../partial-contract.js';
import { isDeepStrictEqual } from 'node:util';
import { scanScope, assertScanIdentity } from '../auto/initialize.js';
import { readBaseline } from '../baseline.js';
import { cleanText, currentContract, sourceRef } from '../changes/contract.js';
import { onePerPath, pathFromId } from '../endpoint-state/methods.js';
import { activeConfirmations, isRemoteUnverified, parseIssue, pathCount, project } from '../endpoint-state/projector.js';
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

// Retain per-method observations. A confirmed path only exposes the same verb as the sync workbench.
function pendingRows(record, baseline) {
  if (!record) return [];
  const rows = Object.values(record.state.pending);
  if (!rows.length || !baseline) return rows;
  const active = activeConfirmations(baseline.confirmations, new Set(Object.keys(record.state.observations)));
  return rows.filter(({ id }) => {
    const fixed = active.get(pathFromId(id));
    return !fixed || fixed === id;
  });
}

// A sibling method's ignore can also hide a row. Keep this signal separate from
// the source epoch so a status change neither invalidates paging nor dismisses edits.
function metadata(record, code, baseline, rows) {
  const status = { startedAt: record?.startedAt ?? null,
    version: digest([record?.scopeKey, record?.startedAt, record?.parserVersion, rows.map(row => row.version).sort()]), ...(code && { code }) };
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

// Live detail only: expose bounded field paths, never the raw parser notes or rule values.
function diagnosticFields(endpoint, reasons, token) {
  const fields = {};
  for (const code of reasons) {
    const paths = endpoint?.diagnosticFields?.[code];
    if (!Array.isArray(paths)) continue;
    const safe = paths.filter(path => typeof path === 'string' && /^[\p{L}\p{N}_.\[\]*-]{1,120}$/u.test(path)
      && cleanText(path, token) === path);
    if (safe.length) fields[code] = safe.length > 3 ? [...safe.slice(0, 3), '…'] : safe;
  }
  return Object.keys(fields).length ? fields : undefined;
}

function present(method, args, record, scan, baseline, status, rows, token) {
  const { state } = record;
  const byId = scan ? project({ baseline, currentScan: scan.endpoints, completeness: scan.complete }).byId : new Map();
  const issueFor = ({ id, kind }) => kind === 'reviewRequired' ? parseIssue(state.observations[id]) : undefined;
  const groups = Map.groupBy(rows, row => pathFromId(row.id));
  const variant = ({ id, kind }) => ({ method: id.split(' ', 1)[0], kind, syncState: byId.get(id)?.state ?? 'none' });
  function item(row) {
    const { id } = row;
    const path = pathFromId(id);
    const group = groups.get(path);
    // Every filter and method shares one version. A sibling edit invalidates a path-wide dismissal.
    const version = digest([record.scopeKey, record.startedAt, record.parserVersion, group.map(r => r.version).sort()]);
    const partial = partialSections(state.observations[id]);
    const issue = issueFor(row);
    const fields = method === 'localList' && fieldSummary(state, id, token);
    return { id, path, version, ...variant(row),
      ...(group.length > 1 && { variants: group.filter(r => r !== row).map(variant).sort((a, b) => a.method.localeCompare(b.method)) }),
      ...(partial.length && { partialSections: partial }),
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
    const matched = rows.filter(row => {
      const name = row.id.slice(0, row.id.indexOf(' '));
      methods.add(name);
      return (!verb || name === verb) && (!kind || row.kind === kind) && (!issue || issueFor(row) === issue)
        && (!search || row.id.toLowerCase().includes(search));
    });
    // Match before paging, but retain all siblings in the details and version, even under a filter.
    const matches = Map.groupBy(matched, row => pathFromId(row.id));
    const paths = [...matches.keys()].sort();
    const primary = path => {
      const group = matches.get(path);
      const usable = group.filter(row => row.kind !== 'localRemoved' && byId.has(row.id));
      const [row] = onePerPath(usable.length ? usable : group, entry => state.observations[entry.id]?.confidence === 'uncertain');
      return item(row);
    };
    return { ok: true, ...status, total: paths.length, operations: matched.length, methods: [...methods].sort(),
      items: paths.slice(offset, offset + limit).map(primary),
      ...(offset + limit < paths.length && { nextOffset: offset + limit }) };
  }
  const { id } = args;
  if (typeof id !== 'string' || !groups.get(pathFromId(id))?.some(row => row.id === id)) return stale;
  const row = item(state.pending[id]);
  if (row.version !== args.version) return stale;
  if (method === 'localDismiss') return { ok: true };
  const endpoint = scan?.endpoints.find(entry => entry.id === id);
  const source = sourceRef(endpoint?.source, token);
  const confirmed = baseline.confirmations[id];
  const fields = diagnosticFields(endpoint, row.reasons, token);
  return { ok: true, ...row, ...(source && { source }), currentContract: currentContract(endpoint, token),
    ...(fields && { diagnosticFields: fields }),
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
  function update(group, daily, record, baseline, code, diagnostic) {
    const rows = pendingRows(record, baseline);
    const status = { ...metadata(record, code, baseline, rows), total: pathCount(rows), operations: rows.length };
    if (diagnostic) status.diagnostic = diagnostic;
    group.rows = rows.map(({ id, kind, removed }) => ({
      id, kind, signature: (record.state.observations[id] ?? removed).signature,
    }));
    publish(group, daily, status);
  }
  function publish(group, daily, status) {
    group.status = status;
    group.daily = daily;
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
      try {
        const identity = await resolve(member, signal);
        if (!identity || !current()) return;
        assertScanIdentity(scan, identity);
        const previous = await store.read(group.key);
        validate(previous, parserVersion, readToken());
        if (!current()) return;
        if (!scan.sourceComplete || !scan.complete) {
          const active = previous?.parserVersion === parserVersion ? previous : null;
          const { baseline } = active ? await loadBaseline(identity, { storageHome, signal }) : {};
          if (current()) update(group, context.daily, active, baseline, 'LOCAL_INCOMPLETE', diagnose(scan));
          return;
        }
        const { baseline, warning } = await loadBaseline(identity, { storageHome, signal });
        if (!current() || warning || !baseline?.meta.initialized) return;
        const record = advance(previous, group.key, parserVersion, scan, baseline.confirmations, readToken());
        if (record !== previous && !await save(member, record, signal, current, previous)) return;
        group.scan = scan;
        update(group, context.daily, record, baseline);
      } catch (error) {
        if (!current()) return;
        const { code } = failure(error);
        if (group.status) publish(group, context.daily, { ...group.status, code });
        else update(group, context.daily, null, null, code);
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
        const rows = pendingRows(record, baseline);
        const status = { ...metadata(record, code, baseline, rows), ...(diagnostic && { diagnostic }) };
        const result = present(method, args, record, group.scan, baseline, status, rows, readToken());
        if (!result.ok || !dismiss) return result;
        const { id } = args;
        const state = dismissLocal(record.state, id, record.state.pending[id].version);
        if (!state) return stale;
        const next = { ...record, state, epoch: record.epoch + 1 };
        if (!await save(member, next, signal, current, record)) return stale;
        update(group, group.daily, next, baseline);
        return { ok: true };
      } catch (error) {
        signal?.throwIfAborted();
        return current() ? failure(error) : stale;
      }
    });
  }
  return { accept, request, diagnose };
}

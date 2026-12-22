import { onePerPath } from '../endpoint-state/methods.js';
import { issueStates, states, syncStates } from '../endpoint-state/projector.js';
import { localIssues } from '../local-changes/filters.js';
import { digest, requireState } from '../publish/plan.js';

const readOnly = { canSync: false, canIgnore: false, canUnignore: false, canDelete: false, canRetryVerified: false };
const groupedKinds = { sync: syncStates, issues: issueStates, pending: [...syncStates, 'failed'] };
const listKinds = ['all', 'catalog', ...Object.keys(groupedKinds), ...states];
const issues = [...localIssues, 'remoteUnverified', 'remoteMismatch', 'uploadUnknown', 'uploadFailed', 'deleteFailed'];
const listFields = new Set(['sessionId', 'projectId', 'revision', 'scopeKey', 'signature', 'refresh', 'knownVersion', 'selected',
  'kind', 'query', 'exactId', 'methods', 'states', 'issue', 'controller', 'tag', 'sort', 'limit', 'cursor', 'offset', 'expectedVersion']);
const unique = (values) => [...new Set(values.filter(Boolean))].sort();
const clean = (value) => value.replace(/\p{Cc}/gu, '').trim();
const searchKey = (value) => clean(value).toLowerCase().replaceAll('\\', '/').replace(/\/{2,}/g, '/');
const valid = (condition) => requireState(condition, 'INVALID_TARGET');

export function filterOptions(rows) {
  return { methods: unique(rows.map((item) => item.method)), states,
    controllers: unique(rows.map((item) => item.controller)), tags: unique(rows.flatMap((item) => item.tags ?? [])) };
}

export function selectSafe(rows) {
  const eligible = rows.filter((item) => item.canSync && !item.remoteMissing && !item.remoteUnverified && (item.kind === 'added' || item.kind === 'modified'));
  return onePerPath(eligible)
    .map(({ id, version, kind, canSync, canIgnore }) => ({ id, version, kind, canSync, canIgnore }));
}

function filters({ kind = 'all', query = '', exactId, methods = [], states: kinds = [], issue = '', controller = '', tag = '',
  sort = kind === 'catalog' ? 'path' : 'updated', limit = 20 }) {
  valid(listKinds.includes(kind));
  valid(issue === '' || issues.includes(issue));
  valid(['path', 'state', 'updated'].includes(sort));
  valid(Number.isSafeInteger(limit) && limit > 0 && limit <= 100);
  valid(typeof query === 'string' && query.length <= 400 && [...query].length <= 200);
  valid(exactId === undefined || (typeof exactId === 'string' && exactId.length <= 4096 && /^[A-Z]+ \/[^\s\p{Cc}]*$/u.test(exactId)));
  valid([controller, tag].every((text) => typeof text === 'string' && text.length <= 512));
  valid(Array.isArray(methods) && methods.length <= 32 && methods.every((text) => typeof text === 'string' && /^[a-z]{1,16}$/i.test(text)));
  valid(Array.isArray(kinds) && kinds.length <= states.length && kinds.every((state) => states.includes(state)));
  return { kind, sort, limit, exactId, query: searchKey(query), controller: clean(controller).toLowerCase(), tag: clean(tag).toLowerCase(),
    methods: unique(methods.map((method) => method.toUpperCase())), kinds: unique(kinds), ...(issue && { issue }) };
}

function matches(item, { kind, methods, kinds, issue, controller, tag, query, exactId }) {
  if (exactId !== undefined && item.id !== exactId) return false;
  if (issue && item.issue !== issue) return false;
  if (kind === 'catalog') {
    if (item.kind === 'removed' && !kinds.includes('removed')) return false;
  } else if (kind === 'all') {
    if (item.kind === 'ignored') return false;
  } else if (groupedKinds[kind]) {
    if (!groupedKinds[kind].includes(item.kind)) return false;
  } else if (item.kind !== kind) return false;
  if (methods.length && !methods.includes(item.method)) return false;
  if (kinds.length && !kinds.includes(item.kind)) return false;
  if (controller && item.controller?.toLowerCase() !== controller) return false;
  if (tag && !item.tags?.some((value) => value.toLowerCase() === tag)) return false;
  return !query || [item.id, item.summary, item.controller, item.name, item.source?.file, ...(item.tags ?? []), ...(item.reasons ?? [])]
    .some((text) => text && searchKey(text).includes(query));
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function primary(item, sort) {
  if (sort === 'updated') return item.updatedAt;
  if (sort === 'state') return item.kind;
  return item.path;
}
function order(a, b, sort) {
  return compare(primary(a, sort) ?? '', primary(b, sort) ?? '') * (sort === 'updated' ? -1 : 1)
    || compare(a.path, b.path) || compare(a.method, b.method) || compare(a.id, b.id);
}

// Bind the last visible key to this scope, revision and normalized query, never a page offset.
function pageStart(rows, cursor, signature, sort) {
  valid(typeof cursor === 'string' && cursor.length <= 65536 && /^[A-Za-z0-9_-]+$/.test(cursor));
  let value;
  try { value = JSON.parse(Buffer.from(cursor, 'base64url').toString()); } catch { valid(false); }
  valid(Array.isArray(value) && value.length === 3 && typeof value[2] === 'string');
  const [revision, key, id] = value;
  requireState(revision === signature, 'PLAN_CHANGED');
  const index = rows.findIndex((item) => item.id === id);
  valid(index >= 0 && (primary(rows[index], sort) ?? null) === key);
  return index + 1;
}

export function listView(view, args = {}) {
  const { version, scopeKey, counts, allCount } = view;
  const { cursor, offset = 0, expectedVersion, knownVersion, selected = [] } = args;
  valid(Object.keys(args).every((field) => listFields.has(field)));
  valid(Number.isSafeInteger(offset) && offset >= 0 && (cursor == null || args.offset === undefined));
  const filter = filters(args);
  const { kind, sort, limit } = filter;
  requireState(args.scopeKey === undefined || args.scopeKey === scopeKey, 'PLAN_CHANGED');
  requireState(expectedVersion === undefined || expectedVersion === version, 'PLAN_CHANGED');
  valid(Array.isArray(selected) && selected.length <= 5000 && selected.every((row) => typeof row?.id === 'string' && typeof row.version === 'string'));
  const all = [...view.byId.values()];
  const wanted = new Map(selected.map(({ id, version }) => [id, version]));
  const validSelected = all.filter((item) => wanted.get(item.id) === item.version && (item.canSync || item.canIgnore || item.canUnignore))
    .map(({ id, version, kind }) => ({ id, version, kind }));
  const source = kind === 'all' || kind === 'pending' ? view.items : all;
  // Count each reason across pages, respecting every filter except the reason itself.
  const base = kind === 'issues' ? { ...filter, issue: undefined } : filter;
  let matchesFilter = source.filter((item) => matches(item, base));
  let options = view.filterOptions;
  if (kind === 'issues') {
    const byReason = Map.groupBy(matchesFilter, (row) => row.issue);
    const issueCounts = {};
    for (const [key, group] of byReason) {
      if (key) issueCounts[key] = new Set(group.map(row => row.path ?? row.id)).size;
    }
    options = { ...options, issueCounts };
    if (filter.issue) matchesFilter = byReason.get(filter.issue) ?? [];
  }
  matchesFilter.sort((a, b) => order(a, b, sort));
  // Filter before grouping. The first matching operation is the cursor for the entire path.
  const groups = Map.groupBy(matchesFilter, (row) => row.path ?? row.id);
  const rows = Array.from(groups.values(), (group) => group[0]);
  const signature = digest(['paths', scopeKey, version, filter]);
  const start = cursor == null ? offset : pageStart(rows, cursor, signature, sort);
  const last = rows[start + limit - 1];
  const nextCursor = start + limit < rows.length
    ? Buffer.from(JSON.stringify([signature, primary(last, sort), last.id])).toString('base64url') : null;
  const unchanged = knownVersion === version;
  // Large schema edits can produce thousands of reasons. Keep the full set for detail only.
  const compact = (row) => {
    const item = row.reasons?.length > 3 ? { ...row, reasons: row.reasons.slice(0, 3) } : row;
    return kind === 'catalog' ? { ...item, ...readOnly } : item;
  };
  const items = unchanged ? [] : rows.slice(start, start + limit).map((row) => {
    const group = groups.get(row.path ?? row.id);
    return group.length === 1 ? compact(row) : { ...compact(row), variants: group.slice(1).map(compact) };
  });
  return { ok: true, version, scopeKey, total: rows.length, counts, allCount, nextCursor,
    items, validSelected, ...(unchanged && { unchanged }),
    filterOptions: options, safeSelection: view.safeSelection };
}

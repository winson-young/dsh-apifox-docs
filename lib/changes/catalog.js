import { states } from '../endpoint-state/projector.js';
import { digest, requireState } from '../publish/plan.js';

export const listKinds = ['all', 'pending', 'catalog', ...states];
const dailyKinds = ['added', 'modified', 'removed', 'failed'];
const unique = (values) => [...new Set(values.filter(Boolean))].sort();
const clean = (value) => value.replace(/\p{Cc}/gu, '').trim();
const searchKey = (value) => clean(value).toLowerCase().replaceAll('\\', '/').replace(/\/{2,}/g, '/');
const valid = (condition) => requireState(condition, 'INVALID_TARGET');

export function filterOptions(rows) {
  return { methods: unique(rows.map((item) => item.method)), states,
    controllers: unique(rows.map((item) => item.controller)), tags: unique(rows.flatMap((item) => item.tags ?? [])) };
}

export function selectSafe(rows) {
  return rows.filter((item) => item.canSync && (item.kind === 'added' || item.kind === 'modified'))
    .map(({ id, version, kind, canSync, canIgnore }) => ({ id, version, kind, canSync, canIgnore }));
}

function filters({ kind = 'all', query = '', methods = [], states: kinds = [], controller = '', tag = '',
  sort = kind === 'catalog' ? 'path' : undefined, limit = 20, page = 1, view = 'active' }) {
  valid(listKinds.includes(kind) && ['active', 'all', 'pending'].includes(view));
  valid(sort === undefined || ['path', 'state', 'updated'].includes(sort));
  valid(Number.isSafeInteger(limit) && limit > 0 && limit <= 50 && Number.isSafeInteger(page) && page > 0);
  valid(typeof query === 'string' && query.length <= 400 && [...query].length <= 200);
  valid([controller, tag].every((text) => typeof text === 'string' && text.length <= 512));
  valid(Array.isArray(methods) && methods.length <= 32 && methods.every((text) => typeof text === 'string' && /^[a-z]{1,16}$/i.test(text)));
  valid(Array.isArray(kinds) && kinds.length <= states.length && kinds.every((state) => states.includes(state)));
  return { kind, sort, view, limit, query: searchKey(query), controller: clean(controller).toLowerCase(), tag: clean(tag).toLowerCase(),
    methods: unique(methods.map((method) => method.toUpperCase())), kinds: unique(kinds) };
}

function matches(item, { kind, view, methods, kinds, controller, tag, query }) {
  if (kind === 'catalog') {
    if (view === 'active' && item.kind === 'removed' && !kinds.includes('removed')) return false;
    if (view === 'pending' && !dailyKinds.includes(item.kind)) return false;
  } else if (kind === 'all') {
    if (item.kind === 'ignored') return false;
  } else if (kind === 'pending') {
    if (!dailyKinds.includes(item.kind)) return false;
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
  return sort === 'path' ? item.path : item.id;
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
  const { page = 1, cursor, knownVersion, selected = [] } = args;
  const filter = filters(args);
  const { kind, sort, limit } = filter;
  requireState((args.scopeKey === undefined || args.scopeKey === scopeKey)
    && (args.expectedVersion === undefined || args.expectedVersion === version)
    && (args.expectedRevision === undefined || args.expectedRevision === version), 'PLAN_CHANGED');
  valid(Array.isArray(selected) && selected.length <= 5000 && selected.every((row) => typeof row?.id === 'string' && typeof row.version === 'string'));
  const all = view.byId ? [...view.byId.values()] : view.items;
  const wanted = new Map(selected.map(({ id, version }) => [id, version]));
  const validSelected = all.filter((item) => wanted.get(item.id) === item.version && (item.canSync || item.canIgnore || item.canUnignore))
    .map(({ id, version, kind }) => ({ id, version, kind }));
  const source = kind === 'catalog' ? view.catalog : states.includes(kind) ? all : view.items;
  const rows = source.filter((item) => matches(item, filter));
  // Preserve the supplied order of legacy daily pages when no sort was requested.
  if (sort) rows.sort((a, b) => order(a, b, sort));
  const signature = digest([scopeKey, version, filter]);
  const start = cursor == null ? (page - 1) * limit : pageStart(rows, cursor, signature, sort);
  const last = rows[start + limit - 1];
  const nextCursor = start + limit < rows.length
    ? Buffer.from(JSON.stringify([signature, primary(last, sort), last.id])).toString('base64url') : null;
  const unchanged = knownVersion === version;
  // Large schema edits can produce thousands of reasons. Keep the full set for detail only.
  const items = unchanged ? [] : rows.slice(start, start + limit).map((row) => row.reasons?.length > 3
    ? { ...row, reasons: row.reasons.slice(0, 3) } : row);
  return { ok: true, version, scopeKey, total: rows.length, matchedTotal: rows.length, counts, allCount, nextCursor,
    items, validSelected, ...(unchanged && { unchanged }),
    filterOptions: view.filterOptions ?? filterOptions(all), safeSelection: view.safeSelection ?? selectSafe(all) };
}

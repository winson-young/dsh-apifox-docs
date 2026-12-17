import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { listView, selectSafe, filterOptions as options } from '../../lib/changes/catalog.js';

let entry;
runInNewContext(readFileSync(new URL('../../lib/client.changes.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load: (value) => { entry = value; } } },
});
assert.equal(entry.chunk, 'client.changes.js');
const { controller, filterOptions, pageItems, openSource } = entry.factory();
const target = { sessionId: 's', projectId: 2, revision: 'binding', scopeKey: 'scope' };
const row = (id, kind = 'modified') => ({ id, version: id, kind, reasons: [], summary: id,
  underlyingKind: kind === 'uncertain' ? 'none' : kind === 'ignored' ? 'modified' : kind,
  canSync: ['modified', 'added'].includes(kind), canIgnore: kind !== 'ignored' && kind !== 'uncertain',
  canUnignore: kind === 'ignored', canDelete: kind === 'removed' });

function setup(items, methods = {}) {
  const data = { scopeKey: 'scope', version: 'v1', items,
    get byId() { return new Map(this.items.map((item) => [item.id, item])); },
    get safeSelection() { return selectSafe(this.items); },
    get filterOptions() { return options(this.items); },
  };
  const calls = [];
  const api = { changeList: (args) => listView(data, args), ...methods };
  let view;
  const model = controller(Object.fromEntries(Object.entries(api).map(([name, fn]) => [name, (args) => {
    calls.push([name, args]);
    for (const [key, value] of Object.entries(target)) assert.equal(args[key], value);
    const result = fn(args, data);
    if (name === 'changePrepare' && result.ok) Object.assign(result.plan, { scopeKey: data.scopeKey, version: data.version,
      expiresAt: Date.now() + 60000, items: result.plan.ids.map((id) => data.byId.get(id)) });
    return result;
  }])), target, (next) => { view = next; }, () => {}, new Map([['PLAN_CHANGED', 'planChanged']]));
  return { model, calls, data, get view() { return view; } };
}

test('待确认页手动勾选可同步项，刷新保留勾选，取消后不再提交', async () => {
  const manual = { ...row('POST /image', 'uncertain'), canSync: true };
  const blocked = row('GET /conflict', 'uncertain');
  const app = setup([manual, blocked], { changePrepare: () => ({ ok: false, code: 'PLAN_CHANGED' }) });
  await app.model.list({ kind: 'uncertain' });
  assert.equal(app.view.selection.size, 0);
  assert.deepEqual(pageItems(app.view), [manual]);
  app.model.choose(app.view.items, true);
  await app.model.list({}, true);
  assert.deepEqual([...app.view.selection.keys()], [manual.id]);
  await app.model.submit('sync');
  const requests = app.calls.filter(([name]) => name === 'changePrepare');
  assert.equal(requests.length, 1);
  assert.deepEqual([...requests[0][1].selected].map((item) => item.id), [manual.id]);
  app.model.choose([manual], false);
  const count = app.calls.length;
  await app.model.submit('sync');
  assert.equal(app.calls.length, count);
});

test('同路径仅占一行，方法过滤、选择和取消仍使用准确的操作 ID', async () => {
  const rows = ['GET', 'POST', 'PATCH'].map((method) => ({ ...row(method + ' /orders'), path: '/orders', method }));
  const app = setup(rows);
  await app.model.list();
  assert.equal(app.view.total, 1);
  assert.equal(app.view.items.length, 3);
  assert.equal(app.view.selection.size, 3);
  app.model.choose(app.view.items, false);
  assert.equal(app.view.selection.size, 0);
  await app.model.list({ methods: ['POST'] });
  app.model.choose(app.view.items, true);
  assert.deepEqual([...app.view.selection.keys()], ['POST /orders']);
  await app.model.list({ methods: [] });
  assert.deepEqual([...app.view.selection.keys()], ['POST /orders']);
});

test('ordinary select-page includes safe additions and edits only', async () => {
  const rows = [row('a'), row('b', 'removed'), row('c', 'added'), row('d', 'uncertain'), { ...row('e'), kind: 'failed' }];
  const app = setup(rows);
  await app.model.list();
  assert.deepEqual(pageItems(app.view), [rows[0], rows[2]]);
  assert.deepEqual([...app.view.selection.keys()], ['a', 'c']);
  app.model.choose(rows, true);
  assert.equal(app.view.selection.size, 4);
  await app.model.submit('delete');
  await app.model.submit('sync');
  assert.equal(app.calls.length, 1);
  await app.model.list({ kind: 'removed' });
  assert.deepEqual(pageItems(app.view), [rows[1]]);
});

test('只读列表不能改动勾选或提交，回到日常清单保留仍有效的选择', async () => {
  const app = setup([row('a'), row('b', 'added')]);
  await app.model.onStatus(true, 'pending');
  app.model.choose([app.view.items[1]], false);
  await app.model.onStatus(false);
  await app.model.onStatus(true, 'catalog');
  assert.equal(app.view.kind, 'catalog');
  app.model.choose(app.view.items, false);
  await app.model.submit('sync');
  assert.ok(app.calls.every(([method]) => method === 'changeList'));
  await app.model.onStatus(true, 'pending');
  assert.deepEqual([...app.view.selection.keys()], ['a']);
});

test('pending entry keeps explicit selections across filters, status updates and new navigation', async () => {
  const rows = [row('a'), row('b', 'removed'), row('c', 'added'), row('d', 'uncertain'), { ...row('e'), kind: 'failed' }];
  const app = setup(rows);
  await app.model.onStatus(true);
  assert.equal(app.view.kind, 'pending');
  await app.model.onStatus(true, 'all');
  assert.equal(app.view.total, 5);
  await app.model.onStatus(true, 'pending');
  assert.equal(app.calls.at(-1)[1].kind, 'pending');
  assert.equal(app.calls.at(-1)[1].knownVersion, undefined);
  assert.equal(app.view.total, 4);
  assert.deepEqual(pageItems(app.view), [rows[0], rows[2]]);
  app.model.choose(pageItems(app.view), false);
  app.model.choose([rows[1]], true);
  await app.model.list({ kind: 'uncertain', query: 'd' });
  await app.model.onStatus(true, 'pending');
  assert.equal(app.view.kind, 'uncertain');
  assert.equal(app.view.query, 'd');
  assert.deepEqual(app.view.items, [rows[3]]);
  await app.model.onStatus(false);
  await app.model.onStatus(true, 'pending');
  assert.equal(app.view.kind, 'pending');
  assert.equal(app.view.query, '');
  assert.deepEqual([...app.view.selection.keys()], ['b']);
});

test('pending filter shows daily count and offers existing uncertain and ignored groups when empty', async () => {
  const app = setup([row('x', 'ignored'), row('y', 'uncertain')]);
  app.data.counts = { pending: 6, changed: 0, ignored: 1, uncertain: 1 };
  app.data.allCount = 1;
  await app.model.onStatus(true, 'pending');
  const options = () => filterOptions(app.view, (key) => key);
  assert.equal(options().find(({ key }) => key === 'pending').label, 'dailyPending (0)');
  const alternatives = () => Array.from(options().filter((option) => option.alternative), (option) => option.key);
  assert.deepEqual(alternatives(), ['uncertain', 'ignored']);
  for (const kind of alternatives()) {
    await app.model.list({ kind, page: 1 });
    assert.equal(app.view.items[0].kind, kind);
    assert.deepEqual(alternatives(), []);
  }
  await app.model.list({ kind: 'pending', query: 'no-match' });
  assert.deepEqual(alternatives(), []);
  app.data.items.pop();
  app.data.counts.uncertain = 0;
  app.data.allCount = 0;
  await app.model.onStatus(true, 'all');
  assert.deepEqual(alternatives(), ['ignored']);
});

test('offline blocks network previews and commits but allows local ignore and restore', async () => {
  for (const [action, kind] of [['sync', 'added'], ['delete', 'removed'], ['ignore', 'modified'], ['unignore', 'ignored']]) {
    const item = row('a', kind);
    const network = action === 'sync' || action === 'delete';
    const app = setup([item], {
      changePrepare: () => ({ ok: true, plan: { action, planId: 'plan', projectId: 2, total: 1, ids: ['a'],
        remote: [{ id: 'a', remoteId: 1 }] } }),
      changeCommit: () => ({ ok: true }),
    });
    app.model.setOffline(true);
    await app.model.list({ kind });
    app.model.choose([item], true);
    await app.model.submit(action);
    if (network) {
      assert.equal(app.calls.length, 1);
      app.model.setOffline(false);
      await app.model.submit(action);
      app.model.setOffline(true);
    }
    assert.equal(app.view.plan.action, action);
    await app.model.submit(action, 'plan');
    assert.equal(app.calls.filter(([name]) => name === 'changeCommit').length, network ? 0 : 1);
    assert.equal(app.view.selection.size, 1);
  }
});

test('cross-page selection survives polling and failed uploads, expired versions drop across filters', async () => {
  const app = setup(Array.from({ length: 21 }, (_, i) => row(String(i).padStart(2, '0'))), {
    changeList: (args, data) => args.refresh ? { ok: true, scopeKey: 'other' } : listView(data, args),
  });
  await app.model.list();
  assert.equal(app.view.selection.size, 21);
  app.model.choose([...app.view.selection.values()], false);
  app.model.choose([app.view.items[0]], true);
  await app.model.list({ page: 2 });
  app.model.choose(app.view.items, true);
  await app.model.list({}, true);
  assert.equal(app.calls.at(-1)[1].knownVersion, 'v1');
  assert.equal(app.view.items[0].id, '20');
  assert.equal(app.view.selection.size, 2);
  app.data.items[0] = { ...row('00'), version: 'new' };
  app.data.items[20] = { ...row('20'), kind: 'failed' };
  app.data.version = 'v2';
  await app.model.list({ page: 1, kind: 'modified' });
  assert.equal(app.calls.at(-1)[1].knownVersion, undefined);
  assert.deepEqual([...app.view.dropped], ['00']);
  assert.equal(app.view.selection.get('20').kind, 'failed');
  assert.equal(app.view.selection.get('20').underlyingKind, 'modified');
  await app.model.list({ kind: 'failed' });
  assert.deepEqual(app.view.items, [app.data.items[20]]);
  await app.model.list({ refresh: true });
  assert.equal(app.view.failure, 'projectChanged');
  assert.equal(app.view.selection.size, 0);
});

test('a temporary rescan keeps the failed selection and discards the old plan', async () => {
  const item = row('a');
  let ready = true;
  const app = setup([item], {
    changeList: (args, data) => ready ? listView(data, args) : { ok: false, code: 'NOT_READY' },
    changePrepare: () => ({ ok: true, plan: { planId: 'p', projectId: 2, action: 'sync', total: 1, ids: ['a'] } }),
  });
  await app.model.list();
  app.model.choose([item], true);
  await app.model.submit('sync');
  assert.equal(app.view.plan.planId, 'p');
  ready = false;
  await app.model.list({}, true);
  assert.equal(app.view.plan, null);
  ready = true;
  app.data.items = [{ ...item, kind: 'failed' }];
  await app.model.list({}, true);
  assert.equal(app.view.selection.get('a').kind, 'failed');
  assert.equal(app.view.failure, null);
});

test('search and polling keep workspace counts separate from matching rows', async () => {
  const app = setup([row('a'), row('b', 'uncertain'), row('c', 'ignored'), { ...row('d'), kind: 'failed' }]);
  app.data.counts = { total: 6, unpublished: 2, synced: 0, modified: 1, added: 0, removed: 0, failed: 1, ignored: 1,
    uncertain: 1, pending: 4, changed: 2, actionable: 4, safe: 1 };
  app.data.allCount = 3;
  await app.model.list({ query: 'd' });
  await app.model.list({}, true);
  assert.equal(app.view.total, 1);
  assert.equal(app.view.allCount, 3);
  assert.deepEqual(app.view.counts, app.data.counts);
  assert.equal(pageItems(app.view).length, 0);
});

test('failed deletions require explicit selection and cannot be retried as uploads', async () => {
  const item = { ...row('a', 'removed'), kind: 'failed', canSync: true };
  const app = setup([item], { changePrepare: ({ action }) => ({ ok: true, plan: { action, planId: 'del',
    projectId: 2, total: 1, ids: ['a'], remote: [{ id: 'a', remoteId: 42 }] } }) });
  await app.model.list();
  assert.equal(pageItems(app.view).length, 0);
  app.model.choose([item], true);
  await app.model.submit('sync');
  assert.equal(app.calls.length, 1);
  await app.model.submit('delete');
  assert.equal(app.view.plan.action, 'delete');
});

test('scan completions during an open list read trigger one catch-up with current filters', async () => {
  const wait = Promise.withResolvers();
  let count = 0;
  const app = setup([row('fresh')], { changeList: (args, data) => ++count === 1 ? wait.promise : listView(data, args) });
  const first = app.model.list({ query: 'fresh', kind: 'modified' });
  await app.model.list({}, true);
  await app.model.list({}, true);
  wait.resolve({ ok: false, code: 'NOT_READY' });
  await first;
  assert.equal(app.calls.length, 2);
  assert.equal(app.calls[1][1].query, 'fresh');
  assert.equal(app.calls[1][1].kind, 'modified');
  assert.equal(app.view.items[0].id, 'fresh');
});

test('latest query wins and disposed requests cannot replace the view', async () => {
  const first = Promise.withResolvers();
  const app = setup([row('new')], { changeList: (args, data) => args.query === 'old' ? first.promise : listView(data, args) });
  const stale = app.model.list({ query: 'old' });
  await app.model.list({ query: 'new' });
  first.resolve({ ok: false });
  await stale;
  assert.equal(app.view.items[0].id, 'new');
  app.model.dispose();
  await app.model.list();
  assert.equal(app.calls.length, 2);
});

test('sync, ignore and unignore only commit explicitly, once and against the same plan', async () => {
  for (const action of ['sync', 'ignore', 'unignore']) {
    const item = row('a', action === 'unignore' ? 'ignored' : 'added');
    const app = setup([item], {
      changePrepare: (args) => ({ ok: true, plan: { action: args.action, planId: 'plan', projectId: 2, total: 1, ids: ['a'] } }),
      changeCommit: () => ({ ok: false, code: 'PLAN_CHANGED' }),
    });
    await app.model.list({ kind: item.kind });
    app.model.choose([item], true);
    await app.model.submit(action);
    assert.equal(app.view.plan.action, action);
    assert.equal(JSON.stringify(app.calls[1][1].selected), JSON.stringify([{ id: 'a', version: 'a' }]));
    app.model.dismiss();
    await app.model.submit(action, 'plan');
    assert.equal(app.calls.length, 2);
    await app.model.submit(action);
    await Promise.all([app.model.submit(action, 'plan'), app.model.submit(action, 'plan')]);
    assert.equal(app.calls.filter(([method]) => method === 'changeCommit').length, 1);
    assert.equal(app.view.notice, 'planChanged');
    assert.equal(app.view.plan, null);
  }
});

test('delete requires a complete remote mapping and reports both sides of partial success', async () => {
  const remote = [{ id: 'a', remoteId: 1 }];
  const app = setup([row('a', 'removed'), row('b', 'removed')], {
    changePrepare: () => ({ ok: true, plan: { planId: 'p', projectId: 2, action: 'delete', total: 2, ids: ['a', 'b'], remote } }),
    changeCommit: (_, data) => {
      data.items.shift();
      return { ok: false, code: 'REMOTE_MISMATCH', deleted: ['a'], remaining: ['b'] };
    },
  });
  await app.model.list();
  app.model.choose(app.view.items, true);
  await app.model.submit('delete');
  assert.equal(app.view.plan, null);
  remote.push({ id: 'b', remoteId: 2 });
  await app.model.submit('delete');
  assert.equal(app.view.plan.remote.length, 2);
  await app.model.submit('delete', 'p');
  assert.equal(app.view.notice, 'deleteUnavailable');
  assert.deepEqual(app.view.deletion.deleted, ['a']);
  assert.deepEqual(app.view.deletion.remaining, ['b']);
  assert.deepEqual([...app.view.selection.keys()], ['b']);
});

test('host file address uses encoded workspace segments and line params', () => {
  const calls = [];
  const ctx = { get: (name) => name === 'sidebarRight' && { openResource: (...args) => calls.push(args) } };
  openSource(ctx, 'a/b', { file: '目录/Order #1.php', line: 42 });
  assert.equal(calls[0][0], 'dsh-resource://file/session/a%2Fb/%E7%9B%AE%E5%BD%95/Order%20%231.php');
  assert.equal(calls[0][1].params.line, 42);
  for (const file of ['/a.php', '../a.php', 'D:/a.php', 'folder/../a.php', 'a\\b.php']) {
    assert.throws(() => openSource(ctx, 's', { file }));
  }
  assert.equal(calls.length, 1);
});

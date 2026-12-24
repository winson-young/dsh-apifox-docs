import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalChanges } from '../../lib/local-changes/service.js';
import { createLocalStore } from '../../lib/local-changes/store.js';
import { noticeFacts } from '../../lib/notifications/coordinator.js';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';

function endpoint(name, method = 'GET', path = '/files') {
  return { id: `${method} ${path}`, path, method, confidence: 'certain', responses: [],
    params: [{ in: 'query', name, schema: { type: 'string' } }] };
}

async function setup(t) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-observations-'));
  t.after(() => rm(storageHome, { recursive: true, force: true, maxRetries: 3 }));
  const storage = createLocalStore({ storageHome });
  const identity = { key: 'a'.repeat(24), projectRoot: storageHome, branch: 'main' };
  const baseline = { meta: { initialized: true }, confirmations: {} };
  const writes = [];
  const store = { read: storage.read, async write(key, record, valid, previous) {
    const ok = await storage.write(key, record, valid, previous);
    if (ok) writes.push(record);
    return ok;
  } };
  const open = (parserVersion = 1) => createLocalChanges({ store, parserVersion, resolveIdentity: async () => identity,
    loadBaseline: async () => ({ baseline }) });
  function session(service, id = 'one', config = {}) {
    const controller = new AbortController();
    const scope = { key: identity.key, root: '.', projectId: 7 };
    const member = { id, config, scope, workspace: storageHome, revision: id, signal: controller.signal,
      stable: () => !member.busy, current: () => !controller.signal.aborted,
      publish(status, facts) { member.status = status; member.facts = facts; } };
    const target = { sessionId: id, revision: id, projectId: scope.projectId, scopeKey: scope.key };
    const request = (method, args) => service.request(method, { ...target, ...args }, storageHome);
    return { member, close: () => controller.abort(), request,
      list: args => request('localList', args),
      dismiss: ({ id, version }) => request('localDismiss', { id, version }),
      accept: (endpoints, generation, extra) => service.accept(member, { endpoints, sourceComplete: true, complete: true,
        adapter: 'php', framework: 'webman', branch: identity.branch, projectRoot: storageHome, ...extra }, () => true, generation),
    };
  }
  return { open, session, store, writes, identity, baseline };
}

test('已有 534 条未发布和 421 条待确认时静默建档，重启后仅列出实际编辑的接口', async t => {
  const { open, session, writes, baseline } = await setup(t);
  const known = Array.from({ length: 534 }, (_, i) => endpoint('page', 'GET', `/known/${i}`));
  const unknown = Array.from({ length: 421 }, (_, i) => ({
    ...endpoint('filter', 'GET', `/export/${i}`), confidence: 'uncertain', reviewable: true,
    completeness: { params: 'complete', requestBody: 'complete', responses: 'unknown' },
    diagnosticCodes: ['response_schema_unknown'],
  }));
  baseline.meta.initialIds = known.map(row => row.id);
  const first = session(open());
  await first.accept([...known, ...unknown], 1);
  assert.equal(first.member.status.total, 0);
  assert.equal(Object.keys(writes[0].state.observations).length, 955);
  first.close();
  const next = session(open());
  known[0].params.push({ in: 'query', name: 'vin', schema: { type: 'string' } });
  await next.accept([...known, ...unknown], 2);
  const list = await next.list();
  assert.equal(list.operations, 1);
  assert.equal(list.items[0].syncState, 'unpublished');
  assert.deepEqual(list.items[0].fieldSummary, { added: 1, removed: 0, changed: 0 });
});

test('仅忽略或解除忽略也更新同范围本地状态，不改动源码观测和已处理版本', async t => {
  const { open, session, baseline, writes } = await setup(t);
  const service = open();
  const a = session(service), b = session(service, 'two');
  baseline.meta.hasPublished = true;
  const edit = endpoint('changed');
  await a.accept([endpoint('before')], 1);
  await b.accept([edit], 2);
  const original = await a.list();
  assert.equal(original.items[0].syncState, 'added');
  baseline.ignores = { [edit.id]: { fingerprint: fingerprintEndpoint(edit).fingerprint, ignoredAt: new Date().toISOString() } };
  await b.accept([edit], 3);
  const ignored = await a.list({ expectedVersion: original.version });
  assert.equal(ignored.items[0].syncState, 'ignored');
  assert.notEqual(a.member.status.syncVersion, original.syncVersion);
  assert.equal(a.member.status.syncVersion, ignored.syncVersion);
  assert.deepEqual(a.member.status, b.member.status);
  assert.equal(ignored.items[0].version, original.items[0].version);
  assert.equal((await a.request('localDetail', ignored.items[0])).syncState, 'ignored');
  delete baseline.ignores[edit.id];
  await a.accept([edit], 4);
  assert.notEqual(b.member.status.syncVersion, ignored.syncVersion);
  assert.deepEqual(await b.list(), original);
  assert.equal(writes.length, 2);
});

test('复用同一扫描时，同路径其他方法被忽略会更新本地详情入口，无关路径不打断浏览', async t => {
  const { open, session, baseline, identity, writes } = await setup(t);
  const service = open();
  const a = session(service);
  baseline.meta.hasPublished = true;
  const post = endpoint('body', 'POST');
  await a.accept([endpoint('old'), post], 1);
  const scan = { endpoints: [endpoint('changed'), post], sourceComplete: true, complete: true, adapter: 'php',
    framework: 'webman', branch: identity.branch, projectRoot: identity.projectRoot };
  const accept = () => service.accept(a.member, scan, () => true, 2);
  await accept();
  const original = await a.list();
  const ignore = { fingerprint: fingerprintEndpoint(post).fingerprint, ignoredAt: new Date().toISOString() };
  baseline.ignores = { 'POST /other': ignore };
  await accept();
  assert.equal(a.member.status.syncVersion, original.syncVersion);
  baseline.ignores[post.id] = ignore;
  await accept();
  assert.notEqual(a.member.status.syncVersion, original.syncVersion);
  const [item] = (await a.list()).items;
  assert.equal(item.id, 'GET /files');
  assert.equal(item.syncState, 'none');
  assert.equal(writes.length, 2);
});

test('同范围会话共享路径和通知；其他方法更新使整组旧版本失效，处理后整组消失', async t => {
  const { open, session, writes } = await setup(t);
  const service = open();
  const a = session(service), b = session(service, 'two');
  a.member.daily = b.member.daily = noticeFacts({ changes: [], counts: { pending: 0 } });
  await a.accept([endpoint('a')], 1);
  const edits = [endpoint('b'), endpoint('b', 'POST')];
  await Promise.all([a.accept(edits, 2), b.accept(edits, 2)]);
  await a.accept(edits, 3);
  await b.accept([endpoint('late')], 1);
  assert.equal(writes.length, 2);
  assert.deepEqual(a.member.status, b.member.status);
  const first = await b.list({ limit: 1 });
  assert.equal(first.total, 1);
  assert.equal(first.operations, 2);
  assert.equal(first.nextOffset, undefined);
  assert.equal(a.member.facts.localPending, 1);
  assert.equal(b.member.facts.badgeCount, 1);
  const signature = b.member.facts.signature;
  const { id, version } = first.items[0];
  assert.equal(id, 'POST /files');
  assert.equal((await a.request('localDetail', { id, version })).ok, true);
  assert.equal(writes.length, 2);
  await a.accept([endpoint('c'), edits[1]], 4);
  assert.notEqual(b.member.facts.signature, signature);
  assert.equal((await b.request('localDetail', { id, version })).code, 'PLAN_CHANGED');
  assert.equal((await b.dismiss({ id, version })).code, 'PLAN_CHANGED');
  assert.equal((await b.list({ expectedVersion: first.version })).code, 'PLAN_CHANGED');
  const next = (await b.list()).items[0];
  assert.equal(next.id, id);
  assert.notEqual(next.version, version);
  b.member.busy = true;
  assert.equal((await b.dismiss(next)).code, 'PLAN_CHANGED');
  assert.ok((await a.dismiss(next)).ok);
  assert.equal(b.member.status.operations, 0);
  assert.equal(b.member.status.total, 0);
  assert.equal(b.member.facts.signature, b.member.daily.signature);
  assert.deepEqual((await b.list()).items, []);
  b.close();
  assert.equal((await b.list()).code, 'NOT_READY');
});

test('本地筛选先匹配再分页，按路径去重，全量方法、列表和条目版本不受筛选影响', async t => {
  const { open, session, writes } = await setup(t);
  const a = session(open());
  await a.accept([endpoint('a'), endpoint('a', 'DELETE', '/old')], 1);
  await a.accept([endpoint('b'), endpoint('b', 'POST'), endpoint('b', 'PUT', '/files/new'), endpoint('b', 'POST', '/other')], 2);
  const all = await a.list();
  assert.deepEqual(all.items.map(row => row.id), ['POST /files', 'PUT /files/new', 'DELETE /old', 'POST /other']);
  assert.deepEqual(await a.list({ query: '', method: '', kind: '', issue: '' }), all);
  const filter = { query: ' /FILES ', limit: 1, expectedVersion: all.version };
  const first = await a.list(filter);
  assert.equal(first.total, 2);
  assert.equal(first.operations, 3);
  assert.equal(first.version, all.version);
  assert.deepEqual(first.methods, ['DELETE', 'GET', 'POST', 'PUT']);
  assert.deepEqual(first.items, [all.items[0]]);
  assert.equal(first.nextOffset, 1);
  const next = await a.list({ ...filter, offset: first.nextOffset, limit: 2 });
  assert.deepEqual(next.items, [all.items[1]]);
  assert.equal(next.nextOffset, undefined);
  const added = await a.list({ ...filter, method: 'POST', kind: 'localAdded' });
  assert.equal(added.operations, 1);
  assert.equal(added.items[0].id, 'POST /files');
  assert.equal(added.items[0].version, first.items[0].version);
  assert.deepEqual((await a.list({ query: 'post /FILES' })).items, added.items);
  const modified = await a.list({ ...filter, kind: 'localModified' });
  assert.equal(modified.operations, 1);
  assert.equal(modified.items[0].id, 'GET /files');
  assert.equal(modified.items[0].version, first.items[0].version);
  assert.equal((await a.list({ kind: 'localRemoved' })).items[0].id, 'DELETE /old');
  const empty = await a.list({ ...filter, kind: 'localRemoved' });
  assert.equal(empty.total, 0);
  assert.equal(empty.operations, 0);
  assert.deepEqual(empty.methods, all.methods);
  assert.equal(a.member.status.operations, 5);
  assert.equal(writes.length, 2);
  assert.equal((await a.dismiss({ id: next.items[0].id, version: modified.items[0].version })).code, 'PLAN_CHANGED');
  assert.ok((await a.dismiss(modified.items[0])).ok);
  const remaining = await a.list();
  assert.equal(remaining.operations, 3);
  assert.deepEqual(remaining.items.map(row => row.id), all.items.slice(1).map(row => row.id));
});

test('同一路径七种方法不拆页，声明顺序不影响主项，共用版本可切换真实详情并整组处理', async t => {
  const { open, session, baseline } = await setup(t);
  const a = session(open());
  baseline.meta.hasPublished = true;
  const methods = ['DELETE', 'GET', 'HEAD', 'PUT', 'POST', 'OPTIONS', 'PATCH'];
  const before = methods.map(method => endpoint('old', method));
  const edits = methods.map((method, i) => ({ ...endpoint(method.toLowerCase(), method),
    source: { file: 'app/Files.php', line: 10 + i } }));
  await a.accept(before, 1);
  await a.accept(edits, 2);
  const page = await a.list({ limit: 1 });
  assert.equal(page.total, 1);
  assert.equal(page.operations, 7);
  assert.equal(page.nextOffset, undefined);
  const [row] = page.items;
  assert.equal(row.id, 'POST /files');
  assert.deepEqual(row.variants.map(v => v.method).sort(), methods.filter(method => method !== row.method).sort());
  for (const { method, kind, syncState } of [row, ...row.variants]) {
    assert.equal(kind, 'localModified');
    assert.equal(syncState, 'added');
    const edit = edits.find(entry => entry.method === method);
    const detail = await a.request('localDetail', { id: `${method} ${row.path}`, version: row.version });
    assert.equal(detail.id, edit.id);
    assert.equal(detail.version, row.version);
    assert.deepEqual(detail.source, edit.source);
    assert.deepEqual(detail.currentContract.params, edit.params);
    assert.ok(detail.details.some(change => change.operation === 'added' && change.path === `query.${edit.params[0].name}`));
  }
  await a.accept(edits.toReversed(), 3);
  const reversed = await a.list();
  assert.equal(reversed.items[0].id, row.id);
  assert.equal(reversed.items[0].version, row.version);
  const filtered = await a.list({ method: 'PATCH' });
  assert.equal(filtered.operations, 1);
  assert.equal(filtered.items[0].id, 'PATCH /files');
  assert.equal(filtered.items[0].version, row.version);
  assert.ok((await a.dismiss(filtered.items[0])).ok);
  await a.accept(edits, 4);
  assert.equal((await a.list()).operations, 0);
});

test('完整 GET 优先于部分解析的 POST，按问题筛选时可查看 POST', async t => {
  const { open, session } = await setup(t);
  const a = session(open());
  const post = { ...endpoint('body', 'POST'), confidence: 'uncertain', reviewable: true,
    completeness: { params: 'complete', requestBody: 'complete', responses: 'unknown' },
    diagnosticCodes: ['response_schema_unknown'] };
  await a.accept([], 1);
  await a.accept([post, endpoint('put', 'PUT'), endpoint('get')], 2);
  const [row] = (await a.list()).items;
  assert.equal(row.id, 'GET /files');
  const review = await a.list({ issue: 'responseUnknown' });
  assert.equal(review.operations, 1);
  assert.equal(review.items[0].id, post.id);
  assert.equal(review.items[0].version, row.version);
  assert.equal(review.items[0].kind, 'reviewRequired');
});

test('已移除 POST 不遮住同路径可用的 PUT，仍可筛选并查看移除项', async t => {
  const { open, session } = await setup(t);
  const a = session(open());
  await a.accept([endpoint('body', 'POST')], 1);
  await a.accept([endpoint('body', 'PUT')], 2);
  const [row] = (await a.list()).items;
  assert.equal(row.id, 'PUT /files');
  const [removed] = (await a.list({ kind: 'localRemoved' })).items;
  assert.equal(removed.id, 'POST /files');
  assert.equal(removed.version, row.version);
  const detail = await a.request('localDetail', { id: removed.id, version: row.version });
  assert.equal(detail.currentContract, null);
});

test('同一扫描和日常通知摘要不变时，首发回执仍更新绑定并清除本地整组', async t => {
  const { open, session, baseline, identity } = await setup(t);
  const service = open();
  const a = session(service);
  const get = endpoint('query'), post = endpoint('body', 'POST');
  const scan = { endpoints: [get, post], complete: true, sourceComplete: true, adapter: 'php',
    framework: 'webman', branch: identity.branch, projectRoot: identity.projectRoot };
  a.member.daily = noticeFacts({ changes: [], counts: { pending: 0 } });
  await a.accept([], 1);
  const accept = () => service.accept(a.member, scan, () => true, 2);
  await accept();
  assert.equal(a.member.status.total, 1);
  baseline.confirmations[get.id] = { ...fingerprintEndpoint(get), confirmedAt: '2026-01-01T00:00:00.000Z' };
  await accept();
  assert.equal(a.member.status.total, 0);
  assert.equal((await a.list()).total, 0);
});

test('上传备选方法清空整组，确认后只提醒该方法的新变更，远端缺失后重新开放其他方法', async t => {
  const { open, session, baseline } = await setup(t);
  const a = session(open());
  baseline.meta.hasPublished = true;
  a.member.daily = noticeFacts({ changes: [], counts: { pending: 0 } });
  const get = endpoint('query'), post = endpoint('body', 'POST');
  await a.accept([], 1);
  await a.accept([get, post], 2);
  const [group] = (await a.list()).items;
  assert.equal(group.id, post.id);
  const confirmed = { ...fingerprintEndpoint(get), confirmedAt: '2026-01-01T00:00:00.000Z' };
  baseline.confirmations[get.id] = confirmed;
  await a.accept([get, post], 3);
  assert.equal(a.member.status.operations, 0);
  assert.equal(a.member.facts.signature, a.member.daily.signature);
  assert.equal((await a.dismiss(group)).code, 'PLAN_CHANGED');
  const editedPost = endpoint('body2', 'POST');
  await a.accept([get, editedPost], 4);
  assert.equal((await a.list()).total, 0);
  assert.equal(a.member.facts.signature, a.member.daily.signature);
  const editedGet = endpoint('query2');
  await a.accept([editedGet, editedPost], 5);
  const fixed = await a.list();
  assert.equal(fixed.operations, 1);
  assert.deepEqual(fixed.methods, [get.method]);
  assert.equal(fixed.items[0].id, get.id);
  assert.equal(fixed.items[0].syncState, 'modified');
  assert.equal((await a.list({ method: post.method })).total, 0);
  const hidden = { id: post.id, version: fixed.items[0].version };
  assert.equal((await a.request('localDetail', hidden)).code, 'PLAN_CHANGED');
  assert.equal((await a.dismiss(hidden)).code, 'PLAN_CHANGED');
  await a.accept([editedGet, endpoint('body-new', 'POST')], 6);
  assert.deepEqual(await a.list({ expectedVersion: fixed.version }), fixed);
  const signature = a.member.facts.signature;
  await a.accept([], 6, { complete: false });
  assert.equal(a.member.status.operations, 1);
  assert.equal(a.member.facts.signature, signature);
  assert.deepEqual((await a.list()).items, fixed.items);
  baseline.confirmations[get.id] = { ...confirmed, remoteMissing: true };
  await a.accept([editedGet, endpoint('body3', 'POST')], 7);
  const reopened = await a.list();
  assert.equal(reopened.total, 1);
  assert.equal(reopened.operations, 2);
  assert.equal(reopened.items[0].id, post.id);
  assert.equal((await a.dismiss(fixed.items[0])).code, 'PLAN_CHANGED');
});

test('仅本地详情返回有限的诊断字段，不传原始消息、敏感值或无关字段', async t => {
  const { open, session, writes } = await setup(t);
  const a = session(open());
  await a.accept([], 1);
  await a.accept([{ ...endpoint('id', 'POST'), confidence: 'uncertain', notes: ['private message'],
    diagnosticCodes: ['body_unknown', 'response_schema_unknown'],
    diagnosticFields: { body_unknown: ['status', 'af_hidden', 'key=value', 'x'.repeat(121)],
      response_schema_unknown: ['data[0].id', 'data.name', 'data.a', 'data.b'], other: ['ignored'] },
  }], 2);
  const [row] = (await a.list()).items;
  assert.equal(row.diagnosticFields, undefined);
  const detail = await a.request('localDetail', row);
  assert.deepEqual(detail.diagnosticFields, { body_unknown: ['status'],
    response_schema_unknown: ['data[0].id', 'data.name', 'data.a', '…'] });
  assert.doesNotMatch(JSON.stringify([detail, writes]), /private message|af_hidden|key=value/);
  assert.doesNotMatch(JSON.stringify(writes), /diagnosticFields/);
});

test('本地待核对按静态诊断和完整度归因，保留原诊断，详情与筛选一致', async t => {
  const { open, session } = await setup(t);
  const a = session(open());
  await a.accept([], 1);
  const complete = { params: 'complete', requestBody: 'complete', responses: 'complete' };
  const cases = [
    ['paramsUnknown', ['validation_rules_dynamic']],
    ['responseUnknown', ['download_type_unknown']],
    ['parseUnknown', ['handler_unknown']],
    ['paramsUnknown', [], { ...complete, requestBody: 'partial' }],
    ['responseUnknown', [], { ...complete, responses: 'unknown' }],
    ['parseUnknown', []],
  ];
  const reviews = cases.map(([, diagnosticCodes, completeness], i) => ({ ...endpoint('a', 'GET', `/review/${i}`),
    confidence: 'uncertain', diagnosticCodes, completeness }));
  await a.accept([endpoint('a'), ...reviews], 2);
  for (const issue of new Set(cases.map(([key]) => key))) {
    const page = await a.list({ issue, kind: 'reviewRequired' });
    assert.deepEqual(page.items.map(row => row.id), reviews.filter((_, i) => cases[i][0] === issue).map(row => row.id));
    for (const { id, version, reasons, issue: actual } of page.items) {
      assert.equal(actual, issue);
      assert.deepEqual(reasons, reviews.find(row => row.id === id).diagnosticCodes);
      assert.equal((await a.request('localDetail', { id, version })).issue, issue);
    }
  }
  assert.equal((await a.list({ issue: 'parseUnknown' })).operations, 2);
});

test('拒绝无效筛选；搜索按 Unicode 字符限制为 200，不改动本地记录', async t => {
  const { open, session, writes } = await setup(t);
  const a = session(open());
  await a.accept([], 1);
  assert.ok((await a.list({ query: '🔍'.repeat(200) })).ok);
  for (const filter of [{ query: 'a'.repeat(201) }, { query: null }, { method: 'get' }, { method: ['POST'] },
    { kind: 'added' }, { issue: 'remoteMissing' }, { issue: false }]) {
    assert.equal((await a.list(filter)).code, 'INVALID_TARGET');
  }
  assert.equal(writes.length, 1);
});

test('后发扫描、切换分支或取消会使即将提交的结果失效；不同范围各自起算', async t => {
  const { open, session, writes, store, identity } = await setup(t);
  const service = open();
  const a = session(service);
  await a.accept([endpoint('a')], 1);
  const { write } = store;
  const start = Promise.withResolvers();
  const gate = Promise.withResolvers();
  store.write = async (...args) => { start.resolve(); await gate.promise; return write(...args); };
  const late = a.accept([endpoint('b')], 2);
  await start.promise;
  const next = a.accept([endpoint('c')], 3);
  gate.resolve();
  await Promise.all([late, next]);
  assert.equal(writes.length, 2);
  assert.equal(writes.at(-1).state.observations['GET /files'].contract.params[0].name, 'c');
  const filtered = session(service, 'filtered', { include: ['other'] });
  await filtered.accept([endpoint('a')], 4);
  assert.equal(filtered.member.status.total, 0);
  assert.equal((await a.list({ revision: 'old' })).code, 'PLAN_CHANGED');
  const old = identity.key;
  store.write = (...args) => { identity.key = 'b'.repeat(24); return write(...args); };
  await a.accept([endpoint('d')], 5);
  assert.equal((await a.list()).code, 'PLAN_CHANGED');
  store.write = write;
  const branch = session(service, 'other');
  await branch.accept([endpoint('other')], 6);
  assert.equal(branch.member.status.total, 0);
  identity.key = old;
  assert.equal((await a.list()).total, 1);
  store.write = (...args) => { a.close(); return write(...args); };
  await a.accept([endpoint('cancelled')], 7);
  assert.equal(writes.length, 4);
});

test('不完整扫描只公开首个安全位置和原因，建档前后均不丢失状态或暴露源码', async t => {
  const { open, session, writes } = await setup(t);
  const a = session(open());
  const problem = { code: 'routeUnsupported', file: 'config/route.php', line: 20, call: 'Route::custom' };
  const warn = { ...problem, level: 'warn', message: 'private raw error', notes: ['private note'] };
  const partial = { complete: false, diagnostics: [{ level: 'info' }, warn, { level: 'warn', file: 'other.php' }] };
  await a.accept([], 1, partial);
  assert.deepEqual(a.member.status.diagnostic, problem);
  assert.equal(a.member.status.startedAt, null);
  assert.deepEqual(await a.list(), { ok: false, code: 'LOCAL_INCOMPLETE', diagnostic: problem });
  assert.equal(writes.length, 0);
  await a.accept([endpoint('page')], 2);
  const start = a.member.status.startedAt;
  assert.ok(start);
  assert.equal(a.member.status.diagnostic, undefined);
  await a.accept([], 3, partial);
  assert.deepEqual((await a.list()).diagnostic, problem);
  assert.equal(a.member.status.startedAt, start);
  await a.accept([], 4, { sourceComplete: false, diagnostics: [{ ...warn, file: '../private.php', call: 'Route::af_secret' }] });
  assert.deepEqual(a.member.status.diagnostic, { code: 'routeUnsupported' });
  await a.accept([], 5, { sourceComplete: false, diagnostics: [{ ...warn, code: 'sourceSyntax', file: '/private.php' }] });
  assert.deepEqual(a.member.status.diagnostic, { code: 'sourceSyntax' });
  assert.equal(writes.length, 1);
  await a.accept([endpoint('filter')], 6);
  assert.equal(a.member.status.diagnostic, undefined);
  assert.equal((await a.list()).total, 1);
});

test('覆盖不完整或写入失败保留最后可读记录，不允许处理，恢复后对比原始起点', async t => {
  const { open, session, writes, store } = await setup(t);
  const a = session(open());
  await a.accept([endpoint('a')], 1);
  await a.accept([endpoint('b')], 2);
  const row = (await a.list()).items[0];
  for (const flags of [{ complete: false }, { sourceComplete: false }]) {
    await a.accept([], 3, flags);
    assert.equal(a.member.status.code, 'LOCAL_INCOMPLETE');
    assert.deepEqual((await a.list()).items, [row]);
    assert.equal((await a.dismiss(row)).code, 'LOCAL_INCOMPLETE');
  }
  const { write, read } = store;
  store.write = () => { throw Object.assign(new Error('limit'), { code: 'LOCAL_LIMIT' }); };
  await a.accept([endpoint('c')], 4);
  assert.equal(a.member.status.code, 'LOCAL_LIMIT');
  assert.deepEqual((await a.list()).items, [row]);
  store.write = write;
  store.read = async key => { const r = await read(key); r.state.pending[row.id].version = 'bad'; return r; };
  await a.accept([], 5);
  assert.equal(a.member.status.code, 'LOCAL_STORAGE');
  assert.equal((await a.list()).code, 'LOCAL_STORAGE');
  assert.equal(writes.length, 2);
  store.read = read;
  await a.accept([endpoint('a')], 6);
  assert.equal(a.member.status.total, 0);
  assert.equal(a.member.status.code, undefined);
});

test('解析器升级只在完整扫描后静默重建起点，旧版本不能关闭新项或回写', async t => {
  const { open, session, writes } = await setup(t);
  const old = session(open());
  await old.accept([endpoint('a')], 1);
  await old.accept([endpoint('b')], 2);
  const before = await old.list();
  const prior = before.items[0];
  old.close();
  const next = session(open(2));
  await next.accept([], 3, { complete: false });
  assert.equal(next.member.status.total, 0);
  assert.equal((await next.list()).code, 'LOCAL_INCOMPLETE');
  assert.equal(writes.length, 2);
  await next.accept([endpoint('newly-parsed'), endpoint('known', 'POST')], 3);
  const page = await next.list();
  assert.equal(page.code, undefined);
  assert.equal(page.operations, 0);
  assert.deepEqual(page.items, []);
  assert.equal((await next.list({ expectedVersion: before.version })).code, 'PLAN_CHANGED');
  assert.equal((await next.dismiss(prior)).code, 'PLAN_CHANGED');
  await next.accept([endpoint('edit'), endpoint('known', 'POST')], 4);
  const row = (await next.list()).items[0];
  assert.equal(row.kind, 'localModified');
  assert.equal((await next.dismiss(prior)).code, 'PLAN_CHANGED');
  const downgrade = session(open(1));
  await downgrade.accept([endpoint('old')], 5);
  assert.equal(downgrade.member.status.code, 'LOCAL_STORAGE');
  assert.deepEqual((await next.list()).items, [row]);
  assert.ok((await next.dismiss(row)).ok);
});

test('只匹配真实新上传确认，预览、失败、远端观测和旧版本成功不会清理本地项', async t => {
  const { open, session, baseline } = await setup(t);
  const a = session(open());
  const before = endpoint('a'), after = endpoint('b');
  await a.accept([before], 1);
  await a.accept([after], 2);
  const row = (await a.list()).items[0];
  const uploaded = { ...fingerprintEndpoint(after), confirmedAt: '2026-01-01T00:00:00.000Z' };
  for (const entry of [undefined, { ...uploaded, observedRemote: true }, { ...uploaded, ...fingerprintEndpoint(before) }]) {
    if (entry) baseline.confirmations[before.id] = entry;
    else baseline.attempts = { [before.id]: { code: 'NETWORK', fingerprint: uploaded.fingerprint } };
    await a.accept([after], 3);
    assert.equal((await a.list()).items[0].version, row.version);
  }
  baseline.confirmations[before.id] = { ...uploaded, confirmedAt: '2026-01-02T00:00:00.000Z' };
  await a.accept([after], 4);
  assert.equal((await a.list()).total, 0);
});

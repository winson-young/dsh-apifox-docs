import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalChanges } from '../../lib/local-changes/service.js';
import { createLocalStore } from '../../lib/local-changes/store.js';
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
  const store = { read: storage.read, async write(key, record, valid) {
    const ok = await storage.write(key, record, valid);
    if (ok) writes.push(record);
    return ok;
  } };
  const open = (parserVersion = 1) => createLocalChanges({ store, parserVersion, resolveIdentity: async () => identity,
    loadBaseline: async () => ({ baseline }) });
  function session(service, id = 'one', config = {}) {
    const controller = new AbortController();
    const scope = { key: identity.key, root: '.', projectId: 7 };
    const member = { id, config, scope, workspace: storageHome, revision: id, signal: controller.signal,
      stable: () => !member.busy, current: () => !controller.signal.aborted, publish(status) { member.status = status; } };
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

test('同范围会话共享列表，按路径计数、按操作翻页；已读和旧版本操作不推进观测', async t => {
  const { open, session, writes } = await setup(t);
  const service = open();
  const a = session(service), b = session(service, 'two');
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
  assert.equal(first.nextOffset, 1);
  assert.equal((await a.list({ offset: 1, expectedVersion: first.version })).items[0].method, 'POST');
  const { id, version } = first.items[0];
  assert.equal((await a.request('localDetail', { id, version })).ok, true);
  assert.equal(writes.length, 2);
  await a.accept([endpoint('c'), edits[1]], 4);
  assert.equal((await b.dismiss({ id, version })).code, 'PLAN_CHANGED');
  assert.equal((await b.list({ expectedVersion: first.version })).code, 'PLAN_CHANGED');
  const next = (await b.list()).items[0];
  b.member.busy = true;
  assert.equal((await b.dismiss(next)).code, 'PLAN_CHANGED');
  assert.ok((await a.dismiss(next)).ok);
  assert.equal(b.member.status.operations, 1);
  b.close();
  assert.equal((await b.list()).code, 'NOT_READY');
});

test('后发扫描、切换分支或取消会使即将替换文件的结果失效；不同范围各自起算', async t => {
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

test('解析器升级后保留旧待办而非把识别提升当作编辑，旧版本不能关闭新项', async t => {
  const { open, session } = await setup(t);
  const old = session(open());
  await old.accept([endpoint('a')], 1);
  await old.accept([endpoint('b')], 2);
  const prior = (await old.list()).items[0];
  old.close();
  const next = session(open(2));
  await next.accept([endpoint('newly-parsed'), endpoint('known', 'POST')], 3);
  const page = await next.list();
  assert.equal(page.code, 'LOCAL_UPGRADED');
  assert.equal(page.operations, 1);
  assert.ok(page.items[0].legacy);
  assert.equal((await next.dismiss(prior)).code, 'PLAN_CHANGED');
  assert.equal((await next.dismiss(page.items[0])).ok, true);
  assert.equal(next.member.status.code, undefined);
  await next.accept([endpoint('edit'), endpoint('known', 'POST')], 4);
  const row = (await next.list()).items[0];
  assert.equal(row.kind, 'localModified');
  assert.ok(!row.legacy);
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

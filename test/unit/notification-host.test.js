import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { registerHost } from '../../lib/index.js';
import { initialize } from '../../lib/auto/initialize.js';
import { withBaseline } from '../../lib/baseline.js';
import { resolveWatchConfig } from '../../lib/config.js';
import { resolveBaselineIdentity } from '../../lib/project-identity.js';

test('真实文件改动共享一条提醒，跨宿主重启保留未读，点击能定位工作台，换绑后失效', { timeout: 25000 }, async (t) => {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-notices-'));
  const cwd = join(storageHome, 'api');
  const effects = [];
  const registered = new Map();
  let dispatch;
  async function unload() { for (const dispose of effects.splice(0).reverse()) await dispose?.(); }
  t.after(async () => { await unload(); await rm(storageHome, { recursive: true, force: true, maxRetries: 3 }); });
  await cp(new URL('../fixtures/webman-basic/', import.meta.url), cwd, { recursive: true });
  const config = { ...resolveWatchConfig({ askOnChange: true }), projectId: 1 };
  await initialize({ workspace: cwd, storageHome, config });
  const identity = await resolveBaselineIdentity(cwd, config);
  const id = 'GET /v2/assets';
  await withBaseline(identity, { storageHome }, async ({ baseline, save }) => {
    const { contract, fingerprint } = baseline.endpoints[id];
    baseline.confirmations[id] = { contract, fingerprint, confirmedAt: new Date().toISOString() };
    baseline.meta.hasPublished = true;
    await save(baseline);
  });
  function load() {
    const ctx = { effect(fn) { effects.push(fn()); }, inject(_, fn) { fn(ctx); },
      tools: { register(tool) { registered.set(tool.name, tool); } },
      connection: { rpc: { handle(_, fn) { dispatch = fn; return () => {}; } } },
      sessions: { get: () => undefined, list: () => [] },
      sessionPersistence: { stat: async (id) => ({ header: { id, cwd } }) },
      sessionQuery: { async observeSession(id) { return { header: { id, cwd }, [Symbol.dispose]() {} }; } } };
    registerHost(ctx, { accessToken: 'fixture-only', askOnChange: true, incrementalScan: 'on' }, { storageHome,
      watcherOptions: { minIntervalMs: 25 }, listProjects: async () => ({ projects: [{ id: 1, name: 'Demo' }, { id: 2, name: 'Other' }] }) });
  }
  const call = async (sessionId, method, args = {}, kind = 'owner') => (await dispatch(method, { sessionId, ...args },
    AbortSignal.timeout(5000), { principal: { kind } })).value;
  const poll = (sessionId) => call(sessionId, 'noticeStatus', { desktop: true, active: true });
  async function stable(sessionId, modified) {
    for (let i = 0; i < 240; i++) {
      const state = await call(sessionId, 'autoStatus');
      if (state.scan?.phase === 'idle' && state.counts?.modified === modified) return state;
      await delay(25);
    }
    assert.fail('等待稳定扫描超时');
  }
  load();
  const saved = await call('a', 'bind', { mode: 'directory', revision: null, projectId: 1, previousProjectId: null });
  assert.ok(saved.bindingSaved);
  const initial = await Promise.all(['a', 'b'].map((s) => stable(s, 0)));
  const first = await poll('a');
  assert.equal(first.pending, initial[0].counts.pending);
  assert.equal(first.claim, undefined);
  const file = join(cwd, 'app/controller/AssetController.php');
  const source = await readFile(file, 'utf8');
  await writeFile(file, source.replace("'kind'", "'notice_test_field'"));
  await Promise.all(['a', 'b'].map((s) => stable(s, 1)));
  const pair = await Promise.all(['a', 'b'].map(poll));
  assert.equal(pair.filter((item) => item.claim).length, 1, JSON.stringify(pair));
  const { claim, route, summary } = pair.find((item) => item.claim);
  assert.equal(summary.modified, 1);
  assert.doesNotMatch(JSON.stringify(pair), /notice_test_field|fixture-only|AssetController/);
  assert.equal((await call(route.sessionId, 'noticeAck', { ...route, claim, delivered: 'desktop' })).ok, true);
  const exec = { agent: { session: { header: { id: route.sessionId, cwd } } } };
  const { watcher } = await registered.get('apifox_docs_watch').execute({ action: 'status' }, exec);
  assert.equal(watcher.capability, 'desktop');
  assert.equal(watcher.lastDeliveryResult, 'desktop');
  assert.equal(watcher.lastFailureCode, null);
  await unload(); load();
  await stable('a', 1);
  const restored = await poll('a');
  assert.equal(restored.unread, true);
  assert.equal(restored.claim, undefined);
  assert.equal((await call('a', 'noticeOpen', restored.route, 'guest')).code, 'ACCESS_DENIED');
  const opened = await call('a', 'noticeOpen', restored.route);
  assert.equal(opened.expired, false);
  const state = await stable('a', 1);
  assert.equal(state.scopeKey, opened.route.scopeKey);
  assert.equal(state.projectName, 'Demo');
  assert.ok(state.scanMetrics.cacheHits > 0);
  assert.equal((await call('a', 'clearCache', opened.route, 'guest')).code, 'ACCESS_DENIED');
  assert.equal((await call('a', 'clearCache', { ...opened.route, projectId: 2 })).code, 'BINDING_CHANGED');
  assert.equal((await call('a', 'clearCache', opened.route)).cleared, true);
  assert.equal((await call('a', 'clearCache', opened.route)).cleared, false);
  assert.equal(opened.directoryRevision, saved.directoryBinding.revision);
  assert.equal((await poll('a')).unread, false);
  const list = await call('a', 'changeList', { ...opened.route, kind: 'modified' });
  assert.deepEqual(list.items.map((row) => row.id), [id]);
  assert.equal(list.scopeKey, state.scopeKey);
  const detail = await call('a', 'changeDetail', { ...opened.route, expectedVersion: list.version, id, version: list.items[0].version });
  assert.ok(detail.details.some((field) => field.path === 'query.notice_test_field'));
  await writeFile(file, source);
  await stable('a', 0);
  assert.equal((await call('a', 'noticeOpen', restored.route)).expired, true);
  assert.ok((await call('a', 'bind', { mode: 'directory', projectId: 2, previousProjectId: 1, revision: opened.route.revision })).bindingSaved);
  assert.equal((await call('a', 'noticeOpen', restored.route)).code, 'NOTICE_EXPIRED');
});

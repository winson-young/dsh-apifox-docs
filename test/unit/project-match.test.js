import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readEvidence } from '../../lib/project-match/evidence.js';
import { matchProjects } from '../../lib/project-match/index.js';
import { classify, normalizeName, normalizeSignals, scoreCandidates, similarity } from '../../lib/project-match/score.js';
import { createSessionProjects } from '../../lib/session-projects.js';
import { rootKeyOf } from '../../lib/project-bindings.js';
import { createMatchHistory } from '../../lib/project-match/history.js';
import { withStore } from '../../lib/sqlite.js';

const shop = { id: 10, name: 'Shop-admin' };
const other = { id: 11, name: '库存' };
const signals = { repoName: 'shop admin', directoryName: 'shop admin', composerName: 'shop admin' };

test('规范化中英文和分隔符，通用名称不能单独促成推荐', () => {
  assert.equal(normalizeName('商城ＡＰＩ_ADMIN-Backend'), '商城 api admin backend');
  assert.equal(similarity('shop', 'shop backend'), 0.6);
  assert.equal(similarity('orders', 'order'), 0.4);
  assert.equal(similarity('shop admin', 'stop admin') < 0.45, true);
  assert.deepEqual(scoreCandidates({ repoName: 'api', directoryName: 'api', composerName: 'api' }, [{ id: 1, name: 'API' }]), []);
  assert.deepEqual(scoreCandidates({ directoryName: 'shop admin' }, [shop]), []);
});

test('按固定权重分级，仅高置信且领先至少 15 分时默认高亮', () => {
  const ranked = scoreCandidates(signals, [shop, other]);
  assert.deepEqual(ranked, [{ projectId: 10, score: 0.85, confidence: 'high',
    reasonCodes: ['git-remote', 'composer-name', 'directory-name'] }]);
  assert.equal(classify(ranked).selectedDefault, 10);
  const medium = scoreCandidates({ ...signals, directoryName: undefined }, [shop]);
  assert.equal(medium[0].confidence, 'medium');
  assert.equal(medium[0].score, 0.7);
  assert.equal(classify(medium).selectedDefault, undefined);
  assert.equal(classify([...ranked, ...medium]).selectedDefault, 10);
  const low = scoreCandidates({ ...signals, composerName: undefined }, [shop]);
  assert.equal(low[0].confidence, 'low');
  assert.equal(low[0].score, 0.55);
  const full = scoreCandidates({ ...signals, description: 'shop admin', framework: 'laravel' }, [{ ...shop, description: 'Laravel' }]);
  assert.equal(full[0].score, 1);
  assert.deepEqual(full[0].reasonCodes.slice(-2), ['description', 'framework']);
});

test('同名不同 ID 不合并，接近时无默认值，前五名保留历史', () => {
  const projects = Array.from({ length: 8 }, (_, i) => ({ ...shop, id: 8 - i }));
  const result = classify(scoreCandidates(signals, projects));
  assert.deepEqual(result.candidates.map((item) => item.projectId), [1, 2, 3, 4, 5]);
  assert.equal(result.ambiguity, true);
  assert.equal(result.selectedDefault, undefined);
  const ranked = scoreCandidates({ ...signals, description: 'shop admin' }, projects, { projectId: 8 });
  assert.equal(ranked.length, 5);
  assert.equal(ranked.at(-1).projectId, 8);
  assert.equal(ranked.at(-1).reasonCodes[0], 'history');
  assert.deepEqual(scoreCandidates(signals, [], { projectId: 8 }), []);
});

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'apifox-match-')));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const root = join(home, 'Shop_admin');
  await mkdir(join(root, '.git'), { recursive: true });
  const remote = async (url) => writeFile(join(root, '.git', 'config'), '[remote "origin"]\n  url = ' + url + '\n');
  await remote('https://private:credential@internal.example/a/shop-admin.git/?token=secret');
  const composer = join(root, 'composer.json');
  await writeFile(composer, JSON.stringify({ name: 'vendor/shop-admin', require: { 'laravel/framework': '*' } }));
  const account = { token: 'key', projects: [shop, other] };
  const listProjects = t.mock.fn(async () => {
    if (account.error) throw Object.assign(new Error(), { code: account.error });
    return { projects: account.projects };
  });
  function connect() {
    const service = createSessionProjects({ storageHome: home, readToken: () => account, listProjects });
    t.after(service.dispose);
    return service;
  }
  return { home, root, composer, remote, account, listProjects, connect };
}

test('只取 Git 仓库名，忽略损坏、超限和非 UTF-8 的 Composer 内容', async (t) => {
  const { root, remote, composer } = await fixture(t);
  const evidence = await readEvidence(root);
  assert.doesNotMatch(JSON.stringify(evidence), /credential|internal|secret|private/);
  assert.equal(normalizeSignals(evidence).repoName, signals.repoName);
  for (const url of ['git@internal.example:team/shop-admin.git', 'D:\\workspace\\shop-admin.git']) {
    await remote(url);
    assert.equal((await readEvidence(root)).repoName, 'shop-admin');
  }
  for (const bad of ['{', Buffer.concat([Buffer.from('{"name":"abc'), Buffer.from([255]), Buffer.from('"}')]),
    '{"name":"abc"}' + ' '.repeat(1024 * 1024)]) {
    await writeFile(composer, bad);
    assert.equal((await readEvidence(root)).composerName, undefined);
  }
});

test('只读取已选根和当前成功目录，推荐不访问网络、不创建绑定，账号切换或 403 后清空', async (t) => {
  const { root, account, connect, listProjects } = await fixture(t);
  const service = connect();
  const { candidateId } = await service.overview('main', false, root);
  const recommend = (signal) => service.recommend('main', root, candidateId, signal);
  const result = await recommend();
  assert.equal(result.selectedDefault, 10);
  assert.equal(result.candidateId, candidateId);
  assert.doesNotMatch(JSON.stringify(result), /credential|internal|secret|private/);
  assert.equal(await service.getBinding('main'), null);
  assert.deepEqual((await service.recommend('main', root, 'stale')).candidates, []);
  assert.deepEqual((await recommend(AbortSignal.abort())).candidates, []);
  assert.equal(listProjects.mock.callCount(), 1);
  account.error = 'AUTH_FAILED';
  await service.overview('main', true, root);
  assert.deepEqual((await recommend()).candidates, []);
  delete account.error;
  await service.overview('main', true, root);
  account.token = 'new';
  assert.deepEqual((await recommend()).candidates, []);
  account.projects = [];
  await service.overview('main', true, root);
  assert.deepEqual((await recommend()).candidates, []);
});

test('显式目录绑定写入精简历史，临时覆盖不学习，解除后仍可推荐，换绑后更新', async (t) => {
  const { root, home, connect, account } = await fixture(t);
  const service = connect();
  const bind = (id, previous = null, mode = 'directory') => service.bind('main', id, previous?.id ?? null, root,
    { mode, revision: previous?.revision ?? null });
  const first = await bind(11);
  const { rootKey } = await service.getBinding('main');
  const read = () => JSON.parse(withStore(home, false, db => db.get('match_history', rootKey).value));
  const override = await bind(10, first.binding, 'session-override');
  assert.equal(read().projectId, 11);
  assert.deepEqual(Object.keys(read()).sort(), ['confirmedAt', 'name', 'projectId', 'source']);
  const restored = await bind(null, override.binding, 'restore');
  await bind(null, restored.binding);
  const next = connect();
  const { candidateId } = await next.overview('second', false, root);
  const recommend = () => next.recommend('second', root, candidateId);
  const result = await recommend();
  assert.deepEqual(result.candidates[0], { projectId: 11, score: 0.9, confidence: 'high', reasonCodes: ['history'] });
  assert.equal(result.ambiguity, true);
  await bind(10);
  assert.equal(read().projectId, 10);
  account.projects = [other];
  await next.overview('second', true, root);
  assert.deepEqual((await recommend()).candidates, []);
});

test('历史写入失败不会撤销已保存的绑定，超时无推荐', async (t) => {
  const { root, home, connect } = await fixture(t);
  const key = rootKeyOf(root);
  withStore(home, true, db => db.put('match_history', key, 'broken'));
  const service = connect();
  const saved = await service.bind('main', 11, null, root, { mode: 'directory', revision: null });
  assert.equal(saved.bindingSaved, true);
  assert.equal(withStore(home, false, db => db.get('match_history', key).value), 'broken');
  const history = createMatchHistory(home);
  assert.equal(await history.read(key), undefined);
  await assert.rejects(history.read(key, AbortSignal.abort()), { name: 'AbortError' });
  const row = { workspaceRoot: root, canonicalRoot: root, choice: { root: '.' }, epoch: new AbortController() };
  const result = await matchProjects(row, [shop], {}, undefined, 0);
  assert.deepEqual(result, { candidates: [], ambiguity: false });
});

test('相同仓库和包名的副本独立评分，不读取另一份目录历史', async (t) => {
  const { root, connect } = await fixture(t);
  const copy = join(root, '..', 'another', 'Shop_admin');
  await cp(root, copy, { recursive: true });
  const service = connect();
  const saved = await service.bind('first', 11, null, root, { mode: 'directory', revision: null });
  assert.equal(saved.bindingSaved, true);
  const { candidateId } = await service.overview('second', false, copy);
  const result = await service.recommend('second', copy, candidateId);
  assert.equal(result.selectedDefault, 10);
  assert.deepEqual(result.candidates.map((entry) => entry.projectId), [10]);
});

test('后台推荐期间切换账号，丢弃进行中的旧项目结果', async (t) => {
  const { root, account, connect } = await fixture(t);
  const service = connect();
  const { candidateId } = await service.overview('main', false, root);
  const pending = service.recommend('main', root, candidateId);
  account.token = 'second';
  assert.deepEqual((await pending).candidates, []);
});

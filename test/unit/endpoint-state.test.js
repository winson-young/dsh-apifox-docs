import assert from 'node:assert/strict';
import { test } from 'node:test';
import { project } from '../../lib/endpoint-state/projector.js';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';
import { describeCounts, summarize } from '../../lib/ledger.js';

const endpoint = (path, type = 'string') => ({
  id: `GET ${path}`, method: 'GET', path, confidence: 'certain',
  source: { file: 'app/Users.php', line: 12 }, params: [], responses: [{ status: '200', schema: { type } }],
});
const ledger = (initial = []) => ({
  meta: { initialized: true, initialIds: initial.map(({ id }) => id) },
  endpoints: Object.fromEntries(initial.map((item) => [item.id, fingerprintEndpoint(item)])),
  confirmations: {}, ignores: {}, attempts: {},
});

const states = ['unpublished', 'synced', 'added', 'modified', 'removed', 'failed', 'ignored', 'uncertain'];

function checkCounts(counts, expected, context) {
  const groups = Object.fromEntries(states.map((state) => [state, expected.filter((value) => value === state).length]));
  const changed = groups.added + groups.modified + groups.removed + groups.failed;
  const pending = groups.unpublished + changed;
  const metrics = { ...groups, total: expected.length, pending, changed, actionable: pending, safe: groups.added + groups.modified };
  assert.deepEqual(counts, metrics, context);
  const flat = describeCounts(counts);
  assert.deepEqual(flat.counts, metrics, context);
  assert.equal(flat.endpoints, expected.length, context);
  assert.equal(flat.observed, groups.unpublished, context);
  assert.equal(flat.publishable, groups.unpublished, context);
  assert.equal(flat.pending, pending, context);
}

function checkProjection(input, expected, context) {
  const { items, counts, byId } = project(input);
  assert.deepEqual(items.map(({ id }) => id).sort(), [...expected.keys()].sort(), context);
  assert.equal(byId.size, expected.size, context);
  for (const item of items) {
    assert.deepEqual([item.state, item.underlyingKind], expected.get(item.id), `${context}: ${item.id}`);
    assert.deepEqual(byId.get(item.id), item, `${context}: byId ${item.id}`);
  }
  checkCounts(counts, [...expected.values()].map(([state]) => state), context);
}

test('首次十项只确认四项，剩余六项不会与之后新增的一项重复计数', () => {
  const initial = Array.from({ length: 10 }, (_, index) => endpoint(`/users/${index}`));
  const baseline = ledger(initial);
  const scan = (currentScan) => project({ baseline, currentScan, completeness: true });
  const first = Array(10).fill('unpublished');
  checkCounts(scan(initial).counts, first, '首次扫描');
  checkCounts(scan([...initial, endpoint('/before')]).counts, [...first, 'unpublished'], '首次成功前新建');
  for (const item of initial.slice(0, 4)) baseline.confirmations[item.id] = fingerprintEndpoint(item);
  const partial = [...Array(4).fill('synced'), ...Array(6).fill('unpublished')];
  checkCounts(scan(initial).counts, partial, '部分成功');
  const extra = endpoint('/extra');
  const current = [...initial, extra];
  checkCounts(summarize(baseline, current), [...partial, 'added'], '新增只计入一次待处理');
  delete baseline.meta.initialIds;
  checkCounts(scan(current).counts, [...partial, 'added'], '缺少初始集合时回退到观测键');
  baseline.meta.initialIds = initial.map(({ id }) => id);
  baseline.endpoints[extra.id] = fingerprintEndpoint(extra);
  assert.equal(scan(current).byId.get(extra.id).state, 'added', '后续观测不能把新增改成首次未发布');
});

test('空扫描仍计入唯一已确认删除项，未确认消失不算删除，部分扫描保留受影响项', () => {
  const gone = endpoint('/gone');
  const local = endpoint('/local');
  const baseline = ledger([local]);
  baseline.confirmations[gone.id] = fingerprintEndpoint(gone);
  checkCounts(summarize(baseline, []), ['removed'], '仅有确认账本的删除');
  const missing = new Map([[gone.id, ['uncertain', 'none']], [local.id, ['uncertain', 'none']]]);
  checkProjection({ baseline, currentScan: [], completeness: false }, missing, '空的部分扫描');
  delete baseline.confirmations[gone.id];
  baseline.meta.hasPublished = true;
  const extra = endpoint('/after-deletion');
  checkProjection({ baseline, currentScan: [extra], completeness: true },
    new Map([[extra.id, ['added', 'added']]]), '最后一条确认已删除仍有发布历史');
});

test('修改后失败、忽略、解除忽略、再次编辑和成功重试依次按有效指纹恢复', () => {
  const original = endpoint('/retry');
  const { id } = original;
  const baseline = ledger([original]);
  baseline.confirmations[id] = fingerprintEndpoint(original);
  const check = (entry, state, kind) => checkProjection({ baseline, currentScan: [entry], completeness: true },
    new Map([[id, [state, kind]]]), state);
  check({ ...original, source: { file: 'app/Moved.php', line: 99 } }, 'synced', 'none');
  const edited = endpoint('/retry', 'integer');
  check(edited, 'modified', 'modified');
  const { fingerprint } = fingerprintEndpoint(edited);
  baseline.ignores[id] = { fingerprint };
  check(edited, 'ignored', 'modified');
  delete baseline.ignores[id];
  check(edited, 'modified', 'modified');
  baseline.attempts[id] = { fingerprint, code: 'SYNC_FAILED' };
  check(edited, 'failed', 'modified');
  baseline.ignores[id] = { fingerprint };
  check(edited, 'ignored', 'modified');
  check({ ...edited, confidence: 'uncertain' }, 'uncertain', 'none');
  delete baseline.ignores[id];
  check(edited, 'failed', 'modified');
  check(endpoint('/retry', 'boolean'), 'modified', 'modified');
  baseline.confirmations[id] = fingerprintEndpoint(edited);
  delete baseline.attempts[id];
  check(edited, 'synced', 'none');
});

test('忽略删除绑定最后确认的指纹，本地恢复同一契约后重新显示已同步', () => {
  const original = endpoint('/restored');
  const { id } = original;
  const baseline = ledger([endpoint(original.path, 'integer')]);
  baseline.confirmations[id] = fingerprintEndpoint(original);
  const fingerprint = `removed:${baseline.confirmations[id].fingerprint}`;
  baseline.ignores[id] = { fingerprint };
  const missing = project({ baseline, currentScan: [], completeness: true });
  checkCounts(missing.counts, ['ignored'], '删除已忽略');
  assert.equal(missing.byId.get(id).fingerprint, fingerprint);
  checkProjection({ baseline, currentScan: [original], completeness: true },
    new Map([[id, ['synced', 'none']]]), '恢复同一契约');
});

test('重复身份和远端不匹配各占一个待确认名额，优先于忽略或失败', () => {
  const first = endpoint('/duplicate');
  const second = endpoint('/conflict');
  const baseline = ledger([first, second]);
  const { fingerprint } = fingerprintEndpoint(second);
  baseline.attempts[second.id] = { fingerprint, code: 'REMOTE_MISMATCH' };
  baseline.ignores[second.id] = { fingerprint };
  const currentScan = [first, endpoint(first.path, 'integer'), second];
  const expected = new Map([[first.id, ['uncertain', 'none']], [second.id, ['uncertain', 'none']]]);
  checkProjection({ baseline, currentScan, completeness: true }, expected, '身份冲突');
});

// 每行依次给出账本关系、扫描结果、有效决定、预期主状态与底层变更。
// 直接从事实行读预期，指纹只用于组装投影器的输入。
const truthTable = [
  ['initial', 'same',    'none',    'unpublished', 'none'],
  ['initial', 'edited',  'none',    'unpublished', 'none'],
  ['initial', 'edited',  'failure', 'failed',      'added'],
  ['new',     'same',    'none',    'added',       'added'],
  ['new',     'same',    'review',  'added',       'added'],
  ['new',     'same',    'failure', 'failed',      'added'],
  ['new',     'same',    'ignore',  'ignored',     'added'],
  ['published', 'same',   'none',    'synced',    'none'],
  ['published', 'edited', 'none',    'modified',  'modified'],
  ['published', 'edited', 'failure', 'failed',    'modified'],
  ['published', 'edited', 'both',    'ignored',   'modified'],
  ['published', 'absent', 'none',    'removed',   'removed'],
  ['published', 'absent', 'ignore',  'ignored',   'removed'],
  ['published', 'absent', 'failure', 'failed',    'removed'],
  ['published', 'absent', 'both',    'ignored',   'removed'],
  ['published', 'ambiguous', 'both', 'uncertain', 'none'],
  ['new',       'ambiguous', 'none', 'uncertain', 'none'],
];

function checkFacts(rows, completeness, context, randomize = () => false) {
  const baseline = ledger();
  baseline.meta.hasPublished = true;
  const currentScan = [];
  const expected = new Map();
  for (const [index, [history, scan, decision, state, kind]] of rows.entries()) {
    const original = endpoint(`/items/${index}`);
    const { id } = original;
    const before = fingerprintEndpoint(original);
    const current = scan === 'edited' ? endpoint(original.path, 'integer') : { ...original };
    if (scan === 'ambiguous') current.confidence = 'uncertain';
    if (scan !== 'absent') currentScan.push(current);
    if (history === 'published') baseline.confirmations[id] = before;
    if (history === 'initial') baseline.meta.initialIds.push(id);
    if (history !== 'new' || randomize()) {
      baseline.endpoints[id] = randomize() ? fingerprintEndpoint(current) : before;
    }
    const fingerprint = scan === 'absent' ? `removed:${before.fingerprint}` : fingerprintEndpoint(current).fingerprint;
    if (decision === 'ignore' || decision === 'both') baseline.ignores[id] = { fingerprint };
    else if (randomize()) baseline.ignores[id] = { fingerprint: scan === 'absent' ? before.fingerprint : `removed:${fingerprint}` };
    if (decision === 'failure' || decision === 'both') baseline.attempts[id] = { fingerprint, code: 'SYNC_FAILED' };
    else if (decision === 'review') baseline.attempts[id] = { fingerprint, code: 'REVIEW_REQUIRED' };
    else if (randomize()) baseline.attempts[id] = { fingerprint: 'deadbeef', code: 'SYNC_FAILED' };
    expected.set(id, !completeness && scan === 'absent' ? ['uncertain', 'none'] : [state, kind]);
  }
  const input = { baseline, currentScan, completeness };
  const before = structuredClone(input);
  checkProjection(input, expected, context);
  assert.deepEqual(input, before, `${context}: 不改写事实`);
  checkProjection({ ...input, currentScan: [...currentScan].reverse() }, expected, `${context}: 反序`);
}

test('真值表覆盖八类主状态、忽略与失败优先级、删除指纹和不完整扫描', () => {
  checkFacts(truthTable, true, '完整扫描');
  checkFacts(truthTable, false, '部分扫描');
});

test('固定种子随机组合账本、扫描、过期决定，分类、索引和计数符合独立真值表', () => {
  let seed = 0xe4002026;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const coin = () => random() < 0.5;
  for (let run = 0; run < 100; run++) {
    const context = `run=${run} seed=${seed}`;
    const rows = Array.from({ length: Math.floor(random() * 25) }, () => truthTable[Math.floor(random() * truthTable.length)]);
    checkFacts(rows, coin(), context, coin);
  }
});

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { test } from 'node:test';
import { registerHost } from '../../lib/index.js';
import { scanProject } from '../../lib/scan.js';
import { formatScan } from '../../lib/scan-result.js';
import { resolveProjectRoot } from '../../lib/project-files.js';
import { withStore } from '../../lib/sqlite.js';

const workspace = fileURLToPath(new URL('../fixtures/', import.meta.url));
const fixtureRoot = (framework) => join(workspace, framework + '-basic');

async function tempHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'apifox-scan-test-'));
  t.after(() => rm(home, { force: true, recursive: true }));
  return home;
}

test('同路径有任一方法待确认时只算一个待确认接口，仍保留所有操作', async () => {
  const endpoints = ['GET /a', 'POST /a', 'PATCH /a', 'GET /b'].map((id, i) => ({ id,
    confidence: i === 1 || i === 2 ? 'uncertain' : 'certain' }));
  const result = await formatScan({ endpoints, diagnostics: [] });
  assert.deepEqual(result.summary, { total: 2, uncertain: 1, certain: 1, diagnostics: 0, operations: 4 });
  assert.equal(result.endpoints.length, 4);
});

test('长结果以 SQLite 保存完整扫描报告，工具摘要限制为 4 KiB', async (t) => {
  const storageHome = await tempHome(t);
  const endpoints = Array.from({ length: 35 }, (_, index) => ({
    id: 'GET /example/' + index,
    source: { file: 'config/route.php', line: index + 1, framework: 'webman' },
    confidence: 'uncertain', notes: ['使用运行时数据'.repeat(20)],
  }));
  const result = { adapter: 'php', framework: 'webman', complete: true, endpoints, diagnostics: [] };
  const view = await formatScan(result, { storageHome });
  assert.match(view.report.key, /^scan:/, view.exportWarning);
  assert.ok(Buffer.byteLength(JSON.stringify(view)) <= 4096);
  assert.equal(view.truncated, true);
  const raw = withStore(storageHome, false, store => store.get('reports', view.report.key).value);
  assert.deepEqual(JSON.parse(raw).endpoints, endpoints);
  assert.equal(view.summary.total, endpoints.length);
});

test('拒绝工作区内指向外部目录的链接以及格式损坏的 Composer 清单', async (t) => {
  const sandbox = await tempHome(t);
  const external = await tempHome(t);
  await symlink(external, join(sandbox, 'outside'), 'junction');
  await assert.rejects(resolveProjectRoot(sandbox, 'outside'), /实际位置超出/);
  await writeFile(join(sandbox, 'composer.json'), '{');
  const scan = await scanProject({ workspace: sandbox });
  assert.equal(scan.framework, null);
  assert.equal(scan.complete, false);
  assert.ok(scan.diagnostics.some(({ file }) => file === 'composer.json'));
});

function matches(actual, expected) {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false;
    const remaining = [...actual];
    return expected.every((item) => {
      const index = remaining.findIndex((value) => matches(value, item));
      if (index < 0) return false;
      remaining.splice(index, 1);
      return true;
    });
  }
  if (expected !== null && typeof expected === 'object') {
    return actual !== null && typeof actual === 'object'
      && Object.entries(expected).every(([key, value]) => Object.hasOwn(actual, key) && matches(actual[key], value));
  }
  return Object.is(actual, expected);
}

for (const framework of ['thinkphp', 'laravel', 'webman']) {
  test(framework + ' 测试项目满足接口查准率和覆盖率，并报告未知路由', async (t) => {
    const expected = JSON.parse(await readFile(join(fixtureRoot(framework), 'expected.json'), 'utf8'));
    const scan = await scanProject({ workspace, root: framework + '-basic' });
    assert.equal(scan.framework, expected.framework);
    assert.equal(scan.adapter, 'php');
    assert.ok(expected.endpoints.length > 0);
    assert.ok(scan.endpoints.length > 0, JSON.stringify(scan.diagnostics));
    const actual = new Map(scan.endpoints.map((endpoint) => [endpoint.id, endpoint]));
    assert.equal(actual.size, scan.endpoints.length);
    const unmatched = expected.endpoints.filter(({ id, checks }) => !matches(actual.get(id), checks));
    const written = expected.endpoints.length - unmatched.length;
    const unlisted = scan.endpoints.filter(({ id }) => !expected.endpoints.some((endpoint) => endpoint.id === id));
    const precision = written / scan.endpoints.length;
    const recall = written / expected.endpoints.length;
    t.diagnostic('查准率 ' + Math.round(precision * 100) + '%，覆盖率 ' + Math.round(recall * 100) + '%');
    const detail = JSON.stringify({ unmatched: unmatched.map(({ id, checks }) => ({ id, checks, actual: actual.get(id) })), unlisted: unlisted.map(({ id }) => id), diagnostics: scan.diagnostics });
    assert.ok(precision >= 0.9 && recall >= 0.9, detail);
    for (const endpoint of scan.endpoints.filter((entry) => entry.confidence === 'uncertain')) {
      assert.ok(endpoint.notes?.length, endpoint.id);
    }
    for (const { file, messageIncludes } of expected.uncertain) {
      assert.ok(scan.diagnostics.some((item) => item.file === file && item.confidence === 'uncertain'
        && typeof item.message === 'string' && item.message.length > 0 && Number.isInteger(item.line)
        && (!messageIncludes || [item.message, ...(item.notes ?? [])].some((message) => message.includes(messageIncludes)))), JSON.stringify(scan.diagnostics));
    }
    if (expected.uncertain.length) assert.equal(scan.complete, false);
    assert.deepEqual(await scanProject({ workspace, root: fixtureRoot(framework) }), scan);
  });
}

test('工具在当前会话目录扫描并拒绝越界、停用和取消', async (t) => {
  const registered = new Map();
  const ctx = { tools: { register: (tool) => registered.set(tool.name, tool) } };
  const agent = { session: { header: { cwd: fixtureRoot('webman') } } };
  const storageHome = await tempHome(t);
  registerHost(ctx, {}, { storageHome });
  const scan = registered.get('apifox_docs_scan');
  const value = await scan.execute({ full: true }, { agent });
  assert.equal(value.ok, true);
  assert.equal(value.framework, 'webman');
  assert.ok(Number.isInteger(value.summary.total));
  const report = registered.get('apifox_docs_report');
  let offset = 0, text = '';
  do {
    const page = await report.execute({ key: value.report.key, offset }, { agent });
    assert.ok(page.ok);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    text += page.text;
    offset = page.nextOffset;
  } while (offset !== undefined);
  assert.deepEqual(JSON.parse(text).summary, value.summary);
  assert.equal((await registered.get('apifox_docs_status').execute({}, { agent })).framework, 'webman');
  const outside = await scan.execute({ root: '..' }, { agent });
  assert.equal(outside.code, 'SCAN_FAILED');
  assert.match(outside.message, /工作区/);
  await assert.rejects(scan.execute({}, { agent, signal: AbortSignal.abort(new Error('扫描取消')) }), /扫描取消/);
  registerHost(ctx, { enabled: false }, { storageHome });
  assert.equal((await registered.get('apifox_docs_report').execute({ key: value.report.key }, { agent })).code, 'DISABLED');
  assert.equal((await registered.get('apifox_docs_scan').execute({}, { agent })).code, 'DISABLED');
});

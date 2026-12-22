import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { withStore } from '../../lib/sqlite.js';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { apply } from '../../lib/index.js';
import { resolvePreviewConfig } from '../../lib/config.js';
import { countFields, runPreview } from '../../lib/preview.js';
import { validateOpenApi } from '../../lib/openapi-validate.js';

const workspace = fileURLToPath(new URL('../fixtures/', import.meta.url));
const config = resolvePreviewConfig();
const execution = { agent: { session: { header: { cwd: workspace } } } };
const samples = [
  ['thinkphp', 'GET /v1/books/{id}', 'POST /v1/books'],
  ['laravel', 'GET /api/v1/publications/{publication}', 'POST /api/v1/publications'],
  ['webman', 'GET /v2/assets/{id}', 'POST /v2/assets'],
];

async function tempHome(t) {
  const directory = await mkdtemp(join(tmpdir(), 'apifox-preview-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return await realpath(directory);
}

for (const [framework, readId, createId] of samples) {
  test(framework + ' 的 OpenAPI 摘要与 SQLite 报告仅包含所选接口', async (t) => {
    const storageHome = await tempHome(t);
    const root = framework + '-basic';
    const request = { root, endpointIds: [createId, readId, readId] };
    const summary = await runPreview(request, config, execution, { storageHome });
    assert.equal(summary.ok, true, JSON.stringify(summary));
    assert.equal(summary.framework, framework);
    assert.equal(summary.openapi, '3.0.3');
    assert.equal(summary.summary.endpointCount, 2);
    assert.equal(summary.summary.pathCount, 2);
    assert.ok(summary.summary.fieldCount > 4);
    assert.equal(summary.title, JSON.parse(await readFile(join(workspace, root, 'composer.json'), 'utf8')).name);
    for (const key of ['document', 'content', 'file', 'report']) assert.equal(Object.hasOwn(summary, key), false);
    assert.deepEqual(await readdir(storageHome), []);
    const [file, second] = await Promise.all([
      runPreview({ ...request, output: 'sqlite', title: '验收项目', version: '2.0' }, config, execution, { storageHome }),
      runPreview({ ...request, output: 'sqlite', title: '验收项目', version: '2.0' }, config, execution, { storageHome }),
    ]);
    assert.equal(file.ok, true, JSON.stringify(file));
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.notEqual(file.report.key, second.report.key);
    assert.match(file.report.key, /^preview:/);
    assert.deepEqual(await readdir(dirname(file.report.database)), ['state.sqlite']);
    const getReport = key => withStore(storageHome, false, store => store.get('reports', key).value);
    const raw = getReport(file.report.key);
    assert.equal(raw, getReport(second.report.key));
    assert.equal(file.summary.byteSize, Buffer.byteLength(raw));
    const api = JSON.parse(raw);
    assert.doesNotMatch(raw, /x-dsh-/);
    assert.deepEqual(api.info, { title: '验收项目', version: '2.0' });
    const get = api.paths[readId.slice(4)].get;
    assert.equal(get.parameters.find(({ in: location }) => location === 'path').required, true);
    assert.ok(Object.values(get.responses).some((response) => response.content?.['application/json']));
    const post = api.paths[createId.slice(5)].post;
    assert.deepEqual(Object.keys(post.requestBody.content), ['multipart/form-data']);
    assert.equal(post.requestBody.content['multipart/form-data'].schema.type, 'object');
    assert.equal(Object.keys(api.paths).length, 2);
    assert.equal(validateOpenApi(api).valid, true);
    if (process.platform !== 'win32') assert.equal((await stat(file.report.database)).mode & 0o777, 0o600);
  });
}

test('字段数累加参数和组合响应中嵌套的 properties', () => {
  const nested = { anyOf: [
    { properties: { title: {} } },
    { items: { properties: { entries: { additionalProperties: { properties: { label: {} } } } } } },
  ] };
  const operation = {
    parameters: [{ name: 'id' }],
    responses: { 200: { content: { 'application/json': { schema: nested } } } },
  };
  assert.equal(countFields({ paths: { '/example': { get: operation } } }), 4);
});

test('预览允许不确定接口并限制超长错误输出', async () => {
  const base = { root: 'webman-basic' };
  const result = await runPreview({ ...base, endpointIds: ['POST /v2/fleet/metadata'] }, config, execution);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.uncertainEndpointIds, ['POST /v2/fleet/metadata']);
  assert.equal(result.summary.uncertainCount, 1);
  for (const ids of [[], [' ']]) {
    assert.equal((await runPreview({ ...base, endpointIds: ids }, config, execution)).code, 'INVALID_ENDPOINT_IDS');
  }
  const unknown = Array.from({ length: 700 }, (_, index) => 'GET /不存在/' + index);
  const invalid = await runPreview({ ...base, endpointIds: unknown }, config, execution);
  assert.equal(invalid.code, 'INVALID_ENDPOINT_IDS');
  assert.equal(invalid.unknownEndpointIds[0], unknown[0]);
  assert.equal(invalid.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(invalid)) <= 4096);
  const outside = await runPreview({ root: '..', endpointIds: ['GET /x'] }, config, execution);
  assert.equal(outside.code, 'SCAN_FAILED');
  await assert.rejects(runPreview({ ...base, endpointIds: ['GET /x'] }, config, {
    ...execution, signal: AbortSignal.abort(new Error('预览取消')),
  }), /预览取消/);
});

test('包含大量 JSON 转义字符的元数据仍符合摘要上限', async (t) => {
  const metadata = String.fromCharCode(0).repeat(512);
  const storageHome = await tempHome(t);
  const preview = await runPreview({
    root: 'webman-basic', endpointIds: ['GET /v2/assets'], output: 'sqlite', title: metadata, version: metadata,
  }, config, execution, { storageHome });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(preview)) <= 4096);
  const document = JSON.parse(withStore(storageHome, false, store => store.get('reports', preview.report.key).value));
  assert.deepEqual(document.info, { title: metadata, version: metadata });
});

test('宿主预览工具使用调用者目录且无需读取访问令牌', async () => {
  const registered = new Map();
  const ctx = { tools: { register: (tool) => registered.set(tool.name, tool) } };
  apply(ctx, { accessToken: { get() { throw new Error('预览读了令牌'); } } });
  const preview = registered.get('apifox_docs_preview');
  const result = await preview.execute({ root: 'webman-basic', endpointIds: ['GET /v2/assets'] }, execution);
  assert.equal(result.ok, true, JSON.stringify(result));
  apply(ctx, { enabled: false });
  assert.equal((await registered.get('apifox_docs_preview').execute({ endpointIds: ['GET /x'] }, execution)).code, 'DISABLED');
});

test('拒绝导出至经 Windows junction 或目录符号链接指向的外部位置', async (t) => {
  const storageHome = await tempHome(t);
  const outside = await tempHome(t);
  await mkdir(join(storageHome, '.dsh'));
  await symlink(outside, join(storageHome, '.dsh', 'apifox-docs'), 'junction');
  const result = await runPreview({ root: 'webman-basic', output: 'sqlite', endpointIds: ['GET /v2/assets'] }, config, execution, { storageHome });
  assert.equal(result.code, 'WRITE_FAILED');
  assert.deepEqual(await readdir(outside), []);
});

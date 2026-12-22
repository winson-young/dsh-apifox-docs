import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { diffEndpoints } from '../../lib/diff.js';
import { snapshot } from '../../lib/ledger.js';
import { compareLocal } from '../../lib/local-changes/compare.js';
import { noticeFacts } from '../../lib/notifications/coordinator.js';
import { scanProject } from '../../lib/scan.js';

const key = 'GET /apps/vehiclekey/list';
const paging = ['page', 'page_size'];
const newFields = ['vin', 'key_pn', 'key_type', 'key_software_id', 'remote_button_functions', 'status'];
const groups = [
  { list: 'GET /apps/vehicleconfig/list', download: 'GET /apps/vehicleconfig/export', field: 'model' },
  { list: 'GET /apps/log/tirepressureactivationprogramrecordlist',
    download: 'GET /apps/log/exporttirepressureactivationprogramrecord', field: 'device_sn' },
];

async function project(t) {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-webman-change-'));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const workspace = join(storageHome, 'project');
  async function scan(version) {
    if (version) await cp(new URL(`../fixtures/webman-change/${version}/`, import.meta.url), workspace, { recursive: true });
    const result = await scanProject({ workspace, storageHome, incremental: true });
    assert.equal(result.framework, 'webman');
    assert.equal(result.complete, true, JSON.stringify(result.diagnostics));
    return new Map(result.endpoints.map(endpoint => [endpoint.id, endpoint]));
  }
  return { workspace, scan };
}

function checkQuery(endpoints, id, fields) {
  const endpoint = endpoints.get(id);
  assert.ok(endpoint, id);
  assert.deepEqual(endpoint.params.map(p => `${p.in}.${p.name}`).sort(), fields.map(name => `query.${name}`).sort(), id);
  return endpoint;
}

// 修复前同目录重放 A → B：1 条待首次发布、4 条待确认，日常差异 0，通知签名为空。
test('Webman 钥匙列表从 3 项变到 9 项与新增导出先归首发，确认旧版本后分别计入修改与新增', async t => {
  const { scan } = await project(t);
  const a = await scan('A');
  assert.equal(a.size, 3);
  checkQuery(a, key, [...paging, 'ecu_pn']);
  for (const { list, field } of groups) checkQuery(a, list, [...paging, field]);
  for (const endpoint of a.values()) assert.equal(endpoint.confidence, 'certain', endpoint.id);
  const baseline = {
    meta: { initialized: true, initialIds: [...a.keys()], hasPublished: false },
    endpoints: Object.fromEntries([...a].map(([id, endpoint]) => [id, snapshot(endpoint)])),
    confirmations: {}, ignores: {}, attempts: {},
  };
  const b = await scan('B');
  assert.equal(b.size, 5);
  checkQuery(b, key, [...paging, 'ecu_pn', ...newFields]);
  const daily = diffEndpoints([...b.values()], baseline);
  assert.equal(daily.projection.byId.get(key).state, 'unpublished');
  for (const { list, download } of groups) {
    assert.equal(daily.projection.byId.get(list).state, 'unpublished', list);
    assert.equal(daily.projection.byId.get(download).state, 'unpublished', download);
  }
  assert.deepEqual(daily.changes, []);
  assert.equal(noticeFacts(daily).signature, null);

  baseline.meta.hasPublished = true;
  baseline.confirmations[key] = baseline.endpoints[key];
  const confirmed = diffEndpoints([...b.values()], baseline);
  const expected = [[key, 'modified'], ...groups.map(({ download }) => [download, 'added'])];
  assert.deepEqual(confirmed.changes.map(({ id, kind }) => [id, kind]).sort(), expected.sort());
  const modified = confirmed.changes.find(({ id }) => id === key);
  assert.deepEqual(modified.reasons.toSorted(), newFields.map(name => `请求参数变更：新增 query.${name}`).sort());
});

test('Webman 两组列表和导出共享完整筛选条件，导出不带分页且不臆测文件响应', async t => {
  const { scan } = await project(t);
  const b = await scan('B');
  for (const { list, download, field } of groups) {
    const filters = [field, 'start_time', 'end_time'];
    const page = checkQuery(b, list, [...paging, ...filters]);
    const file = checkQuery(b, download, filters);
    assert.equal(page.confidence, 'certain', list);
    assert.equal(page.completeness.params, 'complete', list);
    assert.equal(page.completeness.responses, 'complete', list);
    assert.equal(file.confidence, 'uncertain', download);
    assert.equal(file.completeness.params, 'complete', download);
    assert.equal(file.completeness.responses, 'unknown', download);
    assert.deepEqual(file.responses, [], download);
  }
});

test('Webman 增量重扫只改一个公共方法，受影响的列表和导出同步更新且不串到另一组', async t => {
  const { workspace, scan } = await project(t);
  const before = await scan('B');
  const controller = join(workspace, 'app/controller/VehicleConfigController.php');
  const source = await readFile(controller, 'utf8');
  await writeFile(controller, source.replace("'model' =>", "'vehicle_model' =>"));
  const after = await scan();
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  const changed = [...after].filter(([id, endpoint]) => snapshot(endpoint).fingerprint !== snapshot(before.get(id)).fingerprint);
  const { list, download } = groups[0];
  assert.deepEqual(changed.map(([id]) => id).sort(), [download, list].sort());
  const filters = ['vehicle_model', 'start_time', 'end_time'];
  checkQuery(after, list, [...paging, ...filters]);
  checkQuery(after, download, filters);
});

test('Webman 把内联校验提取为相同的公共规则，日常与本地均保持静默', async t => {
  const { workspace, scan } = await project(t);
  const before = await scan('A');
  const controller = join(workspace, 'app/controller/VehicleConfigController.php');
  const source = await readFile(controller, 'utf8');
  const rule = "'model' => v::optional(v::stringType()),";
  assert.ok(source.includes(rule));
  const refactored = source.replace(rule, '').replace(']);', '] + self::filterRules());')
    .replace('public function list', `private static function filterRules(): array { return [${rule}]; }\n\n    public function list`);
  await writeFile(controller, refactored);
  const after = await scan();
  const { list } = groups[0];
  const row = checkQuery(after, list, [...paging, 'model']);
  assert.equal(row.confidence, 'certain');
  assert.equal(snapshot(row).fingerprint, snapshot(before.get(list)).fingerprint);
  const initial = compareLocal(null, [...before.values()]);
  const next = compareLocal(initial, [...after.values()], { epoch: 2 });
  assert.deepEqual(next.pending, {});
});

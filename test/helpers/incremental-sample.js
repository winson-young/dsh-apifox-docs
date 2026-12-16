import assert from 'node:assert/strict';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { diffEndpoints } from '../../lib/diff.js';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';

export const controllerFile = (i) => `app/Http/Controllers/Item${i}Controller.php`;
export const requestFile = (i) => `app/Http/Requests/Item${i}Request.php`;

// 每个接口使用独立表单类，后三分之一继承公共校验规则。
export async function createSample(workspace, count = 300, phpFiles = 1000) {
  const extra = phpFiles - count * 2 - 3; // API 路由、bootstrap、公共请求基类
  assert(extra >= 0);
  for (const dir of ['app/Http/Controllers', 'app/Http/Requests', 'app/Models', 'routes', 'bootstrap']) {
    await mkdir(join(workspace, dir), { recursive: true });
  }
  for (const file of ['composer.json', 'bootstrap/app.php']) {
    await copyFile(new URL(`../fixtures/laravel-basic/${file}`, import.meta.url), join(workspace, file));
  }
  const save = (file, ...lines) => writeFile(join(workspace, file), ['<?php', ...lines, ''].join('\n'));
  const controller = (i, revision) => save(controllerFile(i),
    'namespace App\\Http\\Controllers;',
    `use App\\Http\\Requests\\Item${i}Request;`,
    `class Item${i}Controller {`,
    `    public function store(Item${i}Request $request) {`,
    `        return response()->json(['data' => [['id' => ${i},`,
    `            'details' => ['owner' => ['profile' => ['field_${revision}' => true]]]]]], 201);`,
    '    }',
    '}');
  const rules = (revision) => `public function rules(): array { return ['title_${revision}' => 'required|string', 'amount' => 'integer']; }`;
  const base = (revision) => save('app/Http/Requests/SharedRequest.php',
    'namespace App\\Http\\Requests;',
    'use Illuminate\\Foundation\\Http\\FormRequest;',
    `class SharedRequest extends FormRequest { ${rules(revision)} }`);
  const request = (i, revision) => save(requestFile(i),
    'namespace App\\Http\\Requests;',
    `class Item${i}Request extends SharedRequest { ${i < count * 2 / 3 ? rules(revision) : ''} }`);
  const route = (i, path) => `Route::post('${path}', [\\App\\Http\\Controllers\\Item${i}Controller::class, 'store']);`;
  const routes = (added = false) => save('routes/api.php',
    'use Illuminate\\Support\\Facades\\Route;',
    ...Array.from({ length: count }, (_, i) => route(i, `items/${i}`)),
    ...(added ? [route(0, 'new-item')] : []));
  const checkout = async (revision) => {
    // 模拟分支切换的批量替换，不要求 git，也不操作真实工作树。
    for (let i = 0; i < count; i += 4) await controller(i, `branch_${revision}`);
    for (let i = 0; i < count / 2; i += 3) await request(i, `branch_${revision}`);
  };
  await base(0);
  await routes();
  for (let i = 0; i < count; i++) {
    await controller(i, 0);
    await request(i, 0);
  }
  for (let i = 0; i < extra; i++) {
    await save(`app/Models/Model${i}.php`, 'namespace App\\Models;', `class Model${i} { public int $id; }`);
  }
  return { controller, base, request, routes, checkout };
}

// 以上一步独立全量结果模拟已确认的基准，避免空基准把本应修改的接口全部归入未发布。
export function compareScans(actual, expected, previous) {
  const { metrics: incrementalMetrics, ...incremental } = actual;
  const { metrics: fullMetrics, ...full } = expected;
  const confirmations = Object.fromEntries((previous?.endpoints ?? []).map((endpoint) =>
    [endpoint.id, fingerprintEndpoint(endpoint)]));
  const compare = (scan) => diffEndpoints(scan.endpoints, { confirmations, meta: { hasPublished: true } },
    { complete: scan.complete, includeUncertain: true });
  const left = compare(incremental);
  const right = compare(full);
  const a = left.projection.byId;
  const b = right.projection.byId;
  const ids = [...new Set([...a.keys(), ...b.keys()])];
  const contractDiffs = ids.filter((id) => !isDeepStrictEqual(a.get(id)?.contract, b.get(id)?.contract));
  const fingerprintDiffs = ids.filter((id) => a.get(id)?.fingerprint !== b.get(id)?.fingerprint);
  assert.deepEqual(contractDiffs, [], '契约差异');
  assert.deepEqual(fingerprintDiffs, [], '指纹差异');
  assert.deepEqual(left.summary, right.summary);
  // 同时校验排序、来源、置信度、诊断、完整性等不进入指纹的字段。
  assert.deepEqual(incremental, full);
  return { contractDiffs: contractDiffs.length, fingerprintDiffs: fingerprintDiffs.length, summary: right.summary };
}

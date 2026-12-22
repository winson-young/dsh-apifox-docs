import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { scanProject } from '../../lib/scan.js';

test('Webman 校验结果写回同一变量时，热缓存与全量扫描保留相同的查询参数和请求体', async t => {
  const storageHome = await mkdtemp(join(tmpdir(), 'apifox-offset-'));
  t.after(() => rm(storageHome, { recursive: true, force: true }));
  const workspace = join(storageHome, 'webman');
  await mkdir(join(workspace, 'config'), { recursive: true });
  await mkdir(join(workspace, 'app/controller'), { recursive: true });
  await writeFile(join(workspace, 'composer.json'), JSON.stringify({ require: { 'workerman/webman-framework': '^2.1' } }));
  await writeFile(join(workspace, 'config/route.php'), String.raw`<?php
    use Webman\Route;
    use app\controller\ItemController;
    Route::disableDefaultRoute();
    Route::post('/items', [ItemController::class, 'store']);`);
  await writeFile(join(workspace, 'app/controller/ItemController.php'), String.raw`<?php
    namespace app\controller;
    use app\common\BaseValidator;
    class ItemController {
      public function store(\support\Request $request) {
        $input = $request->get();
        $input = BaseValidator::validate($input, ['page' => 'required|integer']);
        $input = $request->post();
        $input = BaseValidator::validate($input, ['name' => 'required|string']);
        return json(['ok' => true]);
      }
    }`);

  const scan = incremental => scanProject({ workspace, storageHome, incremental });
  const full = await scan();
  assert.deepEqual(full.endpoints.map(e => e.id), ['POST /items']);
  const [item] = full.endpoints;
  assert.deepEqual(item.params, [{ in: 'query', name: 'page', required: true, schema: { type: 'integer' } }]);
  assert.deepEqual(item.requestBody.schema.properties, { name: { type: 'string' } });
  assert.deepEqual(item.requestBody.schema.required, ['name']);

  const { metrics: cold, ...initial } = await scan(true);
  assert.equal(cold.parsedFiles, 2);
  assert.equal(cold.cacheHits, 0);
  assert.deepEqual(initial, full);
  const { metrics: hot, ...cached } = await scan(true);
  assert.equal(hot.cacheHits, 2);
  assert.equal(hot.parsedFiles, 0);
  assert.deepEqual(cached, full);
  const { metrics: shadow, ...checked } = await scan('shadow');
  assert.equal(shadow.cacheHits, 2);
  assert.equal(shadow.shadowMatch, true);
  assert.deepEqual(checked, full);
});

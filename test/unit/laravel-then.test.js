import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Engine from 'php-parser';
import { phpAdapter } from '../../lib/adapters/php/index.js';
import { collectRoutes } from '../../lib/adapters/php/routes.js';
import { diffEndpoints } from '../../lib/diff.js';
import { fingerprintEndpoint } from '../../lib/fingerprint.js';

const bootstrap = 'bootstrap/app.php';
const hooks = 'routes/hooks.php';
const route = "Route::post('received', [Hook::class, 'handle']);";
const app = (args) => String.raw`<?php
use Illuminate\Support\Facades\Route as Router;
return Application::configure()->withRouting(${args})->create();`;

function collect(args) {
  const parser = new Engine({ ast: { withPositions: true } });
  const files = {
    [bootstrap]: app(args), [hooks]: '<?php ' + route,
    'routes/api.php': "<?php Route::get('users', User::class);",
    'routes/web.php': "<?php Route::get('unused', Home::class);",
  };
  const sources = new Map(Object.entries(files).map(([file, text]) => [file, { ast: parser.parseCode(text, file) }]));
  const { routes, diagnostics } = collectRoutes({ framework: 'laravel', sources });
  return { routes, diagnostics, ids: routes.map(({ id }) => id).sort() };
}

test('Laravel then 在默认入口之外挂载静态路由文件，保留各自前缀和来源', () => {
  const { ids, diagnostics, routes } = collect(`api: __DIR__ . '/../routes/api.php', apiPrefix: 'v2',
    then: function () { Route::prefix('hooks')->middleware('web')->group(base_path('routes/hooks.php')); }`);
  assert.deepEqual(ids, ['GET /v2/users', 'POST /hooks/received']);
  assert.deepEqual(diagnostics, []);
  assert.equal(routes.find(({ method }) => method === 'POST').file, hooks);
});

test('Laravel then 支持别名、嵌套分组、内联路由和箭头函数', () => {
  const { ids, diagnostics } = collect(`then: static function () {
    Router::group(['prefix' => 'tenant'], function () {
      Router::get('ping', Ping::class);
      Router::prefix('v1')->group(__DIR__ . '/../routes/hooks.php');
    });
  }`);
  assert.deepEqual(ids, ['GET /tenant/ping', 'POST /tenant/v1/received']);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(collect(`then: fn() => Router::post('new', Store::class)`).ids, ['POST /new']);
  assert.deepEqual(collect(`null, null, null, null, null, null, null, 'api', fn() => Router::get('status', Ping::class)`).ids, ['GET /status']);
  assert.deepEqual(collect('then: null').diagnostics, []);
  const included = collect(`then: function () {
    Router::prefix('signals')->group(function () { require dirname(__DIR__) . '/routes/hooks.php'; });
  }`);
  assert.deepEqual(included.ids, ['POST /signals/received']);
  assert.deepEqual(included.diagnostics, []);
});

test('Laravel then 动态注册、未加载文件及重复挂载不猜测路径，保留独立静态入口', () => {
  for (const then of [
    '$registrar', 'fn() => loadRoutes()',
    `function () { if ($enabled) Router::prefix('hooks')->group(base_path('routes/hooks.php')); }`,
    `function () { Router::prefix($prefix)->group(base_path('routes/hooks.php')); }`,
    `function () { Router::middleware('web')->group($file); }`,
    `function () { Router::$prefix('x')->group(base_path('routes/hooks.php')); }`,
    `function () { Router::prefix('x')->group(base_path('../routes/hooks.php')); }`,
    `function () { Router::prefix('x')->group('/routes/hooks.php'); }`,
    `function () { Router::prefix($prefix)->group(function () { require base_path('routes/hooks.php'); }); }`,
    `function () { Router::prefix('x')->group(base_path('routes/missing.php')); }`,
    `function () { Router::group([], base_path('routes/hooks.php')); Router::prefix('x')->group(base_path('routes/hooks.php')); }`,
    `function () { Router::prefix('hooks')->group(function () { require $file; }); }`,
  ]) {
    const { ids, diagnostics } = collect(`api: base_path('routes/api.php'), then: ${then}`);
    assert.deepEqual(ids, ['GET /api/users'], then);
    assert.ok(diagnostics.some((item) => item.file === bootstrap && item.level === 'warn' && item.confidence === 'uncertain'), then);
  }
  const custom = collect(`using: $register, api: base_path('routes/api.php'), then: fn() => Router::get('x', X::class)`);
  assert.deepEqual(custom.ids, []);
  assert.match(custom.diagnostics[0].message, /using/);
  const repeated = collect(`web: base_path('routes/hooks.php'), then: fn() => Router::prefix('x')->group(base_path('routes/hooks.php'))`);
  assert.deepEqual(repeated.ids, []);
  assert.ok(repeated.diagnostics.length);
});

test('Laravel then 从静态变成动态后标记扫描不完整，不将已确认接口误报为删除', async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), 'laravel-then-'));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await mkdir(join(projectRoot, 'bootstrap'));
  await mkdir(join(projectRoot, 'routes'));
  await writeFile(join(projectRoot, hooks), '<?php ' + route);
  await writeFile(join(projectRoot, 'Hook.php'), `<?php class Hook { public function handle() { return response()->json(['ok' => true]); } }`);
  const scan = async (then) => {
    await writeFile(join(projectRoot, bootstrap), app('then: ' + then));
    return phpAdapter.scan({ projectRoot }, { framework: 'laravel', paths: [hooks, bootstrap, 'Hook.php'], complete: true, diagnostics: [] });
  };
  const before = await scan(`fn() => Router::prefix('hooks')->group(base_path('routes/hooks.php'))`);
  assert.equal(before.complete, true);
  const [endpoint] = before.endpoints;
  assert.equal(endpoint?.id, 'POST /hooks/received');
  assert.equal(endpoint.confidence, 'certain');
  const after = await scan(`function () { registerHooks(); }`);
  assert.equal(after.sourceComplete, true);
  assert.equal(after.complete, false);
  const entries = { [endpoint.id]: { ...fingerprintEndpoint(endpoint), confidence: endpoint.confidence, source: endpoint.source } };
  const baseline = { endpoints: entries, confirmations: entries, ignores: {}, attempts: {} };
  const result = diffEndpoints(after.endpoints, baseline, { complete: after.complete, includeUncertain: true });
  assert.equal(result.summary.removed, 0);
  assert.equal(result.changes[0].reasonCode, 'INCOMPLETE_SCAN');
});

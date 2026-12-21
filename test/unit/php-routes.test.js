import assert from 'node:assert/strict';
import test from 'node:test';
import Engine from 'php-parser';
import { collectRoutes } from '../../lib/adapters/php/routes.js';
import { normalizeRoutePath } from '../../lib/normalize.js';

const parser = new Engine({ parser: { extractDoc: true }, ast: { withPositions: true } });
const php = (text, file) => ({ text, ast: parser.parseCode('<?php\n' + text, file) });
const collect = (framework, files, config) => collectRoutes({
  framework, config,
  sources: new Map(Object.entries(files).map(([file, text]) => [file, php(text, file)])),
});
const ids = ({ routes }) => routes.map(({ id }) => id).sort();

test('normalizes Laravel, ThinkPHP and webman parameter syntax and preserves optionality', () => {
  const templates = [
    ['/user/:id(\\d+)?/', '/user/{id}', false],
    ['/user/<id>', '/user/{id}', true],
    ['/user/<id?>', '/user/{id}', false],
    ['user/{id?}', '/user/{id}', false],
    ['/user/{id:[0-9]{1,4}}', '/user/{id}', true],
    ['/user[/{id:[0-9]{1,4}}]', '/user/{id}', false],
    ['/user/[:id]', '/user/{id}', false],
    ['/user-{id:foo[}]}', '/user-{id}', true],
  ];
  for (const [raw, path, required] of templates) {
    assert.deepEqual(normalizeRoutePath(raw), { path, params: [{ in: 'path', name: 'id', required, schema: {} }] }, raw);
  }
  assert.deepEqual(normalizeRoutePath(''), { path: '/', params: [] });
  for (const bad of ['/user/{id', '/user/{id}/{id}', '/user[/literal]', '/user?limit=2', null]) {
    assert.deepEqual(normalizeRoutePath(bad), { path: null, params: [] });
  }
});

test('ThinkPHP handles group prefixes, rule methods, resource actions and string controllers', () => {
  const result = collect('thinkphp', {
    'route/route.php': String.raw`
      use think\facade\Route as Router;
      Router::group('api', function () {
          Router::get('user/:id', 'api/User/read')->name('read');
          Router::rule('both','api/User/read','GET|POST');
          Router::resource('articles', 'api/Article')->except(['create','edit']);
      });
      Router::get($dynamic, 'User/index');
      Router::group($prefix, function () { Router::get('inside', 'User/index'); });
      if ($feature) Router::post('feature', 'User/index');
      Router::miss('User/index');
    `,
  });
  assert.deepEqual(ids(result), [
    'DELETE /api/articles/{id}', 'GET /api/articles', 'GET /api/articles/{id}', 'GET /api/both',
    'GET /api/user/{id}', 'POST /api/articles', 'POST /api/both', 'PUT /api/articles/{id}',
  ]);
  assert.deepEqual(result.routes[0].target, { className: 'api/User', method: 'read' });
  assert.equal(result.routes[0].rawPath, '/api/user/:id');
  assert.equal(result.routes[0].file, 'route/route.php');
  assert.ok(result.routes[0].line > 1);
  assert.equal(result.diagnostics.length, 5);
  assert.ok(result.diagnostics.every(({ confidence, file, level, message, notes }) =>
    confidence === 'uncertain' && file === 'route/route.php' && level === 'warn' && message === notes[0]));
});

test('ThinkPHP respects mandatory explicit routing and statically mapped applications', () => {
  const files = {
    'app/admin/controller/UserInfo.php': String.raw`namespace app\admin\controller; class UserInfo {
      public function view() {} protected function internal() {} public function __call() {} }`,
    'config/app.php': `return ['app_map' => ['office' => 'admin']];`,
  };
  assert.equal(collect('thinkphp', files, { thinkMultiApp: true }).routes.find((route) => route.method === 'GET')?.path, '/office/user_info/view');
  assert.equal(collect('thinkphp', {
    ...files, 'app/admin/config/route.php': `return ['url_route_must' => true];`,
  }, { thinkMultiApp: true }).routes.length, 0);
  const dynamic = collect('thinkphp', { ...files, 'config/route.php': `return ['url_route_must' => env('routes')];` }, { thinkMultiApp: true });
  assert.equal(dynamic.routes.length, 0);
  assert.ok(dynamic.diagnostics.length);
});

test('Laravel bootstrap routing uses verified prefixes and resolves PHP groups and aliases', () => {
  const result = collect('laravel', {
    'bootstrap/app.php': `return Application::configure()->withRouting(web: __DIR__ . '/../routes/web.php', api: base_path('routes/api.php'), apiPrefix: 'v2')->create();`,
    'routes/api.php': String.raw`
      namespace Acme;
      use Illuminate\Support\Facades\Route as Router;
      use Project\Http\{UserController as Users, OrderController};
      Router::middleware('auth')->prefix('accounts')->controller(Users::class)->group(function () {
        Router::match(['GET','POST'], '{user?}', 'show');
        Router::get('local', [LocalController::class, 'read']);
      });
      Router::apiResource('orders', OrderController::class)->only('show','update');
      Router::apiResource('accounts.orders', OrderController::class)->parameters(['orders'=>'purchase'])->only('show');
      Router::get('callback', fn() => 'ok');
    `,
    'routes/web.php': String.raw`Route::get('/', [\App\Controllers\Page::class, 'index']);`,
  });
  assert.deepEqual(ids(result), [
    'GET /', 'GET /v2/accounts/local', 'GET /v2/accounts/{account}/orders/{purchase}', 'GET /v2/accounts/{user}', 'GET /v2/callback',
    'GET /v2/orders/{order}', 'PATCH /v2/orders/{order}', 'POST /v2/accounts/{user}', 'PUT /v2/orders/{order}',
  ]);
  assert.deepEqual(result.routes[0].target, { className: 'Project\\Http\\UserController', method: 'show' });
  assert.equal(result.routes.find((route) => route.path.endsWith('/local')).target.className, 'Acme\\LocalController');
  assert.equal(result.routes.find((route) => route.path === '/').target.className, 'App\\Controllers\\Page');
  assert.equal(result.routes.find((route) => route.path.endsWith('/callback')).handler.kind, 'arrowfunc');
  assert.deepEqual(result.diagnostics, []);
});

test('Laravel API paths require a proven mount and support the standard RouteServiceProvider registration', () => {
  const files = { 'routes/api.php': `Route::get('/things', fn() => null);` };
  const missing = collect('laravel', files);
  assert.deepEqual(missing.routes, []);
  assert.match(missing.diagnostics[0].notes[0], /前缀/);
  const provided = collect('laravel', {
    ...files, 'app/Providers/RouteServiceProvider.php': String.raw`namespace App\Providers;
      use Illuminate\Support\Facades\Route;
      class RouteServiceProvider { public function boot() { $this->routes(function () {
        Route::middleware('api')->prefix('api')->group(base_path('routes/api.php'));
      }); } }`,
  });
  assert.deepEqual(ids(provided), ['GET /api/things']);
  const conditionalProvider = collect('laravel', {
    ...files, 'app/Providers/RouteServiceProvider.php': `class RouteServiceProvider { public function boot() {
      if ($flag) Route::prefix('private')->group(base_path('routes/api.php'));
    } }`,
  });
  assert.deepEqual(conditionalProvider.routes, []);
  assert.equal(conditionalProvider.diagnostics.length, 1);
  const dynamic = collect('laravel', {
    ...files, 'bootstrap/app.php': `return Application::configure()->withRouting(api: __DIR__ . '/../routes/api.php', apiPrefix: config('api.prefix'))->create();`,
  });
  assert.equal(dynamic.routes.length, 0);
  assert.ok(dynamic.diagnostics.length);
});

test('webman handles config route groups, method lists and global suppression of default routes', () => {
  const result = collect('webman', {
    'config/route.php': String.raw`
      use Webman\Route as Router;
      use app\controller\UserController;
      Router::group('/api', function () {
        Router::add(['GET','PATCH'], '/users[/{id:[0-9]{2}}]', [UserController::class, 'read']);
      })->middleware(Auth::class);
      Router::disableDefaultRoute();
    `,
    'app/controller/UserController.php': String.raw`namespace app\controller; class UserController { public function read() {} }`,
  }, { frameworkVersion: '^2.2' });
  assert.deepEqual(ids(result), ['GET /api/users/{id}', 'PATCH /api/users/{id}']);
  for (const route of result.routes) {
    assert.equal(route.path, '/api/users/{id}');
    assert.equal(route.rawPath, '/api/users[/{id:[0-9]{2}}]');
    assert.deepEqual(route.params, [{ in: 'path', name: 'id', required: false, schema: {} }]);
  }
  assert.equal(result.routes[0].target.className, 'app\\controller\\UserController');
  assert.deepEqual(result.diagnostics, []);
});

test('Webman fallback registers no endpoint and does not hide adjacent routes', () => {
  const result = collect('webman', {
    'config/route.php': String.raw`
      use Webman\Route as Router;
      Router::get('/before', fn() => 'before');
      Router::fallback(function () { throw new RouteNotFoundException(); });
      Router::Fallback(fn() => '404', 'shop');
      Router::post('/after', fn() => 'after');
    `,
  });
  assert.deepEqual(ids(result), ['GET /before', 'POST /after']);
  assert.deepEqual(result.diagnostics, []);
});

test('Webman fallback exemption is limited to a direct static registration', () => {
  for (const code of ['Route::$fallback($handler);', 'Route::fallback();',
    'Route::fallback($handler)->unknown();', 'Route::unknown($handler);', 'Route::get($path, $handler);']) {
    const result = collect('webman', { 'config/route.php': 'Route::fallback(fn() => 404); ' + code });
    assert.equal(result.diagnostics.length, 1, code);
    assert.deepEqual(result.routes, []);
  }
  const laravel = collect('laravel', { 'routes/api.php': 'Route::fallback(fn() => 404);' });
  assert.equal(laravel.diagnostics.length, 1);
});

test('webman recognizes official attribute groups, default method restrictions and resource app paths', () => {
  const files = {
    'config/app.php': `return ['controller_suffix' => 'Controller'];`,
    'app/admin/controller/UsersController.php': String.raw`
      namespace app\admin\controller;
      use support\annotation\route\{Route as Endpoint, RouteGroup, Get, Post, DisableDefaultRoute};
      #[RouteGroup('/v2')]
      class UsersController {
        #[Get('/people/{id}')]
        #[Endpoint(path: '/people', methods: ['POST','PATCH'])]
        #[DisableDefaultRoute]
        public function show() {}
        #[Post]
        public function edit() {}
        private function hidden() {}
      }
    `,
  };
  assert.deepEqual(ids(collect('webman', files, { frameworkVersion: '^2.2 || ^3' })), [
    'GET /v2/people/{id}', 'PATCH /v2/people', 'POST /admin/users/edit', 'POST /v2/people',
  ]);
  const uncertain = collect('webman', files, { frameworkVersion: '^2.1' });
  assert.deepEqual(uncertain.routes, []);
  assert.ok(uncertain.diagnostics.length);
});

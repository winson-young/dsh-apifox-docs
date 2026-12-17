import assert from 'node:assert/strict';
import test from 'node:test';
import Engine from 'php-parser';
import { createControllerIndex } from '../../lib/adapters/php/controller.js';

const parser = new Engine({ parser: { extractDoc: true }, ast: { withPositions: true } });
function index(files) {
  return createControllerIndex(new Map(Object.entries(files).map(([file, source]) => {
    const text = '<?php\n' + source;
    return [file, { text, ast: parser.parseCode(text, file) }];
  })));
}
const route = (className, method = 'POST') => ({ method, path: '/test/{id}', file: 'routes.php', line: 1, target: { className, method: 'run' } });
const path = { in: 'path', name: 'id', required: true, schema: {} };

test('定位全名并从注释和签名补足路径，保留明确的查询、头部和 Cookie', () => {
  const api = index({ 'demo.php': String.raw`
namespace Demo;
use think\Request as WebRequest;
class Api {
    /**
     * 查看商品。
     *
     * 返回公开信息。
     * @param int $id 商品编号
     */
    public function run(WebRequest $request, int $id) {
        $page = $request->get('page', 1);
        input('header.X-Trace');
        input('cookie.session');
        input('route.id/d');
        return json(['id' => $id, 'page' => $page]);
    }
}
` });
  const result = api.analyze(route('Demo\\Api', 'GET'), [path], 'thinkphp');
  assert.equal(result.name, 'run');
  assert.equal(result.summary, '查看商品。');
  assert.equal(result.description, '返回公开信息。');
  assert.equal(result.source.file, 'demo.php');
  assert.deepEqual(result.params, [
    { ...path, schema: { type: 'integer' }, description: '商品编号' },
    { in: 'query', name: 'page', required: false, schema: { type: 'integer' } },
    { in: 'header', name: 'X-Trace', required: false, schema: {} },
    { in: 'cookie', name: 'session', required: false, schema: {} },
  ]);
  assert.deepEqual(path.schema, {});
  assert.equal(result.requestBody, undefined);
  assert.deepEqual(result.responses[0].schema.properties, { id: { type: 'integer' }, page: { type: 'integer' } });
  assert.equal(result.notes, undefined);
});

test('短名冲突时保留路径和说明，全名仍能定位', () => {
  const api = index({
    'a.php': 'namespace A; class Api { function run() { return json([1]); } }',
    'b.php': 'namespace B; class Api { function run() { return json([true]); } }',
  });
  const result = api.analyze(route('Api'), [path], 'webman');
  assert.deepEqual(result.params, [path]);
  assert.deepEqual(result.responses, []);
  assert.match(result.notes[0], /无法唯一定位/);
  assert.deepEqual(api.analyze(route('A\\Api'), [], 'webman').responses[0].schema, { type: 'array', items: { type: 'integer' } });
});

test('Laravel FormRequest 解析数组规则、正则及通配子字段', () => {
  const api = index({ 'controller.php': String.raw`
namespace Api;
use App\Requests\Store as Form;
class Items { public function run(Form $form) {
    return response()->json(status: 201, data: ['ok' => true]);
} }
`, 'form.php': String.raw`
namespace App\Requests;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule as Fields;
class Store extends FormRequest {
    public function rules(): array {
        $rules = [
            'items' => 'required|array|min:1',
            'items.*.kind' => ['required', 'string', Fields::in(['toy', 'book'])],
            'label' => 'string|regex:/^(foo|bar)$/|max:3',
            'comment' => 'sometimes|required|nullable|string',
        ];
        return $rules;
    }
}
` });
  const result = api.analyze(route('Api\\Items'), [], 'laravel');
  assert.equal(result.notes, undefined);
  assert.equal(result.requestBody.contentType, 'multipart/form-data');
  assert.deepEqual(result.requestBody.schema.required, ['items']);
  assert.deepEqual(result.requestBody.schema.properties.items, {
    type: 'array', minItems: 1, items: { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: ['toy', 'book'] } } },
  });
  assert.equal(result.requestBody.schema.properties.label.maxLength, 3);
  assert.equal(result.requestBody.schema.properties.label.pattern, '^(foo|bar)$');
  assert.equal(result.requestBody.schema.properties.comment.nullable, true);
  assert.equal(result.responses[0].status, '201');
});

test('ThinkValidate 从静态场景和连缀调用提取规则', () => {
  const api = index({ 'controllers.php': String.raw`
namespace app\controller;
use think\Validate;
class Submit extends Validate {
    protected $rule = ['title' => 'require|string|max:80', 'level' => 'integer|egt:1'];
    protected $scene = ['draft' => ['title']];
}
class Items { public function run($request) {
    $data = $request->patch();
    validate(Submit::class)->scene('draft')->failException(true)->check($data);
    return json(['title' => 'Draft'], 202);
} }
` });
  const result = api.analyze(route('Items', 'PATCH'), [], 'thinkphp');
  assert.equal(result.notes, undefined);
  assert.equal(result.requestBody.contentType, 'multipart/form-data');
  assert.deepEqual(result.requestBody.schema, { type: 'object', properties: { title: { type: 'string', maxLength: 80 } }, required: ['title'] });
  assert.equal(result.responses[0].status, '202');
});

test('webman 提取 Respect 和原生的明确字段以及混合来源说明', () => {
  const api = index({ 'controller.php': String.raw`
namespace app\controller;
use support\Request;
use Respect\Validation\Validator as V;
use support\validation\Validator as InputValidator;
class Api { public function run(Request $request) {
    $request->input('mixed');
    $request->all();
    V::key('count', V::intVal()->min(1))->key('tag', V::stringType(), false)->check($request->post());
    InputValidator::make($request->post(), ['enabled' => 'required|boolean'])->validate();
    return json(['ok' => true], 512)->withStatus(201);
} }
` });
  const result = api.analyze(route('Api'), [], 'webman');
  assert.deepEqual(result.params, []);
  assert.equal(result.requestBody.contentType, 'multipart/form-data');
  assert.deepEqual(result.requestBody.schema, {
    type: 'object', required: ['count', 'enabled'], properties: {
      count: { type: 'integer', minimum: 1 }, tag: { type: 'string' }, enabled: { type: 'boolean' },
    },
  });
  assert.equal(result.responses[0].status, '201');
  assert.ok(result.notes.some((note) => /mixed.+来源/.test(note)));
  assert.ok(result.notes.some((note) => /请求字段的来源/.test(note)));
});

test('记录静态状态与动态响应，忽略内层函数的响应', () => {
  const api = index({ 'controller.php': String.raw`
class Api { public function run(int $id) {
    $closure = function () { return json(['inside' => true], 418); };
    abort_if($id < 1, 404);
    if ($id > 10) return response()->json(['bad' => true], $unknownStatus);
    http_response_code(202);
    $payload = ['id' => $id, 'unknown' => $untyped];
    return response()->json($payload);
} }
` });
  const result = api.analyze(route('Api'), [path], 'laravel');
  assert.deepEqual(result.responses.map(({ status }) => status), ['404', '202']);
  assert.deepEqual(result.responses[1].schema.properties, { id: { type: 'integer' }, unknown: {} });
  assert.ok(result.notes.some((note) => /状态码无法静态确定/.test(note)));
  assert.ok(result.notes.some((note) => /unknown.+类型未知/.test(note)));
});

test('Webman 从公共函数读取 JSON，区分业务码、HTTP 状态和调用方局部变量', () => {
  const api = index({
    'functions.php': `function envelope(array|object $data = [], int $code = 0, string $msg = 'ok') {
      return json(['code' => $code, 'msg' => $msg, 'data' => (object) $data]);
    }`,
    'api.php': `namespace Demo; class Api { function run(int $id) {
      $code = 'other'; $data = ['id' => $id, 'label' => $code];
      return envelope(msg: message(), data: $data, code: 409);
    } }`,
    'default.php': 'class DefaultApi { function run() { return \\envelope(); } }',
    'dynamic.php': 'class DataApi { function run() { return envelope(fetch())->withStatus(201); } }',
  });
  const result = api.analyze(route('Demo\\Api'), [path], 'webman');
  assert.equal(result.notes, undefined);
  assert.equal(result.responses[0].status, '200');
  assert.deepEqual(result.responses[0].schema.properties, {
    code: { type: 'integer' }, msg: { type: 'string' },
    data: { type: 'object', required: ['id', 'label'], properties: { id: { type: 'integer' }, label: { type: 'string' } } },
  });
  for (const [name, status] of [['DefaultApi', '200'], ['DataApi', '201']]) {
    const response = api.analyze(route(name), [], 'webman');
    assert.equal(response.notes, undefined);
    assert.equal(response.responses[0].status, status);
    assert.deepEqual(response.responses[0].schema.properties.data, { type: 'object' });
  }
});

test('Webman 上传结果从导入的静态方法声明推断，重复分析不再提示 URL 类型未知', () => {
  const api = index({
    'functions.php': "function apiResponse(array $data) { return json(['data' => $data]); }",
    'files.php': `namespace Storage; class Files {
      public static function image($file): string { return upload($file); }
      public static function size(): ?int { return null; }
    }`,
    'other.php': 'namespace Other; class Files { public static function image(): bool { return false; } }',
    'api.php': `namespace Demo; use Storage\\Files as FeedbackService; class Api { function run($file) {
      $url = FeedbackService::image($file);
      return apiResponse(['url' => $url, 'size' => FeedbackService::size()]);
    } }`,
  });
  for (const method of ['GET', 'POST', 'POST']) {
    const result = api.analyze(route('Demo\\Api', method), [], 'webman');
    assert.equal(result.notes, undefined);
    assert.deepEqual(result.responses[0].schema.properties.data.properties, {
      url: { type: 'string' }, size: { type: 'integer', nullable: true },
    });
  }
});

test('未解析或不明确的静态方法不能凭字段名猜测 URL 类型', () => {
  for (const call of ['Unknown::image()', 'Files::unknown()', 'Files::hidden()', 'Files::instance()',
    'Files::image(...)', 'Files::$method()', '$class::image()', 'Conflict::image()']) {
    const api = index({
      'files.php': `namespace Demo; class Files {
        public static function image(): string { return upload(); }
        public static function unknown() { return upload(); }
        private static function hidden(): string { return upload(); }
        public function instance(): string { return upload(); }
      }`,
      'other.php': 'namespace Other; class Unknown { static function image(): string {} }',
      'one.php': 'namespace Demo; class Conflict { static function image(): string {} }',
      'two.php': 'namespace Demo; class Conflict { static function image(): int {} }',
      'api.php': `namespace Demo; class Api { function run() { return json(['url' => ${call}]); } }`,
    });
    const result = api.analyze(route('Demo\\Api'), [], 'webman');
    assert.deepEqual(result.notes, ['响应「响应体.url」类型未知'], call);
  }
});

test('Webman 对不唯一、被遮蔽、动态或不能绑定的包装保留待确认', () => {
  const helper = `function wrap($v = []) { return json(['data' => $v]); }`;
  for (const [definition, prefix, call] of [
    [helper + helper, '', 'wrap()'],
    [helper, 'namespace X; function wrap() {}', 'wrap()'],
    [helper, 'namespace X; use function Other\\wrap;', 'wrap()'],
    ['function wrap() { return wrap(); }', '', 'wrap()'],
    ['function wrap() { if (flag()) return json([]); return null; }', '', 'wrap()'],
    [helper, '', 'wrap(...$args)'], [helper, '', 'wrap(unknown: 1)'],
    [helper, '', 'wrap(fetch())'], [helper, '', '$this->wrap()'],
  ]) {
    const api = index({ 'functions.php': definition, 'api.php': prefix + ' class Api { function run() { return ' + call + '; } }' });
    const result = api.analyze(route('Api'), [], 'webman');
    assert.ok(result.notes?.length, call);
  }
});

test('无法识别的分支逐行提示，下载不推断为 JSON', () => {
  const api = index({ 'api.php': `class Api { function run() {
    if (ready()) return response()->download($path);
    return $this->other();
  } }` });
  const result = api.analyze(route('Api'), [], 'webman');
  assert.deepEqual(result.responses, []);
  assert.match(result.notes[0], /第 3 行.*下载文件/);
  assert.match(result.notes[1], /第 4 行.*返回格式/);
});

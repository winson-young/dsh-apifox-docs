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

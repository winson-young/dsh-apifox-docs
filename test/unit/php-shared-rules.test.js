import assert from 'node:assert/strict';
import test from 'node:test';
import Engine from 'php-parser';
import { createControllerIndex } from '../../lib/adapters/php/controller.js';

const parser = new Engine({ parser: { extractDoc: true }, ast: { withPositions: true } });

function analyze(rules, members = '', setup = '') {
  const file = 'Api.php';
  const text = String.raw`<?php
    namespace Demo;
    use Respect\Validation\Validator as v;
    class Base { public static function inherited() { return ['other' => v::intVal()]; } }
    class Api extends Base {
      public function run($request) {
        ${setup}
        v::input($request->get(), ${rules});
        return json(['ok' => true]);
      }
      ${members}
    }`;
  const api = createControllerIndex(new Map([[file, { text, ast: parser.parseCode(text, file) }]]));
  return api.analyze({ file, line: 1, method: 'GET', target: { className: 'Demo\\Api', method: 'run' } }, [], 'webman');
}

test('内联数组、简单变量和多层 self 规则可以组合，重复引用同一方法不是循环', () => {
  const result = analyze('$all + self::FILTERS()', `
    const STATES = ['on', 'off'];
    private static function filters(): array {
      return ['status' => v::in(self::STATES)] + self::dates();
    }
    protected static function dates() {
      return ['start_time' => v::optional(v::date())->setName('开始日期')];
    }`, `
    $page = v::intVal()->positive();
    $paging = ['page' => $page];
    $all = $paging + self::filters();`);
  assert.equal(result.notes, undefined);
  assert.deepEqual(result.params, [
    { in: 'query', name: 'page', required: true, schema: { type: 'integer', minimum: 1 } },
    { in: 'query', name: 'status', required: true, schema: { type: 'string', enum: ['on', 'off'] } },
    { in: 'query', name: 'start_time', required: false, schema: { type: 'string', format: 'date', description: '开始日期' } },
  ]);
});

test('PHP 数组内重复键取末项，数组联合取左项，不误报被遮蔽的动态值', () => {
  const result = analyze("['page' => v::stringType(), 'page' => v::intVal()] + self::filters()", `
    static function filters() { return ['page' => dynamicRule(), 'term' => v::stringType()]; }`);
  assert.equal(result.notes, undefined);
  assert.deepEqual(result.params.map(p => [p.name, p.schema.type]), [['page', 'integer'], ['term', 'string']]);
});

test('规则来源不完整时仅保留确定前缀，未知左值不借用右侧字段', () => {
  const result = analyze("['page' => v::intVal()] + self::filters() + ['maybe' => v::stringType()]", `
    static function filters() { return ['term' => v::stringType()] + dynamicRules(); }`);
  assert.deepEqual(result.params.map(p => p.name), ['page', 'term']);
  assert.deepEqual(result.completeness, { params: 'partial', requestBody: 'complete', responses: 'complete' });
  assert.deepEqual(result.diagnosticCodes, ['validation_rules_dynamic']);
  assert.match(result.notes.join(), /动态/);
  const unknown = analyze("dynamicRules() + ['page' => v::intVal()]");
  assert.deepEqual(unknown.params, []);
  assert.equal(unknown.completeness.params, 'unknown');
  assert.match(unknown.notes.join(), /动态/);
});

test('动态键与数组展开不影响可确定的字段，但会阻止右侧候选被标为确定', () => {
  const result = analyze("[$key => v::intVal(), ...$extra, 'page' => v::intVal()] + ['maybe' => v::stringType()]");
  assert.deepEqual(result.params.map(p => p.name), ['page']);
  assert.equal(result.completeness.params, 'partial');
  assert.deepEqual(result.diagnosticCodes, ['validation_rules_key']);
});

test('只接受同类唯一无参静态方法的直接返回，不跟踪外部调用或动态分发', () => {
  const simple = "return ['unsafe' => v::intVal()];";
  for (const [expression, members] of [
    ['self::rules()', `function rules() { ${simple} }`],
    ['self::rules()', `static function rules($a = null) { ${simple} }`],
    ['self::rules(1)', `static function rules() { ${simple} }`],
    ['self::rules()', `static function rules() { if (cond()) { ${simple} } return []; }`],
    ['self::rules()', `static function rules() { sideEffect(); ${simple} }`],
    ['self::rules()', `static function rules() { ${simple} } static function RULES() { return []; }`],
    ['self::inherited()'], ['Base::inherited()'], ['static::inherited()'], ['self::$method()'],
    ["array_merge(['unsafe' => v::intVal()], [])"],
  ]) {
    const result = analyze("['page' => v::intVal()] + " + expression, members);
    assert.deepEqual(result.params.map(p => p.name), ['page'], expression);
    assert.match(result.notes.join(), /静态|公共校验规则/, expression);
  }
});

test('公共规则不借用调用方同名的局部规则、枚举或数组', () => {
  const result = analyze('self::filters()', `
    static function filters() {
      return ['state' => v::in($values), 'count' => $rule] + $extra;
    }`, `
    $values = ['on', 'off']; $rule = v::intVal(); $extra = ['hidden' => v::intVal()];`);
  assert.deepEqual(result.params.map(p => p.name), ['state', 'count']);
  assert.equal(result.params[0].schema.enum, undefined);
  assert.notEqual(result.params[1].schema.type, 'integer');
  assert.match(result.notes.join(), /枚举无法静态确定/);
});

test('循环、深度和节点数超限均保留外层分页字段并提示核对', () => {
  const prefix = "['page' => v::intVal()] + ";
  const cycle = analyze(prefix + 'self::a()', `
    static function a() { return self::b(); }
    static function b() { return self::A(); }`);
  assert.deepEqual(cycle.params.map(p => p.name), ['page']);
  assert.deepEqual(cycle.diagnosticCodes, ['validation_rules_cycle']);
  assert.match(cycle.notes.join(), /循环/);
  const deep = analyze(prefix + 'self::f0()', Array.from({ length: 40 }, (_, i) =>
    `static function f${i}() { return self::f${i + 1}(); }`).join(' '));
  assert.deepEqual(deep.params.map(p => p.name), ['page']);
  assert.match(deep.notes.join(), /嵌套/);
  const wide = analyze(prefix + '[' + Array.from({ length: 600 }, (_, i) => `'f${i}' => v::intVal()`).join(',') + ']');
  assert.equal(wide.params[0].name, 'page');
  assert.equal(wide.params.at(-1).name, 'f599');
  assert.deepEqual(wide.diagnosticCodes, ['validation_rules_limit']);
  assert.ok(wide.params.length < 601);
  assert.match(wide.notes.join(), /数量/);
});

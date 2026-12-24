import assert from 'node:assert/strict';
import test from 'node:test';
import Engine from 'php-parser';
import { createControllerIndex } from '../../lib/adapters/php/controller.js';
import { generateOpenApi } from '../../lib/openapi.js';
import { validateOpenApi } from '../../lib/openapi-validate.js';

const parser = new Engine({ parser: { extractDoc: true }, ast: { withPositions: true } });

function analyze(rule, extra = '', data = 'true') {
  const file = 'Api.php';
  const text = String.raw`<?php
    use Respect\Validation\Validator as v;
    class Api {
      const STATES = [1, '1', true, 1, true];
      function run($request) {
        v::input($request->post(), ['status' => ${rule}]);
        ${extra}
        $status = $request->post('status', '');
        return json(['data' => ${data}]);
      }
    }`;
  const api = createControllerIndex(new Map([[file, { text, ast: parser.parseCode(text, file) }]]));
  const route = { file, line: 1, method: 'POST', target: { className: 'Api', method: 'run' } };
  return api.analyze(route, [], 'webman');
}

function exportField(result) {
  const endpoint = { ...result, method: 'POST', path: '/review' };
  const { document, warnings } = generateOpenApi([endpoint], { title: 'Review', version: '1' });
  assert.deepEqual(warnings, []);
  assert.deepEqual(validateOpenApi(document), { valid: true, errors: [] });
  return document.paths['/review'].post.requestBody.content['multipart/form-data'].schema.properties.status;
}

test('严格混合枚举按类型分别保留值，字段名、必填和 OpenAPI 导出不受默认字符串影响', () => {
  const result = analyze("v::in([1, 2, '1', '2'], true)->setName('审核状态')");
  assert.equal(result.notes, undefined);
  assert.equal(result.completeness.requestBody, 'complete');
  assert.deepEqual(result.requestBody.schema.required, ['status']);
  const expected = { description: '审核状态', anyOf: [
    { type: 'integer', enum: [1, 2] },
    { type: 'string', enum: ['1', '2'] },
  ] };
  assert.deepEqual(result.requestBody.schema.properties.status, expected);
  assert.deepEqual(exportField(result), expected);
});

test('混合枚举支持静态常量、按类型去重和可空包装，导出时保留 null 分支', () => {
  const result = analyze('v::nullable(v::in(self::STATES, compareIdentical: true))');
  assert.equal(result.notes, undefined);
  assert.equal(result.requestBody.schema.required, undefined);
  assert.deepEqual(exportField(result).anyOf, [
    { type: 'integer', enum: [1] },
    { type: 'string', enum: ['1'] },
    { type: 'boolean', enum: [true] },
    { type: 'string', nullable: true, enum: [null] },
  ]);
});

test('跨规则的混合枚举冲突和未知响应保留各自的诊断字段', () => {
  const rule = "v::in([1, '1'], true)";
  for (const extra of [
    "v::input($request->post(), ['status' => v::intVal()]);",
    "v::input($request->post(), ['status' => v::in([2, '2'], true)]);",
    "v::input($request->post(), ['status.code' => v::intVal()]);",
  ]) {
    const result = analyze(rule, extra, "['result' => lookup()]");
    assert.deepEqual(result.diagnosticFields, { body_unknown: ['status'], response_schema_unknown: ['data.result'] });
    assert.deepEqual(result.completeness, { params: 'complete', requestBody: 'partial', responses: 'partial' });
  }
});

test('宽松比较、动态值和冲突约束不冒充已确认的混合枚举', () => {
  for (const rule of [
    "v::in([1, '1'])", "v::in([1, '1'], false)", "v::in([1, '1'], $strict)",
    "v::in([1, '1', unknown()], true)", "v::in([1, '1', null], true)",
    "v::intVal()->in([1, '1'], true)", "v::in([1, '1'], true)->length(1, 2)",
    "v::in([1, '1'], true)->in([2, '2'], true)",
    "v::optional(v::in([1, '1'], true))->in([2, '2'], true)",
    "v::in([9007199254740993, '1'], true)",
  ]) {
    const result = analyze(rule);
    assert.deepEqual(result.diagnosticCodes, ['body_unknown'], rule);
    assert.deepEqual(result.diagnosticFields, { body_unknown: ['status'] }, rule);
    assert.equal(result.completeness.requestBody, 'partial', rule);
    assert.equal(result.requestBody.schema.properties.status.anyOf, undefined, rule);
  }
});

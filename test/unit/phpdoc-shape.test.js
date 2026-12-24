import assert from 'node:assert/strict';
import test from 'node:test';
import Engine from 'php-parser';
import { createControllerIndex } from '../../lib/adapters/php/controller.js';
import { generateOpenApi } from '../../lib/openapi.js';

const parser = new Engine({ parser: { extractDoc: true }, ast: { withPositions: true } });
function analyze(doc, { type = ': array', modifiers = 'public static', duplicate = false } = {}) {
  const service = `namespace Shop; class Service {
    /** ${doc} */
    ${modifiers} function review(int $id)${type} { return lookup($id); }
  }`;
  const files = {
    'service.php': service,
    ...(duplicate && { 'copy.php': service }),
    'api.php': `namespace Demo; use Shop\\Service as Review; class Api {
      function run() {
        $data = Review::review(1);
        return json(['code' => 0, 'msg' => 'ok', 'data' => $data]);
      }
    }`,
  };
  const sources = new Map(Object.entries(files).map(([file, code]) => {
    const text = '<?php\n' + code;
    return [file, { text, ast: parser.parseCode(text, file) }];
  }));
  const route = { method: 'POST', path: '/review', file: 'routes.php', line: 1, target: { className: 'Demo\\Api', method: 'run' } };
  return createControllerIndex(sources).analyze(route, [], 'webman');
}

test('跨文件读取静态方法的数组结构，生成有必填字段的 OpenAPI 响应', () => {
  const result = analyze('审核结果\n * @param int $id 申请 ID\n * @return array{id:int,status:int} 审核结果\n * @throws Exception 失败');
  assert.equal(result.notes, undefined);
  assert.equal(result.completeness.responses, 'complete');
  const expected = { type: 'object', required: ['id', 'status'], properties: { id: { type: 'integer' }, status: { type: 'integer' } } };
  assert.deepEqual(result.responses[0].schema.properties.data, expected);
  const { document } = generateOpenApi([{ ...result, id: 'POST /review', method: 'POST', path: '/review' }], { title: 'test', version: '1' });
  const content = document.paths['/review'].post.responses['200'].content;
  assert.deepEqual(content['application/json'].schema.properties.data, expected);
});

test('支持多行嵌套、列表、可选键和可空值，保留声明的可空返回类型', () => {
  const result = analyze(`@return array{
    *   users: list<array{id: int, note?: string|null}>,
    *   tags: string[],
    *   flags?: array{active: bool, score: ?float},
    * }`, { type: ': ?array' });
  assert.equal(result.notes, undefined);
  assert.deepEqual(result.responses[0].schema.properties.data, {
    type: 'object', nullable: true, required: ['users', 'tags'], properties: {
      users: { type: 'array', items: { type: 'object', required: ['id'], properties: {
        id: { type: 'integer' }, note: { type: 'string', nullable: true },
      } } },
      tags: { type: 'array', items: { type: 'string' } },
      flags: { type: 'object', required: ['active', 'score'], properties: {
        active: { type: 'boolean' }, score: { type: 'number', nullable: true },
      } },
    },
  });
  const untyped = analyze('@return array{id:int}|null', { type: '' });
  assert.equal(untyped.responses[0].schema.properties.data.nullable, true);
});

test('不完整、重复、动态或超预算的形状整体回退，不能误当作完整响应', () => {
  for (const type of ['array', 'array{}', 'array{id?:int}', 'array{id:int, bad:Item}', 'array{id:int, ...}',
    'array{id:int,id:string}', 'array{id:array{x:int}', 'array{0:int}', 'array{id:int}[]', 'array{id:int} | false',
    'array{id:int}|null', 'array{id:int} & Other', 'array{id:int}\n * @return array{id:string}',
    'array{id:int}\n * @phpstan-return array{id:string}', 'array{x:'.repeat(50) + 'int' + '}'.repeat(50),
    'array{' + Array.from({ length: 257 }, (_, i) => 'key' + i + ':int').join(',') + '}']) {
    const result = analyze('@return ' + type);
    assert.deepEqual(result.diagnosticCodes, ['response_schema_unknown'], type);
    assert.equal(result.completeness.responses, 'partial', type);
    assert.equal(result.responses[0].schema.properties.data.properties, undefined, type);
  }
});

test('数组注释不覆盖原生标量，也不绕过静态方法唯一性和可见性检查', () => {
  const doc = '@return array{id:int}';
  assert.deepEqual(analyze(doc, { type: ': int' }).responses[0].schema.properties.data, { type: 'integer' });
  for (const options of [{ modifiers: 'private static' }, { modifiers: 'public' }, { duplicate: true }, { type: ': array|false' }]) {
    assert.deepEqual(analyze(doc, options).diagnosticCodes, ['response_schema_unknown']);
  }
});

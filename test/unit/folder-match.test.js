import assert from 'node:assert/strict';
import test from 'node:test';
import { matchFolders } from '../../lib/folder-index/match.js';

function endpoint(id, fields) {
  return { id, path: id.split(' ')[1], ...fields };
}

function index(paths, prefixes = {}, levels = {}) {
  return { paths: new Set(paths), prefix: path => prefixes[path], hierarchy: path => levels[path] };
}

test('精确命中保持原目录或原位；明确规则覆盖自动推断，不反向影响已有方法', () => {
  const inventory = new Map([['GET /a/b', '旧'], ['GET /a/b/empty', null]]);
  const endpoints = ['GET /a/b', 'GET /a/b/empty', 'POST /a/b'].map(id => endpoint(id));
  const never = () => assert.fail('明确结论不再查询弱依据');
  const result = matchFolders(inventory, endpoints, { paths: new Set(['旧', '新']), prefix: never, hierarchy: never }, {
    mappings: [{ prefix: '/a/b', path: '新' }], confirmations: { 'POST /a/b': { folderPath: '旧' } },
  });
  assert.deepEqual(result, { conflicts: new Set(), folders: new Map([
    ['GET /a/b', { path: '旧', source: 'existing' }], ['POST /a/b', { path: '新', source: 'mapping' }],
  ]) });
});

test('最长完整段规则区分大小写；更具体的失效和同级冲突均不回退', () => {
  const mappings = [
    { prefix: '/a/b', path: '子' }, { prefix: '/a', path: '父' }, { prefix: '/a/b', path: '子' },
    { prefix: '/a/old', path: '已删除' }, { prefix: '/a/mixed', path: '父' }, { prefix: '/a/mixed', path: '子' },
  ];
  const endpoints = ['GET /a/b/', 'GET /a/bc', 'GET /A/b', 'GET /a/old/c', 'GET /a/mixed'].map(id => endpoint(id));
  const lookup = index(['父', '子'], { '/a/old/c': '父', '/a/mixed': '子' });
  for (const rules of [mappings, mappings.toReversed()]) {
    const result = matchFolders(new Map(), endpoints, lookup, { mappings: rules });
    assert.deepEqual(result.conflicts, new Set(['GET /a/old/c', 'GET /a/mixed']));
    assert.deepEqual(result.folders, new Map([
      ['GET /a/b/', { path: '子', source: 'mapping' }], ['GET /a/bc', { path: '父', source: 'mapping' }],
    ]));
  }
});

test('同路径其他方法一致时容忍泛前缀混杂，不忽略确定的相反证据或路径本身的冲突', () => {
  const inventory = new Map([['GET /ok', '甲'], ['POST /ok', '甲'], ['GET /mixed', '甲'], ['POST /mixed', '乙'],
    ['GET /empty', null], ['GET /other', '甲']]);
  const endpoints = ['/ok', '/mixed', '/empty', '/other'].map(path => endpoint('PATCH ' + path));
  const lookup = index(['甲', '乙'], { '/ok': null, '/empty': '甲' }, { '/ok': null, '/other': '乙' });
  const { folders, conflicts } = matchFolders(inventory, endpoints, lookup);
  assert.deepEqual(folders, new Map([['PATCH /ok', { path: '甲', source: 'sibling' }]]));
  assert.deepEqual(conflicts, new Set(['PATCH /mixed', 'PATCH /empty', 'PATCH /other']));
});

test('按路径复用仍可见的历史目录；单独失效留空，历史分歧或新旧依据不同要求处理', () => {
  const parent = '用户/账号\\/资料';
  const confirmations = {
    'GET /valid': { folderPath: parent }, 'GET /gone': { folderPath: '已删除' },
    'POST /stale': { folderPath: '已删除' }, 'GET /moved': { folderPath: parent },
    'GET /mixed': { folderPath: parent }, 'PUT /mixed': { folderPath: '新' }, 'GET /blank': {},
  };
  const endpoints = ['valid', 'gone', 'stale', 'moved', 'mixed', 'blank'].map(path => endpoint('POST /' + path));
  const inventory = new Map([['GET /moved', '新']]);
  const lookup = index([parent, parent + '/详情', '新'], { '/stale': '新', '/valid': parent });
  const { folders, conflicts } = matchFolders(inventory, endpoints, lookup, { confirmations });
  assert.deepEqual(folders, new Map([['POST /valid', { path: parent, source: 'previous' }]]));
  assert.deepEqual(conflicts, new Set(['POST /stale', 'POST /moved', 'POST /mixed']));
});

test('控制器区分同名文件与路由闭包；建议不传播给其他本地接口', () => {
  const admin = { controller: 'User', source: { file: 'admin/User.php' } };
  const php = { name: 'all', source: { file: 'app/Order.php' } };
  const closure = { source: { file: 'routes.php' } };
  const inventory = new Map([['GET /admin', '用户'], ['GET /orders', '订单'], ['GET /closure', '路由']]);
  const endpoints = [
    endpoint('GET /admin', admin), endpoint('GET /new', admin),
    endpoint('GET /shop', { ...admin, source: { file: 'shop/User.php' } }),
    endpoint('GET /orders', php), endpoint('POST /save', { ...php, name: 'save' }),
    endpoint('GET /closure', closure), endpoint('GET /closure2', closure),
    endpoint('POST /admin', { controller: 'Other' }), endpoint('POST /hidden', { controller: 'Other' }),
  ];
  for (const rows of [endpoints, endpoints.toReversed()]) {
    const { folders, conflicts } = matchFolders(inventory, rows, index(['用户', '订单', '路由']));
    assert.equal(conflicts.size, 0);
    assert.deepEqual(folders, new Map([
      ...[...inventory].map(([id, path]) => [id, { path, source: 'existing' }]),
      ['GET /new', { path: '用户', source: 'controller' }], ['POST /save', { path: '订单', source: 'controller' }],
      ['POST /admin', { path: '用户', source: 'sibling' }],
    ]));
  }
});

test('自动依据一致时保留高优先级来源；任一矛盾或混杂不降级到较弱建议', () => {
  const inventory = new Map([['GET /anchor', '甲'], ['GET /empty', null], ['GET /same', '甲']]);
  const endpoints = ['anchor', 'ok', 'other', 'mixed'].map(path => endpoint('GET /' + path, { controller: 'A' }));
  endpoints.push(endpoint('GET /empty', { controller: 'B' }), endpoint('POST /same', { controller: 'B' }),
    ...['prefix', 'level', 'disagree', 'ambiguous', 'unknown'].map(path => endpoint('GET /' + path)));
  const lookup = index(['甲', '乙'],
    { '/ok': '甲', '/other': '乙', '/mixed': null, '/prefix': '甲', '/disagree': '甲', '/ambiguous': null },
    { '/ok': '甲', '/prefix': '甲', '/level': '乙', '/disagree': '乙', '/ambiguous': '甲', '/unknown': null });
  const { folders, conflicts } = matchFolders(inventory, endpoints, lookup);
  assert.deepEqual(folders, new Map([
    ['GET /anchor', { path: '甲', source: 'existing' }], ['GET /ok', { path: '甲', source: 'controller' }],
    ['GET /prefix', { path: '甲', source: 'prefix' }], ['GET /level', { path: '乙', source: 'hierarchy' }],
  ]));
  assert.deepEqual(conflicts, new Set(['GET /other', 'GET /mixed', 'POST /same', 'GET /disagree',
    'GET /ambiguous', 'GET /unknown']));
});

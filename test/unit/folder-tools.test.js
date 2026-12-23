import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { registerProjectRpc } from '../../lib/project-rpc.js';
import { registerTools } from '../../lib/tools.js';

const target = { sessionId: 'one', projectId: 7, revision: '00000000-0000-0000-0000-000000000000', scopeKey: 'f'.repeat(24) };
const add = { action: 'add', mappingRevision: 'empty', prefix: '/api/assets', path: '管理/资产' };
const edit = { ...add, action: 'edit', mappingRevision: '00000000-0000-0000-0000-000000000001', originalPrefix: '/api/old' };
const remove = { action: 'remove', mappingRevision: edit.mappingRevision, prefix: add.prefix };

function toolsFor(folderRequest, storageHome) {
  const tools = new Map();
  const ctx = { tools: { register: tool => tools.set(tool.name, tool) } };
  registerTools(ctx, null, () => ({ enabled: true }), null, null, null, assert.fail, assert.fail, { folderRequest, storageHome });
  return { folders: tools.get('apifox_docs_folder_mappings'), report: tools.get('apifox_docs_report') };
}

test('目录映射工具和 RPC 只接受当前绑定、操作专属字段与明确的写入版本', async t => {
  const folderRequest = t.mock.fn(() => ({ ok: false, code: 'PLAN_CHANGED' }));
  const dispatch = registerProjectRpc({
    connection: { rpc: { handle: (_, handler) => handler } },
    sessionQuery: { async observeSession(id) { return { header: { id, cwd: process.cwd() }, [Symbol.dispose]() {} }; } },
  }, { folderRequest });
  const exec = { signal: new AbortController().signal };
  const rpc = async (args, kind = 'owner') => (await dispatch('folderMappings', { ...target, ...args }, exec.signal, { principal: { kind } })).value;
  const { folders } = toolsFor(folderRequest);
  assert.equal((await rpc(add, 'guest')).code, 'ACCESS_DENIED');
  for (const patch of [{ sessionId: '' }, { revision: 'old' }, { projectId: 0 }, { scopeKey: 'other' }]) {
    assert.equal((await rpc({ ...add, ...patch })).code, 'INVALID_TARGET');
  }
  for (const key of Object.keys(target)) assert.equal((await folders.execute({ ...add, [key]: target[key] }, exec)).code, 'INVALID_TARGET');
  for (const args of [{}, { action: 'sync' }]) {
    assert.equal((await rpc(args)).code, 'INVALID_TARGET');
    await assert.rejects(folders.execute(args, exec), /action/);
  }
  const missing = [add, edit, remove].map(({ mappingRevision, ...args }) => args);
  for (const args of [...missing, { ...add, mappingRevision: 'old' }, { ...add, prefix: '/api/{id}' }, { ...add, path: '' },
    { ...add, action: 'edit' }, { ...edit, originalPrefix: '/' }, { ...remove, path: add.path }, { action: 'list', prefix: add.prefix },
    { action: 'refresh', branchId: 3 }, { ...add, root: '..' }, { ...edit, target: {} }, { ...remove, folderId: 3 }]) {
    assert.equal((await rpc(args)).code, 'INVALID_TARGET');
    assert.equal((await folders.execute(args, exec)).code, 'INVALID_TARGET');
  }
  assert.equal(folderRequest.mock.callCount(), 0);
  for (const args of [{ action: 'list' }, { action: 'refresh' }, add, edit, remove]) {
    assert.deepEqual(await rpc(args), { ok: false, code: 'PLAN_CHANGED' });
    assert.deepEqual(await folders.execute(args, exec), { ok: false, code: 'PLAN_CHANGED' });
    assert.deepEqual(folderRequest.mock.calls.map(call => call.arguments), [
      ['folderMappings', { ...target, ...args }, process.cwd(), exec.signal], ['folderMappings', args, exec],
    ]);
    folderRequest.mock.resetCalls();
  }
});

test('长目录映射结果只返回计数与版本，可分段读取；报告失败不误报写入失败或重试', async t => {
  const storageHome = await mkdtemp(join(tmpdir(), 'folder-tools-'));
  t.after(() => rm(storageHome, { recursive: true, force: true, maxRetries: 3 }));
  const mappings = Array.from({ length: 120 }, (_, i) => ({ prefix: '/api/' + i, path: '资产/文件' + i }));
  const result = { ok: true, scopeKey: target.scopeKey, projectId: 7, mappingRevision: edit.mappingRevision, fixedFolderId: 9,
    mappings, directories: mappings.map(item => item.path), learned: [mappings[0]], remoteCheck: 'checked' };
  const folderRequest = t.mock.fn(() => result);
  const { folders, report } = toolsFor(folderRequest, storageHome);
  const summary = await folders.execute(add);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
  assert.deepEqual(summary, { ok: true, scopeKey: target.scopeKey, projectId: 7, mappingRevision: edit.mappingRevision, fixedFolderId: 9,
    remoteCheck: 'checked', mappingCount: 120, directoryCount: 120, learnedCount: 1, truncated: true, report: summary.report });
  assert.match(summary.report.key, /^folders:/);
  let offset = 0, text = '';
  do {
    const page = await report.execute({ key: summary.report.key, offset });
    assert.ok(page.ok && Buffer.byteLength(JSON.stringify(page)) <= 4096);
    text += page.text;
    offset = page.nextOffset;
  } while (offset !== undefined);
  assert.deepEqual(JSON.parse(text), result);
  const failed = await toolsFor(folderRequest, join(storageHome, 'missing')).folders.execute(add);
  assert.ok(failed.ok && failed.exportWarning && !failed.report);
  assert.equal(failed.mappingRevision, edit.mappingRevision);
  assert.equal(folderRequest.mock.callCount(), 2);
});

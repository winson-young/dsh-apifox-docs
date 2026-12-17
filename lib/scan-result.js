import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveStoragePaths } from './config.js';
import { pathCount } from './endpoint-state/projector.js';

const OUTPUT_LIMIT = 4096;

async function exportScan(result, signal, storageHome) {
  signal?.throwIfAborted();
  const home = await realpath(storageHome);
  const outputRoot = join(resolveStoragePaths(home).baselineDir, 'scan');
  // Check each component before creating anything beneath it.
  let current = home;
  for (const name of ['.dsh', 'apifox-docs', 'scan']) {
    const next = join(current, name);
    await mkdir(next, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const actual = await realpath(next);
    if (dirname(actual) !== current || actual !== next) throw new Error('扫描报告目录包含链接。');
    current = actual;
  }
  const folder = await mkdtemp(join(outputRoot, 'result-'));
  const file = join(folder, 'endpoints.json');
  await writeFile(file, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600, signal });
  return file;
}

export async function formatScan(result, { full, signal, storageHome = homedir() } = {}) {
  const { endpoints, diagnostics, ...project } = result;
  const total = pathCount(endpoints);
  const uncertain = pathCount(endpoints.filter((item) => item.confidence === 'uncertain'));
  const summary = { total, certain: total - uncertain, uncertain, diagnostics: diagnostics.length,
    ...(total !== endpoints.length && { operations: endpoints.length }) };
  const view = { ok: true, ...project, summary, endpoints, diagnostics };
  if (!full && Buffer.byteLength(JSON.stringify(view)) <= OUTPUT_LIMIT) return view;

  const output = { ...view, endpoints: [], diagnostics: [], truncated: true };
  try {
    output.file = await exportScan({ ...result, summary }, signal, storageHome);
  } catch (error) {
    signal?.throwIfAborted();
    output.exportWarning = '未能写入完整扫描报告。';
  }

  const preview = endpoints.map(({ id, confidence, source, notes }) => ({
    id, confidence, source, ...(notes?.length ? { notes: [notes[0]] } : {}),
  }));
  // Give diagnostics and endpoint previews independent space within the output budget.
  for (const [key, items, limit] of [['diagnostics', diagnostics, 2000], ['endpoints', preview, OUTPUT_LIMIT]]) {
    for (const item of items) {
      output[key].push(item);
      if (Buffer.byteLength(JSON.stringify(output)) > limit) output[key].pop();
      if (output[key].length >= 20) break;
    }
  }
  output.truncated = output.endpoints.length !== endpoints.length || output.diagnostics.length !== diagnostics.length || output.endpoints.length > 0;
  return output;
}

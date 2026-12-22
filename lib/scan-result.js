import { saveReport } from './reports.js';
import { pathCount } from './endpoint-state/projector.js';

const OUTPUT_LIMIT = 4096;

export async function formatScan(result, { full, signal, storageHome } = {}) {
  const { endpoints, diagnostics, ...project } = result;
  const total = pathCount(endpoints);
  const uncertain = pathCount(endpoints.filter((item) => item.confidence === 'uncertain'));
  const summary = { total, certain: total - uncertain, uncertain, diagnostics: diagnostics.length,
    ...(total !== endpoints.length && { operations: endpoints.length }) };
  const view = { ok: true, ...project, summary, endpoints, diagnostics };
  if (!full && Buffer.byteLength(JSON.stringify(view)) <= OUTPUT_LIMIT) return view;

  const output = { ...view, endpoints: [], diagnostics: [], truncated: true };
  try {
    output.report = saveReport('scan', JSON.stringify({ ...result, summary }, null, 2) + '\n', { signal, storageHome });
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

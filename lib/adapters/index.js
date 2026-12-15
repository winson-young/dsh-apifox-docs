import { phpAdapter } from './php/index.js';

const adapters = new Map([[phpAdapter.id, phpAdapter]]);

export async function selectAdapter(root, preferred, options) {
  const candidates = preferred === 'auto' ? adapters.values() : [adapters.get(preferred)].filter(Boolean);
  const diagnostics = [];
  for (const adapter of candidates) {
    const detection = await adapter.detect(root, options);
    diagnostics.push(...detection.diagnostics);
    if (detection.applicable) return { adapter, detection, diagnostics };
  }
  return { diagnostics };
}

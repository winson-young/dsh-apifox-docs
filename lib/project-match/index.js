import { resolveProjectRoot } from '../project-files.js';
import { readEvidence } from './evidence.js';
import { classify, normalizeSignals, scoreCandidates } from './score.js';

export async function matchProjects(row, projects, history, requestSignal, timeoutMs = 200) {
  const { workspaceRoot, canonicalRoot, choice, key, directory, epoch } = row;
  const deadline = performance.now() + timeoutMs;
  const signal = AbortSignal.any([epoch.signal, requestSignal, AbortSignal.timeout(timeoutMs)].filter(Boolean));
  const expired = () => signal.aborted || performance.now() >= deadline;
  const empty = classify([]);
  if (expired()) return empty;

  async function compute() {
    const root = await resolveProjectRoot(workspaceRoot, choice.root, signal);
    if (root !== canonicalRoot || expired()) return empty;
    const [evidence, previous] = await Promise.all([
      readEvidence(root, choice.framework, signal),
      directory ?? history.read(key, signal),
    ]);
    if (expired()) return empty;
    const ranked = scoreCandidates(normalizeSignals(evidence), projects, previous, expired);
    return expired() ? empty : classify(ranked);
  }

  // Disk access may stall independently of the synchronous scoring budget.
  const { promise, resolve } = Promise.withResolvers();
  const cancel = () => resolve(empty);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await Promise.race([compute(), promise]);
  } catch {
    return empty;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

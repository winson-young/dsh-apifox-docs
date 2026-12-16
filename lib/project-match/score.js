const COMMON = new Set(['api', 'admin', 'backend']);

export function normalizeName(value) {
  if (typeof value !== 'string') return '';
  const text = value.slice(0, 512).normalize('NFKC').toLowerCase();
  return text.replace(/\p{Script=Han}+/gu, ' $& ').match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';
}

export function normalizeSignals(evidence) {
  return Object.fromEntries(Object.entries(evidence).map(([key, value]) => [key, normalizeName(value)]));
}

// Only allow a single edit in longer words, so approximate matches stay bounded.
function oneEdit(a, b) {
  if (a.length > b.length) return oneEdit(b, a);
  if (a.length < 5 || b.length - a.length > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(a.length === b.length ? i + 1 : i) === b.slice(i + 1);
}

export function similarity(a, b) {
  if (!a || !b) return 0;
  const left = new Set(a.split(' '));
  const right = new Set(b.split(' '));
  let union = 0;
  let intersection = 0;
  let useful = false;
  for (const token of new Set([...left, ...right])) {
    const weight = COMMON.has(token) ? 0.25 : 1;
    union += weight;
    if (left.has(token) && right.has(token)) {
      intersection += weight;
      if (weight === 1) useful = true;
    }
  }
  if (!useful) return oneEdit(a, b) && a !== b ? 0.4 : Math.min(0.2, intersection / union);
  if (a === b) return 1;
  if ((' ' + a + ' ').includes(' ' + b + ' ') || (' ' + b + ' ').includes(' ' + a + ' ')) return 0.6;
  return intersection / union;
}

function scoreProject(signals, project, history) {
  const name = normalizeName(project.name);
  const description = normalizeName(project.description);
  const previous = history?.projectId === project.id;
  const reasonCodes = previous ? ['history'] : [];
  let total = 0;
  function add(code, weight, score) {
    if (score > 0) reasonCodes.push(code);
    total += weight * score;
  }
  add('git-remote', 40, Math.max(similarity(signals.repoName, name), similarity(signals.repoName, description)));
  add('composer-name', 30, similarity(signals.composerName, name));
  add('directory-name', 15, similarity(signals.directoryName, name));
  add('description', 10, Math.max(similarity(signals.description, name), similarity(signals.description, description)));
  add('framework', 5, similarity(signals.framework, description));
  const score = Math.max(previous ? 0.9 : 0, Math.round(total * 100) / 10_000);
  const confidence = score >= 0.85 ? 'high' : score >= 0.65 ? 'medium' : 'low';
  return { projectId: project.id, score, confidence, reasonCodes };
}

export function scoreCandidates(signals, projects, history, expired = () => false) {
  const ranked = [];
  for (const project of projects) {
    if (expired()) return [];
    const candidate = scoreProject(signals, project, history);
    if (candidate.score >= 0.45) ranked.push(candidate);
  }
  ranked.sort((a, b) => b.score - a.score || a.projectId - b.projectId);
  const top = ranked.slice(0, 5);
  const previous = ranked.find((item) => item.reasonCodes.includes('history'));
  if (previous && !top.includes(previous)) top[4] = previous;
  return top;
}

export function classify(candidates) {
  const [first, second] = candidates;
  const ambiguity = !!second && Math.round((first.score - second.score) * 10_000) < 1500;
  const select = !ambiguity && first?.confidence === 'high';
  return { candidates, ambiguity, ...(select && { selectedDefault: first.projectId }) };
}

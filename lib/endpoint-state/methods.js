export const pathFromId = id => id.slice(id.indexOf(' ') + 1);

function priority(row, partial) {
  const method = (row.method ?? row.id.split(' ', 1)[0]).toUpperCase();
  const order = method === 'POST' ? '0' : method === 'GET' ? '1' : '2' + method;
  return (partial(row) ? '1' : '0') + order;
}

// Keep the original path order. Callers filter eligibility before choosing a default.
export function onePerPath(rows, partial = row => row.partialSections?.length) {
  const selected = new Map();
  for (const row of rows) {
    const path = row.path ?? pathFromId(row.id);
    const previous = selected.get(path);
    if (!previous || priority(row, partial) < priority(previous, partial)) selected.set(path, row);
  }
  return [...selected.values()];
}

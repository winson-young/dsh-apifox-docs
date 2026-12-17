export const pathFromId = id => id.slice(id.indexOf(' ') + 1);

function priority(row) {
  const method = (row.method ?? row.id.split(' ', 1)[0]).toUpperCase();
  return method === 'POST' ? '0' : method === 'GET' ? '1' : '2' + method;
}

// Keep the original path order. Callers filter eligibility before choosing a default.
export function onePerPath(rows) {
  const selected = new Map();
  for (const row of rows) {
    const path = row.path ?? pathFromId(row.id);
    const previous = selected.get(path);
    if (!previous || priority(row) < priority(previous)) selected.set(path, row);
  }
  return [...selected.values()];
}

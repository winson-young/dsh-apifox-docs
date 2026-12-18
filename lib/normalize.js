// Apifox exports global authentication alongside ordinary operation parameters.
export function isGlobalAuthorization(param) {
  return param?.in === 'header' && typeof param.name === 'string' && param.name.toLowerCase() === 'authorization';
}

const PARAMETER = /^[A-Za-z_][A-Za-z0-9_]*/;

// A route constraint may contain quantifiers, groups and character classes.
function constraintEnd(path, start, opening, closing) {
  let depth = 1;
  let characterClass = false;
  for (let i = start; i < path.length; i++) {
    const char = path[i];
    if (char === '\\') {
      i++;
    } else if (characterClass) {
      if (char === ']') characterClass = false;
    } else if (char === '[') {
      characterClass = true;
    } else if (char === opening) {
      depth++;
    } else if (char === closing && --depth === 0) {
      return i;
    }
  }
  return -1;
}

/** Convert a static framework path to the canonical path and its parameters. */
export function normalizeRoutePath(input) {
  const invalid = () => ({ path: null, params: [] });
  if (typeof input !== 'string' || /[\u0000-\u0020\u007f]/.test(input)) return invalid();
  const path = input.startsWith('/') ? input : '/' + input;
  const params = [];
  const optionalGroups = [];
  let normalized = '';

  for (let i = 0; i < path.length;) {
    const char = path[i];
    if (char === '[') {
      optionalGroups.push({ count: params.length, offset: normalized.length });
      i++;
      continue;
    }
    if (char === ']') {
      const group = optionalGroups.pop();
      // Optional literal suffixes cannot be represented by a canonical path parameter.
      const suffix = group && normalized.slice(group.offset);
      if (!group || params.length === group.count || !/^(?:\/?\{[A-Za-z_][A-Za-z0-9_]*\})+$/.test(suffix)) {
        return invalid();
      }
      i++;
      continue;
    }
    if (char !== ':' && char !== '<' && char !== '{') {
      if (/[?}>(#*\\)]/.test(char)) return invalid();
      normalized += char;
      i++;
      continue;
    }
    const name = path.slice(i + 1).match(PARAMETER)?.[0];
    if (!name) return invalid();
    let end = i + 1 + name.length;
    let required = optionalGroups.length === 0;
    if (path[end] === '?') {
      required = false;
      end++;
    }
    if (char === '{' && path[end] === ':') {
      const constraint = constraintEnd(path, end + 1, '{', '}');
      if (constraint <= end + 1) return invalid();
      end = constraint;
    }
    if (char === '{' || char === '<') {
      if (path[end] !== (char === '{' ? '}' : '>')) return invalid();
      end++;
    }
    if (path[end] === '(') {
      const constraint = constraintEnd(path, end + 1, '(', ')');
      if (constraint <= end + 1) return invalid();
      end = constraint + 1;
    }
    if (path[end] === '?') {
      required = false;
      end++;
    }
    if (params.some((p) => p.name === name)) return invalid();
    params.push({ in: 'path', name, required, schema: {} });
    normalized += '{' + name + '}';
    i = end;
  }
  if (optionalGroups.length) return invalid();
  return { path: normalized.replace(/\/+$/, '') || '/', params };
}

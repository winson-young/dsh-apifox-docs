import { phpType } from './response.js';

// Parse only closed, named PHPDoc array shapes. An unsupported member invalidates
// the whole shape: it must not be replaced by the scanner's string fallback.
export function returnShape(method) {
  const doc = method.leadingComments?.findLast((comment) => comment.value?.startsWith('/**'))?.value;
  if (!doc || doc.length > 16384) return;
  const text = doc.slice(3, -2).split(/\r?\n/).map(line => line.trim().replace(/^\*\s*/, '')).join('\n');
  const tags = [...text.matchAll(/@(?:phpstan-|psalm-)?return\b/g)];
  if (tags.length !== 1 || tags[0][0] !== '@return' || !/^@return\s/m.test(text)) return;
  let pos = tags[0].index + '@return'.length;
  let remaining = 256;
  function take(pattern) {
    pattern.lastIndex = pos;
    const token = pattern.exec(text);
    if (!token) return;
    pos = pattern.lastIndex;
    return token[1] ?? token[0];
  }

  function shape(depth) {
    const fields = new Map();
    const required = [];
    while (!take(/\s*}/y)) {
      if (fields.size && !take(/\s*,/y)) return;
      if (fields.size && take(/\s*}/y)) break;
      const key = take(/\s*([A-Za-z_][A-Za-z_0-9]*)/y);
      if (!key || fields.has(key)) return;
      if (!take(/\s*\?/y)) required.push(key);
      if (!take(/\s*:/y)) return;
      const child = member(depth + 1);
      if (!child) return;
      fields.set(key, child);
    }
    // Without any required keys PHP may serialize an empty array as [] instead of {}.
    if (!required.length) return;
    return { type: 'object', properties: Object.fromEntries(fields), required };
  }

  function member(depth) {
    if (depth > 16 || --remaining < 0) return;
    const nullable = take(/\s*\?/y);
    let schema;
    if (take(/\s*array\s*\{/y)) {
      schema = shape(depth);
    } else if (take(/\s*list\s*</y)) {
      const items = member(depth + 1);
      if (!items || !take(/\s*>/y)) return;
      schema = { type: 'array', items };
    } else {
      const scalar = take(/\s*(int|integer|float|double|string|bool|boolean)\b/y);
      if (scalar) schema = phpType(scalar);
    }
    if (!schema) return;
    if (take(/\[\]/y)) schema = { type: 'array', items: schema };
    if (nullable || take(/\s*\|\s*null\b/y)) schema.nullable = true;
    return schema;
  }

  const nullable = take(/\s*\?/y);
  if (!take(/\s*array\s*\{/y)) return;
  const result = shape(0);
  if (!result) return;
  if (nullable || take(/\s*\|\s*null\b/y)) result.nullable = true;
  // Allow prose after the type, but never consume just the prefix of a union or list.
  if (/^(?:\S|\s+[|&\[<,}?])/u.test(text.slice(pos))) return;
  return result;
}

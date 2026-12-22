import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readProjectFile } from '../project-files.js';
import { digest, generation, MAX_BYTES, MAX_ENTRIES, readSnapshot, replaceSnapshot } from './store.js';

export { clearScanCache } from './store.js';

const FRAGMENT_VERSION = 2; // v1 omitted end offsets needed to resolve assignments before validation.
const MAX_FRAGMENT = 4 * 1024 * 1024;
const dependencies = ['composer.json', 'composer.lock', 'vendor/autoload.php',
  'vendor/composer/autoload_psr4.php', 'vendor/composer/autoload_classmap.php', 'vendor/composer/autoload_static.php',
  'vendor/composer/autoload_namespaces.php', 'vendor/composer/autoload_files.php', 'vendor/composer/autoload_real.php'];

async function profileHash(root, settings, signal) {
  const hashes = await Promise.all(dependencies.map(async file => {
    try { return digest(await readProjectFile(root, file, signal)).toString('hex'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
  }));
  return digest(JSON.stringify([FRAGMENT_VERSION, root, settings, hashes]));
}

// The source-derived key is never stored. A fragment requires the current source,
// relative path and parser profile even to recover literal values and PHPDoc.
function encode(key, id, ast) {
  const json = JSON.stringify(ast, (name, value) => {
    if (name === 'loc') return {
      start: { line: value.start.line, offset: value.start.offset },
      end: { line: value.end.line, offset: value.end.offset },
    };
    if (name === 'raw' || name === 'comments' || name === 'trailingComments') return undefined;
    return value;
  });
  const length = 64 + Buffer.byteLength(json);
  if (length > MAX_FRAGMENT) return;
  const header = Buffer.allocUnsafe(64);
  header.writeUInt32BE(length);
  id.copy(header, 4);
  const nonce = randomBytes(12);
  nonce.copy(header, 36);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const content = cipher.update(json);
  cipher.final();
  cipher.getAuthTag().copy(header, 48);
  return Buffer.concat([header, content]);
}

function decode(key, fragment) {
  if (!fragment || fragment.length > MAX_FRAGMENT) return;
  const cipher = createDecipheriv('aes-256-gcm', key, fragment.subarray(36, 48));
  cipher.setAuthTag(fragment.subarray(48, 64));
  const content = cipher.update(fragment.subarray(64));
  cipher.final();
  const ast = JSON.parse(content.toString('utf8'));
  if (ast?.kind === 'program' && Array.isArray(ast.children)) return ast;
}

const bounded = (value, limit) => Number.isSafeInteger(value) && value >= 0 ? Math.min(value, limit) : limit;

async function fragments(writer, { projectRoot, settings, signal, cacheLimits = {} }) {
  const profile = await profileHash(projectRoot, settings, signal);
  const { before, entries } = readSnapshot(writer, profile, signal);
  const maxBytes = bounded(cacheLimits.maxBytes, MAX_BYTES);
  const maxEntries = bounded(cacheLimits.maxEntries, MAX_ENTRIES);
  const used = new Map();
  let size = 64;
  let dirty = false;
  return {
    parse(text, path, fresh, metrics) {
      const key = createHash('sha256').update(profile).update(path).update('\0').update(text).digest();
      const id = digest(key);
      const name = id.toString('hex');
      let entry = entries.get(name);
      let ast;
      try { ast = decode(key, entry); } catch { /* authentication or format failure is a miss */ }
      if (ast) metrics.cacheHits++;
      else {
        ast = fresh(text, path);
        dirty = true;
        try { entry = encode(key, id, ast); } catch { entry = undefined; }
      }
      if (entry && entry.length + 64 <= maxBytes && maxEntries) {
        used.set(name, entry);
        size += entry.length;
        while (size > maxBytes || used.size > maxEntries) {
          const oldest = used.keys().next().value;
          size -= used.get(oldest).length;
          used.delete(oldest);
        }
      }
      return ast;
    },
    get changed() { return dirty || used.size !== entries.size; },
    commit(valid, discard) {
      const snapshot = maxBytes < 64 ? null : discard ? [] : [...used.values()];
      replaceSnapshot(writer, before, profile, snapshot, () => !signal?.aborted && valid());
    },
  };
}

function compareShadow(metrics, result, full) {
  metrics.shadowMatch = isDeepStrictEqual(result, full);
  if (metrics.shadowMatch) return;
  const count = Math.max(result.endpoints.length, full.endpoints.length);
  for (let index = 0; index < count; index++) {
    const a = result.endpoints[index];
    const b = full.endpoints[index];
    if (!isDeepStrictEqual(a, b)) {
      // Route text can contain secrets. Identify the first mismatch by index and digest.
      metrics.firstDifference = { index, endpointHash: digest((b ?? a).id).toString('hex').slice(0, 16) };
      return;
    }
  }
}

export async function scanWithFragments(options, scan, metrics) {
  const { projectRoot, storageHome, signal, incremental, canWriteCache = () => true, verifyScan } = options;
  const writer = generation(storageHome, projectRoot);
  try {
    const cache = await fragments(writer, options).catch(() => undefined);
    signal?.throwIfAborted();
    if (!cache) metrics.fallback = true;
    let result;
    try { result = await scan(cache, metrics); }
    catch (error) {
      signal?.throwIfAborted();
      if (!cache) throw error;
      metrics.fallback = true;
      return await scan(undefined, metrics);
    }
    if (incremental === 'shadow' || (!result.sourceComplete && metrics.cacheHits)) {
      const reference = { parsedFiles: 0, cacheHits: 0 };
      const full = await scan(undefined, reference);
      if (incremental === 'shadow') {
        metrics.shadowParsedFiles = reference.parsedFiles;
        compareShadow(metrics, result, full);
      } else {
        metrics.fallback = true;
        metrics.parsedFiles += reference.parsedFiles;
      }
      result = full;
    }
    signal?.throwIfAborted();
    const discard = metrics.shadowMatch === false;
    if (cache && (cache.changed || discard) && result.sourceComplete && !metrics.fallback && canWriteCache()) {
      await verifyScan?.();
      try { cache.commit(canWriteCache, discard); } catch { /* best effort */ }
    }
    signal?.throwIfAborted();
    return result;
  } finally { writer.close(); }
}

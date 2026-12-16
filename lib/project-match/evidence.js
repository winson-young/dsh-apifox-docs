import { win32 } from 'node:path';
import { readProjectFile } from '../project-files.js';

function originName(text) {
  let origin = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) origin = /^\s*\[remote\s+"origin"\s*\]/i.test(line);
    if (!origin) continue;
    const match = /^\s*url\s*=\s*(?:"([^"]+)"|([^\s;]+))/i.exec(line);
    if (!match) continue;
    const url = (match[1] ?? match[2]).split(/[?#]/, 1)[0];
    const path = url.includes('://') ? new URL(url).pathname : url.replace(/^[^/\\:]+:/, '');
    const name = decodeURIComponent(win32.basename(path)).replace(/\.git$/i, '');
    if (name && !/[@:/\\?#=]/.test(name)) return name;
    return;
  }
}

// Read only bounded regular files under the selected root. Invalid UTF-8 decodes
// to U+FFFD in readProjectFile and is discarded along with malformed metadata.
async function optional(root, path, parse, signal) {
  try {
    const text = await readProjectFile(root, path, signal);
    if (!text.includes('\uFFFD')) return parse(text.replace(/^\uFEFF/, ''));
  } catch {
    signal?.throwIfAborted();
  }
}

export async function readEvidence(root, framework, signal) {
  const [repoName, composer] = await Promise.all([
    optional(root, '.git/config', originName, signal),
    optional(root, 'composer.json', JSON.parse, signal),
  ]);
  return {
    repoName, directoryName: win32.basename(root), framework,
    composerName: typeof composer?.name === 'string' ? win32.basename(composer.name) : undefined,
    description: typeof composer?.description === 'string' ? composer.description : undefined,
  };
}

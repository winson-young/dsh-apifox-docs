import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const gitTimeout = 3_000;
const gitMaxBuffer = 64 * 1024;
const detachedHead = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

async function findGit(git, signal) {
  if (isAbsolute(git)) return git;
  if (git !== 'git') return undefined;
  // Resolve before changing cwd so a project-local executable cannot shadow Git.
  const windows = process.platform === 'win32';
  const pathEntry = Object.keys(process.env).find((name) => windows ? name.toUpperCase() === 'PATH' : name === 'PATH');
  const searchPath = process.env[pathEntry] ?? (windows ? '' : '/usr/bin:/bin');
  for (const entry of searchPath.split(delimiter)) {
    signal?.throwIfAborted();
    const directory = windows ? entry.replace(/^"(.*)"$/, '$1') : entry;
    if (!isAbsolute(directory)) continue;
    const candidate = resolve(directory, windows ? 'git.exe' : 'git');
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      return candidate;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
}

function gitEnvironment() {
  // GIT_DIR, GIT_WORK_TREE, GIT_CONFIG_* and other overrides belong to the
  // caller's repository or invocation, so discover the repository afresh.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
  };
}

function readGit(git, cwd, signal) {
  const env = gitEnvironment();
  return async (args, allowMissing = false) => {
    signal?.throwIfAborted();
    try {
      const { stdout } = await exec(git, args, {
        cwd, env, signal, shell: false, windowsHide: true,
        encoding: 'buffer', timeout: gitTimeout, maxBuffer: gitMaxBuffer,
      });
      signal?.throwIfAborted();
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout);
    } catch (error) {
      signal?.throwIfAborted();
      // Quiet symbolic-ref and a missing config key both exit 1 without output.
      if (allowMissing && error.code === 1 && !error.stdout?.length && !error.stderr?.length) return undefined;
      throw error;
    }
  };
}

function gitLine(output) {
  return output.replace(process.platform === 'win32' ? /\r?\n$/ : /\n$/, '');
}

function localOrigin(path, repository) {
  // A local-looking remote may name a network share or traverse a symlink.
  // Keep its path spelling and anchor relative paths to the current repository.
  const qualified = process.platform === 'win32' ? /^(?:[a-z]:[\/\\]|[\/\\]{2})/i.test(path) : isAbsolute(path);
  return ['local', process.platform, qualified ? '' : repository, path];
}

function normalizeOrigin(raw, repository) {
  if (!raw || /[\0\r\n]/.test(raw)) return undefined;
  const url = raw.match(/^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i);
  if (url) {
    const scheme = url[1].toLowerCase();
    if (scheme === 'file') {
      const [, , host, path] = url;
      if (!path || /[\s@\\%]/.test(host)) return undefined;
      const qualifies = process.platform !== 'win32' || host || /^\/[a-z]:\//i.test(path);
      return ['file', process.platform, qualifies ? '' : repository, host.toLowerCase(), path];
    }
    if (!['https', 'http', 'ssh', 'git', 'ftp', 'ftps'].includes(scheme)) return undefined;
    const authority = url[2].slice(url[2].lastIndexOf('@') + 1);
    if (!authority || !url[3] || /[\s\\%]/.test(authority) || (!authority.includes(']') && authority.split(':').length > 2)) {
      return undefined;
    }
    try {
      const { hostname, port } = new URL(scheme + '://' + authority);
      const defaultPort = { ssh: '22', git: '9418', ftps: '990' }[scheme];
      return [scheme, hostname.toLowerCase(), port === defaultPort ? '' : port, url[3]];
    } catch {
      return undefined;
    }
  }
  if (isAbsolute(raw) || /^[./\\]/.test(raw) || (process.platform === 'win32' && /^[a-z]:/i.test(raw))) {
    return localOrigin(raw, repository);
  }
  const scp = raw.match(/^(?:[^@:/\\\s]+@)?(\[[^\]]+\]|[^@:/\\\s]+):([^?#]+)(?:[?#].*)?$/);
  if (scp) {
    try {
      const host = new URL('ssh://' + scp[1]).hostname.toLowerCase();
      const path = scp[2];
      // scp syntax can address a path relative to the user's home.
      return [path.startsWith('/') ? 'ssh' : 'ssh-relative', host, '', path];
    } catch {
      return undefined;
    }
  }
  if (!raw.includes(':')) return localOrigin(raw, repository);
  return undefined;
}

async function gitIdentity(realRoot, git, signal) {
  const read = readGit(git, realRoot, signal);
  const location = await read(['rev-parse', '--is-inside-work-tree', '--show-toplevel']);
  const separator = location.indexOf('\n');
  if (separator < 0 || gitLine(location.slice(0, separator + 1)) !== 'true') return undefined;
  const rootPath = gitLine(location.slice(separator + 1));
  if (!isAbsolute(rootPath)) return undefined;
  const repository = await realpath(rootPath);
  const subpath = relative(repository, realRoot);
  if (subpath === '..' || subpath.startsWith('..' + sep) || isAbsolute(subpath)) return undefined;

  const [ref, origin] = await Promise.all([
    read(['symbolic-ref', '--quiet', 'HEAD'], true),
    read(['config', '--local', '--no-includes', '--null', '--get-all', 'remote.origin.url'], true),
  ]);
  let branch;
  if (ref !== undefined) {
    const name = gitLine(ref);
    if (!name.startsWith('refs/heads/') || name.length === 'refs/heads/'.length || /[\x00-\x20\x7f:]/.test(name)) return undefined;
    branch = name.slice('refs/heads/'.length);
  } else {
    const head = gitLine(await read(['rev-parse', '--verify', 'HEAD']));
    if (!detachedHead.test(head)) return undefined;
    branch = 'detached:' + head;
  }

  const remote = normalizeOrigin(origin?.split('\0', 1)[0], repository);
  let repositoryKey = remote && ['origin', remote];
  if (!repositoryKey) {
    const common = gitLine(await read(['rev-parse', '--git-common-dir']));
    if (!common) return undefined;
    repositoryKey = ['common-dir', await realpath(resolve(realRoot, common))];
  }
  return { branch, parts: [repositoryKey, subpath.split(sep).join('/'), branch] };
}

export const TARGET_FIELDS = ['projectId', 'branchId', 'moduleId', 'targetEndpointFolderId', 'targetSchemaFolderId'];

export async function resolveBaselineIdentity(projectRoot, options = {}) {
  const target = { ...options };
  const identify = await resolveIdentityForTarget(projectRoot, options);
  return identify(target);
}

// Compare destinations against one canonical workspace and Git snapshot.
export async function resolveIdentityForTarget(projectRoot, { signal, git = 'git' } = {}) {
  signal?.throwIfAborted();
  const realRoot = await realpath(projectRoot);
  signal?.throwIfAborted();
  if (!(await stat(realRoot)).isDirectory()) throw new TypeError('基线项目路径必须是目录。');
  signal?.throwIfAborted();

  let repository;
  try {
    const executable = await findGit(git, signal);
    if (executable) repository = await gitIdentity(realRoot, executable, signal);
  } catch {
    // Git's diagnostics can contain sensitive repository configuration.
  }
  signal?.throwIfAborted();
  return options => identityForTarget(realRoot, repository, options);
}

function identityForTarget(realRoot, repository, options) {
  const target = Object.fromEntries(TARGET_FIELDS.filter((field) => options[field] != null)
    .map((field) => [field, options[field]]));
  const mode = repository ? 'git' : 'path';
  const destination = TARGET_FIELDS.map((field) => target[field]);
  // Keep default-target paths stable so the next successful scan replaces the old file.
  while (destination.length > 2 && destination.at(-1) === undefined) destination.pop();
  const key = createHash('sha256')
    .update(JSON.stringify([mode, repository?.parts ?? [realRoot], ...destination]))
    .digest('hex').slice(0, 24);
  return {
    key, projectRoot: realRoot, mode,
    ...(repository && { branch: repository.branch }),
    ...target,
  };
}

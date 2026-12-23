import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { cleanText } from '../changes/contract.js';
import { observation } from '../folder-check.js';
import { isRevision } from '../session-preferences.js';
import { isUnknownAttempt } from '../endpoint-state/projector.js';

export const kinds = ['first-publish', 'sync', 'retry', 'delete', 'ignore', 'unignore'];
export const statuses = ['running', 'success', 'partial', 'failed', 'uncertain', 'cancelled'];
export const sessionHash = (id) => createHash('sha256').update(id).digest('hex');
const actions = ['create', 'update', 'delete', 'ignore', 'unignore', 'sync'];
const results = ['success', 'failed', 'uncertain', 'skipped'];
const codeOf = (code) => typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined;
const fingerprint = (s) => typeof s === 'string' && /^(?:removed:)?[a-f0-9]{8,64}$/.test(s) ? s : undefined;
const label = (s) => typeof s === 'string' ? cleanText(s).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 256) : undefined;
const idOf = (n) => Number.isSafeInteger(n) && n > 0 ? n : undefined;

const uploads = new Set(['first-publish', 'sync', 'retry']);
const recommended = new Set(['sibling', 'controller', 'prefix', 'hierarchy', 'mapping', 'previous']);

// This records the prepared import, not evidence about the folder after upload.
function destinationOf(value, token) {
  const { source, path, folderId } = value ?? {};
  if (source === 'fixed' && idOf(folderId) && path === undefined) return { source, folderId };
  if (folderId === undefined) {
    const optionalPath = source === 'existing' || source === 'manual';
    if ((source === 'root' || optionalPath) && path === undefined) return { source };
    if ((optionalPath || recommended.has(source)) && typeof path === 'string'
      && path.trim() && path.length <= 512 && !/\p{Cc}/u.test(path)) {
      const safe = cleanText(path, token);
      return { source, path: safe.length <= 512 ? safe : '[redacted]' };
    }
  }
  throw new TypeError('Invalid upload destination');
}

export function checkDestinations({ kind, items, folderCheck }, token) {
  const upload = uploads.has(kind);
  if (upload && (!Array.isArray(items) || !items.length)) throw new TypeError('Missing upload items');
  const counts = { matched: 0, mismatch: 0, pending: 0 };
  for (const { destination, result, folderCheck: check } of items ?? []) {
    const expected = upload ? destinationOf(destination) : undefined;
    if (!isDeepStrictEqual(destination, expected)) throw new TypeError('Invalid stored destination');
    if (!folderCheck || !upload || result !== 'success') {
      if (check !== undefined) throw new TypeError('Unexpected folder check');
      continue;
    }
    if (!isDeepStrictEqual(check, observation(destination, check?.path, token))) {
      throw new TypeError('Invalid folder check');
    }
    counts[check.status]++;
  }
  if (folderCheck !== undefined) {
    const checkedAt = folderCheck?.checkedAt;
    if (!Object.values(counts).some(Boolean) || typeof checkedAt !== 'string' || !Number.isFinite(Date.parse(checkedAt))
      || new Date(checkedAt).toISOString() !== checkedAt
      || !isDeepStrictEqual(folderCheck, { ...counts, checkedAt })) throw new TypeError('Invalid folder check summary');
  }
}

// Attach a complete observation without changing upload outcomes or verification evidence.
export function withFolderChecks(operation, checks, token) {
  const byId = new Map();
  for (const { endpointId, status, path } of checks.items) {
    if (byId.has(endpointId)) throw new TypeError('Duplicate folder observation');
    byId.set(endpointId, { status, ...(path !== undefined && { path }) });
  }
  const items = operation.items.map(item => {
    if (item.result !== 'success') return item;
    const folderCheck = byId.get(item.endpointId);
    if (!byId.delete(item.endpointId)) throw new TypeError('Missing folder observation');
    return { ...item, folderCheck };
  });
  if (byId.size) throw new TypeError('Unexpected folder observation');
  const updated = { ...operation, items, folderCheck: { ...checks.summary } };
  checkDestinations(updated, token);
  return updated;
}

export function makeOperation(input, time) {
  const { scopeKey, kind, target, operationId = randomUUID(), sessionId, startedAt = time } = input;
  const sessionIdHash = sessionId ? sessionHash(sessionId) : input.sessionIdHash;
  if (!isRevision(operationId) || !kinds.includes(kind) || !/^[a-f0-9]{64}$/.test(sessionIdHash)
    || !scopeKey || !idOf(target.projectId) || !input.items?.length) throw new TypeError('Invalid operation');
  const unique = new Map();
  for (const item of input.items) {
    const match = /^([A-Z]+) (\/[^?#\x00-\x1f]*)/.exec(cleanText(item.endpointId, input.token));
    if (!match) throw new TypeError('Invalid endpoint');
    const [endpointId, method, path] = match;
    if (unique.has(endpointId)) throw new TypeError('Ambiguous endpoint');
    unique.set(endpointId, { endpointId, method, path,
      ...(uploads.has(kind) && { destination: destinationOf(item.destination, input.token) }),
      action: actions.includes(item.action) ? item.action : 'sync',
      underlyingKind: ['added', 'modified', 'removed', 'unpublished', 'none', 'synced'].includes(item.underlyingKind)
        ? item.underlyingKind : undefined,
      fingerprintBefore: fingerprint(item.fingerprintBefore), fingerprintAfter: fingerprint(item.fingerprintAfter),
      result: 'pending' });
  }
  return { version: 1, operationId, scopeKey, kind, sessionIdHash, startedAt,
    target: { projectId: target.projectId, projectName: label(cleanText(target.projectName, input.token)), branchId: idOf(target.branchId),
      moduleId: idOf(target.moduleId), branchName: label(cleanText(target.branchName, input.token)) },
    items: [...unique.values()], status: 'running' };
}

export function updateOperation(operation, patch, finishedAt) {
  const changes = new Map((patch.items ?? []).map((item) => [item.endpointId, item]));
  const summary = { selected: operation.items.length, succeeded: 0, failed: 0, uncertain: 0, skipped: 0 };
  const items = operation.items.map((item) => {
    const change = changes.get(item.endpointId);
    let next = item;
    if (change && results.includes(change.result)) {
      next = { ...item, result: change.result, code: codeOf(change.code) };
    } else if (item.result === 'pending' && (finishedAt || patch.interrupted)) {
      next = { ...item, result: patch.interrupted ? 'uncertain' : 'skipped' };
    }
    if (next.result === 'success') summary.succeeded++;
    else if (results.includes(next.result)) summary[next.result]++;
    return next;
  });
  let status = 'running';
  if (finishedAt || patch.interrupted) {
    if (summary.uncertain) status = 'uncertain';
    else if (summary.succeeded === summary.selected) status = 'success';
    else if (patch.cancelled) status = 'cancelled';
    else status = summary.succeeded ? 'partial' : 'failed';
  }
  const code = codeOf(patch.code);
  const updated = { ...operation, items, summary, status, ...(finishedAt && { finishedAt }), ...(code && { error: { code } }) };
  if (!patch.folderChecks) return updated;
  try { return withFolderChecks(updated, patch.folderChecks, patch.token); }
  catch { return updated; } // Invalid optional evidence must never turn a successful upload into a failure.
}

// A later attempt on the same endpoint is not evidence about this operation.
export function checkEvidence(operation, baseline, checkedAt) {
  const facts = [];
  for (const item of operation.items) {
    if (item.result !== 'uncertain') continue;
    const { endpointId, fingerprintAfter } = item;
    const confirmation = baseline?.confirmations[endpointId];
    const attempt = baseline?.attempts[endpointId];
    let status = 'still-unknown';
    if (confirmation?.operationId === operation.operationId && confirmation.fingerprint === fingerprintAfter) {
      status = 'confirmed';
    } else if (attempt?.operationId === operation.operationId && attempt.fingerprint === fingerprintAfter
      && !isUnknownAttempt(attempt) && attempt.code !== 'REMOTE_MISMATCH') {
      status = 'failed';
    }
    facts.push({ endpointId, status });
  }
  const status = facts.some((item) => item.status === 'still-unknown') || !facts.length ? 'still-unknown'
    : facts.some((item) => item.status === 'failed') ? 'failed' : 'confirmed';
  return { status, checkedAt, facts };
}

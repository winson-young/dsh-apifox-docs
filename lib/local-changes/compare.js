import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { cleanText } from '../changes/contract.js';
import { fieldChanges } from '../changes/details.js';
import { comparableContracts } from '../contract-coverage.js';
import { pathFromId } from '../endpoint-state/methods.js';
import { fingerprintEndpoint, reviewDigest } from '../fingerprint.js';

const sections = ['params', 'requestBody', 'responses'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validId = (id, token) => typeof id === 'string' && id.length <= 4096 && /^[A-Z]+ \/[^\s\p{Cc}]*$/u.test(id)
  && cleanText(id, token) === id;
const validCode = (code, token) => typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(code) && cleanText(code, token) === code;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const short = value => typeof value === 'string' && /^[a-f0-9]{8}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const indexFields = ['summary', 'description', 'tags', ...sections];

// Field names in a normalized schema are array values, never user-controlled object keys.
function safeKeys(value, depth = 0) {
  if (value === null || typeof value !== 'object') return true;
  if (depth > 256) return false;
  if (Array.isArray(value)) return value.every(child => safeKeys(child, depth + 1));
  return Object.keys(value).every(key => key !== '__proto__' && key !== 'prototype' && key !== 'constructor'
    && safeKeys(value[key], depth + 1));
}

function validIndex(value) {
  return record(value) && Object.keys(value).every(key => indexFields.includes(key))
    && (value.params === undefined || Array.isArray(value.params))
    && (value.responses === undefined || Array.isArray(value.responses))
    && (value.requestBody == null || record(value.requestBody));
}

export function validLocalState(state, token) {
  function observed(row) {
    return short(row?.fingerprint) && digest(row.signature) && (!Object.hasOwn(row, 'receipt') || digest(row.receipt))
      && ['certain', 'uncertain'].includes(row.confidence) && validIndex(row.contract)
      && (row.confidence === 'certain' ? !Object.hasOwn(row, 'reviewable') : typeof row.reviewable === 'boolean')
      && sections.every(key => ['complete', 'partial', 'unknown'].includes(row.completeness?.[key])
        && (row.completeness[key] !== 'complete' || Object.hasOwn(row.contract, key)))
      && Array.isArray(row.diagnosticCodes) && row.diagnosticCodes.every(code => validCode(code, token));
  }
  if (!record(state?.observations) || !record(state.pending) || !safeKeys(state)) return false;
  for (const [id, row] of Object.entries(state.observations)) if (!validId(id, token) || !observed(row)) return false;
  for (const [id, row] of Object.entries(state.pending)) {
    if (!validId(id, token) || row?.id !== id || !digest(row.version)
      || !['localAdded', 'localModified', 'reviewRequired', 'localRemoved'].includes(row.kind)
      || (row.baseFingerprint !== undefined && !short(row.baseFingerprint))
      || (row.base !== undefined && (!digest(row.base?.signature) || !validIndex(row.base.fields)))) return false;
    const current = state.observations[id];
    if (row.kind === 'localRemoved') {
      if (current || !row.base || !observed(row.removed)) return false;
    } else if (!current || row.fingerprint !== current.fingerprint || row.removed || changeKind(current, row.base) !== row.kind) return false;
  }
  return true;
}

function coverage(endpoint) {
  const completeness = {};
  for (const key of sections) {
    const value = endpoint.completeness ? endpoint.completeness[key] : endpoint.confidence === 'certain' && 'complete';
    completeness[key] = value === 'complete' || value === 'partial' ? value : 'unknown';
  }
  return completeness;
}

// Keep a digest of all known data (including partial results), but only index trusted
// sections. Missing keys have never been trusted; null means known to be absent.
function observe(endpoint, last, confirmation, token) {
  const { fingerprint, contract: current } = fingerprintEndpoint(endpoint);
  const { handler, method, path, ...fields } = current;
  const completeness = coverage(endpoint);
  const diagnosticCodes = [...new Set((endpoint.diagnosticCodes ?? []).filter(code => validCode(code, token)))].sort();
  const confidence = endpoint.confidence === 'certain' && !diagnosticCodes.length
    && sections.every(key => completeness[key] === 'complete') ? 'certain' : 'uncertain';
  const signature = hash([method, path, fields, confidence, completeness, diagnosticCodes]);
  const contract = JSON.parse(JSON.stringify(fields, (_, value) => typeof value === 'string' ? cleanText(value, token) : value));
  for (const key of ['summary', 'description', 'tags']) contract[key] ??= null;
  for (const key of sections) {
    if (completeness[key] === 'complete') contract[key] ??= null;
    else if (last && Object.hasOwn(last.contract, key)) contract[key] = last.contract[key];
    else delete contract[key];
  }

  // A previously seen upload, a path match or even a verified remote observation
  // isn't a new upload of this local version. Do not rely on the short fingerprint alone.
  const receipt = confirmation?.confirmedAt && !confirmation.observedRemote && !confirmation.remoteMissing && !confirmation.remoteIdKey
    ? hash([confirmation.confirmedAt, confirmation.operationId]) : last?.receipt;
  const uploaded = last && receipt !== last.receipt && confirmation.fingerprint === fingerprint
    && isDeepStrictEqual(confirmation.contract, current) && (confidence === 'certain'
      || (endpoint.reviewable && confirmation.reviewDigest === reviewDigest(endpoint, current)));
  const observation = { fingerprint, signature, confidence, completeness, diagnosticCodes, contract,
    ...(confidence === 'uncertain' && { reviewable: endpoint.reviewable === true }), ...(receipt && { receipt }) };
  return { observation, uploaded };
}

// A reverse patch relative to the latest trusted index avoids persisting a second
// copy of every unchanged section. Newly trusted sections start their own history.
function origin(last, change, current) {
  if (!last || (change && !change.base)) return;
  const base = change?.base ?? { signature: last.signature, fields: {} };
  const fields = {};
  for (const key of Object.keys(last.contract)) {
    const value = Object.hasOwn(base.fields, key) ? base.fields[key] : last.contract[key];
    if (!isDeepStrictEqual(value, current.contract[key])) fields[key] = value;
  }
  return { signature: base.signature, fields };
}

function changeKind(current, base) {
  const modified = base && Object.keys(base.fields).length > 0;
  if (current.confidence === 'uncertain') {
    if (modified || base?.signature !== current.signature) return 'reviewRequired';
  } else if (!base) return 'localAdded';
  else if (modified) return 'localModified';
}

function startFingerprint(last, change) {
  return change ? change.baseFingerprint : last?.confidence === 'certain' ? last.fingerprint : undefined;
}

/** Accept only complete, stable scans. The caller supplies a monotonic epoch per scope. */
export function compareLocal(previous, endpoints, { confirmations = {}, epoch = 1, token } = {}) {
  const observations = {};
  const pending = {};
  const uploadedPaths = new Set();
  for (const endpoint of endpoints) {
    const { id, method, path } = endpoint;
    if (!validId(id, token) || id !== method + ' ' + path || Object.hasOwn(observations, id)) {
      throw Object.assign(new Error('无法安全识别本地接口。'), { code: 'LOCAL_STORAGE' });
    }
    const change = previous?.pending[id];
    const last = previous?.observations[id] ?? change?.removed;
    const { observation, uploaded } = observe(endpoint, last, confirmations[id], token);
    observations[id] = observation;
    if (uploaded) uploadedPaths.add(path);
    if (!previous || uploaded) continue;
    if (previous.observations[id]?.signature === observation.signature) {
      if (change) pending[id] = change;
      continue;
    }
    const base = origin(last, change, observation);
    const kind = changeKind(observation, base);
    if (!kind) continue;
    const baseFingerprint = startFingerprint(last, change);
    const version = hash([epoch, id, kind, base?.signature, observation.signature]);
    pending[id] = { id, kind, version, fingerprint: observation.fingerprint,
      ...(base && { base }), ...(baseFingerprint && { baseFingerprint }) };
  }

  for (const [id, change] of Object.entries(previous?.pending ?? {})) {
    if (change.kind === 'localRemoved' && !observations[id]) pending[id] = change;
  }
  for (const [id, last] of Object.entries(previous?.observations ?? {})) {
    if (observations[id]) continue;
    const change = previous.pending[id];
    const remote = confirmations[id];
    if (change && !change.base && (!remote || remote.remoteMissing || remote.remoteIdKey)) continue;
    const base = change?.base ?? { signature: last.signature, fields: {} };
    const baseFingerprint = startFingerprint(last, change?.base ? change : null);
    const version = hash([epoch, id, 'localRemoved', base.signature]);
    pending[id] = { id, kind: 'localRemoved', version, base, removed: last, ...(baseFingerprint && { baseFingerprint }) };
  }
  // A matching receipt completes the path, not just the chosen verb. Observations stay method-specific.
  if (uploadedPaths.size) {
    for (const id of Object.keys(pending)) if (uploadedPaths.has(pathFromId(id))) delete pending[id];
  }
  return { observations, pending };
}

export function dismissLocal(state, id, version) {
  if (!state || !Object.hasOwn(state.pending, id) || state.pending[id].version !== version) return null;
  const pending = { ...state.pending };
  const path = pathFromId(id);
  for (const key of Object.keys(pending)) if (pathFromId(key) === path) delete pending[key];
  return { observations: state.observations, pending };
}

export function localDetails(state, id, options = {}) {
  const base = state?.pending[id]?.base;
  const current = state?.observations[id];
  if (!base || !current) return [];
  const before = {};
  const after = {};
  for (const [key, value] of Object.entries(base.fields)) {
    if (value !== null) before[key] = value;
    if (current.contract[key] != null) after[key] = current.contract[key];
  }
  const pair = comparableContracts({ contract: before }, current, after);
  return fieldChanges(...pair, options);
}

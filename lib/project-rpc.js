import { isAbsolute } from 'node:path';
import { isProjectId, isRevision as uuid, isSessionId } from './session-projects.js';
import { validLocalFilters } from './local-changes/filters.js';
import { validFolderChoices } from './folder-index/choices.js';
import { validMappingParams } from './folder-index/service.js';

const OVERVIEW = 'overview';
const REFRESH = 'refresh';
const BIND = 'bind';
const AUTO_STATUS = 'autoStatus';
const CHECK = 'checkNow';
const CLEAR_CACHE = 'clearCache';
const EVENTS = 'watchStatusChanged';
const RETRY = 'retry';
const SELECT_ROOT = 'selectRoot';
const publish = ['publishPlan', 'publishConfirm', 'publishCancel'];
const PAUSE = 'pauseWatch';
const RESUME = 'resumeWatch';
const notices = ['noticeStatus', 'noticeOpen', 'noticeAck'];
const isDigest = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const changes = ['changeList', 'changeDetail', 'changePrepare', 'changeCommit', 'changeSource'];
const historyById = ['historyDetail', 'historyVerify', 'historyCheckFolders'];
const history = ['historyList', ...historyById, 'historySummarize', 'historyClear'];
const FOLDERS = 'folderMappings';
export const localMethods = Object.freeze({ list: 'localList', detail: 'localDetail', dismiss: 'localDismiss' });
const local = Object.values(localMethods);
const endpoints = ['recommend', ...history, ...local, FOLDERS, OVERVIEW, REFRESH, BIND, AUTO_STATUS, CHECK, CLEAR_CACHE, EVENTS, RETRY, SELECT_ROOT, PAUSE, RESUME, ...publish, ...changes, ...notices];
const failure = (code) => ({ ok: true, value: { ok: false, connected: false, projects: [], code } });

// Both callers supply the same payload; the tool must never accept a caller-selected binding.
export function validLocalParams(method, args) {
  if (method === localMethods.list) {
    return Object.keys(args).every((key) => ['offset', 'limit', 'expectedVersion', 'query', 'method', 'kind', 'issue'].includes(key))
      && validLocalFilters(args)
      && (args.offset === undefined || (Number.isSafeInteger(args.offset) && args.offset >= 0))
      && (args.limit === undefined || (Number.isSafeInteger(args.limit) && args.limit >= 1 && args.limit <= 100))
      && (args.expectedVersion === undefined || isDigest(args.expectedVersion));
  }
  return (method === localMethods.detail || method === localMethods.dismiss)
    && Object.keys(args).every((key) => key === 'id' || key === 'version')
    && typeof args.id === 'string' && args.id.length <= 4096 && args.id.trim().length > 0 && isDigest(args.version);
}

export async function sessionWorkspace(ctx, sessionId, signal) {
  if (!isSessionId(sessionId)) return null;
  signal?.throwIfAborted();
  try {
    const observation = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' });
    try {
      const { id, origin, delegationDepth, cwd } = observation.header;
      if ((id !== undefined && id !== sessionId) || origin === 'subagent' || origin === 'side' || delegationDepth > 0) return null;
      return typeof cwd === 'string' && isAbsolute(cwd) && !cwd.includes('\0') ? cwd : null;
    } finally {
      observation[Symbol.dispose]();
    }
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

export function registerProjectRpc(ctx, service) {
  return ctx.connection.rpc.handle('/apifox-docs', async (endpoint, args, signal, peer) => {
    if (peer?.principal?.kind !== 'owner') return failure('ACCESS_DENIED');
    if (!endpoints.includes(endpoint)) return failure('INVALID_TARGET');
    if (!args || typeof args !== 'object' || Array.isArray(args)) return failure('INVALID_TARGET');
    const { sessionId, projectId, previousProjectId, candidateId } = args;
    const requiresSession = endpoint !== OVERVIEW && endpoint !== REFRESH;
    if ((requiresSession || sessionId !== undefined) && !isSessionId(sessionId)) return failure('INVALID_TARGET');
    if ([PAUSE, RESUME, CHECK, CLEAR_CACHE].includes(endpoint) && (!isProjectId(projectId) || !uuid(args.revision))) return failure('INVALID_TARGET');
    if (endpoint === EVENTS && args.since !== undefined && !uuid(args.since)) return failure('INVALID_TARGET');
    if (endpoint === RETRY && !isProjectId(projectId)) return failure('INVALID_TARGET');
    if ([SELECT_ROOT, 'recommend'].includes(endpoint) && (typeof candidateId !== 'string' || !/^[a-f0-9]{24}$/.test(candidateId))) {
      return failure('INVALID_TARGET');
    }
    if (endpoint === BIND && (!sessionId || (projectId !== null && !isProjectId(projectId))
      || (previousProjectId !== null && !isProjectId(previousProjectId))
      || !['directory', 'session-override', 'restore'].includes(args.mode)
      || (args.revision !== null && !uuid(args.revision))
      || (candidateId != null && (typeof candidateId !== 'string' || !/^[a-f0-9]{24}$/.test(candidateId)))
      || (args.mode === 'restore' && projectId !== null) || (args.mode === 'session-override' && projectId === null)
      || (args.target != null && args.mode !== 'directory'))) return failure('INVALID_TARGET');
    if (args.confirmRoot !== undefined && (!['publishConfirm', 'changeCommit'].includes(endpoint)
      || typeof args.confirmRoot !== 'boolean')) return failure('INVALID_TARGET');
    if (args.folderChoices !== undefined && (!(endpoint === 'publishPlan' || (endpoint === 'changePrepare' && args.action === 'sync'))
      || !validFolderChoices(args.folderChoices))) return failure('INVALID_TARGET');
    if (publish.includes(endpoint) && (!isProjectId(projectId)
      || (endpoint === 'publishPlan' && args.retry !== undefined && typeof args.retry !== 'boolean')
      || (args.choices !== undefined && (endpoint !== 'publishPlan' || !Array.isArray(args.choices)
        || args.choices.length > 5000 || args.choices.some(id => typeof id !== 'string' || !id.length || id.length > 4096)))
      || (endpoint === 'publishConfirm' && !uuid(args.planId))
      || (endpoint === 'publishCancel' && !uuid(args.jobId)))) return failure('INVALID_TARGET');
    if (history.includes(endpoint) || local.includes(endpoint) || endpoint === FOLDERS) {
      const { sessionId, projectId, revision, scopeKey, ...params } = args;
      if (!isProjectId(projectId) || !uuid(revision) || typeof scopeKey !== 'string' || !/^[a-f0-9]{24}$/.test(scopeKey)
        || (endpoint === FOLDERS && !validMappingParams(params))
        || (local.includes(endpoint) && !validLocalParams(endpoint, params))
        || (historyById.includes(endpoint) && !uuid(args.operationId))
        || (endpoint === 'historyCheckFolders' && Object.keys(params).some(name => name !== 'operationId'))
        || (endpoint === 'historyClear' && args.confirm !== true)) return failure('INVALID_TARGET');
    }
    if (changes.includes(endpoint) && (!isProjectId(projectId) || !uuid(args.revision)
      || (endpoint === 'changeCommit' && !uuid(args.planId)))) return failure('INVALID_TARGET');
    if (endpoint === 'noticeStatus' && [args.active, args.desktop].some((v) => v !== undefined && typeof v !== 'boolean')) return failure('INVALID_TARGET');
    if ((endpoint === 'noticeOpen' || endpoint === 'noticeAck') && (!isProjectId(projectId) || !uuid(args.revision)
      || !isDigest(args.scopeKey) || (args.signature !== null && !isDigest(args.signature)))) return failure('INVALID_TARGET');
    if (endpoint === 'noticeAck' && (!uuid(args.claim) || !['desktop', 'badge', 'none'].includes(args.delivered))) return failure('INVALID_TARGET');
    const cwd = sessionId ? await sessionWorkspace(ctx, sessionId, signal) : null;
    if (sessionId && !cwd) return failure('SESSION_UNAVAILABLE');
    signal?.throwIfAborted();
    if (endpoint === EVENTS) {
      const cancel = peer.signal && signal ? AbortSignal.any([peer.signal, signal]) : peer.signal ?? signal;
      return { ok: true, value: await service.watchStatusChanged(sessionId, args.since, cancel) };
    }
    if (endpoint === 'recommend') return { ok: true, value: await service.recommend(sessionId, cwd, candidateId, signal) };
    if (requiresSession && endpoint !== BIND && endpoint !== SELECT_ROOT) {
      try { await service.prepare?.(sessionId, { workspace: cwd }); }
      catch (error) { return failure(error.code === 'BINDING_CORRUPT' ? error.code : 'STORAGE_ERROR'); }
    }
    if (history.includes(endpoint)) return { ok: true, value: await service.historyRequest(endpoint, args, cwd, signal) };
    if (endpoint === FOLDERS) return { ok: true, value: await service.folderRequest(endpoint, args, cwd, signal) };
    if (local.includes(endpoint)) return { ok: true, value: await service.localRequest(endpoint, args, cwd, signal) };
    if (notices.includes(endpoint)) return { ok: true, value: await service.notice(endpoint, args) };
    if (changes.includes(endpoint)) return { ok: true, value: await service.changes.request(endpoint, args, cwd, signal) };
    let value;
    switch (endpoint) {
      case 'publishPlan': value = await service.publisher.preview(sessionId, projectId, cwd, args.retry === true, signal, args.choices, args.folderChoices); break;
      case 'publishConfirm': value = await service.publisher.confirm(sessionId, projectId, cwd, args.planId, signal, args.confirmRoot); break;
      case 'publishCancel': value = service.publisher.cancel(sessionId, projectId, args.jobId); break;
      case BIND: value = await service.bind(sessionId, projectId, previousProjectId, cwd, {
        candidateId, revision: args.revision, mode: args.mode, target: args.target,
      }); break;
      case PAUSE:
      case RESUME: value = await service.setPaused(sessionId, projectId, args.revision, endpoint === PAUSE); break;
      case AUTO_STATUS: value = await service.autoStatus(sessionId); break;
      case CHECK: value = await service.checkNow(sessionId, projectId, args.revision); break;
      case CLEAR_CACHE: value = await service.clearCache(sessionId, projectId, args.revision, cwd, signal); break;
      case RETRY: value = await service.retry(sessionId, projectId); break;
      case SELECT_ROOT: value = await service.overview(sessionId, false, cwd, candidateId); break;
      default: value = await service.overview(sessionId, endpoint === REFRESH, cwd);
    }
    return { ok: true, value };
  });
}

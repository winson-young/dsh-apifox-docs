window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.changes.js',
  factory() {
    const syncStates = ['added', 'modified', 'removed'];
    const issueStates = ['uncertain', 'failed'];
    const stateGroups = { toSync: syncStates, issues: issueStates, catalog: ['unpublished', 'synced', 'ignored'] };
    const catalogStates = Object.values(stateGroups).flat();
    const parseIssues = ['paramsUnknown', 'responseUnknown', 'parseUnknown'];
    const issueLabels = [...parseIssues, 'remoteUnverified', 'remoteMismatch', 'uploadUnknown', 'uploadFailed', 'deleteFailed'];
    const combined = (kind) => ['sync', 'all', 'pending'].includes(kind);
    const groupFor = (kind) => syncStates.includes(kind) || combined(kind) ? 'sync'
      : issueStates.includes(kind) || kind === 'issues' ? 'issues' : 'catalog';
    const needsNetwork = (action) => action === 'sync' || action === 'delete';
    const actions = { sync: 'canSync', ignore: 'canIgnore', unignore: 'canUnignore', delete: 'canDelete' };
    const confirms = { ignore: 'confirmIgnore', unignore: 'confirmUnignore', delete: 'confirmDelete' };
    const hints = { ignore: 'ignoreHint', unignore: 'restoreHint', delete: 'deletionRisk' };
    const pair = ({ id, version }) => ({ id, version });
    const pick = ({ id, version, kind, underlyingKind, canSync, canIgnore, canDelete, canUnignore }) =>
      ({ id, version, kind, underlyingKind, canSync, canIgnore, canDelete, canUnignore });
    const kindKey = (key) => key === 'removed' ? 'removedEndpoint' : key === 'failed' ? 'failedCount' : key;
    const removed = (item) => item.kind === 'removed' || item.underlyingKind === 'removed';
    const safe = (item) => ['added', 'modified'].includes(item.kind) && item.canSync && !removed(item)
      && !item.uncertainResult && !item.remoteMissing && !item.remoteUnverified;
    const supports = (item, action) => Boolean(item.version) && item.kind !== 'synced' && (item.kind !== 'uncertain' || action === 'sync')
      && item[actions[action]] === true && (action !== 'delete' || removed(item))
      && (action !== 'sync' || (!removed(item) && !item.uncertainResult && item.kind !== 'ignored'));
    const selectable = (item) => Object.keys(actions).some((action) => supports(item, action));
    const defaults = (kind = 'pending') => ({ kind, query: '', methods: [], states: [], issue: '', controller: '', tag: '',
      sort: kind === 'catalog' ? 'path' : 'updated', page: 1 });
    const address = ({ scopeKey, version }) => ({ scopeKey, expectedVersion: version });
    const recordId = ({ operationId, job, clearedJob }) => operationId || (job?.historyAvailable === true
      && job.phase !== 'running' && job.jobId !== clearedJob ? job.jobId : null);
    const endpoint = (item) => item.method && item.path ? `${item.method} ${item.path}` : item.id;
    const location = (source) => source?.file && `${source.file}${source.line ? ':' + source.line : ''}`;
    const pathOf = ({ id, path }) => path ?? id.slice(id.indexOf(' ') + 1);
    const paths = (items) => Map.groupBy(items, pathOf);
    const methodOf = ({ method, id }) => method ?? id.split(' ', 1)[0];
    const priority = (item) => {
      const method = methodOf(item).toUpperCase();
      const order = method === 'POST' ? '0' : method === 'GET' ? '1' : '2' + method;
      return (item.partialSections?.length ? '1' : '0') + order;
    };
    function preferred(group, selection) {
      const chosen = group.find((row) => selection?.get(row.id)?.version === row.version);
      if (chosen) return chosen;
      const eligible = group.filter(safe);
      return (eligible.length ? eligible : group).reduce((best, row) => priority(row) < priority(best) ? row : best);
    }
    function onePerPath(items, selection) {
      const rows = new Set(Array.from(paths(items).values(), (group) => preferred(group, selection)));
      return items.filter((item) => rows.has(item));
    }
    function pageItems({ kind, items, selection = new Map() }, selectedPaths = paths(selection.values())) {
      // Select-all must leave manual choices alone, even when their method is filtered out.
      return onePerPath(items.filter((item) => kind !== 'catalog' && selectable(item)
        && (!selectedPaths.has(pathOf(item)) || selection.has(item.id))
        && (!combined(kind) || safe(item))), selection);
    }

    // Keep manual picks across tabs, but never preview a different task's off-screen selection.
    function taskSelection({ kind, selection }) {
      if (!['sync', 'issues', 'unpublished'].includes(kind)) return selection;
      return new Map([...selection].filter(([, row]) => kind === 'unpublished' ? row.kind === kind : groupFor(row.kind) === kind));
    }

    function selectionSummary(view) {
      const { items } = view;
      const selection = taskSelection(view);
      const selected = [...selection.values()];
      const ready = selected.filter((item) => supports(item, 'sync')).length;
      const offPage = selected.length - items.filter(({ id }) => selection.has(id)).length;
      const eligible = ['delete', 'unignore', 'ignore'].filter((action) =>
        selected.length > 0 && selected.every((item) => supports(item, action)));
      const mixed = ready < selected.length && (ready > 0 || !eligible.length);
      return { selected, ready, offPage, eligible, mixed };
    }

    function hiddenMethod(group, selectedPaths) {
      if (!group?.length) return null;
      const previous = selectedPaths.get(pathOf(group[0]))?.[0];
      return previous && !group.some(({ id }) => id === previous.id) ? methodOf(previous) : null;
    }

    const folderSources = new Map([['sibling', 'samePath'], ['prefix', 'sharedPrefix'],
      ['hierarchy', 'folderHierarchy'], ['mapping', 'folderMapping'],
      ['controller', 'sameController'], ['previous', 'previousFolder']]);
    function folderLabel(folder, t) {
      if (folder?.source === 'manual') return [t('folderManual'), folder.path || t('apifoxRoot')].join(' · ');
      if (!folder?.path) return t('keepFolder');
      if (folder.source === 'existing') return `${t('originalFolder')} · ${folder.path}`;
      const reason = folderSources.get(folder.source);
      return [t('suggestedFolder'), folder.path, reason && t(reason)].filter(Boolean).join(' · ');
    }

    const partial = (item) => Boolean(item.partialSections?.length);
    function partialLabel(item, t) {
      const labels = { params: 'parameter', requestBody: 'requestBody', responses: 'response' };
      return `${t('partialScan')} · ${item.partialSections.map(key => t(labels[key])).join(' / ')}`;
    }

    function syncPreview(plan, t, roots = new Set(plan.rootIds)) {
      const conflicts = new Set(plan.conflictIds);
      // Show the prepared operation ID, never a sibling or a method derived from current filters.
      return plan.items.map(item => {
        const conflict = conflicts.has(item.id);
        const folder = plan.targetEndpointFolderId == null
          && (roots.has(item.id) ? t(conflict ? 'folderConflict' : 'unmatchedFolders') : folderLabel(item.folder, t));
        return { id: item.id, conflict, label: [t(kindKey(item.kind)), folder,
          partial(item) && partialLabel(item, t)].filter(Boolean).join(' · ') };
      });
    }

    function validPlan(plan, action, projectId, selection, view) {
      const matches = (ids) => ids?.length === selection.size && new Set(ids).size === selection.size
        && ids.every((id) => selection.has(id));
      if (!plan?.planId || plan.action !== action || plan.projectId !== projectId || plan.total !== selection.size
        || !Array.isArray(plan.ids) || !matches(plan.ids)) return false;
      if (!Number.isFinite(plan.expiresAt) || plan.expiresAt <= Date.now()
        || !plan.scopeKey || plan.scopeKey !== view.scopeKey || !plan.version || plan.version !== view.version) return false;
      if (!Array.isArray(plan.items) || !matches(plan.items.map((item) => item?.id))
        || plan.items.some(({ id, kind }) => kind !== selection.get(id).kind)) return false;
      if (action === 'sync' && paths(plan.items).size !== plan.items.length) return false;
      if (plan.rootIds != null && (!Array.isArray(plan.rootIds) || new Set(plan.rootIds).size !== plan.rootIds.length
        || (plan.rootIds.length && (action !== 'sync' || plan.targetEndpointFolderId != null || plan.rootIds.some(id => !selection.has(id)))))) return false;
      if (plan.conflictIds !== undefined) {
        if (!Array.isArray(plan.conflictIds)) return false;
        const remaining = new Set(plan.rootIds);
        for (const id of plan.conflictIds) if (typeof id !== 'string' || !id || !remaining.delete(id)) return false;
      }
      return action !== 'delete' || (Array.isArray(plan.remote) && matches(plan.remote.map((entry) => entry?.id))
        && plan.remote.every(({ remoteId }) => remoteId));
    }

    // Session-scoped addresses use one encoded component for each path segment.
    function openSource(ctx, sessionId, source) {
      const { file, line } = source ?? {};
      if (!file || /[\\:\x00]/.test(file) || file.split('/').some((part) => !part || part === '.' || part === '..')) {
        throw new Error('Invalid source path');
      }
      const address = [sessionId, ...file.split('/')].map(encodeURIComponent).join('/');
      const options = Number.isSafeInteger(line) && line > 0 ? { params: { line } } : undefined;
      return ctx.get('sidebarRight').openResource(`dsh-resource://file/session/${address}`, options);
    }

    function searchInput(onSearch) {
      let timer;
      let composing = false;
      const stop = () => clearTimeout(timer);
      function change(value) {
        stop();
        if (!composing) timer = setTimeout(() => onSearch(value.slice(0, 200)), 300);
      }
      return { change, stop, start() { stop(); composing = true; }, end(value) { composing = false; change(value); } };
    }

    function savedWorkspace(target, workspaceState) {
      const saved = workspaceState?.snapshot;
      return target.scopeKey && saved?.version === 1 && saved.scopeKey === target.scopeKey && saved.revision === target.revision
        && saved.sessionId === target.sessionId && saved.projectId === target.projectId ? saved : null;
    }

    const defaultSize = 20;
    const localWarnings = ['LOCAL_INCOMPLETE', 'LOCAL_STORAGE', 'LOCAL_LIMIT'];
    function localController(api, target, publish, refresh) {
      let view = { items: [], filters: {}, page: 1, size: defaultSize };
      let sequence = 0;
      let disposed = false;
      const update = (patch) => { view = { ...view, ...patch }; publish(view); };
      const call = async (method, args) => {
        try { return await api[method]({ ...target, ...args }); } catch { return null; }
      };
      function fail(code) {
        const error = localWarnings.includes(code) ? code : code === 'NOT_READY' ? 'notReady'
          : ['BINDING_CHANGED', 'INVALID_TARGET', 'PLAN_CHANGED'].includes(code) ? 'projectChanged' : 'localFailure';
        update({ loading: false, writing: false, error, detail: null });
      }
      async function list({ page = 1, size = view.size, expectedVersion, notice, restore, syncVersion = view.syncVersion } = {}) {
        if (disposed || view.writing) return;
        const ticket = ++sequence;
        if (size !== view.size) page = 1;
        // Track the requested status while loading: ignore → restore may return to the original version.
        update({ loading: true, page, size, items: [], row: restore ?? null, detail: null, error: null, notice, syncVersion });
        const result = await call('localList', { ...view.filters, offset: (page - 1) * size, limit: size, ...(expectedVersion && { expectedVersion }) });
        if (disposed || ticket !== sequence) return;
        if (expectedVersion && (result?.code === 'PLAN_CHANGED' || (result?.ok && result.version !== expectedVersion))) {
          return list({ notice: 'pageReset' });
        }
        if (!result?.ok) return fail(result?.code);
        if (page > 1 && !result.items.length) return list({ notice: notice ?? 'pageReset' });
        update({ loading: false, items: result.items, version: result.version, syncVersion: result.syncVersion,
          total: result.total, operations: result.operations, methods: result.methods, startedAt: result.startedAt, code: result.code });
        if (restore && view.row === restore) {
          const row = result.items.find(item => pathOf(item) === pathOf(restore) && item.version === restore.version);
          if (row) return detail(row, view.activeMethod);
          update({ row: null, notice: 'localStale' });
        }
      }
      function onStatus(summary) {
        if (!view.version || view.version !== summary?.version || view.code !== summary?.code || view.error) {
          // A push may arrive before the post-dismiss list finishes loading.
          const handled = view.loading && ['localHandled', 'localGroupHandled'].includes(view.notice);
          return list({ page: handled ? view.page : 1, notice: view.loading ? view.notice : view.row ? 'updatedList' : undefined });
        }
        if (!summary.code && view.syncVersion !== summary.syncVersion) {
          return list({ page: view.page, expectedVersion: view.version, syncVersion: summary.syncVersion,
            restore: view.row, notice: view.notice });
        }
        // Field paths come from the latest scan, not the persisted change version.
        if (!summary.code && view.detail?.kind === 'reviewRequired') return detail(view.row, view.activeMethod, true);
      }
      async function detail(row, method, keepOpen = false) {
        if (disposed || view.writing || (row && (view.loading || !view.items.includes(row)))) return;
        if (view.loading) return update({ row: null });
        const verb = method ?? (row && methodOf(row));
        if (row && verb !== methodOf(row) && !row.variants?.some(item => item.method === verb)) return;
        const ticket = ++sequence;
        if (!keepOpen) update({ row, activeMethod: verb, detail: null, error: null, notice: null });
        if (!row) return;
        const id = verb === methodOf(row) ? row.id : `${verb} ${pathOf(row)}`;
        const result = await call('localDetail', { id, version: row.version });
        if (disposed || ticket !== sequence) return;
        if (result?.code === 'PLAN_CHANGED' || (result?.ok && (result.id !== id || result.version !== row.version))) {
          return list({ notice: 'localStale' });
        }
        if (!result?.ok) return fail(result?.code);
        update({ detail: result });
      }
      async function dismiss(item) {
        if (disposed || view.writing || !item || item !== view.detail) return;
        ++sequence; // Discard an in-flight detail refresh.
        update({ writing: true });
        const result = await call('localDismiss', pair(item));
        if (disposed) return;
        update({ writing: false, detail: null });
        refresh();
        if (result?.code === 'PLAN_CHANGED') return list({ notice: 'localStale' });
        if (!result?.ok) return fail(result?.code);
        const page = view.items.length === 1 ? Math.max(1, view.page - 1) : view.page;
        return list({ page, notice: item.variants?.length ? 'localGroupHandled' : 'localHandled' });
      }
      function filter(params) {
        if (disposed || view.writing) return;
        const filters = params ? { ...view.filters, ...params } : {};
        update({ filters, ...(!params && { resetSearch: sequence + 1 }) });
        return list();
      }
      return { list, filter, detail, dismiss, onStatus, dispose() { disposed = true; } };
    }

    function controller(api, target, publish, refresh, errors, workspaceState, fromLocal, fresh = false, validEditor) {
      const empty = () => ({ ...defaults(), size: defaultSize, items: [], total: 0, selection: new Map(), dropped: [] });
      let state = empty();
      let saved = savedWorkspace(target, workspaceState);
      const savedVersion = saved?.listVersion;
      let restoring = saved && new Map(saved.selected.map((row) => [row.id, row]));
      let disposed = false;
      let sequence = 0;
      let reading = 0;
      let loading = false;
      let pendingRefresh = false;
      let entryKind;
      let offline = false;
      function remember() {
        if (!workspaceState || !state.scopeKey || state.scopeKey !== target.scopeKey || restoring) return;
        const { kind, query, methods, states, issue, controller, tag, sort, page, focusId } = state;
        const selected = Array.from(state.selection.values(), pick);
        workspaceState.snapshot = { ...target, version: 1, entryKind: ['sync', 'issues', 'catalog'].includes(entryKind) ? groupFor(kind) : entryKind,
          listVersion: state.version, filters: { kind, query, methods, states, issue, controller, tag, sort, page, size: state.size },
          selected, focusId };
      }
      const update = (patch) => {
        state = { ...state, ...patch };
        if (!disposed) publish(state);
      };
      const call = async (method, args) => {
        try { return await api[method]({ ...target, ...args }); }
        catch { return { ok: false, code: 'HOST_FAILURE' }; }
      };
      const localErrors = { DELETE_UNCONFIRMED: 'deleteUnavailable', DELETE_UNAVAILABLE: 'deleteUnavailable', REMOTE_MISMATCH: 'deleteUnavailable',
        REMOTE_REVIEW_REQUIRED: 'verifyFirst', PROJECT_NOT_FOUND: 'inaccessible', PLAN_CHANGED: 'planChanged',
      };
      const message = (code, fallback) => localErrors[code] ?? errors.get(code) ?? fallback;

      function reconcile(result, requested, items) {
        const next = new Map(restoring ?? state.selection);
        restoring = null;
        const valid = new Map(result.validSelected.map((entry) => [entry.id, entry]));
        const dropped = [];
        const drop = (id) => { next.delete(id); dropped.push(id); };
        for (const [id, item] of next) {
          if (requested.get(id) !== item) continue; // Click occurred after the background read.
          const entry = valid.get(id);
          if (entry?.version !== item.version) drop(id);
          else if (entry.kind !== item.kind) next.set(id, { ...item, ...entry });
        }
        for (const item of items) {
          if (!next.has(item.id) || state.kind === 'catalog') continue;
          if (item.version !== next.get(item.id).version || !selectable(item)) drop(item.id);
          else next.set(item.id, item);
        }
        return { selection: next, ...(dropped.length && { dropped, plan: null }),
          ...(next.size === 5000 && { notice: 'limitSelection' }) };
      }

      async function list(params = {}, poll = false) {
        if (disposed) return;
        if (poll && (loading || state.writing)) { pendingRefresh = true; return; }
        if (state.writing || (!poll && state.plan)) return;
        pendingRefresh = false;
        const { refresh: rescan, page: requestedPage, size = state.size, ...filter } = params;
        const ticket = ++sequence;
        loading = true;
        const reset = size !== state.size || Object.keys(filter).length > 0;
        const resetTarget = 'query' in filter || 'methods' in filter || 'kind' in filter;
        if (!poll) update({ ...(resetTarget && { exactId: undefined }), ...filter,
          size, page: reset ? 1 : requestedPage ?? state.page, loading: true, verifying: Boolean(rescan), pinned: null,
          ...(filter.kind && filter.query === '' && { resetSearch: ticket }) });
        const { page, kind, query, methods, states, issue, controller, tag, sort, version } = state;
        const selection = restoring ?? state.selection;
        const expectedVersion = version ?? (restoring && savedVersion);
        const result = await call('changeList', { kind, query, methods, states, ...(issue && { issue }), controller, tag, sort,
          ...(state.exactId && { exactId: state.exactId }),
          offset: (page - 1) * size, limit: size, ...(page > 1 && expectedVersion && { expectedVersion }),
          selected: [...selection.values()].map(pair), ...(rescan && { refresh: true }),
          ...(poll && !state.loading && version && { knownVersion: version }) });
        if (disposed || ticket !== sequence) return;
        loading = false;
        if (pendingRefresh && !rescan) return list({}, true);
        if (page > 1 && (result?.code === 'PLAN_CHANGED' || (result?.ok && expectedVersion && result.version !== expectedVersion))) {
          update({ plan: null, notice: 'pageReset' });
          return list({ page: 1 });
        }
        if (!result?.ok) {
          update({ loading: false, verifying: false, checkReport: null, items: [], version: null, plan: null, failure: message(result?.code, 'listError') });
          return;
        }
        if (!target.scopeKey || target.scopeKey !== result.scopeKey) {
          restoring = null; reading++;
          state = empty();
          return update({ failure: 'projectChanged' });
        }
        const changed = version && version !== result.version;
        const items = result.unchanged ? state.items : result.items.flatMap((row) => {
          if (!row.variants) return [row];
          const { variants, ...first } = row;
          return [first, ...variants];
        });
        // Keep a read-only snapshot for pagination, but discard stale errors and invalidated picks.
        const offPage = state.detail?.id && !items.some((item) => item.id === state.detail.id);
        const selectionState = reconcile(result, selection, items);
        const clearDetail = offPage && (state.exactId || ['uncertain', 'failed'].includes(state.detail.kind)
          || selectionState.dropped?.includes(state.detail.id));
        const pinned = poll && offPage && !clearDetail ? state.detail : null;
        update({ items, pinned, version: result.version, scopeKey: result.scopeKey, counts: result.counts,
          remoteCheck: result.remoteCheck, checkReport: result.checkReport, verifying: false,
          ...(clearDetail && { detail: null, focusId: null, sourceStatus: null }),
          total: result.total, options: result.filterOptions, loading: false, failure: null,
          ...(changed && { notice: state.plan ? 'planChanged' : state.notice ?? 'updatedList', plan: null }),
          ...selectionState });
        const last = Math.max(1, Math.ceil(result.total / size));
        if (page > last) return list({ page: last });
      }

      function onStatus(initialKind) {
        const kind = ['sync', 'issues', 'catalog', 'all', ...catalogStates].includes(initialKind) ? initialKind : 'pending';
        const entering = entryKind !== kind;
        entryKind = kind;
        if (entering && !state.writing) {
          const resume = !fresh && !fromLocal && saved?.entryKind === kind ? saved.filters : null;
          const filters = defaults(kind);
          if (fromLocal && !state.version) {
            filters.exactId = fromLocal.id;
            filters.query = [...fromLocal.id].slice(0, 200).join('');
            filters.methods = [fromLocal.method];
          }
          saved = null;
          update({ plan: null });
          if (resume) {
            const size = [10, 20, 50, 100].includes(resume.size) ? resume.size : defaultSize;
            const page = savedVersion && Number.isSafeInteger(resume.page) && resume.page > 0 ? resume.page : 1;
            update({ ...filters, ...resume, page, size });
            return list();
          }
          return list(filters);
        }
        return list({}, true);
      }

      function changeSelection(items, checked) {
        const selection = new Map(state.selection);
        const replaced = new Set(items.map(pathOf));
        for (const [id, row] of selection) if (replaced.has(pathOf(row))) selection.delete(id);
        if (checked) for (const item of items) selection.set(item.id, item);
        if (selection.size > 5000) return update({ notice: 'limitSelection' });
        update({ selection, notice: null, dropped: [] });
        return true;
      }

      function choose(items, checked) {
        if (disposed || state.writing || state.plan || state.loading || state.kind === 'catalog') return;
        const candidates = checked ? items.filter((item) => state.items.includes(item) && selectable(item))
          : items.filter((item) => state.selection.get(item.id)?.version === item.version);
        if (candidates.length) changeSelection(onePerPath(candidates, state.selection), checked);
      }

      async function include(item) {
        if (disposed || state.loading || state.writing || state.plan || state.kind !== 'catalog'
          || item !== state.detail || item.viewVersion !== state.version
          || !supports(item, 'sync') || !state.items.some((row) => row.id === item.id && row.version === item.version)) return;
        if (!changeSelection([pick(item)], true)) return;
        return list(defaults(item.kind === 'unpublished' ? item.kind : groupFor(item.kind)));
      }

      async function detail(row) {
        const ticket = ++reading;
        const same = row && row.id === state.detail?.id && row.version === state.detail.version;
        update({ detail: same ? state.detail : null, pinned: null, focusId: row?.id, sourceStatus: null });
        if (!row || !state.version) return;
        const version = state.version;
        const result = await call('changeDetail', { ...address(state), ...pair(row) });
        if (disposed || ticket !== reading || version !== state.version) return;
        if (!result?.ok || result.id !== row.id || row.version !== result.version) {
          return update({ detail: { failure: message(result?.code, 'listError') } });
        }
        update({ detail: { ...row, ...result, viewVersion: version } });
      }

      async function source(ctx, item) {
        if (item !== state.detail || item.viewVersion !== state.version || removed(item)) return;
        update({ sourceStatus: 'working' });
        const result = await call('changeSource', { ...address(state), ...pair(item) });
        if (disposed || item !== state.detail || item.viewVersion !== state.version) return;
        try {
          if (!result?.ok) throw new Error();
          await openSource(ctx, target.sessionId, result.source);
          if (disposed || item !== state.detail) return;
          update({ sourceStatus: null });
        } catch { if (!disposed && item === state.detail) update({ sourceStatus: message(result?.code, 'sourceMissing') }); }
      }

      // Detail actions always target just the displayed row. A page selection is never implicitly narrowed.
      async function submit(action, planId, { item, verifiedRemote = false, reason, repreview } = {}) {
        const { plan, version } = state;
        const selection = planId ? state.proposed : item ? new Map([[item.id, pick(item)]]) : taskSelection(state);
        if (disposed || state.writing || state.loading || !version || !selection?.size
          || state.job?.phase === 'running' || (offline && needsNetwork(action))
          || (planId ? plan?.planId !== planId || plan.action !== action : plan)) return;
        if (planId) {
          if (!validPlan(plan, action, target.projectId, selection, state)) return update({ plan: null, notice: 'planChanged' });
          if (repreview) {
            if (action !== 'sync' || repreview !== plan || !plan.folderDraft || plan.folderDraft.conflict) return;
            verifiedRemote = Boolean(plan.verifiedRemote);
          } else if (plan.folderDraft || (plan.rootIds?.length && !plan.rootConfirmed)) return;
        } else {
          if (item && (item !== state.detail || item.viewVersion !== version)) return;
          if (!item && state.kind === 'catalog') return;
          if (verifiedRemote ? !(action === 'sync' && item?.uncertainResult && item.canRetryVerified && !removed(item))
            : ![...selection.values()].every((row) => supports(row, action))) return;
        }
        sequence++; loading = false;
        update({ writing: true, plan: null, proposed: null, notice: null, dropped: [], deletion: null, conflicts: [] });
        const commit = planId && !repreview;
        const folderChoices = repreview?.folderDraft.choices;
        const result = commit ? await call('changeCommit', { ...address(state), planId,
          ...(plan.rootIds?.length && plan.rootConfirmed && { confirmRoot: true }) })
          : await call('changePrepare', { ...address(state), action, selected: [...selection.values()].map(pair),
            ...(folderChoices?.length && { folderChoices }),
            ...(verifiedRemote && { verifiedRemote: true }), ...(action === 'ignore' && reason && { reason }) });
        if (disposed) return;
        if (!commit && result?.ok && Boolean(result.plan?.verifiedRemote) === verifiedRemote
          && validPlan(result.plan, action, target.projectId, selection, state)
          && (result.plan.folderEditor === undefined ? !folderChoices?.length : action === 'sync' && validEditor?.(result.plan, folderChoices))) {
          update({ writing: false, plan: { ...result.plan, rootConfirmed: false, folderDraft: null }, proposed: selection });
          if (pendingRefresh) return list({}, true);
          return;
        }
        if (repreview && !result?.ok && ['NETWORK', 'TIMEOUT', 'SERVICE_ERROR', 'HOST_FAILURE', 'INVALID_TARGET', 'STORAGE_ERROR'].includes(result?.code)) {
          const folderError = ['INVALID_TARGET', 'STORAGE_ERROR'].includes(result.code) ? message(result.code, 'folderInvalid') : 'folderInterrupted';
          update({ writing: false, plan: { ...plan, folderError }, proposed: selection });
          if (pendingRefresh) return list({}, true);
          return;
        }
        const fallback = commit ? 'writeRisk' : result?.ok ? 'planChanged' : 'changeFailed';
        update({ writing: false, operationId: commit ? result?.operationId : null,
          deletion: action === 'delete' && planId && result?.deleted ? result : null,
          conflicts: result?.conflicts ?? [], ...(result?.job && { job: result.job }),
          notice: result?.job ? null : commit && result?.ok ? 'processed' : message(result?.code, fallback) });
        refresh();
        return list();
      }

      async function cancel(jobId) {
        if (disposed || !jobId || state.job?.jobId !== jobId || state.job.phase !== 'running' || state.cancelling === jobId) return;
        update({ cancelling: jobId });
        const result = await call('publishCancel', { jobId });
        if (disposed || state.job?.jobId !== jobId || state.job.phase !== 'running') return;
        if (!result?.ok) update({ cancelling: null, notice: message(result?.code, 'changeFailed') });
        refresh();
      }

      return { list, choose, include, detail, source, submit, cancel, onStatus, setOffline(value) { offline = value; },
        expire(planId) {
          if (!disposed && state.plan?.planId === planId) update({ plan: null, proposed: null, notice: 'planChanged' });
        },
        chooseFolder(plan, folderDraft) {
          if (!disposed && plan === state.plan && plan?.folderEditor) {
            update({ plan: { ...plan, folderDraft, folderError: null, rootConfirmed: false } });
          }
        },
        confirmRoot(plan, checked) {
          if (!disposed && plan === state.plan && !plan?.folderDraft && plan?.rootIds?.length) update({ plan: { ...plan, rootConfirmed: checked === true } });
        },
        setJob(job) {
          if (!job || disposed) return;
          const finished = state.job?.phase === 'running' && job.phase !== 'running';
          update({ job, ...(job.jobId !== state.job?.jobId && { operationId: null }),
            ...(job.phase === 'running' && { plan: null, operationId: null }) });
          if (finished) return list({}, true);
        },
        historyCleared() {
          if (disposed) return;
          update({ operationId: null, clearedJob: state.job?.jobId });
          refresh();
        },
        dismiss: () => update({ plan: null, proposed: null }), dispose() { remember(); disposed = true; } };
    }

    const styles = [
      '.apx-workbench { container:apx-workbench / inline-size; height:100%; min-height:0; min-width:0; display:flex; flex-direction:column; overflow:hidden; overflow-wrap:anywhere; color:var(--dsw-alias-label-primary); font-size:13px; line-height:1.5; }',
      '.apx-workbench :where(*) { box-sizing:border-box; min-width:0; }',
      '.apx-workbench :where(button,select,input):where(:not(.apx-schema *)) { font:inherit; color:inherit; background:var(--apx-surface); border:1px solid var(--apx-border); border-radius:8px; min-height:32px; padding:5px 10px; max-width:100%; }',
      '.apx-workbench :where(button):where(:not(.apx-schema *)) { display:inline-flex; align-items:center; justify-content:center; gap:6px; cursor:pointer; white-space:normal; overflow-wrap:anywhere; }',
      '.apx-workbench :where(input,select) { width:100%; }',
      '.apx-workbench :where(select) { cursor:pointer; text-overflow:ellipsis; }',
      '.apx-workbench :where(input[type=checkbox]) { flex:none; margin:0; width:16px; height:16px; min-height:0; padding:0; accent-color:var(--apx-accent); cursor:pointer; }',
      '.apx-workbench :where(button,select):where(:enabled:hover):where(:not(.apx-schema *)) { border-color:var(--apx-accent); }',
      '.apx-workbench :where(button,summary,select,input):focus-visible { outline:2px solid var(--apx-accent); outline-offset:-2px; }',
      '.apx-workbench :where(:disabled) { opacity:.52; cursor:not-allowed; }',
      '.apx-workbench :where(p,h3,h4) { margin:0; }',
      '.apx-workbench :where(h3) { font-size:16px; font-weight:600; }',
      '.apx-workbench :where(h4) { font-size:13px; }',
      '.apx-workbench :where(small) { font-size:12px; color:var(--apx-muted); }',
      '.apx-workbench :where(progress) { width:100%; height:6px; accent-color:var(--apx-accent); }',
      '.apx-workbench .apx-flow { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }',
      '.apx-workbench .apx-stack { display:grid; align-content:start; gap:12px; }',
      '.apx-workbench .apx-screen { flex:1; display:flex; flex-direction:column; gap:12px; min-height:0; }',
      '.apx-workbench .apx-scroll { min-height:0; overflow:auto; overscroll-behavior:contain; }',
      '.apx-workbench .apx-screen > .apx-scroll { flex:1; }',
      '.apx-workbench .apx-primary { font-weight:600; background:var(--dsw-alias-button-primary-fill,var(--apx-ink)); color:var(--dsw-alias-label-primary-foreground,var(--apx-surface)); border-color:transparent; padding-inline:16px; }',
      '.apx-workbench .apx-primary:focus-visible { outline-color:currentColor; outline-offset:-4px; }',
      '.apx-workbench .apx-danger { color:var(--apx-danger); }',
      '.apx-workbench .apx-plain { border-color:transparent; background:transparent; padding:4px 8px; color:var(--apx-muted); }',
      '.apx-workbench .apx-plain:enabled:hover { background:var(--apx-subtle); color:inherit; }',
      '.apx-workbench .apx-tool { min-width:32px; flex:none; padding:4px; }',
      '.apx-workbench .apx-plain[aria-pressed=true] { color:var(--apx-accent); background:var(--apx-soft); font-weight:600; }',
      '.apx-workbench .apx-push { margin-inline-start:auto; }',
      '.apx-workbench .apx-clip { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }',
      '.apx-workbench .apx-toolbar { flex:none; max-height:34%; overflow:auto; padding-block:4px 12px; border-bottom:1px solid var(--apx-border); display:grid; gap:8px; }',
      '.apx-workbench .apx-toolbar:has(.aps-sync[data-active=true]) { max-height:min(68%,max(34%,245px)); }',
      '@container apx-workbench (max-width:580px) { .apx-toolbar > .aps-sync[data-check], .apx-toolbar > .apx-flow:has(.aps-sync[data-active=true]) { order:-1; } }',
      '.apx-workbench .apx-context { display:flex; gap:8px; align-items:center; font-size:12px; color:var(--apx-muted); }',
      '.apx-workbench .apx-group { display:flex; gap:4px; flex-wrap:wrap; align-items:center; }',
      '.apx-workbench .apx-tabs { display:flex; flex-wrap:wrap; gap:4px; border-bottom:1px solid var(--apx-border); padding-bottom:8px; }',
      '.apx-workbench .apx-number { font-size:12px; font-variant-numeric:tabular-nums; }',
      '.apx-workbench .apx-tone { --tone:var(--apx-muted); color:var(--tone); }',
      '.apx-workbench .apx-tone:is([data-tone=added],[data-tone=synced],[data-tone=good],[data-tone=GET]) { --tone:var(--apx-good); }',
      '.apx-workbench .apx-tone:is([data-tone=removed],[data-tone=failed],[data-tone=error],[data-tone=DELETE]) { --tone:var(--apx-danger); }',
      '.apx-workbench .apx-tone:is([data-tone=modified],[data-tone=POST],[data-tone=info]) { --tone:var(--apx-accent); }',
      '.apx-workbench .apx-tone:is([data-tone=uncertain],[data-tone=warn],[data-tone=PUT],[data-tone=PATCH]) { --tone:var(--apx-warn); }',
      '.apx-workbench .apx-note { display:flex; gap:8px; align-items:flex-start; font-size:12px; }',
      '.apx-workbench .apx-note > svg { margin-top:1px; }',
      '.apx-workbench .apx-note:is([data-tone=warn],[data-tone=error]) { border-radius:8px; padding:8px 12px; background:color-mix(in srgb,var(--tone) 8%,transparent); }',
      '.apx-workbench .apx-placeholder { display:flex; align-items:center; flex-direction:column; justify-content:center; gap:12px; padding:24px 12px; text-align:center; color:var(--apx-muted); }',
      '.apx-workbench .apx-detail > .apx-placeholder { min-height:68%; }',
      '.apx-workbench .apx-emblem { width:44px; height:44px; display:grid; place-items:center; border-radius:12px; color:var(--apx-accent); background:var(--apx-soft); }',
      '.apx-workbench .apx-split { flex:1; min-height:0; display:grid; grid-template-columns:clamp(288px,36%,420px) minmax(0,1fr); }',
      '.apx-workbench .apx-list { padding:12px 12px 12px 0; border-inline-end:1px solid var(--apx-border); display:flex; flex-direction:column; gap:8px; }',
      '.apx-workbench .apx-list > * { flex:none; }',
      '.apx-workbench .apx-search { position:relative; display:flex; align-items:center; color:var(--apx-muted); }',
      '.apx-workbench .apx-search > svg { position:absolute; inset-inline-start:10px; pointer-events:none; }',
      '.apx-workbench .apx-list > .apx-filters { position:sticky; top:0; z-index:1; background:var(--apx-surface); box-shadow:0 5px var(--apx-surface),0 -12px var(--apx-surface); }',
      '.apx-workbench .apx-list { container:apx-rows / size; scroll-padding-block:48px 96px; }',
      '@container apx-rows (min-height:300px) {',
      '  .apx-workbench .apx-list > .apx-pager { position:sticky; bottom:0; z-index:1; margin-top:auto; background:var(--apx-surface); border-top:1px solid var(--apx-border); box-shadow:0 12px var(--apx-surface); }',
      '}',
      '.apx-workbench .apx-search input { padding-inline-start:32px; color:var(--dsw-alias-label-primary); background:var(--apx-subtle); }',
      '.apx-workbench .apx-filters { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:6px; }',
      '.apx-workbench .apx-first { background:var(--apx-subtle); padding:4px 10px; border-radius:8px; }',
      '.apx-workbench .apx-advanced { padding:12px; border-radius:12px; background:var(--apx-subtle); display:grid; gap:8px; }',
      '.apx-workbench .apx-advanced label { display:grid; align-items:center; gap:8px; grid-template-columns:minmax(0,30%) minmax(0,1fr); }',
      '.apx-workbench .apx-bar { display:flex; gap:4px 8px; flex-wrap:wrap; align-items:center; justify-content:space-between; font-size:12px; }',
      '.apx-workbench .apx-link { color:var(--apx-accent); background:transparent; border-color:transparent; font-size:12px; padding:4px; min-height:28px; }',
      '.apx-workbench .apx-link:enabled:hover { background:var(--apx-soft); }',
      '.apx-workbench .apx-route { display:flex; gap:4px; padding:6px 4px; border-bottom:1px solid var(--apx-border); }',
      '.apx-workbench .apx-route:hover { background:var(--apx-subtle); border-radius:8px; }',
      '.apx-workbench .apx-route[data-active=true] { background:var(--apx-soft); border-radius:8px; box-shadow:inset 3px 0 var(--apx-accent); }',
      '.apx-workbench .apx-tick { flex:none; display:flex; align-items:flex-start; padding:8px 4px; cursor:pointer; }',
      '.apx-workbench .apx-route-main { flex:1; display:grid; gap:2px; }',
      '.apx-workbench .apx-open { width:100%; display:grid; gap:3px; justify-content:stretch; text-align:start; padding:4px; border:0; background:transparent; }',
      '.apx-workbench .apx-path { font:600 13px/1.5 ui-monospace,Consolas,monospace; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }',
      '.apx-workbench .apx-method { font:700 12px/1.5 ui-monospace,Consolas,monospace; background:color-mix(in srgb,var(--tone) 10%,transparent); padding:1px 6px; border-radius:4px; }',
      '.apx-workbench .apx-state { font-size:12px; font-weight:500; }',
      '.apx-workbench .apx-choice { display:flex; align-items:center; flex-wrap:wrap; gap:4px 8px; font-size:12px; color:var(--apx-muted); padding-inline:4px; }',
      '.apx-workbench .apx-choice select { flex:1 1 112px; color:var(--dsw-alias-label-primary); padding:4px; min-height:28px; }',
      '.apx-workbench .apx-detail { padding:12px 4px 20px 16px; }',
      '.apx-workbench .apx-return { display:none; }',
      '.apx-workbench .apx-route[data-active=true] .apx-choice { display:none; }',
      '.apx-workbench .apx-origin { display:inline-flex; align-items:center; gap:4px; font-weight:400; }',
      '.apx-workbench .apx-choice select { background:var(--apx-subtle); border-color:transparent; }',
      '.apx-workbench .apx-route-title { font:600 15px/1.5 ui-monospace,Consolas,monospace; user-select:text; }',
      '.apx-workbench .apx-contract-field,.apx-workbench .apx-entry { display:grid; gap:4px; padding-block:12px; border-bottom:1px solid var(--apx-border); }',
      '.apx-workbench .apx-example { white-space:pre-wrap; border-radius:8px; background:var(--apx-subtle); padding:8px 12px; }',
      '.apx-workbench .apx-diff { display:grid; gap:4px; }',
      '.apx-workbench .apx-diff > code { padding:6px 8px; display:flex; align-items:baseline; gap:8px; border-radius:6px; white-space:pre-wrap; background:color-mix(in srgb,var(--tone) 8%,transparent); }',
      '.apx-workbench .apx-diff > code > span { color:var(--dsw-alias-label-primary); }',
      '.apx-workbench .apx-footer { flex:none; max-height:34%; padding-block:12px 4px; border-top:1px solid var(--apx-border); overflow:auto; }',
      '.apx-workbench .apx-total { font-variant-numeric:tabular-nums; }',
      '.apx-workbench .apx-total strong { font-size:14px; }',
      '.apx-workbench .apx-reason { flex:0 1 auto; }',
      '.apx-workbench .apx-reason[open] { flex:1 1 180px; }',
      '.apx-workbench .apx-preview { width:100%; max-width:840px; align-self:center; }',
      '.apx-workbench .apx-preview-body { padding:16px 4px; gap:16px; }',
      '.apx-workbench .apx-destination { padding:16px; display:grid; gap:8px; background:var(--apx-subtle); border-radius:12px; }',
      '.apx-workbench .apx-fact { display:grid; grid-template-columns:minmax(0,26%) minmax(0,1fr); gap:12px; align-items:baseline; }',
      '.apx-workbench .apx-expand > summary { cursor:pointer; padding-block:6px; font-weight:500; }',
      '.apx-workbench .apx-result { flex:1 1 160px; }',
      '@container apx-workbench (max-width:680px) {',
      '  .apx-workbench .apx-split { grid-template-columns:minmax(0,1fr); }',
      '  .apx-workbench .apx-split[data-focus=true] .apx-list,.apx-workbench .apx-split[data-focus=false] .apx-detail { display:none; }',
      '  .apx-workbench .apx-return { display:inline-flex; }',
      '  .apx-workbench .apx-list { border:0; padding-inline-end:0; }',
      '  .apx-workbench .apx-detail { padding-inline:0; }',
      '  .apx-workbench .apx-toolbar { padding-block:0 8px; }',
      '  .apx-workbench .apx-footer { padding-block:8px 0; }',
      '}',
      '@container apx-workbench (max-width:380px) {',
      '  .apx-workbench .apx-plain { padding-inline:4px; }',
      '  .apx-workbench .apx-nav { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }',
      '  .apx-workbench .apx-toolbar > .apx-flow { gap:4px; }',
      '  .apx-workbench .apx-destination { padding:12px; }',
      '}',
      '@media (forced-colors:active) {',
      '  .apx-workbench .apx-route[data-active=true],.apx-workbench button[aria-pressed=true] { outline:1px solid currentColor; outline-offset:-1px; }',
      '  .apx-workbench :disabled { opacity:1; }',
      '}',
    ].join('\n');

    const copy = {
      localAdded: ['本地新增', 'Added locally'], localModified: ['本地修改', 'Modified locally'],
      navigation: ['接口工作台', 'Endpoint workspace'], noIssues: ['暂无需要处理的问题', 'No issues to review'],
      noSyncChanges: ['暂无待同步的变化', 'No changes to sync'], localSearch: ['搜索方法或路径', 'Search method or path'],
      changeType: ['变化类型', 'Change type'], issueType: ['问题原因', 'Issue'], any: ['不限', 'Any'],
      why_paramsUnknown: ['请求参数或请求体不完整', 'Incomplete request fields or body'], why_responseUnknown: ['响应类型或字段未知', 'Unknown response type or fields'],
      sourceCheckHint: ['解析不完整时请查看源码，核对 Apifox 不会补全字段。', 'Check the source for missing fields. Checking Apifox won’t fill them in.'],
      uploadCheckHint: ['同步结果未知？打开详情核对 Apifox，不会重发。', 'Sync result unknown? Open details to check Apifox without resending.'],
      checkDetails: ['打开接口详情查看原因。', 'Open endpoint details to see why.'],
      overlappingIssues: ['各原因按路径计数，同一路径可能有多种原因。', 'Each reason counts distinct paths. A path may have multiple reasons.'],
      why_parseUnknown: ['解析不完整', 'Incomplete scan data'], why_remoteUnverified: ['远端未核实', 'Remote unverified'],
      why_remoteMismatch: ['远端内容不一致', 'Remote mismatch'], why_uploadUnknown: ['同步结果未知', 'Sync result unknown'],
      why_uploadFailed: ['同步失败', 'Sync failed'], why_deleteFailed: ['删除失败', 'Deletion failed'],
      validation_rules_key: ['校验规则字段无法识别', 'Unknown validation field'], validation_rules_method: ['校验方法无法识别', 'Unknown validator'],
      localRemoved: ['本地移除', 'Removed locally'], reviewRequired: ['需核对', 'Needs review'],
      localSince: ['开始跟踪', 'Tracking since'], localEmpty: ['暂无待处理的本地变化', 'No outstanding local changes'],
      localBaseline: ['首次扫描仅建立基准，此后才记录变化。', 'The first scan sets a baseline. Only later changes appear here.'],
      localRead: ['查看不会清除记录。标记已处理仅关闭当前版本，不会同步或忽略接口。', 'Viewing keeps this record. Marking it handled closes only this version, without syncing or ignoring the endpoint.'],
      localGroupRead: ['标记已处理会关闭这条路径下所有方法的当前变化，不会同步或忽略接口。', 'Marking this path handled closes the current changes for all its methods without syncing or ignoring them.'],
      localMethod: ['请求方法', 'Request method'], previewMethod: ['预览此方法', 'Preview this method'],
      methodCount: ['种方法', 'methods'], localGroupDismiss: ['标记此路径全部方法为已处理', 'Mark all methods on this path handled'],
      localGroupHandled: ['已在本地处理此路径所有方法的当前变化。', 'Current changes for all methods on this path were handled locally.'],
      localReadOnly: ['上次的记录仅供查看，修复扫描问题后再标记为已处理。', 'Previous records are read-only. Fix the scan before marking them handled.'],
      localDismiss: ['标记为本地已处理', 'Mark handled locally'], localHandled: ['已在本地处理此版本。', 'This version was handled locally.'],
      localStale: ['这条变化已更新或处理，请重新选择。', 'This change was updated or handled. Select it again.'],
      localFailure: ['无法确认本地记录状态，请重新读取。', 'Could not verify local records. Reload to check.'],
      localBack: ['返回本地变化', 'Back to local changes'], localSyncOpen: ['查看待同步详情', 'Review sync changes'],
      localIssueOpen: ['核对问题', 'Review issue'], localInspect: ['查看接口详情', 'View endpoint'],
      exactTarget: ['已按完整方法和路径精确定位。', 'Filtered by exact method and path.'],
      targetGone: ['该接口已不在此状态，请返回本地变化查看最新状态。', 'This endpoint is no longer in this state. Go back to local changes for its current status.'],
      backCatalog: ['返回全部接口', 'Back to all endpoints'],
      localNone: ['无对应同步记录', 'No sync record'],
      localSync: ['同步状态', 'Sync status'], localFields: ['字段', 'Fields'], localReload: ['重新读取列表', 'Reload list'],
      localBase: ['本地上次可信版本', 'Last trusted local version'], localRemote: ['远端最近确认版本', 'Last confirmed remote version'],
      localAbsent: ['暂无记录', 'Not recorded'], localDiff: ['相较本地上次可信版本', 'Compared with the last trusted local version'],
      localReview: ['部分内容无法确认，请核对源码。未识别不代表已删除。', 'Check the source. Unrecognized fields may still exist.'],
      route_unknown: ['路由无法确认', 'Unconfirmed route'], duplicate_route: ['路由重复注册', 'Duplicate route'],
      handler_unknown: ['处理器无法识别', 'Unknown handler'], handler_incomplete: ['处理器解析不完整', 'Partially parsed handler'],
      parameter_unknown: ['请求参数无法确认', 'Unknown parameters'], body_unknown: ['请求体无法确认', 'Unknown request body'],
      request_unknown: ['请求字段无法确认', 'Unknown request fields'], download_type_unknown: ['下载类型无法确认', 'Unknown download type'],
      response_schema_unknown: ['响应字段无法确认', 'Unknown response fields'], response_format_unknown: ['响应格式无法确认', 'Unknown response format'],
      validation_rules_cycle: ['校验规则循环调用', 'Cyclic validation rules'], validation_rules_limit: ['校验规则超过解析上限', 'Validation rule limit reached'],
      validation_rules_dynamic: ['校验规则包含动态内容', 'Dynamic validation rules'],
      previewAll: ['预览全部首次上传（单独选择方法）', 'Preview all first uploads (choose methods separately)'],
      originalFolder: ['原目录', 'Original folder'], suggestedFolder: ['推荐目录', 'Suggested folder'],
      samePath: ['同路径的其他方法', 'Other methods on this path'],
      sameController: ['同一控制器', 'Same controller'], previousFolder: ['上次同步目录', 'Previous sync folder'],
      keepFolder: ['保留原目录', 'Keep existing folder'],
      selectMissing: ['远端缺失，需手动勾选', 'Missing in Apifox. Select manually.'],
      absent: ['Apifox 中未找到此接口。', 'Endpoint not found in Apifox.'],
      reconnectFirst: ['重新连接 Apifox 后才能确认此操作。', 'Reconnect to Apifox to confirm this action.'],
      reviewPartial: ['部分字段或类型未能识别。请核对请求和响应，确认后可手动同步。', 'Some fields or types are unknown. Review the request and response before syncing.'],
      incompleteRequest: ['请求字段未能全部识别。未列出不代表已删除，请对照源码核对后再同步。', 'Some request fields could not be read. Missing fields may still exist. Check the source before syncing.'],
      incompleteResponse: ['响应格式未能完整识别。请对照源码核对返回内容和状态码。', 'The response could not be fully read. Check the response body and status code in the source.'],
      incompleteBoth: ['请求和响应均未能完整识别。未列出的字段不代表已删除，请先核对源码。', 'Request and response details are incomplete. Missing fields may still exist. Check the source first.'],
      notVerified: ['尚未核实远端契约。', 'The remote contract has not been verified.'],
      partialScan: ['解析不完整', 'Partially parsed'],
      partialUpload: ['部分本地字段或响应无法识别。只会上传已识别的内容，请先核对源码。', 'Some local fields or responses are unknown. Check the source before uploading the recognized content.'],
      verifyBeforeSync: ['部分接口尚未与远端核对一致。请对照 Apifox 确认是否更新，避免覆盖已有内容。', 'Some endpoints are unverified. Compare with Apifox before updating existing content.'],
      history: ['同步历史', 'Sync history'], viewRecord: ['查看本次记录', 'View this record'],
      historyWarning: ['部分历史记录未能保存，请刷新同步历史。', 'Some records could not be saved. Refresh sync history.'],
      backWorkbench: ['返回工作台', 'Back to workbench'],
      noAction: ['此接口当前只读', 'Read-only endpoint'], choose: ['勾选', 'Select'],
      method: ['请求方法', 'Method'], status: ['状态', 'Status'], sort: ['排序', 'Sort'],
      chosenMethod: ['勾选方法', 'Selected method'], viewMethod: ['查看详情', 'View details'],
      noMethod: ['未勾选', 'Not selected'],
      replaceMethod: ['已选方法不在当前筛选中，重新勾选将替换', 'Selecting here will replace the filtered-out method'],
      path: ['按路径', 'Path'], updated: ['最近变化', 'Recently changed'], state: ['按状态', 'By status'],
      controller: ['控制器', 'Controller'], tag: ['标签', 'Tag'], filters: ['更多筛选', 'More filters'],
      pageSafe: ['勾选本页安全项', 'Select safe on page'],
      updatedList: ['列表已按最新扫描结果更新。', 'List updated from the latest scan.'],
      pageReset: ['列表已变化，已从首页重新加载。', 'List changed. Reloaded from page one.'],
      overview: ['概览与变化', 'Overview and changes'], request: ['请求', 'Request'],
      backList: ['返回列表', 'Back to list'], previousItem: ['上一项', 'Previous endpoint'], nextItem: ['下一项', 'Next endpoint'],
      current: ['当前本地契约', 'Current local contract'], lastConfirmed: ['最近确认', 'Last confirmed'],
      unmanaged: ['尚未纳入远端管理', 'Not yet managed remotely'],
      noContract: ['没有可用的本地契约。', 'No local contract available.'],
      missing: ['缺失', 'Missing'], noFields: ['没有可展示的字段。', 'No fields to show.'],
      include: ['加入同步选择', 'Add to selection'], review: ['查看已选', 'Review selection'],
      syncSelected: ['预览同步', 'Preview sync'],
      noSync: ['勾选接口后可预览操作。', 'Select endpoints to preview an action.'],
      searchHint: ['搜索路径、名称或源码文件', 'Search path, name or source file'],
      matchedPaths: ['条路径', 'paths'], matchedPath: ['条路径', 'path'],
      chooseHint: ['选择路径查看接口定义、字段变化和源码。', 'Choose a path to inspect its contract, changes and source.'],
      inspect: ['接口详情', 'Endpoint details'], chooseOne: ['每条路径仅同步一个方法', 'Sync one method per path'],
      previewSettings: ['更多目标设置', 'More destination settings'], noDetails: ['暂无可展示的变化。', 'No changes to display.'],
      before: ['原值', 'Before'], after: ['新值', 'After'],
      selectCurrent: ['勾选此接口', 'Select endpoint'], single: ['仅此接口', 'This endpoint only'],
      otherSelected: ['不在本页', 'Off this page'],
      remoteUnverified: ['远端文档待核实，部分字段无法比对。请核对 Apifox 后再选择。', 'Remote contract not fully verified. Check Apifox before selecting this endpoint.'],
      checkFormat: ['请求体格式不同。', 'Request body format differs.'],
      checkRequired: ['请求体是否必填不同。', 'Request body required flag differs.'],
      checkFields: ['请求体必填字段不同。', 'Required request fields differ.'],
      checkTags: ['接口标签不同。', 'Endpoint tags differ.'],
      checkResponseText: ['响应说明不同。', 'Response description differs.'],
      pendingDelete: ['删除结果待核实', 'Deletion unconfirmed'],
      checkDeletion: ['请在 Apifox 核实该接口是否仍存在。不会自动重复删除。', 'Check whether the endpoint still exists. Deletion will not be repeated.'],
      checkLocal: ['本地代码已变化，无法用当前版本确认上次上传。', 'Local code changed since this upload.'],
      checkAbsent: ['Apifox 导出中未找到相同路径和请求方法。', 'No matching path and method in the Apifox export.'],
      checkParams: ['Apifox 请求参数与上传版本不同。', 'Request parameters differ from the uploaded version.'],
      checkBody: ['Apifox 请求体与上传版本不同。', 'The request body differs from the uploaded version.'],
      checkResponse: ['Apifox 响应定义与上传版本不同。', 'Response definitions differ from the uploaded version.'],
      checkText: ['Apifox 名称、说明或标签与上传版本不同。', 'The summary, description or tags differ from the uploaded version.'],
      checkIncomplete: ['导出内容或本地记录不完整，无法安全确认。', 'Incomplete export or local evidence.'],
      verifyFirst: ['重新扫描会核对 Apifox 文档，不会重发。仍待核实时，请直接检查远端，再决定是否单项重试。',
        'Rescan checks Apifox without resending. If unresolved, inspect the remote document before retrying.'],
      verified: ['我已在 Apifox 核实，此接口仍需同步', 'I checked Apifox. This endpoint still needs syncing.'],
      retryVerified: ['预览单项重试', 'Preview single retry'],
      ignoreReason: ['忽略原因（可选）', 'Reason for ignoring (optional)'],
      returnEdit: ['返回修改', 'Back to selection'], confirmSync: ['确认同步', 'Confirm sync'],
      kept: ['不会删除未选中的远端接口。', 'Unselected remote endpoints will not be deleted.'],
      moreItems: ['展开其余接口', 'Show remaining endpoints'],
      expires: ['确认有效期至', 'Confirm before'], conflicts: ['存在冲突，请重新检查', 'Conflicts. Review changes again'],
      unsent: ['未完成', 'Unfinished'], lastFailure: ['最近失败', 'Last failure'],
      pinned: ['此接口已移出当前页。以下为上次读取的详情，请返回列表查看最新结果。', 'Moved off this page. Showing previous details. Return to the list for current results.'],
      clearFilters: ['清除筛选', 'Clear filters'],
    };

    function showValue(value, path, t) {
      if (value === undefined) return t('missing');
      if (path.endsWith('.required') && ['true', 'false'].includes(String(value))) return t(String(value) === 'true' ? 'required' : 'optional');
      if (typeof value === 'string') return value || '""';
      return JSON.stringify(value);
    }

    function createPanel(ctx, React, api, errors, uploadProgress, checkProgress, Pager, editor) {
      const { createElement: h, useEffect, useRef, useState } = React;
      const flow = (...children) => h('div', { className: 'apx-flow' }, ...children);
      const stack = (...children) => h('div', { className: 'apx-stack' }, ...children);
      const stylesWithTheme = (api.uiCss ?? '') + styles;
      const icon = (name, size) => api.icon?.(name, size);
      const button = (label, onClick, disabled = false, { glyph, ...props } = {}) => h('button',
        { type: 'button', onClick, disabled, ...props }, glyph && icon(glyph), label);
      const tool = (label, glyph, onClick, disabled, props) => button(icon(glyph) ?? label, onClick, disabled,
        { className: 'apx-plain apx-tool', title: label, 'aria-label': label, ...props });
      const note = (text, role = 'status', tone = role === 'alert' ? 'error' : 'neutral') => h('p',
        { className: 'apx-note apx-tone', role, 'data-tone': tone },
        icon(({ error: 'error', warn: 'alert', good: 'checkCircle' })[tone] ?? 'info'), h('span', null, text));
      const busy = (text) => h('progress', { 'aria-label': text });
      const methodBadge = (method) => h('span', { key: method, className: 'apx-tone apx-method', 'data-tone': method }, method);
      const stateBadge = (kind, label) => h('span', { className: 'apx-tone apx-state', 'data-tone': kind }, label);
      const placeholder = (glyph, title, ...children) => h('div', { className: 'apx-placeholder' },
        h('span', { className: 'apx-emblem' }, icon(glyph, 22)), h('strong', null, title), ...children);
      const flag = (item, t) => item.uncertainResult && removed(item) ? t('pendingDelete')
        : item.issue ? t('why_' + item.issue) : t(kindKey(item.kind));
      const counts = (values, t) => Object.entries(values ?? {}).filter(([, n]) => n > 0)
        .map(([kind, n]) => `${t(kindKey(kind))} ${n}`).join(' · ');
      const time = (value) => value && new Date(value).toLocaleString();
      function checkReceipt(report, t) {
        if (!report) return null;
        const { checkedAt, error, recovered, pending, reasons, unverified } = report;
        if (error) return note(`${time(checkedAt)} · ${t('checkStopped')} · ${t(error)}`, 'status', 'warn');
        const summary = [time(checkedAt), t('checkDone'), `${t('checkRecovered')} ${recovered}`, `${t('checkPending')} ${pending}`];
        if (unverified) summary.push(`${t('checkContracts')} ${unverified}`);
        const labels = Object.entries(reasons).sort((a, b) => b[1] - a[1]);
        if (labels.length) summary.push(`${labels[0][1]} × ${t(labels[0][0])}`);
        return note(summary.join(' · '), 'status', pending || unverified ? 'warn' : 'good');
      }

      const errorLabel = (code, t) => `${t(errors.get(code) ?? 'changeFailed')} (${code})`;

      function Search({ apply, hint, query, locked, t }) {
        const [text, setText] = useState(query);
        const input = useRef(null);
        if (!input.current) input.current = searchInput((query) => apply({ query }));
        useEffect(() => () => input.current.stop(), []);
        useEffect(() => { if (locked) input.current.stop(); }, [locked]);
        return h('label', { className: 'apx-search' }, icon('search'),
          h('input', { type: 'search', value: text, maxLength: 200, disabled: locked,
            placeholder: t(hint), 'aria-label': t('searchChanges'), onCompositionStart: input.current.start,
            onCompositionEnd: (event) => input.current.end(event.target.value),
            onChange: (event) => { setText(event.target.value); input.current.change(event.target.value); } }));
      }

      function Filters({ view, model, t, locked, local = false }) {
        const [open, setOpen] = useState(false);
        const { kind, options } = view;
        const initial = local ? {} : defaults(kind);
        const values = local ? view.filters ?? {} : { ...view, method: view.methods[0], state: view.states[0] };
        const apply = params => local ? model.filter(params) : model.list(params);
        const counts = kind === 'issues' && options?.issueCounts;
        const reasons = counts && issueLabels.filter(key => counts[key] || key === values.issue);
        const active = [values.method, values.state, local && values.kind, !counts && values.issue, values.controller, values.tag,
          values.sort !== initial.sort].filter(Boolean).length;
        function field(label, name, choices = [], format = value => value) {
          const value = values[name] ?? '';
          const change = event => {
            const next = event.target.value;
            if (!local && (name === 'method' || name === 'state')) {
              apply({ [name + 's']: next ? [next] : [], ...(name === 'state' && { issue: '' }) });
            } else if (name === 'issue' && next) {
              apply({ issue: next, ...(local ? { kind: '' } : { states: [] }) });
            } else apply({ [name]: next, ...(name === 'kind' && { issue: '' }) });
          };
          const option = key => h('option', { key, value: key }, key ? format(key) : t('any'));
          const grouped = name === 'state' && kind === 'catalog';
          const options = grouped ? [option(''), ...Object.entries(stateGroups).map(([label, states]) =>
            h('optgroup', { key: label, label: t(label) }, ...states.map(option)))]
            : Array.from(new Set(name === 'sort' ? choices : ['', ...choices, value]), option);
          return h('label', null, t(label), h('select', { value, disabled: locked, onChange: change }, ...options));
        }
        const query = values.query ?? '';
        return h(React.Fragment, null,
          h('div', { className: 'apx-filters' },
            h(Search, { key: view.resetSearch, apply, query, hint: local ? 'localSearch' : 'searchHint', locked, t }),
            button(t('filters') + (active ? ` (${active})` : ''), () => setOpen(!open), locked,
              { className: 'apx-plain', 'aria-expanded': open, 'aria-pressed': open || active > 0 })),
          view.exactId && view.total > 0 && h('small', null, t('exactTarget')),
          open && h('div', { className: 'apx-advanced' },
            local && field('changeType', 'kind', ['localAdded', 'localModified', 'localRemoved', 'reviewRequired'], t),
            (kind === 'sync' || kind === 'catalog') && field(kind === 'sync' ? 'changeType' : 'status', 'state', syncStates, key => t(kindKey(key))),
            (local || (kind === 'issues' && !counts) || kind === 'catalog')
              && field('issueType', 'issue', local ? parseIssues : issueLabels, key => t('why_' + key)),
            field('method', 'method', local ? view.methods : options?.methods),
            !local && field('controller', 'controller', options?.controllers),
            !local && field('tag', 'tag', options?.tags),
            !local && field('sort', 'sort', ['updated', 'path', 'state'], t)),
          reasons?.length > 0 && h('div', { className: 'apx-group', role: 'group', 'aria-label': t('issueType') },
            ...reasons.map(key => button(`${t('why_' + key)} · ${counts[key] ?? 0}`,
              () => apply({ issue: values.issue === key ? '' : key }), locked || view.loading,
              { key, className: 'apx-plain apx-link', 'aria-pressed': values.issue === key }))),
          counts && !values.issue && Object.values(counts).reduce((sum, n) => sum + n, 0) > view.total && h('small', null, t('overlappingIssues')),
          counts && parseIssues.some(key => counts[key] && (!values.issue || values.issue === key)) && h('small', null, t('sourceCheckHint')),
          !values.issue && !!counts?.uploadUnknown && h('small', null, t('uploadCheckHint')),
          !!(query || active || values.issue) && button(t('clearFilters'), () => apply(local ? undefined : initial), locked, { className: 'apx-link' }));
      }

      function MethodChoice({ group, view, model, t, locked, onChoose }) {
        const chosen = group.find((row) => view.selection.has(row.id));
        const change = (event) => {
          const next = group.find((row) => row.id === event.target.value);
          if (next) { model.choose([next], true); onChoose?.(next.id); }
          else if (chosen) model.choose([chosen], false);
        };
        return h('label', { className: 'apx-choice', title: t('chooseOne') }, t('chosenMethod'),
          h('select', { 'aria-label': `${t('chosenMethod')} ${pathOf(group[0])}`, value: chosen?.id ?? '',
            disabled: locked || view.loading || !group.some(selectable), onChange: change },
          h('option', { value: '' }, t('noMethod')), ...group.map((row) => h('option', { key: row.id, value: row.id,
            disabled: !selectable(row) }, `${methodOf(row)} · ${flag(row, t)}`))));
      }

      function List({ model, view, t, locked, select, current, activeRow }) {
        const { page, size, kind, items, selection, loading, total, query } = view;
        const catalog = kind === 'catalog';
        const selectedPaths = paths(selection.values());
        const candidates = combined(kind) ? pageItems(view, selectedPaths) : [];
        const checked = candidates.every((item) => selection.has(item.id));
        const list = useRef(null);
        useEffect(() => { list.current.scrollTop = 0; }, [page, size, kind, query, view.methods, view.states, view.issue, view.controller, view.tag, view.sort]);
        return h('section', { className: 'apx-scroll apx-list', ref: list, 'aria-label': t(catalog ? 'catalog' : 'changes') },
          h(Filters, { view, model, t, locked }),
          h('div', { className: 'apx-bar' },
            h('small', { role: 'status' }, loading ? t('loadingChanges') : `${total} ${t(total === 1 ? 'matchedPath' : 'matchedPaths')}`),
            candidates.length > 0 && button(t(checked ? 'clearPage' : 'pageSafe'),
              () => model.choose(candidates, !checked), locked || loading, { className: 'apx-link' })),
          loading && !view.verifying && busy(t('loadingChanges')),
          !loading && !view.failure && !total && placeholder('inbox',
            t(view.exactId ? 'targetGone' : query || view.methods.length || view.states.length || view.issue || view.controller || view.tag ? 'emptyList'
              : kind === 'issues' ? 'noIssues' : kind === 'sync' ? 'noSyncChanges' : 'emptyList')),
          h('div', null, ...Array.from(paths(items), ([path, group]) => {
            const active = group.find((row) => row.id === current);
            const choices = group.filter(selectable);
            const chosen = selectedPaths.get(path)?.[0];
            const selected = choices.find((row) => row.id === chosen?.id && row.version === chosen.version);
            const candidate = choices.length ? preferred(choices, selection) : null;
            const item = active ?? candidate ?? preferred(group, selection);
            const label = group.length === 1 ? endpoint(item) : path;
            const missing = chosen || view.exactId ? [] : choices.filter((row) => row.remoteMissing && supports(row, 'sync'));
            const incomplete = group.filter(partial);
            const flags = new Set(group.map((row) => flag(row, t)));
            const subtitle = (catalog || active ? null : item.reasons?.[0]) || item.summary;
            const origin = [location(item.source), catalog && time(item.updatedAt)].filter(Boolean).join(' · ');
            return h('div', { className: 'apx-route', 'data-active': Boolean(active), key: path },
              !catalog && !view.exactId && h('label', { className: 'apx-tick', title: candidate ? endpoint(candidate) : t('noAction') },
                h('input', { type: 'checkbox', 'aria-label': `${t('choose')} ${candidate ? endpoint(candidate) : label}`,
                  checked: Boolean(selected), disabled: locked || loading || !candidate,
                  onChange: (e) => model.choose([candidate], e.target.checked) })),
              h('div', { className: 'apx-route-main' },
                h('button', { type: 'button', className: 'apx-open', ref: active ? activeRow : undefined, 'aria-current': !!active,
                  title: label, disabled: loading, onClick: () => select(item.id) },
                  h('span', { className: 'apx-bar' }, h('span', { className: 'apx-group' }, ...group.map((row) => methodBadge(methodOf(row)))),
                    stateBadge(flags.size === 1 ? (item.uncertainResult ? 'warn' : item.kind) : 'neutral', [...flags].join(' / '))),
                  h('span', { className: 'apx-path' }, path),
                  subtitle ? h('small', { className: 'apx-clip', title: [subtitle, origin].filter(Boolean).join(' · ') }, subtitle)
                    : origin && h('small', { className: 'apx-origin', title: origin }, icon('file', 13), h('span', { className: 'apx-clip' }, origin)),
                  !catalog && candidate && hiddenMethod(group, selectedPaths) && stateBadge('warn', `${t('replaceMethod')} ${methodOf(chosen)}`),
                  incomplete.length > 0 && stateBadge('warn', group.length === 1 ? partialLabel(item, t)
                    : `${incomplete.map(methodOf).join(' / ')} · ${t('partialScan')}`),
                  missing.length > 0 && stateBadge('warn', `${group.length > 1 ? missing.map(methodOf).join(' / ') + ' · ' : ''}${t('selectMissing')}`)),
                !catalog && group.length > 1 && h(MethodChoice, { group, view, model, t, locked, onChoose: active && select })));
          })),
          !view.failure && h(Pager, { page, size, total, disabled: locked || loading, onChange: (page, size) => model.list({ page, size }) }));
      }

      function contractIssues(item) {
        const coverage = item.currentContract?.completeness;
        const requestIssue = item.partialSections?.some(key => key === 'params' || key === 'requestBody')
          || (coverage && (coverage.params !== 'complete' || coverage.requestBody !== 'complete'));
        const responseIssue = item.partialSections?.includes('responses') || ['partial', 'unknown'].includes(coverage?.responses);
        // A guessed response is not evidence of an addition or removal either.
        const details = responseIssue ? item.details?.filter(field => field.area !== 'response') : item.details;
        return { requestIssue, responseIssue, details };
      }

      function Contract({ loadContract, value, tab, t, incomplete, policy }) {
        const [Tree, setTree] = useState(null);
        useEffect(() => {
          let active = true;
          Promise.resolve().then(() => loadContract()).then((mod) => {
            if (active) setTree(() => mod.createContractTree(React));
          }).catch(() => { if (active) setTree(false); });
          return () => { active = false; };
        }, [loadContract]);
        if (!value) return note(t('noContract'));
        const warning = incomplete && note(policy || t(tab === 'request' ? 'incompleteRequest' : 'incompleteResponse'), 'status', 'warn');
        if (tab === 'response' && incomplete) return warning;
        if (!Tree) return Tree === false ? note(t('hostFailure'), 'alert') : busy(t('loadingChanges'));
        const fields = tab === 'response' ? value.responses ?? []
          : [...(value.params ?? []), ...(value.requestBody ? [value.requestBody] : [])];
        return h('div', null, h('h4', null, t('current')),
          warning || (fields.length === 0 && note(t('noFields'))),
          ...fields.map((field, i) => h('div', { key: i, className: 'apx-contract-field' },
            h(Tree, { icon, value: field.schema ?? {}, label: [field.in, field.name, field.status, field.contentType].filter(Boolean).join(' · ')
              || t('requestBody'), required: field.required }),
            field.description && h('p', null, field.description),
            field.example !== undefined && h('code', { className: 'apx-example' }, JSON.stringify(field.example, null, 2)))));
      }

      // Added/removed parameters include separate schema attributes. Show them on the same line.
      function localFields(details, t) {
        const rows = [];
        const parameters = new Map();
        for (const field of details) {
          const { area, operation, path, after, before } = field;
          if (area === 'parameter' && operation !== 'changed') {
            const parent = parameters.get(path.replace(/\.(required|type)$/, ''));
            if (parent?.operation === operation && parent.path !== path) {
              parent.attributes.push(showValue(after ?? before, path, t));
              continue;
            }
            const row = { ...field, attributes: [] };
            parameters.set(path, row);
            rows.push(row);
          } else rows.push(field);
        }
        return rows;
      }

      function fields(details, t) {
        return !!details?.length && h('div', null, ...details.map(({ area, path, operation, before, after, sourceRef, attributes }, i) =>
          h('div', { className: 'apx-entry', key: i },
            flow(h('strong', null, `${t(area)} · ${path}`), attributes?.length > 0 && h('small', null, attributes.join(' · ')),
              stateBadge(operation === 'changed' ? 'modified' : operation,
                t(operation === 'changed' ? 'changeValue' : operation === 'removed' ? 'removedField' : operation))),
            (before !== undefined || after !== undefined) && h('div', { className: 'apx-diff' },
              h('code', { className: 'apx-tone', 'data-tone': 'removed' }, icon('minus', 14), t('before'), h('span', null, showValue(before, path, t))),
              h('code', { className: 'apx-tone', 'data-tone': 'added' }, icon('plus', 14), t('after'), h('span', null, showValue(after, path, t)))),
            sourceRef && h('small', null, location(sourceRef)))));
      }

      const localBadge = (row, t) => stateBadge(({ localAdded: 'added', localModified: 'modified', localRemoved: 'removed' })[row.kind] ?? 'warn', t(row.kind));
      const syncLabel = (row, t) => row.syncState === 'none' ? t('localNone') : `${t('localSync')} · ${t(kindKey(row.syncState))}`;
      function diagnoses(row, t) {
        return [...new Set(row.reasons.map(code => {
          const label = t(Object.hasOwn(copy, code) ? code : 'localReview');
          const fields = row.diagnosticFields?.[code];
          return fields?.length ? `${label} (${fields.join(', ')})` : label;
        }))].join(' · ');
      }

      function fieldSummary(values, t) {
        const parts = [['added', 'added'], ['changed', 'modified'], ['removed', 'removedField']]
          .filter(([key]) => values?.[key] > 0).map(([key, label]) => `${t(label)} ${values[key]}`);
        return parts.length > 0 && h('small', null, [t('localFields'), ...parts].join(' · '));
      }

      function LocalDetail({ item, t, model, disabled, readOnly, inspect, loadContract }) {
        const [tab, setTab] = useState(null);
        const { requestIssue, responseIssue, details } = contractIssues(item);
        const changes = localFields(details, t);
        const incomplete = tab === 'request' ? requestIssue : responseIssue;
        const reasons = diagnoses(item, t);
        const fingerprint = (label, value) => flow(h('small', null, t(label)), h('code', null, value || t('localAbsent')));
        return stack(
          flow(methodBadge(item.method), localBadge(item, t), h('small', null, syncLabel(item, t))),
          h('h3', { className: 'apx-route-title' }, item.path),
          location(item.source) && h('small', null, location(item.source)),
          (reasons || item.kind === 'reviewRequired') && note(reasons || t('localReview'), 'status', 'warn'),
          flow(item.syncState !== 'none' && button(t(syncStates.includes(item.syncState) ? 'localSyncOpen'
            : issueStates.includes(item.syncState) ? 'localIssueOpen' : 'localInspect'), () => inspect(item), disabled, { glyph: 'list' }),
            button(t(item.variants?.length ? 'localGroupDismiss' : 'localDismiss'), () => model.dismiss(item),
              disabled || readOnly, { glyph: 'checkCircle' })),
          h('small', null, t(readOnly ? 'localReadOnly' : item.variants?.length ? 'localGroupRead' : 'localRead')),
          stack(
            h('div', { className: 'apx-destination' }, fingerprint('localBase', item.baseFingerprint), fingerprint('localRemote', item.confirmedFingerprint)),
            !!changes.length && h('h4', null, `${t('localDiff')} · ${changes.length}`), fields(changes, t),
            item.currentContract && stack(flow(h('strong', null, t('current')), ...['request', 'response'].map((key) =>
              button(t(key), () => setTab(tab === key ? null : key), false, { key, className: 'apx-plain', 'aria-pressed': tab === key }))),
              tab && h(Contract, { value: item.currentContract, tab, incomplete, loadContract, t }))));
      }

      function LocalWorkspace(props) {
        const { sessionId, projectId, status, refresh, t: translate, disabled, outdated, loadContract } = props;
        const { check, scanStage, checkFailed } = props;
        const language = ctx.locale?.getSnapshot?.().active?.startsWith('en') ? 1 : 0;
        const t = (key) => copy[key]?.[language] ?? translate(key);
        const [view, setView] = useState(null);
        const [inspect, setInspect] = useState(null);
        const controller = useRef(null);
        const list = useRef(null);
        const pane = useRef(null);
        const active = useRef(null);
        const summary = status.localChanges;
        useEffect(() => {
          const target = { sessionId, projectId, revision: status.revision, scopeKey: status.scopeKey };
          const model = localController(api, target, setView, refresh);
          controller.current = model;
          return () => model.dispose();
        }, []);
        useEffect(() => {
          void controller.current.onStatus(summary);
        }, [summary?.version, summary?.syncVersion, summary?.code, status.lastCheckedAt]);
        useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [view?.page, view?.size, view?.filters]);
        useEffect(() => {
          if (view?.row && pane.current) { pane.current.scrollTop = 0; pane.current.focus({ preventScroll: true }); }
        }, [view?.row, inspect]);
        if (!view) return busy(t('loadingChanges'));
        if (inspect) return h(Workspace, { ...props, workspaceState: undefined, initialKind: inspect.syncState, focusId: inspect.id,
          fromLocal: inspect, backLocal: () => setInspect(null) });
        const model = controller.current;
        const { row, detail, items, error, loading, writing, page, size, total } = view;
        const warning = summary?.code ?? view.code;
        const started = view.startedAt ?? summary?.startedAt;
        const back = () => {
          const button = active.current;
          void model.detail(null);
          queueMicrotask(() => button?.focus({ preventScroll: true }));
        };
        const message = code => (code === summary?.code && props.localWarning) || t(code);
        const localTitle = t('localChanges');
        const filtered = Object.values(view.filters ?? {}).some(Boolean);
        const checkDisabled = Boolean(writing || scanStage || (disabled && (!checkFailed || status.job?.phase === 'running')));
        const needsScan = error === 'LOCAL_INCOMPLETE';
        const rescan = check && button(t(scanStage ? 'checkingNow' : 'checkNow'), check, checkDisabled, { glyph: 'refresh', className: 'apx-push' });
        const failure = error && stack(note(message(error), 'alert'), needsScan ? rescan
          : button(t('localReload'), () => model.list(), false, { glyph: 'retry' }));
        return h('div', { className: 'apx-workbench', 'aria-busy': Boolean(loading || writing) }, h('style', null, stylesWithTheme),
          h('header', { className: 'apx-toolbar' },
            props.navigation(t, writing, 'local'),
            props.uploadFeedback?.(),
            flow(!loading && total != null && h('span', null, `${total} ${t(total === 1 ? 'matchedPath' : 'matchedPaths')}`),
              started && h('small', null, `${t('localSince')} · ${time(started)}`),
              !needsScan && rescan),
            scanStage ? checkProgress(scanStage, 'scan') : checkFailed ? note(t('checkFailed'), 'alert')
              : outdated ? note(t('outdated'), 'status', 'warn') : checkReceipt(status.checkReport, t),
            warning && warning !== error && note(message(warning), 'status', 'warn'),
            view.notice && note(t(view.notice)), writing && busy(t('working'))),
          h('div', { className: 'apx-split', 'data-focus': Boolean(row) },
            h('section', { className: 'apx-scroll apx-list', ref: list, 'aria-label': localTitle },
              h(Filters, { view, model, t, locked: writing, local: true }),
              loading ? busy(t('loadingChanges')) : !row && failure,
              !error && !loading && !items.length && (filtered || !warning) && !scanStage && !checkFailed && !outdated
                && (filtered ? placeholder('search', t('emptyList')) : placeholder('inbox', t('localEmpty'), h('small', null, t('localBaseline')))),
              ...items.map((item) => {
                const current = item === row;
                return h('div', { className: 'apx-route', key: item.path, 'data-active': current },
                  button(h(React.Fragment, null,
                    h('span', { className: 'apx-bar' }, methodBadge(item.method), localBadge(item, t)),
                    h('span', { className: 'apx-path' }, item.path),
                    item.variants?.length > 0 && h('small', null, `${item.variants.length + 1} ${t('methodCount')} · ${t('chooseOne')}`),
                    fieldSummary(item.fieldSummary, t),
                    h('small', null, [syncLabel(item, t), diagnoses(item, t)].filter(Boolean).join(' · '))),
                  () => model.detail(item, current ? view.activeMethod : undefined), writing,
                  { className: 'apx-open', 'aria-current': current, ref: current ? active : undefined }));
              }),
              !error && h(Pager, { page, size, total, disabled: writing || loading,
                onChange: (page, size) => model.list({ page, size, expectedVersion: view.version }) })),
            h('section', { className: 'apx-scroll apx-detail', tabIndex: -1, ref: pane, 'aria-label': t('inspect') },
              row ? stack(flow(button(t('backList'), back, writing, { glyph: 'back', className: 'apx-plain' })),
                row.variants?.length > 0 && h('label', { className: 'apx-choice' }, t('localMethod'),
                  h('select', { value: view.activeMethod ?? row.method, disabled: writing || loading,
                    onChange: event => model.detail(row, event.target.value) },
                  ...[row, ...row.variants].map(op => h('option', { key: op.method, value: op.method },
                    `${op.method} · ${t(op.kind)} · ${op.syncState === 'none' ? t('localNone') : t(kindKey(op.syncState))}`)))),
                failure || (detail ? h(LocalDetail, { key: detail.id, item: detail, model, t, inspect: setInspect, disabled: disabled || writing,
                  readOnly: Boolean(warning), loadContract })
                  : busy(t('loadingChanges')))) : !loading && !!items.length && placeholder('code', t('inspect'), h('small', null, t('chooseHint'))))));
      }

      function Detail({ item, view, model, t, loadContract, blocked, onFirstPublish, stale }) {
        const [tab, setTab] = useState('overview');
        const [verified, setVerified] = useState(false);
        const { source, currentContract, confirmedAt, confirmedContractDigest, lastFailure } = item;
        const select = (action) => model.submit(action, undefined, { item });
        const catalog = view.kind === 'catalog';
        const reasons = new Map();
        for (const reason of item.reasons ?? []) {
          const key = reason.trim().replace(/[。.]$/, '');
          if (key && !reasons.has(key)) reasons.set(key, reason);
        }
        const metadata = [...new Set([item.controller, item.name, ...(item.tags ?? [])].filter(Boolean))];
        const verbs = ['unignore', 'delete', 'ignore'].filter((key) => supports(item, key));
        const overview = currentContract?.description && currentContract.description !== item.summary;
        const { requestIssue, responseIssue, details } = contractIssues(item);
        const policy = partial(item) && (item.kind !== 'uncertain' || item.canSync)
          && `${partialLabel(item, t)} · ${t('partialPolicy')}`;
        const hint = requestIssue ? (responseIssue ? 'incompleteBoth' : 'incompleteRequest')
          : responseIssue ? 'incompleteResponse' : null;
        return stack(
          flow(methodBadge(methodOf(item)), stateBadge(item.uncertainResult ? 'warn' : item.kind, flag(item, t))),
          h('h3', { className: 'apx-route-title' }, pathOf(item)),
          item.summary && h('strong', null, item.summary),
          !!metadata.length && h('small', null, metadata.join(' · ')),
          item.folder?.path && h('div', { className: 'apx-context' }, icon('folder'), h('span', null, folderLabel(item.folder, t))),
          item.remoteMissing && note(t(stale || view.exactId || !supports(item, 'sync') || view.selection.has(item.id)
            ? 'absent' : 'selectMissing'), 'status', 'warn'),
          item.remoteUnverified && (!item.remoteOnly || tab !== 'overview') && note(t('remoteUnverified'), 'status', 'warn'),
          item.uncertainResult && note([time(lastFailure?.at), item.uploadIssue && t(item.uploadIssue),
            t(removed(item) ? 'checkDeletion' : 'verifyFirst')].filter(Boolean).join(' · '), 'status', 'warn'),
          !stale && item.uncertainResult && item.canRetryVerified && button(t('verifyRemote'),
            () => model.list({ refresh: true }), blocked('sync'), { glyph: 'refresh' }),
          tab === 'overview' && policy && note(policy, 'status', 'warn'),
          tab === 'overview' && !policy && item.kind === 'uncertain' && !item.remoteOnly
            && note(t(item.canSync ? hint ?? 'reviewPartial' : 'checkUncertain'), 'status', 'warn'),
          removed(item) && !item.canDelete && item.kind !== 'ignored' && note(t('deleteUnavailable')),
          lastFailure && !item.uncertainResult && note([t('lastFailure'), time(lastFailure.at), errorLabel(lastFailure.code, t)].join(' · '), 'alert'),
          h('div', { className: 'apx-tabs' }, ...['overview', 'request', 'response', 'source', 'lastConfirmed'].map((key) =>
            button(t(key), () => setTab(key), false, { key, className: 'apx-plain', 'aria-pressed': key === tab }))),
          tab === 'overview' && stack(overview && h('p', null, currentContract.description),
            location(source) && h('small', null, location(source)),
            ...Array.from(reasons, ([key, reason]) => h('p', { key }, reason)),
            !overview && !reasons.size && !details?.length && !location(source) && !policy && note(t('noDetails')),
            fields(details, t)),
          ['request', 'response'].includes(tab) && h(Contract, { value: currentContract, tab, loadContract, t, policy,
            incomplete: tab === 'request' ? requestIssue : responseIssue }),
          tab === 'source' && stack(source && !removed(item) ? button(`${t('source')} · ${location(source)}`,
            () => model.source(ctx, item), stale || view.sourceStatus === 'working', { glyph: 'external' }) : note(t('sourceMissing')),
            view.sourceStatus && note(t(view.sourceStatus))),
          tab === 'lastConfirmed' && (confirmedAt ? stack(h('p', null, `${t('lastConfirmed')} · ${time(confirmedAt)}`),
            h('code', { className: 'apx-example' }, confirmedContractDigest)) : note(t(item.remoteUnverified ? 'notVerified' : 'unmanaged'))),
          !stale && item.uncertainResult && item.canRetryVerified && stack(
            h('label', { className: 'apx-flow' }, h('input', { type: 'checkbox', checked: verified,
              onChange: (event) => setVerified(event.target.checked) }), t('verified')),
            button(t('retryVerified'), () => model.submit('sync', undefined, { item, verifiedRemote: true }), !verified || blocked('sync'))),
          !stale && flow(catalog && supports(item, 'sync') && button(t(view.selection.has(item.id) ? 'review' : 'include'),
            () => model.include(item), view.loading || view.writing, { glyph: 'plus', className: 'apx-primary' }),
            !view.exactId && item.kind === 'unpublished' && onFirstPublish && button(t('previewAll'), onFirstPublish, blocked('sync')),
            !!verbs.length && h('small', null, t('single')),
            ...verbs.map((key) => button(t(key), () => select(key), blocked(key),
              { key, glyph: key === 'delete' ? 'trash' : key === 'ignore' ? 'eyeOff' : 'eye', className: key === 'delete' ? 'apx-danger' : undefined }))));
      }

      function Preview({ t, model, plan, blocked, remoteCheck, offline, outdated }) {
        const { action, items: list, remote, excluded, summary } = plan;
        const [editing, setEditing] = useState({});
        const [expanded, setExpanded] = useState(false);
        const [{ page, size }, setRoots] = useState({ page: 1, size: 20 });
        useEffect(() => {
          const timer = setTimeout(() => model.expire(plan.planId), Math.max(0, plan.expiresAt - Date.now()));
          return () => clearTimeout(timer);
        }, [model, plan.planId, plan.expiresAt]);
        const remoteIds = new Map(remote?.map(({ id, remoteId }) => [id, remoteId]));
        const syncing = action === 'sync';
        const roots = new Set(plan.rootIds);
        const draft = plan.folderDraft;
        const editable = new Set(plan.folderEditor?.items.map(item => item.id));
        const prepared = syncing ? syncPreview(plan, t, roots).filter(item => !editable.has(item.id)) : list;
        const unmatched = roots.size ? prepared.filter(({ id }) => roots.has(id)) : [];
        const conflicts = unmatched.filter(row => row.conflict).length;
        const rows = roots.size ? prepared.filter(({ id }) => !roots.has(id)) : prepared;
        const render = ({ id, label, kind, conflict }) => h('div', { key: id, className: 'apx-entry' },
          id.includes(' ') ? flow(methodBadge(methodOf({ id })), h('strong', null, pathOf({ id }))) : h('strong', null, id),
          h('small', conflict ? { className: 'apx-tone', 'data-tone': 'warn' } : null,
            label ?? t(kindKey(kind)), action === 'delete' && ` · ${t('remoteId')} ${remoteIds.get(id)}`));
        const fact = (key, value) => h('div', { key, className: 'apx-fact' }, h('small', null, t(key)), h('span', null, value));
        const fixedFolder = syncing && plan.targetEndpointFolderId != null;
        const fields = { moduleId: plan.moduleId,
          ...(!fixedFolder && { targetEndpointFolderId: plan.targetEndpointFolderId }),
          targetSchemaFolderId: plan.targetSchemaFolderId };
        return h('section', { className: 'apx-screen apx-preview' },
          h('div', { className: 'apx-stack apx-scroll apx-preview-body' },
            flow(icon(action === 'delete' ? 'trash' : syncing ? 'upload' : 'eye'), h('h3', null, `${t(action)} (${list.length})`)),
            hints[action] && note(t(hints[action]), action === 'delete' ? 'alert' : 'status'),
            h('div', { className: 'apx-destination' },
              fact('destination', h('strong', null, `${plan.projectName || 'Apifox'} (#${plan.projectId})`)),
              fact('branch', `${plan.branch || t('defaultValue')} · ${t('branchId')} ${plan.branchId ?? t('defaultValue')}`),
              fact('root', plan.root),
              fixedFolder && fact('targetEndpointFolderId', plan.targetEndpointFolderId),
              fixedFolder && h('small', null, t('fixedFolderHint')),
              syncing && plan.overwriteBehavior && fact('overwriteBehavior', t(plan.overwriteBehavior)),
              h('details', { className: 'apx-expand' }, h('summary', null, t('previewSettings')),
                ...Object.entries(fields).map(([key, value]) => fact(key, value ?? t('defaultValue'))))),
            outdated && note(t('outdated'), 'status', 'warn'),
            offline && needsNetwork(action) ? note(t('reconnectFirst'), 'status', 'warn')
              : (plan.remoteCheck ?? remoteCheck) === 'unavailable' && note(t(roots.size ? 'rootUnchecked' : 'remoteUnchecked'), 'status', 'warn'),
            syncing && list.some(partial) && note(t('partialPolicy'), 'status', 'warn'),
            syncing && list.some(item => item.kind === 'uncertain' && !item.remoteOnly && !partial(item)) && note(t('partialUpload'), 'alert', 'warn'),
            syncing && list.some(item => item.remoteUnverified) && note(t('verifyBeforeSync'), 'alert', 'warn'),
            plan.verifiedRemote && note(t('verified')), plan.reason && note(plan.reason),
            summary && h('strong', null, counts(summary, t)),
            plan.folderEditor && editor.render(plan, editing, setEditing, draft => model.chooseFolder(plan, draft), blocked(action),
              new Map(list.map(item => [item.id, [t(kindKey(item.kind)), partial(item) && partialLabel(item, t)].filter(Boolean).join(' · ')]))),
            unmatched.length > 0 && h('details', { className: 'apx-expand', open: true },
              h('summary', null, `${t('unmatchedFolders')} (${unmatched.length})`),
              conflicts > 0 && note(t('folderConflictHint', { count: conflicts }), 'status', 'warn'),
              h('small', null, t('rootAlternative')),
              ...unmatched.slice((page - 1) * size, page * size).map(render),
              unmatched.length > 10 && h(Pager, { page, size, total: unmatched.length, onChange: (page, size) => setRoots({ page, size }) })),
            rows.length > 0 && h('div', null, ...rows.slice(0, 8).map(render),
              rows.length > 8 && h('details', { className: 'apx-expand', onToggle: (e) => setExpanded(e.target.open) },
                h('summary', null, `${t('moreItems')} (${rows.length - 8})`), expanded && rows.slice(8).map(render))),
            action === 'sync' && counts(excluded, t) && note(`${t('excluded')} · ${counts(excluded, t)}`),
            action === 'sync' && plan.overwriteBehavior === 'AUTO_MERGE' && note(t('kept')),
            h('small', null, `${t('expires')} ${time(plan.expiresAt)}`)),
          h('footer', { className: 'apx-footer apx-flow' },
            plan.folderError && note(t(plan.folderError), 'alert'),
            draft?.conflict && note(t('prefixConflict', { prefix: draft.conflict }), 'alert'),
            !draft && roots.size > 0 && h('label', { className: 'apx-note apx-tone', 'data-tone': 'warn' },
              h('input', { type: 'checkbox', checked: plan.rootConfirmed, disabled: blocked(action),
                onChange: event => model.confirmRoot(plan, event.target.checked) }), t(plan.folderEditor ? 'confirmEditorRoot' : 'confirmRoot', { count: roots.size })),
            button(t('returnEdit'), model.dismiss, false, { autoFocus: true, glyph: 'back' }),
            draft ? button(t('applyFolders'), () => model.submit(action, plan.planId, { repreview: plan }),
              blocked(action) || !!draft.conflict, { glyph: 'eye', className: 'apx-push apx-primary' }) :
            button(`${t(syncing ? 'confirmSync' : confirms[action])} (${list.length})`, () => model.submit(action, plan.planId),
              blocked(action) || (roots.size > 0 && !plan.rootConfirmed),
              { glyph: action === 'delete' ? 'trash' : 'check', className: action === 'delete' ? 'apx-push apx-danger' : 'apx-push apx-primary' })));
      }

      function Folders({ sessionId, projectId, status, t: translate, back, disabled }) {
        const [module, setModule] = useState(null);
        const [attempt, retry] = useState(0);
        useEffect(() => {
          let active = true;
          Promise.resolve().then(() => api.loadFolders()).then(mod => {
            if (active) setModule({ Panel: mod.createFolderPanel(React, api, Pager, { ...editor, button, note, placeholder, flow }) });
          }).catch(() => { if (active) setModule({ error: true }); });
          return () => { active = false; };
        }, [attempt]);
        const language = ctx.locale?.getSnapshot?.().active?.startsWith('en') ? 1 : 0;
        const t = (key, params) => copy[key]?.[language] ?? translate(key, params);
        const target = { sessionId, projectId, revision: status.revision, scopeKey: status.scopeKey };
        const context = [`${status.projectName || 'Apifox'} (#${projectId})`, `Git: ${status.branch || t('defaultValue')}`,
          status.branchId != null && `${t('branchId')} ${status.branchId}`, status.moduleId != null && `${t('moduleId')} ${status.moduleId}`];
        return h('div', { className: 'apx-workbench' }, h('style', null, stylesWithTheme),
          h('header', { className: 'apx-toolbar' }, flow(
            button(t('backWorkbench'), back, false, { glyph: 'back', className: 'apx-plain' }),
            h('h3', null, t('folderMappings')), h('small', null, context.filter(Boolean).join(' · ')))),
          module?.Panel ? h(module.Panel, { target, language, t, disabled }) : module?.error ? flow(note(t('hostFailure'), 'alert'),
            button(t('retry'), () => { setModule(null); retry(attempt + 1); })) : busy(t('working')));
      }

      function History({ target, t, language, operationId, loadContract, disabled, onClear, checkStage }) {
        const [Panel, setPanel] = useState(null);
        useEffect(() => {
          let active = true;
          Promise.resolve().then(() => api.loadHistory()).then((mod) => {
            if (active) setPanel(() => mod.createHistoryPanel(React, api, errors, Detail, checkProgress, Pager));
          }).catch(() => { if (active) setPanel(false); });
          return () => { active = false; };
        }, []);
        if (!Panel) return Panel === false ? note(t('hostFailure'), 'alert') : busy(t('working'));
        return h(Panel, { target, t, language, operationId, loadContract, disabled, onClear, checkStage });
      }

      function Progress({ view, model, t }) {
        const { job, cancelling } = view;
        if (!job) return null;
        const { succeeded, failed, total, failures = [], jobId, phase } = job;
        const done = succeeded + failed;
        if (job.code === 'REMOTE_PRESERVE_FAILED' && phase === 'failed' && !done) return note(t('preserveFailed'), 'alert');
        if (phase === 'running' || phase === 'completed') return uploadProgress(job, cancelling,
          button(t('cancel'), () => model.cancel(jobId)),
          note(`${t('completed')} · ${t('succeeded')} ${succeeded}`, 'status', 'good'));
        const conflicts = failures.filter(({ code }) => code === 'PLAN_CHANGED').length;
        const pending = code => ['UNCONFIRMED_BATCH', 'LEDGER_WRITE_FAILED'].includes(code);
        const unknown = failures.filter(({ code }) => pending(code)).length;
        const rejected = Math.max(0, failed - unknown);
        const title = unknown && !rejected ? null : t(phase === 'failed' ? 'uploadFailed' : phase);
        const summary = [title, `${t('succeeded')} ${succeeded}`, conflicts && `${t('conflicts')} ${conflicts}`,
          unknown && `${t('pendingCheck')} ${unknown}`, rejected && `${t('uploadFailures')} ${rejected}`,
          total > done && `${t('unsent')} ${total - done}`].filter(Boolean).join(' · ');
        return h('details', { className: 'apx-expand apx-result' },
          h('summary', { className: 'apx-tone', 'data-tone': rejected ? 'error' : 'warn' }, summary,
            job.folderCheck && h('small', { className: 'apx-tone', 'data-tone': job.folderCheck.mismatch || job.folderCheck.pending ? 'warn' : 'neutral' },
              h('br'), t('folderCheckSummary', job.folderCheck),
              (job.folderCheck.mismatch || job.folderCheck.pending) > 0 && h('span', null, h('br'), t('folderNext')))),
          job.code && !pending(job.code) && note(errorLabel(job.code, t), 'alert'),
          unknown > 0 && note(t('verifyFirst'), 'status', 'warn'),
          ...failures.map(({ id, code }) => h('div', { key: id, className: 'apx-entry' },
            h('strong', null, id), h('span', null, pending(code) ? t('pendingCheck') : errorLabel(code, t)))));
      }

      function Actions({ view, model, t, blocked, locked }) {
        const { selected, ready, offPage, eligible, mixed } = selectionSummary(view);
        const [reason, setReason] = useState('');
        if (view.exactId) {
          const item = view.detail;
          if (item?.id !== view.exactId || item.viewVersion !== view.version || !supports(item, 'sync')) return null;
          return h('footer', { className: 'apx-footer apx-flow' }, methodBadge(methodOf(item)),
            h('span', { className: 'apx-clip', title: pathOf(item) }, pathOf(item)),
            button(t('previewMethod'), () => model.submit('sync', undefined, { item }), blocked('sync'),
              { glyph: 'upload', className: 'apx-primary apx-push' }));
        }
        const reviewOnly = view.kind === 'issues' && view.items.length && !view.items.some(selectable);
        const hint = !reviewOnly ? 'noSync' : view.items.some(item => item.canRetryVerified) ? 'uploadCheckHint' : 'checkDetails';
        return h('footer', { className: 'apx-footer apx-flow' },
          h('div', { className: 'apx-total' }, h('strong', null, `${t('selected')} ${selected.length}`),
            offPage > 0 && h('small', null, ` · ${t('otherSelected')} ${offPage}`)),
          !!selected.length && button(t('clearSelection'), () => model.choose(selected, false), locked || view.loading, { className: 'apx-link' }),
          !selected.length && h('small', null, t(hint)),
          mixed && note(t('mixed'), 'status', 'warn'),
          eligible.includes('ignore') && h('details', { className: 'apx-expand apx-reason' }, h('summary', null, t('ignoreReason')),
            h('input', { maxLength: 200, value: reason, 'aria-label': t('ignoreReason'), disabled: locked,
              onChange: (event) => setReason(event.target.value.replace(/[\x00-\x1f\x7f]/g, '')) })),
          ...eligible.map((action) => button(t(action), () => model.submit(action, undefined, { reason: reason.trim() }),
            blocked(action), { key: action, glyph: action === 'delete' ? 'trash' : action === 'ignore' ? 'eyeOff' : 'eye',
              className: action === 'delete' ? 'apx-danger' : undefined })),
          button(`${t('syncSelected')} (${ready})`, () => model.submit('sync'), !ready || mixed || blocked('sync'),
            { className: 'apx-primary apx-push', glyph: 'upload', title: mixed ? t('mixed') : !selected.length ? t(hint) : undefined }));
      }

      function Workspace({ sessionId, projectId, status, t: translate, disabled, refresh, check, manual, checkFailed, outdated,
        initialKind, offline = false, loadContract, onFirstPublish, onPause, onDiagnostics, focusId, workspaceState, fromLocal, backLocal, navigation, fresh, mappingLocked }) {
        const target = { sessionId, projectId, revision: status.revision, scopeKey: status.scopeKey };
        const saved = !fresh && savedWorkspace(target, workspaceState);
        const initialFocus = focusId ?? (saved?.entryKind === (initialKind ?? 'pending') ? saved.focusId : undefined);
        const [view, setView] = useState(null);
        const [focus, setFocus] = useState(initialFocus);
        const [history, openHistory] = useState(initialKind === 'history' ? {} : null);
        const [foldersOpen, showFolders] = useState(false);
        const activeRow = useRef(null);
        const pane = useRef(null);
        const ref = useRef(null);
        const language = ctx.locale?.getSnapshot?.().active?.startsWith('en') ? 1 : 0;
        const t = (key, params) => copy[key]?.[language] ?? translate(key, params);
        useEffect(() => {
          const model = controller(api, target, setView, refresh, errors, workspaceState, fromLocal, fresh, editor?.valid);
          ref.current = model;
          return () => model.dispose();
        }, []);
        useEffect(() => { ref.current.setOffline(offline); }, [offline]);
        useEffect(() => { void ref.current.setJob(status.job); }, [status.job]);
        useEffect(() => { void ref.current.onStatus(initialKind === 'history' ? 'catalog' : initialKind); },
          [initialKind, status.lastCheckedAt, status.scan?.lastCompletedAt]);
        useEffect(() => { setFocus(initialFocus); openHistory(initialKind === 'history' ? {} : null); }, [focusId, initialKind]);
        const row = view?.items.find((item) => item.id === focus) ?? (focus && focus === view?.pinned?.id ? view.pinned : null);
        useEffect(() => {
          if (view?.version && !view.loading && (!row || row !== view.pinned)
            && (view.focusId !== row?.id || (row && view.detail?.viewVersion !== view.version))) {
            void ref.current.detail(row);
          }
        }, [row?.id, row?.version, view?.version, view?.loading, view?.pinned]);
        useEffect(() => {
          if (!row) return;
          pane.current?.focus({ preventScroll: true });
          if (pane.current) pane.current.scrollTop = 0;
        }, [row?.id]);
        if (!view) return null;
        const model = ref.current;
        const { items, kind, plan, writing, loading, deletion, job, counts: metrics, detail, dropped, conflicts } = view;
        const catalog = kind === 'catalog';
        const locked = Boolean(writing || plan || view.verifying);
        const blocked = (action) => disabled || writing || loading || !view.version || job?.phase === 'running'
          || (offline && needsNetwork(action));
        const groups = [...paths(items).values()];
        const index = groups.findIndex((group) => group.includes(row));
        const mode = (next) => { setFocus(null); void model.list(defaults(next)); };
        const back = () => {
          const button = activeRow.current;
          setFocus(null);
          queueMicrotask(() => button?.focus({ preventScroll: true }));
        };
        const replacement = !catalog && groups[index]?.some(selectable) && hiddenMethod(groups[index], paths(view.selection.values()));
        const listKey = JSON.stringify([kind, initialKind]);
        const props = { model, view, t, blocked, locked };
        if (foldersOpen) return h(Folders, { sessionId, projectId, status, t: translate, disabled: mappingLocked ?? disabled,
          back: () => { showFolders(false); void model.list({}, true); } });
        if (history) return h('div', { className: 'apx-workbench' }, h('style', null, stylesWithTheme),
          h('header', { className: 'apx-toolbar' }, flow(button(t('backWorkbench'), () => { openHistory(null); void model.list({}, true); }, false, { glyph: 'back', className: 'apx-plain' }),
            h('h3', null, t('history')), h('small', null, `${status.projectName || 'Apifox'} (#${projectId}) · ${status.branch || t('defaultValue')}`))),
          h(History, { target, t, language, operationId: history.operationId, loadContract, onClear: model.historyCleared,
            checkStage: status.checkStage, disabled: disabled || job?.phase === 'running' }));
        const record = recordId(view);
        const remoteCheck = view.remoteCheck ?? status.remoteCheck;
        const branch = [status.branch, `${t('branchId')} ${status.branchId ?? t('defaultValue')}`].filter(Boolean).join(' · ');
        return h('div', { className: 'apx-workbench', 'aria-busy': Boolean(loading || writing) }, h('style', null, stylesWithTheme),
          plan ? h(Preview, { key: plan.planId, model, t, plan, blocked, remoteCheck, offline, outdated }) : h(React.Fragment, null,
            h('header', { className: 'apx-toolbar' },
              !backLocal && navigation(t, locked, groupFor(kind), metrics, mode),
              !backLocal && catalogStates.includes(kind) && flow(h('strong', null, t(kindKey(kind))),
                button(t('backCatalog'), () => mode('catalog'), locked, { className: 'apx-link', glyph: 'back' })),
              h('div', { className: 'apx-context' },
                backLocal && button(t('localBack'), backLocal, locked, { glyph: 'back', className: 'apx-plain' }),
                status.root && icon('folder'), status.root && h('span', { className: 'apx-clip', title: status.root }, status.root),
                icon('branch'), h('span', { className: 'apx-clip', title: branch }, branch)),
              flow(button(t('history'), () => openHistory({}), locked, { glyph: 'history', className: 'apx-plain' }),
                status.scopeKey && button(t('folderMappings'), () => showFolders(true), locked, { glyph: 'folder', className: 'apx-plain' }),
                h('div', { className: 'apx-group apx-push' },
                  check && tool(t(manual ? 'checkingNow' : 'refreshList'), 'refresh', check, locked || loading || (disabled && (!checkFailed || job?.phase === 'running')) || manual),
                  onPause && tool(t('pauseWatch'), 'pause', onPause, locked || disabled),
                  onDiagnostics && tool(t('details'), 'activity', onDiagnostics))),
              (manual || view.verifying) ? checkProgress(status.checkStage ?? (status.scan?.queueReason === 'remote' ? 'exporting'
                : status.scan?.phase === 'queued' ? 'queued' : 'scanning'), manual ? 'scan' : 'verify')
                : checkFailed ? note(t('checkFailed'), 'alert') : !outdated && checkReceipt(view.checkReport, t),
              !manual && !view.verifying && (job || record) && flow(h(Progress, props), record && button(t('viewRecord'), () => openHistory({ operationId: record }),
                locked, { glyph: 'history', className: 'apx-link' })),
              outdated && !manual && !checkFailed && note(t('outdated'), 'status', 'warn'), writing && busy(t('working')),
              !manual && !view.verifying && (remoteCheck === 'unavailable' ? !view.checkReport && note(t('remoteUnchecked'), 'status', 'warn') : offline && note(t('localOnly'), 'status', 'warn')),
              view.failure && note(t(view.failure), 'alert'), view.notice && note(t(view.notice)),
              (status.historyWarning || job?.historyWarning) && note(t('historyWarning'), 'alert'),
              conflicts?.length > 0 && note(`${t('conflicts')} · ${conflicts.join(', ')}`, 'alert'),
              deletion && note(`${t('deleted')} · ${deletion.deleted.join(', ') || '—'} · ${t('remaining')} · ${deletion.remaining?.join(', ') || '—'}`),
              dropped.length > 0 && note(`${t('staleSelection')} · ${dropped.join(', ')}`)),
            h('div', { className: 'apx-split', 'data-focus': Boolean(row) },
              h(List, { ...props, key: listKey, current: row?.id, select: setFocus, activeRow }),
              h('section', { className: 'apx-scroll apx-detail', tabIndex: -1, ref: pane, 'aria-label': t('inspect') },
                row ? stack(flow(button(t('backList'), back, false, { glyph: 'back', className: view.pinned ? 'apx-plain' : 'apx-plain apx-return' }),
                  h('div', { className: 'apx-group apx-push' },
                    index >= 0 && h('small', null, `${index + 1} / ${groups.length}`),
                    tool(t('previousItem'), 'left', () => setFocus(preferred(groups[index - 1], view.selection).id), index < 1),
                    tool(t('nextItem'), 'right', () => setFocus(preferred(groups[index + 1], view.selection).id), index < 0 || index === groups.length - 1))),
                groups[index]?.length > 1 && flow(h('small', null, t('viewMethod')), ...groups[index].map((op) => button(`${methodOf(op)} · ${flag(op, t)}`,
                  () => setFocus(op.id), loading, { key: op.id, className: 'apx-plain', 'aria-pressed': row.id === op.id }))),
                replacement && note(`${t('replaceMethod')} ${replacement}`, 'status', 'warn'),
                !catalog && groups[index]?.length > 1 && h(MethodChoice, { ...props, group: groups[index], onChoose: setFocus }),
                !catalog && !view.exactId && groups[index]?.length === 1 && selectable(row) && h('label', { className: 'apx-flow' },
                  h('input', { type: 'checkbox', checked: view.selection.has(row.id), disabled: locked || loading,
                    onChange: (e) => model.choose([row], e.target.checked) }), t('selectCurrent')),
                view.pinned && note(t('pinned')),
                detail?.failure ? note(t(detail.failure), 'alert') : detail?.id === row.id && detail.version === row.version
                  ? h(Detail, { key: JSON.stringify([row.id, row.version]), ...props, item: detail, loadContract, onFirstPublish,
                    stale: detail.viewVersion !== view.version })
                  : busy(t('loadingChanges'))) : placeholder('code', t('inspect'), h('small', null, t('chooseHint'))))),
            catalog ? h('footer', { className: 'apx-footer apx-flow' }, h('small', null, t('chooseOne'))) : h(Actions, props)));
      }

      function Workbench(props) {
        const [choice, setChoice] = useState(null);
        const { status, initialKind, fromNotice, onFirstPublish, disabled } = props;
        const visited = useRef(false);
        const first = !initialKind || initialKind === 'mixed' ? 'local' : initialKind === 'pending'
          ? (status.counts?.sync === 0 && status.counts.issues ? 'issues' : 'sync') : initialKind;
        const entry = choice ?? first;
        function navigation(t, locked, active, counts = status.counts, mode) {
          const tab = (key, label, number) => button(
            h(React.Fragment, null, t(label), h('span', { className: 'apx-number' }, number ?? '—')),
            () => {
              if (mode && key !== 'local') return mode(key);
              if (mode) visited.current = true;
              setChoice(key);
            }, locked, { className: 'apx-plain', 'aria-pressed': key === active });
          return h(React.Fragment, null,
            h('div', { className: 'apx-group apx-nav', role: 'group', 'aria-label': t('navigation') },
              tab('local', 'localChanges', status.localChanges?.total), tab('sync', 'toSync', counts?.sync),
              tab('issues', 'issues', counts?.issues), tab('catalog', 'catalog', counts?.catalog)),
            (active === 'catalog' || active === 'local') && counts?.unpublished > 0 && onFirstPublish
              && h('div', { className: 'apx-bar apx-first' }, props.t('initialTitle', { count: counts.unpublished }),
                button(t('reviewPublish'), onFirstPublish, locked || disabled, { className: 'apx-link' })));
        }
        if (entry === 'folders') return h(Folders, { ...props, disabled: props.mappingLocked ?? disabled, back: () => setChoice('local') });
        return h(entry === 'local' ? LocalWorkspace : Workspace, { ...props, initialKind: entry, navigation,
          fresh: Boolean((fromNotice || initialKind === 'mixed') && !visited.current) });
      }

      return function Panel(props) {
        const { sessionId, projectId, status } = props;
        return h(Workbench, { ...props, key: JSON.stringify([sessionId, projectId, status.revision, status.scopeKey, props.initialKind]) });
      };
    }
    return { createPanel, localController, controller, pageItems, selectionSummary, hiddenMethod, validPlan, openSource, searchInput, showValue, recordId, syncPreview };
  },
});

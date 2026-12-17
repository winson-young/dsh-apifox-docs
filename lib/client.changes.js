window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.changes.js',
  factory() {
    const filters = ['pending', 'catalog', 'all', 'added', 'modified', 'removed', 'failed', 'uncertain', 'ignored', 'synced', 'unpublished'];
    const combined = (kind) => kind === 'all' || kind === 'pending';
    const needsNetwork = (action) => action === 'sync' || action === 'delete';
    const actions = { sync: 'canSync', ignore: 'canIgnore', unignore: 'canUnignore', delete: 'canDelete' };
    const confirms = { sync: 'confirm', ignore: 'confirmIgnore', unignore: 'confirmUnignore', delete: 'confirmDelete' };
    const hints = { ignore: 'ignoreHint', unignore: 'restoreHint', delete: 'deletionRisk' };
    const pair = ({ id, version }) => ({ id, version });
    const pick = ({ id, version, kind, underlyingKind, canSync, canIgnore, canDelete, canUnignore }) =>
      ({ id, version, kind, underlyingKind, canSync, canIgnore, canDelete, canUnignore });
    const kindKey = (key) => key === 'removed' ? 'removedEndpoint' : key === 'failed' ? 'failedCount' : key;
    const removed = (item) => item.kind === 'removed' || item.underlyingKind === 'removed';
    const safe = (item) => ['added', 'modified'].includes(item.kind) && item.canSync && !removed(item) && !item.uncertainResult;
    const supports = (item, action) => Boolean(item.version) && item.kind !== 'synced' && (item.kind !== 'uncertain' || action === 'sync')
      && item[actions[action]] === true && (action !== 'delete' || removed(item))
      && (action !== 'sync' || (!removed(item) && !item.uncertainResult && item.kind !== 'ignored'));
    const selectable = (item) => Object.keys(actions).some((action) => supports(item, action));
    const pageItems = ({ kind, items }) => items.filter((item) => kind !== 'catalog' && selectable(item)
      && (!combined(kind) || safe(item)));
    const defaults = (kind = 'pending') => ({ kind, query: '', methods: [], states: [], controller: '', tag: '',
      sort: kind === 'catalog' ? 'path' : 'updated', page: 1 });
    const address = ({ scopeKey, version }) => ({ scopeKey, expectedVersion: version });
    const recordId = ({ operationId, job, clearedJob }) => operationId || (job?.historyAvailable === true
      && job.phase !== 'running' && job.jobId !== clearedJob ? job.jobId : null);
    const endpoint = (item) => item.method && item.path ? `${item.method} ${item.path}` : item.id;
    const location = (source) => source?.file && `${source.file}${source.line ? ':' + source.line : ''}`;
    const pathOf = ({ id, path }) => path ?? id.slice(id.indexOf(' ') + 1);
    const paths = (items) => Map.groupBy(items, pathOf);
    const countLabel = (items, t) => {
      const total = paths(items).size;
      return total === items.length ? String(total) : `${total} · ${items.length} ${t('operations')}`;
    };

    function filterOptions({ counts, allCount, kind, query, total }, t) {
      return filters.map((key) => {
        const count = key === 'all' ? allCount : key === 'pending' ? counts?.changed : key === 'catalog' ? counts?.total : counts?.[key];
        const label = `${t(key === 'pending' ? 'dailyPending' : kindKey(key))} (${count ?? '—'})`;
        const alternative = combined(kind) && total === 0 && !query.trim() && count > 0
          && (key === 'uncertain' || key === 'ignored');
        return { key, label, alternative };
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
      return target.scopeKey && saved?.scopeKey === target.scopeKey && saved.revision === target.revision
        && saved.sessionId === target.sessionId && saved.projectId === target.projectId ? saved : null;
    }

    function controller(api, target, publish, refresh, errors, workspaceState) {
      const empty = () => ({ ...defaults(), items: [], total: 0, selection: new Map(), cursors: [], dropped: [] });
      let state = empty();
      let saved = savedWorkspace(target, workspaceState);
      let restoring = saved && new Map(saved.selected.map((row) => [row.id, row]));
      let disposed = false;
      let sequence = 0;
      let reading = 0;
      let loading = false;
      let pendingRefresh = false;
      let entryKind;
      let offline = false;
      let hidden = false;
      // One default decision per endpoint in a scope, including deselected or invalidated versions.
      const seen = new Set(saved?.seen);
      const automatic = new Set(saved?.automatic);
      function remember() {
        if (!workspaceState || !state.scopeKey || state.scopeKey !== target.scopeKey || restoring) return;
        const { kind, query, methods, states, controller, tag, sort, page, focusId } = state;
        const selected = Array.from(state.selection.values(), pick);
        workspaceState.snapshot = { ...target, entryKind,
          filters: { kind, query, methods, states, controller, tag, sort, page, cursors: state.cursors.slice(0, page) },
          selected, seen: [...seen], automatic: [...automatic], focusId };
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
        const drop = (id) => { next.delete(id); automatic.delete(id); seen.add(id); dropped.push(id); };
        for (const [id, item] of next) {
          if (requested.get(id) !== item) continue; // Click occurred after the background read.
          const entry = valid.get(id);
          if (entry?.version !== item.version || (entry.kind !== item.kind && automatic.has(id))) drop(id);
          else if (entry.kind !== item.kind) next.set(id, { ...item, ...entry });
        }
        const addedPaths = new Set();
        for (const [path, group] of paths(result.safeSelection)) {
          const fresh = group.filter((item) => safe(item) && item.version && !seen.has(item.id) && !next.has(item.id));
          for (const item of group) seen.add(item.id);
          if (!fresh.length || next.size + fresh.length > 5000) continue;
          for (const item of fresh) {
            next.set(item.id, item);
            automatic.add(item.id);
          }
          addedPaths.add(path);
        }
        const added = addedPaths.size;
        for (const item of items) {
          if (!next.has(item.id) || state.kind === 'catalog') continue;
          if (item.version !== next.get(item.id).version || !selectable(item)) drop(item.id);
          else next.set(item.id, item);
        }
        return { selection: next, ...(dropped.length && { dropped, plan: null }),
          ...(state.scopeKey && added && { added }), ...(next.size === 5000 && { notice: 'limitSelection' }) };
      }

      async function list(params = {}, poll = false) {
        if (disposed || hidden) return;
        if (poll && (loading || state.writing)) { pendingRefresh = true; return; }
        if (state.writing || (!poll && state.plan)) return;
        pendingRefresh = false;
        const { refresh: rescan, ...filter } = params;
        const ticket = ++sequence;
        loading = true;
        const filtering = Object.keys(filter).some((key) => key !== 'page');
        if (!poll) update({ ...(filtering && { page: 1, cursors: [] }), ...filter, loading: true, pinned: null,
          ...(filter.kind && filter.query === '' && { resetSearch: ticket }) });
        const { page, kind, query, methods, states, controller, tag, sort, version, cursors } = state;
        const selection = restoring ?? state.selection;
        const cursor = cursors[page - 1];
        if (page > 1 && !cursor) return list({ page: 1 });
        const result = await call('changeList', { kind, query, limit: 20, methods, states, controller, tag, sort,
          ...(cursor && { cursor }), selected: [...selection.values()].map(pair), ...(rescan && { refresh: true }),
          ...(poll && !state.loading && version && { knownVersion: version }) });
        if (disposed || ticket !== sequence) return;
        loading = false;
        if (pendingRefresh) return list({}, true);
        if (cursor && (result?.code === 'PLAN_CHANGED' || (result?.ok && version && result.version !== version))) {
          update({ plan: null, cursors: [], notice: 'pageReset' });
          return list({ page: 1 });
        }
        if (!result?.ok) {
          update({ loading: false, items: [], version: null, plan: null, failure: message(result?.code, 'listError') });
          return;
        }
        if (!target.scopeKey || target.scopeKey !== result.scopeKey) {
          seen.clear(); automatic.clear(); restoring = null; reading++;
          state = empty();
          return update({ failure: 'projectChanged' });
        }
        const changed = version && version !== result.version;
        const items = result.unchanged ? state.items : result.items.flatMap((row) => {
          if (!row.variants) return [row];
          const { variants, ...first } = row;
          return [first, ...variants];
        });
        // Never keep a stale diagnostic visible after its row leaves the result set.
        const offPage = state.detail?.id && !items.some((item) => item.id === state.detail.id);
        const clearDiagnostic = offPage && state.detail.kind === 'uncertain';
        const pinned = poll && offPage && !clearDiagnostic ? state.detail : null;
        const pages = cursors.slice(0, page);
        pages[page] = result.nextCursor;
        update({ items, pinned, version: result.version, scopeKey: result.scopeKey, counts: result.counts, allCount: result.allCount,
          ...(clearDiagnostic && { detail: null, focusId: null, sourceStatus: null }),
          total: result.total, options: result.filterOptions, loading: false, failure: null, cursors: pages,
          ...(changed && { notice: state.plan ? 'planChanged' : state.notice ?? 'updatedList', plan: null }),
          ...reconcile(result, selection, items) });
        const last = Math.max(1, Math.ceil(result.total / 20));
        if (page > last) return list({ page: last });
      }

      function onStatus(open, initialKind) {
        hidden = !open;
        if (!open) {
          if (entryKind) remember();
          saved = savedWorkspace(target, workspaceState);
          sequence++; reading++; loading = false; entryKind = undefined;
          return update({ plan: null, detail: null, loading: false });
        }
        const kind = filters.includes(initialKind) ? initialKind : 'pending';
        const entering = entryKind !== kind;
        entryKind = kind;
        if (entering && !state.writing) {
          const filters = saved?.entryKind === kind ? saved.filters : defaults(kind);
          saved = null;
          update({ plan: null });
          return list(filters);
        }
        return list({}, true);
      }

      function choose(items, checked) {
        if (disposed || state.writing || state.plan || state.loading || state.kind === 'catalog') return;
        const selection = new Map(state.selection);
        for (const item of items) {
          if (!checked) selection.delete(item.id);
          else if (state.items.includes(item) && selectable(item)) selection.set(item.id, item);
        }
        if (selection.size > 5000) return update({ notice: 'limitSelection' });
        for (const { id } of items) { seen.add(id); automatic.delete(id); }
        update({ selection, notice: null, dropped: [], added: 0 });
      }

      async function include(item) {
        if (disposed || state.loading || state.writing || state.plan || state.kind !== 'catalog'
          || item !== state.detail || item.viewVersion !== state.version
          || !supports(item, 'sync') || !state.items.some((row) => row.id === item.id && row.version === item.version)) return;
        const selection = new Map(state.selection).set(item.id, pick(item));
        if (selection.size > 5000) return update({ notice: 'limitSelection' });
        seen.add(item.id); automatic.delete(item.id);
        update({ selection });
        return list(defaults(['unpublished', 'uncertain'].includes(item.kind) ? item.kind : 'pending'));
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
      async function submit(action, planId, { item, verifiedRemote = false, reason } = {}) {
        const { plan, version } = state;
        const selection = planId ? state.proposed : item ? new Map([[item.id, pick(item)]]) : state.selection;
        if (disposed || hidden || state.writing || state.loading || !version || !selection?.size
          || state.job?.phase === 'running' || (offline && needsNetwork(action))
          || (planId ? plan?.planId !== planId || plan.action !== action : plan)) return;
        if (planId) {
          if (!validPlan(plan, action, target.projectId, selection, state)) return update({ plan: null, notice: 'planChanged' });
        } else {
          if (item && (item !== state.detail || item.viewVersion !== version)) return;
          if (!item && state.kind === 'catalog') return;
          if (verifiedRemote ? !(action === 'sync' && item?.uncertainResult && item.canRetryVerified && !removed(item))
            : ![...selection.values()].every((row) => supports(row, action))) return;
        }
        sequence++; loading = false;
        update({ writing: true, plan: null, proposed: null, notice: null, dropped: [], added: 0, deletion: null, conflicts: [] });
        const result = planId ? await call('changeCommit', { ...address(state), planId })
          : await call('changePrepare', { ...address(state), action, selected: [...selection.values()].map(pair),
            ...(verifiedRemote && { verifiedRemote: true }), ...(action === 'ignore' && reason && { reason }) });
        if (disposed) return;
        if (!planId && !hidden && result?.ok && Boolean(result.plan?.verifiedRemote) === verifiedRemote
          && validPlan(result.plan, action, target.projectId, selection, state)) {
          update({ writing: false, plan: result.plan, proposed: selection });
          if (pendingRefresh) return list({}, true);
          return;
        }
        const fallback = planId ? 'writeRisk' : result?.ok ? 'planChanged' : 'changeFailed';
        update({ writing: false, operationId: planId ? result?.operationId : null,
          deletion: action === 'delete' && planId && result?.deleted ? result : null,
          conflicts: result?.conflicts ?? [], ...(result?.job && { job: result.job }),
          notice: planId && result?.ok ? 'processed' : message(result?.code, fallback) });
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
        dismiss: () => update({ plan: null, proposed: null }), dispose() { if (!hidden) remember(); disposed = true; } };
    }

    const styles = [
      '.apx-workbench { container-type:inline-size; height:100%; min-height:0; min-width:0; display:flex; flex-direction:column; gap:8px; overflow:hidden; overflow-wrap:anywhere; color:var(--dsw-alias-label-primary); }',
      '.apx-workbench * { box-sizing:border-box; min-width:0; }',
      '.apx-workbench :is(button,select,input) { font:inherit; color:inherit; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l2); border-radius:6px; min-height:32px; padding:5px 9px; max-width:100%; }',
      '.apx-workbench :is(button,summary) { cursor:pointer; white-space:normal; overflow-wrap:anywhere; }',
      '.apx-workbench :is(button,summary,select,input):focus-visible { outline:2px solid var(--dsw-alias-brand-primary,currentColor); outline-offset:-2px; }',
      '.apx-workbench :disabled { opacity:.55; cursor:default; }',
      '.apx-workbench button:is(.apx-primary,[aria-pressed=true]) { background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-foreground); }',
      '.apx-workbench :is(.apx-danger,[role=alert]) { color:var(--dsw-alias-state-error-primary); }',
      '.apx-workbench .apx-flow { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }',
      '.apx-workbench .apx-stack { display:grid; align-content:start; gap:10px; }',
      '.apx-workbench :is(p,h3,h4) { margin:0; }',
      '.apx-workbench small { color:var(--dsw-alias-label-secondary); }',
      '.apx-workbench :is(header,footer) { flex:none; padding:4px; max-height:30%; overflow:auto; }',
      '.apx-workbench footer { border-top:1px solid var(--dsw-alias-border-l2); padding-top:10px; }',
      '.apx-workbench .apx-split { flex:1; min-height:0; display:grid; grid-template-columns:clamp(260px,32%,320px) minmax(0,1fr); gap:14px; }',
      '.apx-workbench .apx-scroll { min-height:0; overflow:auto; overscroll-behavior:contain; padding:4px; }',
      '.apx-workbench .apx-list { border-right:1px solid var(--dsw-alias-border-l2); padding-right:10px; }',
      '.apx-workbench .apx-filters { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; }',
      '.apx-workbench .apx-row { display:flex; align-items:center; gap:5px; border-bottom:1px solid var(--dsw-alias-border-l2); }',
      '.apx-workbench .apx-row button { flex:1; text-align:start; background:transparent; display:grid; gap:4px; padding:10px 6px; border:1px solid transparent; }',
      '.apx-workbench .apx-row button:is(:hover,[aria-current=true]) { border-color:var(--dsw-alias-brand-primary); background:var(--dsw-alias-bg-layer-2); }',
      '.apx-workbench .apx-row small { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }',
      '.apx-workbench input[type=checkbox] { flex:none; width:17px; height:17px; min-height:0; }',
      '.apx-workbench .apx-return { display:none; }',
      '.apx-workbench .apx-box { padding:12px; border-radius:8px; background:var(--dsw-alias-bg-layer-2); }',
      '.apx-workbench .apx-screen { flex:1; display:flex; flex-direction:column; gap:10px; min-height:0; }',
      '.apx-workbench .apx-screen > .apx-scroll { flex:1; }',
      '.apx-workbench progress { width:100%; }',
      '@container (max-width:650px) {',
      '  .apx-workbench .apx-split { grid-template-columns:minmax(0,1fr); }',
      '  .apx-workbench .apx-split[data-focus=true] .apx-list, .apx-workbench .apx-split[data-focus=false] .apx-detail { display:none; }',
      '  .apx-workbench .apx-return { display:block; }',
      '  .apx-workbench .apx-list { border-right:0; padding-right:4px; }',
      '}',
    ].join('\n');

    const copy = {
      operations: ['个方法', 'operations'],
      reviewPartial: ['部分字段或类型未能识别。请核对请求和响应，确认后可手动同步。', 'Some fields or types are unknown. Review the request and response before syncing.'],
      partialUpload: ['包含待确认接口。同步将上传已识别的内容，部分字段或类型可能缺失。', 'Includes endpoints requiring review. Some fields or types may be missing from the upload.'],
      history: ['同步历史', 'Sync history'], viewRecord: ['查看本次记录', 'View this record'],
      historyWarning: ['部分历史记录未能保存，请刷新同步历史。', 'Some records could not be saved. Refresh sync history.'],
      backWorkbench: ['返回工作台', 'Back to workbench'],
      catalogTitle: ['全部接口', 'All endpoints'],
      noAction: ['此接口当前只读', 'Read-only endpoint'],
      method: ['请求方法', 'Method'], status: ['状态', 'Status'], sort: ['排序', 'Sort'],
      path: ['按路径', 'Path'], updated: ['最近变化', 'Recently changed'], state: ['按状态', 'By status'],
      controller: ['控制器', 'Controller'], tag: ['标签', 'Tag'], filters: ['更多筛选', 'More filters'],
      pageSafe: ['勾选本页安全项', 'Select safe on page'],
      updatedList: ['列表已按最新扫描结果更新。', 'List updated from the latest scan.'],
      pageReset: ['列表已变化，已从首页重新加载。', 'List changed. Reloaded from page one.'],
      autoAdded: ['新变化已自动勾选', 'New changes selected'],
      overview: ['概览与变化', 'Overview and changes'], request: ['请求', 'Request'],
      backList: ['返回列表', 'Back to list'], previousItem: ['上一项', 'Previous endpoint'], nextItem: ['下一项', 'Next endpoint'],
      chooseItem: ['选择接口查看详情。', 'Choose an endpoint to view details.'],
      current: ['当前本地契约', 'Current local contract'], lastConfirmed: ['最近确认', 'Last confirmed'],
      unmanaged: ['尚未纳入远端管理', 'Not yet managed remotely'],
      noContract: ['没有可用的本地契约。', 'No local contract available.'],
      missing: ['缺失', 'Missing'], noFields: ['没有可展示的字段。', 'No fields to show.'],
      include: ['加入本次同步选择', 'Add to sync selection'], review: ['查看同步选择', 'Review sync selection'],
      syncSelected: ['同步所选', 'Sync selected'], syncCount: ['可同步', 'Ready to sync'],
      noSync: ['勾选新增或修改项后可同步。删除、失败和首次发布请单独检查。', 'Select added or modified endpoints. Review deletions, failures and first uploads separately.'],
      verifyFirst: ['上次结果待核实。请在 Apifox 检查，避免重复创建。', 'Check the previous result in Apifox to avoid duplicates.'],
      verified: ['我已在 Apifox 核实，此接口仍需同步', 'I checked Apifox. This endpoint still needs syncing.'],
      retryVerified: ['预览单项重试', 'Preview single retry'],
      ignoreReason: ['忽略原因（可选）', 'Reason for ignoring (optional)'],
      returnEdit: ['返回修改', 'Back to selection'], confirmSync: ['确认同步', 'Confirm sync'],
      kept: ['不会删除未选中的远端接口。', 'Unselected remote endpoints will not be deleted.'],
      moreItems: ['展开其余接口', 'Show remaining endpoints'],
      expires: ['确认有效期至', 'Confirm before'], conflicts: ['存在冲突，请重新检查', 'Conflicts. Review changes again'],
      unsent: ['未完成', 'Unfinished'], lastFailure: ['最近失败', 'Last failure'],
      cancelRemaining: ['取消剩余批次', 'Cancel remaining batches'],
      pinned: ['此接口已移出当前页。以下为上次读取的详情，请返回列表查看最新结果。', 'Moved off this page. Showing previous details. Return to the list for current results.'],
      moreFilters: ['清除筛选', 'Clear filters'],
    };

    function showValue(value, path, t) {
      if (value === undefined) return t('missing');
      if (path.endsWith('.required') && ['true', 'false'].includes(String(value))) return t(String(value) === 'true' ? 'required' : 'optional');
      if (typeof value === 'string') return value || '""';
      return JSON.stringify(value);
    }

    function createPanel(ctx, React, api, errors) {
      const { createElement: h, useEffect, useRef, useState } = React;
      const flow = (...children) => h('div', { className: 'apx-flow' }, ...children);
      const stack = (...children) => h('div', { className: 'apx-stack' }, ...children);
      const button = (label, onClick, disabled = false, props) => h('button', { type: 'button', onClick, disabled, ...props }, label);
      const note = (text, role = 'status') => h('p', { role }, text);
      const flag = (item, t) => [t(kindKey(item.kind)), ['failed', 'ignored'].includes(item.kind)
        && item.underlyingKind && item.underlyingKind !== 'none' && t(kindKey(item.underlyingKind))].filter(Boolean).join(' · ');
      const counts = (values, t) => Object.entries(values ?? {}).filter(([, n]) => n > 0)
        .map(([kind, n]) => `${t(kindKey(kind))} ${n}`).join(' · ');
      const time = (value) => value && new Date(value).toLocaleString();
      const errorLabel = (code, t) => `${t(errors.get(code) ?? 'changeFailed')} (${code})`;

      function Search({ model, query, locked, t }) {
        const [text, setText] = useState(query);
        const input = useRef(null);
        if (!input.current) input.current = searchInput((query) => model.list({ query }));
        useEffect(() => () => input.current.stop(), []);
        useEffect(() => { if (locked) input.current.stop(); }, [locked]);
        return h('input', { type: 'search', value: text, maxLength: 200, disabled: locked, style: { width: '100%' },
          placeholder: t('searchChanges'), 'aria-label': t('searchChanges'), onCompositionStart: input.current.start,
          onCompositionEnd: (event) => input.current.end(event.target.value),
          onChange: (event) => { setText(event.target.value); input.current.change(event.target.value); } });
      }

      function List({ model, view, t, locked, select, current, activeRow }) {
        const { page, kind, items, selection, loading, total, query, options } = view;
        const catalog = kind === 'catalog';
        const last = Math.max(1, Math.ceil(total / 20));
        const candidates = pageItems(view);
        const checked = candidates.every((item) => selection.has(item.id));
        const optionsByKind = filterOptions(view, t);
        function dropdown(key, value, choices, change, label = (value) => value) {
          return h('select', { 'aria-label': t(key), value, disabled: locked, onChange: (e) => change(e.target.value) },
            ...choices.map((name) => h('option', { key: name, value: name }, name ? label(name) : t(key))));
        }
        const chooseFilter = (key, values, multi = false) => dropdown(key, multi ? view[key + 's'][0] ?? '' : view[key],
          ['', ...(values ?? [])], (value) => model.list(multi ? { [key + 's']: value ? [value] : [] } : { [key]: value }));
        const list = useRef(null);
        useEffect(() => { list.current.scrollTop = 0; }, [page, kind, query]);
        return h('section', { className: 'apx-scroll apx-list', ref: list, 'aria-label': t('catalogTitle') }, stack(
          h(Search, { key: view.resetSearch, model, query, locked, t }),
          h('div', { className: 'apx-filters' },
            catalog ? dropdown('status', view.states[0] ?? '', ['', ...filters.slice(3)],
              (value) => model.list({ states: value ? [value] : [] }), (value) => t(kindKey(value)))
              : dropdown('filter', kind, filters.filter((key) => key !== 'catalog'),
                (value) => model.list({ kind: value }), (key) => optionsByKind.find((option) => option.key === key).label),
            chooseFilter('method', options?.methods, true)),
          h('details', null, h('summary', null, t('filters')), h('div', { className: 'apx-filters' },
            dropdown('sort', view.sort, ['updated', 'path', 'state'], (sort) => model.list({ sort }), t),
            chooseFilter('controller', options?.controllers), chooseFilter('tag', options?.tags),
            button(t('moreFilters'), () => model.list(defaults(catalog ? 'catalog' : 'pending')), locked))),
          flow(h('small', null, `${t('matches')} ${total}`), candidates.length > 0 && button(
            t(checked ? 'clearPage' : combined(kind) ? 'pageSafe' : 'selectPage'), () => model.choose(candidates, !checked), locked || loading)),
          loading && note(t('loadingChanges')),
          !loading && !view.failure && total === 0 && stack(note(t('emptyList')),
            ...optionsByKind.filter((o) => o.alternative).map(({ key, label }) => button(label, () => model.list(defaults(key)), locked, { key }))),
          h('div', null, ...Array.from(paths(items), ([path, group]) => {
            const active = group.find((row) => row.id === current);
            const item = active ?? group[0];
            const label = group.length === 1 ? endpoint(item) : path;
            const choices = group.filter(selectable);
            const chosen = choices.filter((row) => selection.get(row.id)?.version === row.version).length;
            const flags = [...new Set(group.map((row) => flag(row, t)))].join(' / ');
            return h('div', { className: 'apx-row', key: path },
              !catalog && h('input', { type: 'checkbox', 'aria-label': `${t('choose')} ${label}`,
                title: !choices.length ? t('noAction') : undefined, checked: chosen > 0 && chosen === choices.length,
                ref: (node) => { if (node) node.indeterminate = chosen > 0 && chosen < choices.length; },
                disabled: locked || loading || !choices.length, onChange: (e) => model.choose(choices, e.target.checked) }),
              h('button', { type: 'button', ref: active ? activeRow : undefined, 'aria-current': !!active,
                disabled: loading, onClick: () => select(item.id) },
              h('strong', null, label), h('span', null, flags),
              group.length > 1 && h('small', null, group.map((row) => row.method).join(' · ')),
              h('small', { title: item.summary }, (catalog || active ? null : item.reasons?.[0]) || item.summary),
              location(item.source) && h('small', null, location(item.source)),
              catalog && item.updatedAt && h('small', null, time(item.updatedAt))));
          })),
          last > 1 && flow(button(t('previous'), () => model.list({ page: page - 1 }), locked || loading || page === 1),
            `${page} / ${last}`, button(t('next'), () => model.list({ page: page + 1 }), locked || loading || page === last))));
      }

      function Contract({ loadContract, value, tab, t }) {
        const [Tree, setTree] = useState(null);
        useEffect(() => {
          let active = true;
          Promise.resolve().then(() => loadContract()).then((mod) => {
            if (active) setTree(() => mod.createContractTree(React));
          }).catch(() => { if (active) setTree(false); });
          return () => { active = false; };
        }, [loadContract]);
        if (!value) return note(t('noContract'));
        if (!Tree) return note(t(Tree === false ? 'hostFailure' : 'loadingChanges'));
        const fields = tab === 'response' ? value.responses ?? []
          : [...(value.params ?? []), ...(value.requestBody ? [value.requestBody] : [])];
        return stack(h('h4', null, t('current')), fields.length === 0 && note(t('noFields')),
          ...fields.map((field, i) => h('div', { key: i, className: 'apx-box' },
            h(Tree, { value: field.schema ?? {}, label: [field.in, field.name, field.status, field.contentType].filter(Boolean).join(' · ')
              || t('requestBody'), required: field.required }),
            field.description && h('p', null, field.description),
            field.example !== undefined && h('code', null, JSON.stringify(field.example)))));
      }

      function Detail({ item, view, model, t, loadContract, blocked, onFirstPublish, stale, readOnly }) {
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
        return stack(h('h3', null, endpoint(item)), h('strong', null, flag(item, t)),
          h('p', null, [item.controller, item.name, item.tags?.join(' · '), item.summary].filter(Boolean).join(' · ')),
          item.uncertainResult && note(t('verifyFirst'), 'alert'),
          item.kind === 'uncertain' && note(t(item.canSync ? 'reviewPartial' : 'checkUncertain')),
          removed(item) && !item.canDelete && item.kind !== 'ignored' && note(t('deleteUnavailable')),
          lastFailure && note([t('lastFailure'), time(lastFailure.at), errorLabel(lastFailure.code, t)].join(' · '), 'alert'),
          flow(...['overview', 'request', 'response', 'source', 'lastConfirmed'].map((key) => button(t(key), () => setTab(key), false,
            { key, 'aria-pressed': key === tab }))),
          tab === 'overview' && stack(currentContract?.description && h('p', null, currentContract.description),
            location(source) && h('small', null, location(source)),
            ...Array.from(reasons, ([key, reason]) => h('p', { key }, reason)),
            ...(item.details ?? []).map(({ area, path, operation, before, after, sourceRef }, i) =>
              h('div', { className: 'apx-box', key: i }, h('strong', null, `${t(area)} · ${path}`),
                h('p', null, t(operation === 'changed' ? 'changeValue' : operation === 'removed' ? 'removedField' : operation),
                  (before !== undefined || after !== undefined) && ` · ${showValue(before, path, t)} → ${showValue(after, path, t)}`),
                sourceRef && h('small', null, location(sourceRef))))),
          ['request', 'response'].includes(tab) && h(Contract, { value: currentContract, tab, loadContract, t }),
          tab === 'source' && readOnly && note(location(source) || t('sourceMissing')),
          tab === 'source' && !readOnly && stack(source && !removed(item) ? button(`${t('source')} · ${location(source)}`,
            () => model.source(ctx, item), stale || view.sourceStatus === 'working') : note(t('sourceMissing')),
            view.sourceStatus && note(t(view.sourceStatus))),
          tab === 'lastConfirmed' && (confirmedAt ? stack(h('p', null, `${t('lastConfirmed')} · ${time(confirmedAt)}`),
            h('code', null, confirmedContractDigest)) : note(t('unmanaged'))),
          !stale && item.uncertainResult && item.canRetryVerified && stack(
            h('label', { className: 'apx-flow' }, h('input', { type: 'checkbox', checked: verified,
              onChange: (event) => setVerified(event.target.checked) }), t('verified')),
            button(t('retryVerified'), () => model.submit('sync', undefined, { item, verifiedRemote: true }), !verified || blocked('sync'))),
          !stale && flow(catalog && supports(item, 'sync') && button(t(view.selection.has(item.id) ? 'review' : 'include'),
            () => model.include(item), view.loading || view.writing),
            item.kind === 'unpublished' && onFirstPublish && button(t('preview'), onFirstPublish, blocked('sync')),
            ...['unignore', 'delete', 'ignore'].filter((key) => supports(item, key)).map((key) => button(t(key),
              () => select(key), blocked(key), { key, className: key === 'delete' ? 'apx-danger' : undefined }))));
      }

      function Preview({ t, model, plan, proposed, blocked }) {
        const { action, items: list, remote, excluded, summary } = plan;
        const [expanded, setExpanded] = useState(false);
        const remoteIds = new Map(remote?.map(({ id, remoteId }) => [id, remoteId]));
        const render = ({ id, kind }) => h('p', { key: id }, `${endpoint(proposed.get(id))} · ${t(kindKey(kind))}`,
          action === 'delete' && ` · ${t('remoteId')} ${remoteIds.get(id)}`);
        const fields = { branchId: plan.branchId, moduleId: plan.moduleId, targetEndpointFolderId: plan.targetEndpointFolderId,
          targetSchemaFolderId: plan.targetSchemaFolderId };
        return h('section', { className: 'apx-screen' },
          h('div', { className: 'apx-stack apx-scroll' },
            h('h3', null, `${t(action)} · ${countLabel(list, t)}`),
            h('div', { className: 'apx-box apx-stack' },
              h('strong', null, `${t('destination')} · ${plan.projectName || 'Apifox'} (#${plan.projectId})`),
              h('p', null, `${t('branch')} · ${plan.branch || t('defaultValue')} · ${t('branchId')} ${plan.branchId ?? t('defaultValue')}`),
              h('p', null, `${t('root')} · ${plan.root}`),
              action === 'sync' && plan.overwriteBehavior && h('p', null, `${t('overwriteBehavior')} · ${t(plan.overwriteBehavior)}`),
              h('details', null, h('summary', null, t('more')), ...Object.entries(fields).map(([key, value]) =>
                h('p', { key }, `${t(key)} · ${value ?? t('defaultValue')}`)))),
            summary && h('strong', null, counts(summary, t)),
            !!summary?.uncertain && note(t('partialUpload'), 'alert'),
            plan.verifiedRemote && note(t('verified')), plan.reason && note(plan.reason),
            ...list.slice(0, 8).map(render), list.length > 8 && h('details', { onToggle: (e) => setExpanded(e.target.open) },
              h('summary', null, `${t('moreItems')} (${list.length - 8})`), expanded && list.slice(8).map(render)),
            action === 'sync' && counts(excluded, t) && note(`${t('excluded')} · ${counts(excluded, t)}`),
            action === 'sync' && plan.overwriteBehavior === 'AUTO_MERGE' && note(t('kept')),
            hints[action] && note(t(hints[action]), action === 'delete' ? 'alert' : 'status'),
            h('small', null, `${t('expires')} ${time(plan.expiresAt)}`)),
          h('footer', { className: 'apx-flow' }, button(t('returnEdit'), model.dismiss, false, { autoFocus: true }),
            button(`${t(action === 'sync' ? 'confirmSync' : confirms[action])} (${paths(list).size})`,
              () => model.submit(action, plan.planId), blocked(action), { className: action === 'delete' ? 'apx-danger' : 'apx-primary' })));
      }

      function History({ target, t, language, operationId, loadContract, disabled, onClear }) {
        const [Panel, setPanel] = useState(null);
        useEffect(() => {
          let active = true;
          Promise.resolve().then(() => api.loadHistory()).then((mod) => {
            if (active) setPanel(() => mod.createHistoryPanel(React, api, errors, Detail));
          }).catch(() => { if (active) setPanel(false); });
          return () => { active = false; };
        }, []);
        if (!Panel) return note(t(Panel === false ? 'hostFailure' : 'working'));
        return h(Panel, { target, t, language, operationId, loadContract, disabled, onClear });
      }

      function Progress({ view, model, t }) {
        const { job, cancelling } = view;
        if (!job) return null;
        const { succeeded, failed, total, failures = [], jobId, phase } = job;
        const done = succeeded + failed;
        if (phase === 'running') return stack(flow(note(`${t('running')} · ${Math.min(done + 1, total)} / ${total}`),
          cancelling === jobId ? note(t('cancelling')) : button(t('cancelRemaining'), () => model.cancel(jobId)),
          h('small', null, t('cancelRisk'))), h('progress', { 'aria-label': t('running'), value: done, max: total }));
        const conflicts = failures.filter(({ code }) => code === 'PLAN_CHANGED').length;
        const unknown = failures.filter(({ code }) => ['UNCONFIRMED_BATCH', 'LEDGER_WRITE_FAILED'].includes(code)).length;
        const summary = [t(phase === 'failed' ? 'uploadFailed' : phase), `${t('succeeded')} ${succeeded}`,
          conflicts && `${t('conflicts')} ${conflicts}`, unknown && `${t('uncertain')} ${unknown}`,
          failed && `${t('uploadFailures')} ${failed}`, total > done && `${t('unsent')} ${total - done}`].filter(Boolean).join(' · ');
        return phase === 'completed' ? note(summary) : h('details', null, h('summary', null, summary),
          job.code && note(errorLabel(job.code, t)), ...failures.map(({ id, code }) => h('p', { key: id },
            `${id} · ${errorLabel(code, t)}`, ['UNCONFIRMED_BATCH', 'LEDGER_WRITE_FAILED'].includes(code) && ` · ${t('verifyFirst')}`)));
      }

      function Actions({ view, model, t, blocked, locked }) {
        const selected = [...view.selection.values()];
        const count = selected.filter((item) => supports(item, 'sync'));
        const allowed = (action) => selected.length > 0 && selected.every((item) => supports(item, action));
        const [reason, setReason] = useState('');
        const eligible = ['delete', 'unignore', 'ignore'].filter(allowed);
        return h('footer', { className: 'apx-flow' },
          h('strong', null, `${t('selected')} ${paths(selected).size} / ${view.counts?.total ?? '—'} · ${t('syncCount')} ${countLabel(count, t)}`),
          selected.length > 0 && button(t('clearSelection'), () => model.choose(selected, false), locked || view.loading),
          !count.length && !eligible.length && h('small', null, t('noSync')),
          selected.length > count.length && !eligible.length && h('small', null, t('mixed')),
          allowed('ignore') && h('details', null, h('summary', null, t('ignoreReason')),
            h('input', { maxLength: 200, value: reason, 'aria-label': t('ignoreReason'), disabled: locked,
              onChange: (event) => setReason(event.target.value.replace(/[\x00-\x1f\x7f]/g, '')) })),
          ...eligible.map((action) => button(t(action), () => model.submit(action, undefined, { reason: reason.trim() }),
            blocked(action), { key: action, className: action === 'delete' ? 'apx-danger' : undefined })),
          button(`${t('syncSelected')} (${paths(count).size})`, () => model.submit('sync'), !allowed('sync') || blocked('sync'),
            { className: 'apx-primary', style: { marginInlineStart: 'auto' } }));
      }

      function Workspace({ sessionId, projectId, status, open, t: translate, disabled, refresh, check, manual, outdated,
        initialKind, offline = false, loadContract, onFirstPublish, onPause, onDiagnostics, focusId, workspaceState }) {
        const target = { sessionId, projectId, revision: status.revision, scopeKey: status.scopeKey };
        const saved = savedWorkspace(target, workspaceState);
        const initialFocus = focusId ?? (saved?.entryKind === (initialKind ?? 'pending') ? saved.focusId : undefined);
        const [view, setView] = useState(null);
        const [focus, setFocus] = useState(initialFocus);
        const [history, openHistory] = useState(initialKind === 'history' ? {} : null);
        const activeRow = useRef(null);
        const pane = useRef(null);
        const ref = useRef(null);
        const language = ctx.locale?.getSnapshot?.().active?.startsWith('en') ? 1 : 0;
        const t = (key) => copy[key]?.[language] ?? translate(key);
        useEffect(() => {
          const model = controller(api, target, setView, refresh, errors, workspaceState);
          ref.current = model;
          return () => model.dispose();
        }, []);
        useEffect(() => { ref.current.setOffline(offline); }, [offline]);
        useEffect(() => { void ref.current.setJob(status.job); }, [status.job]);
        useEffect(() => { void ref.current.onStatus(open, initialKind); },
          [open, initialKind, status.lastCheckedAt, status.scan?.lastCompletedAt]);
        useEffect(() => { setFocus(initialFocus); openHistory(initialKind === 'history' ? {} : null); }, [focusId, initialKind, open]);
        const row = view?.items.find((item) => item.id === focus) ?? (focus && focus === view?.pinned?.id ? view.pinned : null);
        useEffect(() => {
          if (open && view?.version && !view.loading && (!row || row !== view.pinned)
            && (view.focusId !== row?.id || (row && view.detail?.viewVersion !== view.version))) {
            void ref.current.detail(row);
          }
        }, [open, row?.id, row?.version, view?.version, view?.loading, view?.pinned]);
        useEffect(() => {
          if (!row) return;
          pane.current?.focus({ preventScroll: true });
          if (pane.current) pane.current.scrollTop = 0;
        }, [row?.id]);
        if (!view || !open) return null;
        const model = ref.current;
        const { items, kind, plan, writing, loading, deletion, job, counts: metrics, detail, dropped, conflicts } = view;
        const catalog = kind === 'catalog';
        const locked = Boolean(writing || plan);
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
        const listKey = JSON.stringify([kind === 'catalog', initialKind]);
        const props = { model, view, t, blocked, locked };
        if (history) return h('div', { className: 'apx-workbench' }, h('style', null, styles),
          h('header', { className: 'apx-flow' }, button(t('backWorkbench'), () => openHistory(null)),
            h('h3', null, t('history')), h('small', null, `${status.projectName || 'Apifox'} (#${projectId}) · ${status.branch || t('defaultValue')}`)),
          h(History, { target, t, language, operationId: history.operationId, loadContract, onClear: model.historyCleared,
            disabled: disabled || job?.phase === 'running' }));
        const record = recordId(view);
        return h('div', { className: 'apx-workbench', 'aria-busy': Boolean(loading || writing) }, h('style', null, styles),
          plan ? h(Preview, { model, t, plan, proposed: view.proposed, blocked }) : h(React.Fragment, null,
            h('header', { className: 'apx-stack' },
              flow(button(`${t('dailyPending')} (${metrics?.changed ?? '—'})`, () => mode('pending'), locked, { 'aria-pressed': !catalog }),
                button(`${t('catalogTitle')} (${metrics?.total ?? '—'})`, () => mode('catalog'), locked, { 'aria-pressed': catalog }),
                button(t('history'), () => openHistory({}), locked),
                h('small', null, [status.root, status.branch && `${t('branch')} ${status.branch}`,
                  `${t('branchId')} ${status.branchId ?? t('defaultValue')}`].filter(Boolean).join(' · ')),
                check && button(t(manual ? 'checkingNow' : 'refreshList'), check, locked || loading || disabled || manual),
                onPause && button(t('pauseWatch'), onPause, locked || disabled),
                onDiagnostics && button(t('details'), onDiagnostics)),
              outdated && note(t('outdated')), offline && note(t('localOnly')), writing && note(t('working')),
              view.failure && note(t(view.failure), 'alert'), view.notice && note(t(view.notice)),
              (status.historyWarning || job?.historyWarning) && note(t('historyWarning'), 'alert'),
              conflicts?.length > 0 && note(`${t('conflicts')} · ${conflicts.join(', ')}`, 'alert'),
              deletion && note(`${t('deleted')} · ${deletion.deleted.join(', ') || '—'} · ${t('remaining')} · ${deletion.remaining?.join(', ') || '—'}`),
              dropped.length > 0 && note(`${t('staleSelection')} · ${dropped.join(', ')}`),
              view.added > 0 && note(`${t('autoAdded')} · ${view.added}`), h(Progress, props),
              record && flow(button(t('viewRecord'), () => openHistory({ operationId: record }), locked))),
            h('div', { className: 'apx-split', 'data-focus': Boolean(row) },
              h(List, { ...props, key: listKey, current: row?.id, select: setFocus, activeRow }),
              h('section', { className: 'apx-scroll apx-detail', tabIndex: -1, ref: pane, 'aria-label': t('overview') },
                row ? stack(flow(button(t('backList'), back, false, { className: view.pinned ? undefined : 'apx-return' }),
                  button(t('previousItem'), () => setFocus(groups[index - 1][0].id), index < 1),
                  button(t('nextItem'), () => setFocus(groups[index + 1][0].id), index < 0 || index === groups.length - 1)),
                groups[index]?.length > 1 && flow(...groups[index].map((op) => button(`${op.method} · ${flag(op, t)}`,
                  () => setFocus(op.id), loading, { key: op.id, 'aria-pressed': row.id === op.id }))),
                view.pinned && note(t('pinned')),
                detail?.failure ? note(t(detail.failure), 'alert') : detail?.id === row.id && detail.version === row.version
                  ? h(Detail, { key: JSON.stringify([row.id, row.version]), ...props, item: detail, loadContract, onFirstPublish,
                    stale: detail.viewVersion !== view.version })
                  : note(t('loadingChanges'))) : note(t('chooseItem')))),
            catalog ? h('footer', { className: 'apx-flow' }, h('small', null, t('catalog')),
              button(`${t('review')} (${paths(view.selection.values()).size})`, () => mode('pending'), locked)) : h(Actions, props)));
      }

      return function Panel(props) {
        const { sessionId, projectId, status } = props;
        return h(Workspace, { ...props, key: JSON.stringify([sessionId, projectId, status.revision, status.scopeKey]) });
      };
    }
    return { createPanel, controller, filterOptions, pageItems, validPlan, openSource, searchInput, showValue, recordId };
  },
});

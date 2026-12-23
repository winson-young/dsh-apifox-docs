window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.history.js',
  factory() {
    const kinds = ['first-publish', 'sync', 'retry', 'delete', 'ignore', 'unignore'];
    const statuses = ['running', 'success', 'partial', 'failed', 'uncertain', 'cancelled'];
    const ranges = { day: 1, week: 7, month: 30 };
    const results = ['failed', 'uncertain', 'success', 'skipped', 'pending'];
    const canVerify = (op) => op?.status === 'uncertain' && (!op.verification || op.verification.status === 'still-unknown');
    const upload = (op) => ['first-publish', 'sync', 'retry'].includes(op?.kind);
    const canCheckFolders = (op) => upload(op) && op.status !== 'running' && op.summary?.succeeded > 0;
    const copy = {
      'first-publish': ['首次发布', 'First upload'], sync: ['同步', 'Sync'], retry: ['重试', 'Retry'],
      delete: ['删除', 'Delete'], ignore: ['忽略', 'Ignore'], unignore: ['解除忽略', 'Unignore'],
      create: ['新增', 'Create'], update: ['更新', 'Update'], pending: ['等待处理', 'Pending'],
      success: ['成功', 'Succeeded'], failed: ['失败', 'Failed'], partial: ['部分成功', 'Partial success'],
      missingRemote: ['上次工作台核对接口时，Apifox 中未找到此接口。', 'The last workspace endpoint check did not find this endpoint in Apifox.'],
      noFolderId: ['导出未提供目录 ID，无法确认是否一致。', 'The export has no folder ID to compare.'],
      pastResult: ['操作结果保留原始记录，目录核对显示最近一次核对结果。', 'Operation results are unchanged. Folder checks show the latest observations.'],
      uncertain: ['待核实', 'Uncertain'], cancelled: ['已取消', 'Cancelled'], running: ['进行中', 'In progress'],
      skipped: ['跳过', 'Skipped'], confirmed: ['已确认', 'Confirmed'], 'still-unknown': ['仍待核实', 'Still uncertain'],
      allKinds: ['全部操作', 'All operations'], allStatuses: ['全部状态', 'All statuses'],
      records: ['记录数', 'Records'], operation: ['操作 ID', 'Operation ID'],
      refreshHistory: ['刷新记录', 'Refresh history'], verify: ['核实本地记录', 'Check local records'],
      originalResult: ['操作时结果', 'Original result'], latestResult: ['最近核对', 'Latest check'],
      checkNoEvidence: ['未找到能对应这次上传的记录，请查看当前接口。', 'No matching evidence for this upload. Inspect the current endpoint.'],
      verifyRemote: ['核对 Apifox', 'Check Apifox'],
      remoteCheck: ['读取 Apifox 文档，逐条核对本次上传版本。不会重发或改写原始结果。',
        'Compare the attempted versions with Apifox. No retries or changes to the original result.'],
      unavailable: ['未能读取 Apifox 文档，本次仅核对本地记录。', 'Apifox was unavailable. Only local records were checked.'],
      unresolved: ['仍有接口无法确认。请回工作台对照 Apifox，仅对确实需要的接口单项重试。',
        'Some results remain unknown. Compare them in Apifox before retrying individually.'],
      allTime: ['全部时间', 'All time'], day: ['近 24 小时', 'Last 24 hours'], week: ['近 7 天', 'Last 7 days'], month: ['近 30 天', 'Last 30 days'],
      reset: ['重置筛选', 'Reset filters'], totals: ['筛选范围内的接口结果', 'Endpoint results across all matching records'],
      started: ['开始', 'Started'], finished: ['结束', 'Finished'], metadata: ['操作信息', 'Operation details'],
      endpoints: ['接口', 'Endpoints'], endpointResults: ['接口结果', 'Endpoint results'], allResults: ['全部结果', 'All results'],
      folderNote: ['目录仅表示上传前的选择，不代表已核实 Apifox 中的实际位置。',
        'Folders reflect the upload plan, not verified locations in Apifox.'],
      checkFolders: ['重新核对目录', 'Recheck folders'],
      checkFoldersHint: ['只读取上传成功接口在 Apifox 中的当前目录，不会重发或改写上传结果。',
        'Read current folders in Apifox for successful uploads only. No retries or changes to upload results.'],
      folderUnsaved: ['本次目录核对结果未能保存，仅在当前详情中显示。',
        'Could not save this folder check. Its results are only shown here.'],
      expectedFolder: ['预期目录', 'Expected folder'], actualFolder: ['实际目录', 'Actual folder'],
      folderUnknown: ['未能确认', 'Unknown'], folderMatched: ['目录一致', 'Folder matches'],
      folderMismatch: ['目录不一致', 'Folder mismatch'], folderPending: ['目录待核对', 'Folder check pending'],
      keepFolder: ['保留原目录', 'Keep original folder'], fixedFolder: ['指定目录 ID', 'Specified folder ID'],
      confirmedRoot: ['已确认使用根目录', 'Root folder (explicitly selected)'],
      manualFolder: ['手动选择目录', 'Manually selected folder'], manualRoot: ['手动选择根目录', 'Manually selected root folder'],
      search: ['搜索请求方法或路径', 'Search method or path'], noEndpoint: ['没有匹配的接口。', 'No matching endpoints.'],
      clearQuery: ['清空搜索', 'Clear search'], project: ['项目', 'Project'], branch: ['分支', 'Branch'],
      emptyTitle: ['暂无历史记录', 'No history yet'],
      verification: ['核实结果', 'Verification'],
      localCheck: ['只检查本次操作的本地确认记录。不会重新上传，也不会改写原始结果。',
        'Checks local evidence for this operation only. No uploads or changes to the original result.'],
      empty: ['完成一次同步或忽略后会记录在这里。', 'Sync or ignore an endpoint to see its history here.'],
      noMatch: ['没有符合筛选条件的记录。', 'No records match these filters.'],
      trimmed: ['更早的记录已清理。', 'Older records have expired.'],
      corrupt: ['部分历史记录无法读取。', 'Some records could not be read.'],
      warning: ['部分记录未能保存，历史可能不完整。', 'Some records could not be saved. History may be incomplete.'],
      missingRecord: ['这条记录已清理或不可用。', 'This record has expired or is unavailable.'],
      missingEndpoint: ['当前项目中已找不到此接口。', 'This endpoint is no longer available in the current project.'],
      currentEndpoint: ['查看当前接口', 'View current endpoint'], backRecord: ['返回记录', 'Back to record'],
      management: ['历史记录管理', 'Manage history'],
      clear: ['清除当前目标的历史', 'Clear history for this target'],
      clearHint: ['将永久清除本会话在当前绑定目标下的全部历史，包括筛选外的记录。其他目标的历史、远端文档、本地确认和扫描缓存不受影响。',
        'Permanently clears this session’s history for the bound target, including records hidden by filters. Other targets, remote docs, local confirmations and the scan cache are unaffected.'],
      confirmClear: ['确认清除历史', 'Confirm clearing history'], keep: ['保留记录', 'Keep history'],
      cleared: ['已清除本会话在当前绑定目标下的历史。', 'Cleared this session’s history for the bound target.'],
      historyError: ['无法访问本地历史，请检查存储权限和磁盘空间后刷新。', 'Cannot access local history. Check storage permissions and disk space, then refresh.'],
      checkFailed: ['请查看当前接口和 Apifox 的实际状态。', 'Review the current endpoint and its status in Apifox.'],
    };

    const folderReasons = { sibling: 'samePath', controller: 'sameController', prefix: 'sharedPrefix',
      hierarchy: 'folderHierarchy', mapping: 'folderMapping', previous: 'previousFolder' };
    function destinationLabel({ source, path, folderId }, t) {
      if (source === 'root') return t('confirmedRoot');
      if (source === 'manual') return path ? `${t('manualFolder')} · ${path}` : t('manualRoot');
      if (source === 'fixed') return `${t('fixedFolder')} ${folderId}`;
      if (source === 'existing') return [t('keepFolder'), path].filter(Boolean).join(' · ');
      return [path, t(folderReasons[source])].join(' · ');
    }

    function filterItems(items, query, result) {
      const text = query.trim().toLowerCase();
      const status = { folderMismatch: 'mismatch', folderPending: 'pending', folderMatched: 'matched' }[result];
      return items.filter((item) => (!result || (status ? item.folderCheck?.status === status : item.result === result))
        && (!text || item.endpointId.toLowerCase().includes(text)));
    }

    function itemPage(items, query, result, page, size) {
      const matches = filterItems(items, query, result);
      const current = Math.min(page, Math.ceil(matches.length / size) || 1);
      return { page: current, total: matches.length, rows: matches.slice((current - 1) * size, current * size) };
    }

    function controller(api, target, publish, onClear) {
      let state = { kind: '', status: '', range: '', page: 1, size: 20, rows: [], total: 0 };
      let disposed = false;
      const update = (patch) => {
        if (!disposed) publish(state = { ...state, ...patch });
      };
      const call = async (method, args) => {
        try { return await api[method]({ ...target, ...args }); }
        catch { return { ok: false, code: 'HOST_FAILURE' }; }
      };
      function fail(result) {
        const code = result?.code ?? 'STORAGE_ERROR';
        update({ busy: false, verifying: false, checkingFolders: false, code });
      }
      const start = () => {
        if (disposed || state.busy) return false;
        update({ busy: true, code: null, confirming: false, cleared: false });
        return true;
      };
      async function list(options = {}) {
        const { status = state.status, kind = state.kind, range = state.range, size = state.size } = options;
        if (!start()) return;
        // Anchor both ends while paging so new operations cannot displace earlier rows.
        const paging = options.page != null && status === state.status && kind === state.kind && range === state.range;
        let page = paging && size === state.size ? options.page : 1;
        const from = !range ? undefined : paging && state.from
          ? state.from : new Date(Date.now() - ranges[range] * 86400000).toISOString();
        const to = paging ? state.to : undefined;
        const fetchPage = (page) => call('historyList', { status: status ? [status] : [], kind: kind ? [kind] : [],
          ...(from && { from }), ...(to && { to }), offset: (page - 1) * size, limit: size });
        let result = await fetchPage(page);
        // The last page may have expired or lost its last matching operation while viewing details.
        if (!disposed && result?.ok && page > 1 && !result.rows.length) {
          page = 1;
          if (result.total) result = await fetchPage(page);
        }
        if (disposed) return;
        if (!result?.ok) return fail(result);
        const { rows, total, totals, truncatedRange, corrupt, warning } = result;
        update({ busy: false, loaded: true, refreshList: false, status, kind, range, from, to: to ?? (page === 1 ? rows[0]?.startedAt : undefined),
          page, size, rows, total, totals: totals?.operations === total ? totals : undefined, truncatedRange, corrupt, warning });
      }
      async function readOperation(operationId, method) {
        const verify = method === 'historyVerify';
        const folders = method === 'historyCheckFolders';
        if (verify && (!canVerify(state.operation) || state.operation.operationId !== operationId)) return;
        if (folders && (!canCheckFolders(state.operation) || state.operation.operationId !== operationId)) return;
        if (!start()) return;
        if (folders) update({ checkingFolders: true });
        let unavailable = false, checkError;
        if (verify && upload(state.operation)) {
          update({ verifying: true, applying: false, checkError: null, checkIssues: null });
          const check = await call('changeList', { refresh: true, limit: 1 });
          if (disposed) return;
          unavailable = !check?.ok || check.scopeKey !== target.scopeKey || check.remoteCheck !== 'checked';
          checkError = check?.ok && check.scopeKey === target.scopeKey ? check.checkReport?.error : 'checkUnavailable';
          update({ applying: true });
        }
        const result = await call(method, { operationId });
        if (disposed) return;
        const op = result?.operation;
        if (!result?.ok || op?.operationId !== operationId || op.scopeKey !== target.scopeKey || op.target?.projectId !== target.projectId) {
          return fail(result?.ok ? { code: 'PLAN_CHANGED' } : result);
        }
        const { items, ...summary } = op;
        const previous = state.rows.find((row) => row.operationId === operationId);
        const changed = previous && (previous.status !== op.status ||
          Object.keys(op.summary ?? {}).some((key) => previous.summary?.[key] !== op.summary[key]));
        const sameCheck = !verify && state.operation?.operationId === operationId && op.verification?.checkedAt
          && state.operation.verification?.checkedAt === op.verification.checkedAt;
        if (sameCheck) { unavailable = state.unavailable; checkError = state.checkError; }
        const checkIssues = sameCheck ? state.checkIssues : verify && !unavailable && !checkError ? new Map(result.checkIssues) : null;
        const folderUnsaved = folders && result.warning === 'HISTORY_WRITE_FAILED';
        update({ operation: op, unavailable, checkIssues, checkError, verifying: false, checkingFolders: false, busy: false, folderUnsaved,
          warning: folderUnsaved ? state.warning : result.warning || state.warning, refreshList: state.refreshList || changed,
          rows: folderUnsaved ? state.rows : state.rows.map((row) => row.operationId === operationId ? summary : row) });
      }

      // Search can match summaries and prefixes. Open only an exact current id and version in this scope.
      async function current(endpointId) {
        if (!state.operation?.items.some((item) => item.endpointId === endpointId) || !start()) return;
        const query = [...endpointId].slice(0, 200).join('');
        let cursor;
        do {
          const page = await call('changeList', { kind: 'catalog', query, limit: 50, ...(cursor && { cursor }) });
          if (disposed) return;
          if (!page?.ok) return fail(page);
          if (page.scopeKey !== target.scopeKey) return fail({ code: 'PLAN_CHANGED' });
          const row = page.items.flatMap(row => [row, ...(row.variants ?? [])]).find((item) => item.id === endpointId);
          if (row) {
            if (row.underlyingKind === 'removed') break;
            const item = await call('changeDetail', { id: row.id, version: row.version, expectedVersion: page.version });
            if (!item?.ok) return fail(item);
            if (item.id !== row.id || item.version !== row.version) return fail({ code: 'PLAN_CHANGED' });
            if (!item.currentContract) break;
            return update({ item, busy: false });
          }
          cursor = page.nextCursor;
        } while (cursor);
        fail({ code: 'MISSING_ENDPOINT' });
      }
      async function clear() {
        if (!state.confirming || !start()) return;
        const result = await call('historyClear', { confirm: true });
        if (!result?.ok) return fail(result);
        onClear?.();
        update({ busy: false, loaded: true, status: '', kind: '', range: '', from: null, to: null, page: 1, rows: [], total: 0, totals: null,
          warning: null, corrupt: false, truncatedRange: false, cleared: true, refreshList: false });
      }
      return { list, current, clear, dispose() { disposed = true; },
        detail: (operationId, verify) => readOperation(operationId, verify ? 'historyVerify' : 'historyDetail'),
        checkFolders: (operationId) => readOperation(operationId, 'historyCheckFolders'),
        confirm(value) { if (!state.busy && !state.operation && state.loaded) update({ confirming: value }); },
        back() {
          if (state.busy) return;
          if (state.item) return update({ item: null, code: null });
          update({ operation: null, code: null });
          if (!state.loaded) return list();
          if (state.refreshList) return list({ page: state.page });
        },
      };
    }

    const styles = [
      '.apx-workbench .apx-history > .aps-sync[data-check] { flex:none; }',
      '.apx-workbench .apx-history { flex:1; min-height:0; display:flex; flex-direction:column; gap:8px; padding-top:12px; font-size:13px; line-height:1.5; overflow-wrap:anywhere; }',
      '.apx-history .apx-h-error { max-height:30%; overflow:auto; padding:8px; border-radius:8px; background:color-mix(in srgb,var(--apx-danger) 6%,transparent); }',
      '.apx-history .apx-h-content { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; scrollbar-gutter:stable; padding:0 4px 12px; }',
      '.apx-history .apx-h-stack { display:grid; grid-template-columns:minmax(0,1fr); align-content:start; gap:12px; }',
      '.apx-history .apx-h-line { display:flex; align-items:center; flex-wrap:wrap; gap:4px 8px; }',
      '.apx-history .apx-h-between { justify-content:space-between; }',
      '.apx-history .apx-h-muted { color:var(--apx-muted); font-size:12px; }',
      '.apx-history .apx-h-heading { font-size:15px; font-weight:600; margin:0; }',
      '.apx-history .apx-h-filter { flex:1 1 112px; width:100%; border-radius:8px; text-overflow:ellipsis; }',
      '.apx-history .apx-h-filter[data-active=true] { border-color:var(--apx-accent); }',
      '.apx-history .apx-h-button { display:inline-flex; gap:6px; align-items:center; justify-content:center; border-radius:8px; }',
      '.apx-history .apx-h-quiet { border-color:transparent; background:transparent; color:var(--apx-muted); }',
      '.apx-history .apx-h-icon { width:32px; padding:0; flex:none; }',
      '.apx-history .apx-h-quiet:hover:enabled { color:inherit; background:var(--apx-subtle); }',
      '.apx-history .apx-h-summary { background:var(--apx-subtle); padding:12px 16px; border-radius:12px; display:grid; gap:8px; font-variant-numeric:tabular-nums; }',
      '.apx-history .apx-h-stats { display:flex; flex-wrap:wrap; gap:4px 12px; align-items:center; font-size:12px; }',
      '.apx-history .apx-h-stats b { font-size:13px; font-weight:600; }',
      '.apx-history .apx-h-state { display:inline-flex; align-items:center; gap:4px; color:var(--tone,var(--apx-muted)); font-size:12px; font-weight:500; }',
      '.apx-history .apx-h-badge { padding:2px 8px; border-radius:8px; background:color-mix(in srgb,currentColor 9%,transparent); }',
      '.apx-history .apx-h-positive { --tone:var(--apx-good); }',
      '.apx-history .apx-h-negative { --tone:var(--apx-danger); }',
      '.apx-history .apx-h-attention { --tone:var(--apx-warn); }',
      '.apx-history .apx-h-active { --tone:var(--apx-accent); }',
      '.apx-history .apx-h-day { font-size:12px; font-weight:500; margin:12px 0 0; color:var(--apx-muted); display:flex; align-items:center; gap:12px; }',
      '.apx-history .apx-h-day:first-child { margin-top:0; }',
      '.apx-history .apx-h-day::after { content:""; flex:1; border-top:1px solid var(--apx-border); }',
      '.apx-history button.apx-h-record { display:grid; width:100%; padding:12px 8px; gap:8px; grid-template-columns:minmax(0,1fr) auto; align-items:center; background:transparent; text-align:start; border:1px solid transparent; border-radius:8px; }',
      '.apx-history button.apx-h-record:hover:enabled { background:var(--apx-soft); border-color:transparent; }',
      '.apx-history .apx-h-inner { display:grid; gap:4px; }',
      '.apx-history .apx-h-row + .apx-h-row { border-top:1px solid var(--apx-border); }',
      '.apx-history .apx-h-time { font-size:12px; margin-inline-start:auto; color:var(--apx-muted); font-variant-numeric:tabular-nums; }',
      '.apx-history .apx-h-notice { display:flex; align-items:flex-start; gap:8px; color:var(--tone,var(--apx-muted)); font-size:12px; margin:0; }',
      '.apx-history .apx-h-notice svg { margin-top:2px; flex:none; }',
      '.apx-history .apx-h-empty { display:grid; justify-items:center; gap:8px; text-align:center; padding:24px 12px; color:var(--apx-muted); }',
      '.apx-history .apx-h-disclosure { color:var(--apx-muted); padding:4px 0; cursor:pointer; font-size:12px; }',
      '.apx-history .apx-h-manage { padding-top:8px; border-top:1px solid var(--apx-border); }',
      '.apx-history .apx-h-confirm { display:grid; gap:12px; padding:12px; margin-top:8px; border-radius:12px; background:color-mix(in srgb,var(--apx-danger) 6%,transparent); }',
      '.apx-history .apx-h-delete { color:var(--apx-danger); border-color:color-mix(in srgb,var(--apx-danger) 35%,transparent); background:transparent; }',
      '.apx-history .apx-h-delete:hover:enabled { background:color-mix(in srgb,var(--apx-danger) 10%,transparent); }',
      '.apx-history .apx-h-log { display:grid; gap:4px; font-size:12px; }',
      '.apx-history .apx-h-log-row { display:flex; align-items:baseline; position:relative; padding-inline-start:16px; gap:4px 12px; flex-wrap:wrap; }',
      '.apx-history .apx-h-log-row::before { content:""; position:absolute; inset-inline-start:0; top:6px; width:6px; height:6px; border-radius:50%; background:var(--apx-muted); }',
      '.apx-history .apx-h-log-row:not(:last-child)::after { content:""; position:absolute; inset-inline-start:2px; top:14px; bottom:-8px; border-inline-start:1px solid var(--apx-border); }',
      '.apx-history .apx-h-meta { display:grid; grid-template-columns:fit-content(34%) minmax(0,1fr); gap:4px 12px; margin:4px 0 0; font-size:12px; }',
      '.apx-history .apx-h-meta dt { color:var(--apx-muted); }',
      '.apx-history .apx-h-meta dd { margin:0; user-select:text; }',
      '.apx-history .apx-h-search { position:relative; flex:3 1 200px; display:flex; align-items:center; color:var(--apx-muted); }',
      '.apx-history .apx-h-search > svg { position:absolute; inset-inline-start:10px; pointer-events:none; }',
      '.apx-history .apx-h-search input { width:100%; padding-inline:32px; color:var(--dsw-alias-label-primary); border-radius:8px; }',
      '.apx-history .apx-h-search button { position:absolute; inset-inline-end:0; }',
      '.apx-history .apx-h-endpoint { display:grid; gap:4px; padding:12px 4px; border-top:1px solid var(--apx-border); }',
      '.apx-history .apx-h-path { display:flex; align-items:baseline; gap:8px; font-family:monospace; font-size:13px; user-select:text; }',
      '.apx-history .apx-h-method { font-weight:600; color:var(--apx-accent); max-width:35%; }',
      '.apx-history .apx-h-compact { font-size:12px; min-height:28px; padding:4px; }',
      '.apx-history :is(button,select,input,summary):focus-visible { outline:2px solid var(--apx-accent); outline-offset:-2px; }',
      '@media (forced-colors:active) { .apx-history .apx-h-badge { border:1px solid currentColor; } }',
    ].join('\n');

    function createHistoryPanel(React, api, errors, Detail, checkProgress, Pager) {
      const { createElement: h, useEffect, useLayoutEffect, useRef, useState } = React;
      const icon = (name, size) => api.icon?.(name, size);
      const line = (...children) => h('div', { className: 'apx-h-line' }, ...children);
      const split = (...children) => h('div', { className: 'apx-h-line apx-h-between' }, ...children);
      const muted = (text) => h('span', { className: 'apx-h-muted' }, text);
      const notice = (text, tone = '') => h('p', { role: tone === 'negative' ? 'alert' : 'status',
        className: `apx-h-notice apx-h-${tone}` }, icon(tone === 'negative' || tone === 'attention' ? 'alert' : 'info', 14), h('span', null, text));
      const failures = new Map([...errors, ['HISTORY_NOT_FOUND', 'missingRecord'], ['MISSING_ENDPOINT', 'missingEndpoint'],
        ['STORAGE_ERROR', 'historyError'], ['HOST_FAILURE', 'hostFailure'], ['PLAN_CHANGED', 'projectChanged']]);
      const tones = { success: 'positive', confirmed: 'positive', failed: 'negative', uncertain: 'attention', partial: 'attention',
        'still-unknown': 'attention', running: 'active', folderMatched: 'positive', folderMismatch: 'attention', folderPending: 'attention' };
      const symbols = { positive: 'checkCircle', negative: 'xCircle', attention: 'alert', active: 'activity' };

      return function HistoryPanel({ target, operationId, t: translate, language, loadContract, disabled, onClear, checkStage }) {
        const t = (key, params) => copy[key]?.[language] ?? translate(key, params);
        const locale = language ? 'en' : 'zh-CN';
        const [state, publish] = useState({ busy: true });
        const [recordPage, setRecordPage] = useState(1);
        const [recordSize, setRecordSize] = useState(20);
        const [query, setQuery] = useState('');
        const [result, setResult] = useState('');
        const ref = useRef(null);
        const content = useRef(null);
        const resultHeading = useRef(null);
        const search = useRef(null);
        const positions = useRef({});
        const { operation: op, item, busy, code, kind, status, range, rows, page, size, totals } = state;
        const screen = item ? 'endpoint' : op ? 'record' : 'list';
        const pageKey = JSON.stringify([kind, status, range, page, size]);
        useEffect(() => {
          const model = ref.current = controller(api, target, publish, onClear);
          if (operationId) void model.detail(operationId);
          else void model.list();
          return () => model.dispose();
        }, []);
        useLayoutEffect(() => {
          const pane = content.current;
          if (!pane) return;
          const saved = positions.current[screen];
          if (saved) {
            pane.scrollTop = saved.top;
            const link = Array.from(pane.querySelectorAll('[data-history-link]')).find((el) => el.dataset.historyLink === saved.id);
            (link ?? pane).focus({ preventScroll: true });
            delete positions.current[screen];
          } else if (screen !== 'list') pane.focus({ preventScroll: true });
        }, [screen, pageKey]);
        useEffect(() => { if (code) delete positions.current[screen]; }, [code, screen]);
        const model = ref.current;
        if (!model) return notice(t('working'));
        const remember = (id) => { positions.current[screen] = { top: content.current.scrollTop, id }; };
        const failure = (key) => `${t(failures.get(key) ?? 'checkFailed')} (${key})`;
        const time = (value) => new Date(value).toLocaleString(locale);
        const filtered = Boolean(kind || status || range);
        const button = (key, onClick, symbol, { blocked, iconOnly, className = '', ...props } = {}) =>
          h('button', { type: 'button', onClick, disabled: busy || blocked,
            className: `apx-h-button ${iconOnly ? 'apx-h-icon apx-h-quiet' : ''} ${className}`,
            ...(iconOnly && { title: t(key), 'aria-label': t(key) }), ...props }, symbol && icon(symbol), !iconOnly && t(key));
        const select = (value, label, options, change) => h('select', { className: 'apx-h-filter', 'data-active': Boolean(value),
          'aria-label': t(label), value, disabled: busy, onChange: (e) => change(e.target.value) },
        h('option', { value: '' }, t(label)), ...options.map((key) => h('option', { value: key, key }, t(key))));
        const badge = (key) => h('span', { className: `apx-h-state apx-h-badge apx-h-${tones[key] ?? 'neutral'}` },
          icon(symbols[tones[key]] ?? 'clock', 13), t(key));
        const stats = (counts) => h('span', { className: 'apx-h-stats' }, ...results.map((key) => {
          const count = key === 'pending' ? counts.selected - counts.succeeded - counts.failed - counts.uncertain - counts.skipped
            : counts[key === 'success' ? 'succeeded' : key];
          return count > 0 && h('span', { key, className: `apx-h-state apx-h-${tones[key] ?? 'neutral'}` },
            h('b', null, count), t(key));
        }));
        const reset = () => model.list({ kind: '', status: '', range: '' });
        const empty = (message, action) => h('div', { className: 'apx-h-empty', role: 'status' }, icon('inbox', 24),
          h('strong', null, t(message)), message === 'emptyTitle' && muted(t('empty')), action);
        const verification = (value) => value && h('span', { className: 'apx-h-line' }, muted(t('verification')), badge(value.status),
          muted(time(value.checkedAt)));

        function records() {
          let day;
          return h('div', null, ...rows.map((row) => {
            const { operationId: id, startedAt, summary, target } = row;
            const date = new Date(startedAt);
            const dateLabel = date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' });
            const newDay = day !== dateLabel;
            day = dateLabel;
            const branch = target.branchName || t('defaultValue');
            return h(React.Fragment, { key: id }, newDay && h('h4', { className: 'apx-h-day' }, dateLabel),
              h('div', { className: 'apx-h-row' }, h('button', { className: 'apx-h-record', type: 'button', disabled: busy,
                'data-history-link': id, onClick: () => {
                  remember(id); setQuery(''); setResult(''); setRecordPage(1); void model.detail(id);
                } },
              h('span', { className: 'apx-h-inner' },
                h('span', { className: 'apx-h-line' }, h('strong', null, t(row.kind)), badge(row.status),
                  h('time', { dateTime: startedAt, className: 'apx-h-time', title: time(startedAt) }, date.toLocaleTimeString(locale))),
                h('span', { className: 'apx-h-line' }, muted(`${t('endpoints')} ${summary.selected}`), stats(summary),
                  h('span', { className: 'apx-h-line apx-h-muted' }, icon('branch', 13), branch)),
                verification(row.verification), row.folderCheck && muted(t('latestFolderCheck', row.folderCheck))), icon('chevronRight'))));
          }));
        }

        function management() {
          return h('details', { className: 'apx-h-manage', onToggle: (e) => { if (!e.target.open) model.confirm(false); } },
            h('summary', { className: 'apx-h-disclosure' }, t('management')),
            state.confirming ? h('div', { className: 'apx-h-confirm' }, notice(t('clearHint'), 'negative'),
              line(button('keep', () => model.confirm(false), null, { autoFocus: true }),
                button('confirmClear', model.clear, 'trash', { blocked: disabled, className: 'apx-h-delete' })))
              : button('clear', () => model.confirm(true), 'trash', { className: 'apx-h-delete',
                blocked: disabled || (!state.total && !filtered && !state.corrupt) }));
        }

        function list() {
          return h('div', { className: 'apx-h-stack' },
            line(select(kind, 'allKinds', kinds, (kind) => model.list({ kind })),
              select(status, 'allStatuses', statuses, (status) => model.list({ status })),
              select(range, 'allTime', Object.keys(ranges), (range) => model.list({ range })),
              button('refreshHistory', () => model.list(), 'refresh', { iconOnly: true })),
            state.cleared && notice(t('cleared'), 'positive'),
            state.truncatedRange && notice(t('trimmed')), state.corrupt && notice(t('corrupt'), 'negative'),
            state.loaded && h(React.Fragment, null,
              state.total > 0 && h('div', { className: 'apx-h-summary' },
                split(line(h('strong', null, `${t('records')} ${state.total}`),
                  totals && (totals.succeededItems + totals.failedItems + totals.uncertainItems > 0) &&
                  h('span', { className: 'apx-h-line', role: 'group', 'aria-label': t('totals') }, muted(t('endpointResults')),
                    stats({ succeeded: totals.succeededItems, failed: totals.failedItems, uncertain: totals.uncertainItems }))),
                filtered && button('reset', reset, 'close', { className: 'apx-h-quiet apx-h-compact' })), muted(t('pastResult'))),
              !rows.length && !busy && !code && (filtered ? empty('noMatch', button('reset', reset, 'filter')) : empty('emptyTitle')),
              rows.length > 0 && records(),
              management()));
        }

        function overview() {
          const { target, summary, verification: check } = op;
          const facts = check?.facts ?? [];
          const verified = facts.filter(fact => fact.status === 'confirmed').length;
          const pending = facts.filter(fact => fact.status === 'still-unknown').length;
          const failures = facts.length - pending - verified;
          const reasons = new Map();
          for (const fact of facts) {
            const reason = state.checkIssues?.get(fact.endpointId);
            if (fact.status === 'still-unknown' && reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
          }
          const meta = [[t('operation'), op.operationId], [t('project'), `${target.projectName || 'Apifox'} (#${target.projectId})`],
            [t('branch'), target.branchName || t('defaultValue')], [t('branchId'), target.branchId ?? t('defaultValue')],
            [t('moduleId'), target.moduleId ?? t('defaultValue')]];
          const log = (label, when, status) => h('div', { className: 'apx-h-log-row' }, muted(t(label)),
            h('time', { dateTime: when }, time(when)), status && badge(status));
          return h('div', { className: 'apx-h-summary' },
            split(line(h('h4', { className: 'apx-h-heading' }, t(op.kind)), check && muted(t('originalResult')), badge(op.status)), stats(summary)),
            check && !state.verifying && notice([t('latestResult'), time(check.checkedAt), `${t('confirmed')} ${verified}`,
              `${t('still-unknown')} ${pending}`, failures && `${t('failed')} ${failures}`].filter(Boolean).join(' · '),
              pending ? 'attention' : failures ? 'negative' : 'positive'),
            !state.verifying && [...reasons].map(([reason, count]) => h('div', { key: reason }, notice(`${count} × ${t(reason)}`, 'attention'))),
            h('div', { className: 'apx-h-log' }, log('started', op.startedAt), op.finishedAt && log('finished', op.finishedAt)),
            h('details', null, h('summary', { className: 'apx-h-disclosure' }, t('metadata')),
              h('dl', { className: 'apx-h-meta' }, ...meta.map(([name, value]) => h(React.Fragment, { key: name },
                h('dt', null, name), h('dd', null, value))))),
            op.error?.code && op.status !== 'uncertain' && notice(failure(op.error.code), 'negative'),
            canVerify(op) && !state.verifying && !check && notice(t(upload(op) ? 'remoteCheck' : 'localCheck')),
            !state.verifying && (state.checkError || state.unavailable) && notice(t(state.checkError || 'unavailable'), 'attention'),
            !state.verifying && !state.checkError && !state.unavailable && upload(op) && pending > 0 && !reasons.size
              && notice(t(state.checkIssues ? 'checkNoEvidence' : 'unresolved')),
            canVerify(op) && line(button(upload(op) ? 'verifyRemote' : 'verify', () => model.detail(op.operationId, true), 'shield',
              { blocked: disabled, className: 'apx-primary' })),
            canCheckFolders(op) && h('div', { className: 'apx-h-stack' },
              split(op.folderCheck && line(h('strong', { role: 'status' }, t('latestFolderCheck', op.folderCheck)), muted(time(op.folderCheck.checkedAt))),
                button(state.checkingFolders ? 'checkingFolders' : 'checkFolders', () => model.checkFolders(op.operationId), 'folder', { blocked: disabled })),
              muted(t('checkFoldersHint')), state.folderUnsaved && notice(t('folderUnsaved'), 'attention')));
        }

        function actualFolder(check) {
          const key = check.status === 'matched' ? 'folderMatched' : check.status === 'mismatch' ? 'folderMismatch' : 'folderPending';
          return line(muted(t('actualFolder')), check.path || t('folderUnknown'), badge(key));
        }

        const matches = op && !item && itemPage(op.items, query, result, recordPage, recordSize);
        function record() {
          const facts = new Map(op.verification?.facts?.map(({ endpointId, status }) => [endpointId, status]));
          const setSearch = (value) => { setRecordPage(1); setQuery(value); };
          return h('div', { className: 'apx-h-stack' }, overview(),
            split(h('h4', { className: 'apx-h-heading', ref: resultHeading }, t('endpointResults')),
              muted(matches.total === op.items.length ? op.items.length : `${matches.total} / ${op.items.length}`)),
            upload(op) && !op.folderCheck && muted(t('folderNote')),
            line(h('div', { className: 'apx-h-search' }, icon('search', 15),
              h('input', { value: query, type: 'text', role: 'searchbox', ref: search, disabled: busy, 'aria-label': t('search'),
                placeholder: t('search'), onChange: (e) => setSearch(e.target.value) }),
              query && button('clearQuery', () => { setSearch(''); search.current.focus(); }, 'close', { iconOnly: true })),
            select(result, 'allResults', op.folderCheck ? [...results, 'folderMismatch', 'folderPending', 'folderMatched'] : results,
              (value) => { setRecordPage(1); setResult(value); })),
            !matches.total && empty('noEndpoint', button('reset', () => { setSearch(''); setResult(''); }, 'filter')),
            h('div', null, ...matches.rows.map(({ endpointId, method, path, action, destination, folderCheck, result, code, remoteMissing }) =>
              h('div', { className: 'apx-h-endpoint', key: endpointId },
                h('div', { className: 'apx-h-path' }, method && h('span', { className: 'apx-h-method' }, method), h('span', null, path || endpointId)),
                destination && h('div', { className: 'apx-h-line apx-h-muted' }, icon('folder', 13), t('expectedFolder'),
                  h('span', null, destinationLabel(destination, t))),
                result === 'success' && folderCheck && actualFolder(folderCheck),
                destination?.source === 'fixed' && folderCheck?.status === 'pending' && muted(t('noFolderId')),
                split(line(muted(t(action)), facts.has(endpointId) && muted(t('originalResult')), badge(result)),
                  button('currentEndpoint', () => { remember(endpointId); void model.current(endpointId); }, 'chevronRight',
                    { className: 'apx-h-quiet apx-h-compact', 'aria-label': `${t('currentEndpoint')} ${endpointId}`, 'data-history-link': endpointId })),
                remoteMissing && notice(t('missingRemote'), 'attention'), code && result !== 'uncertain' && notice(failure(code), 'negative'),
                facts.has(endpointId) && line(muted(t('verification')), badge(facts.get(endpointId))),
                facts.get(endpointId) === 'still-unknown' && state.checkIssues?.has(endpointId) && notice(t(state.checkIssues.get(endpointId)), 'attention')))));
        }

        return h('section', { className: 'apx-history', 'aria-busy': busy }, h('style', null, styles),
          op && split(button(item ? 'backRecord' : 'backList', model.back, 'back', { className: 'apx-h-quiet' }),
            !item && button('refreshHistory', () => model.detail(op.operationId), 'refresh', { iconOnly: true })),
          state.verifying ? checkProgress(state.applying ? 'applying' : checkStage ?? 'scanning', 'verify')
            : busy && h('progress', { 'aria-label': t(state.checkingFolders ? 'checkingFolders' : 'working') }),
          code && h('div', { className: 'apx-h-error' }, notice(failure(code), 'negative')),
          h('div', { key: screen + pageKey, ref: content, className: 'apx-h-content', tabIndex: -1 },
            h('div', { className: 'apx-h-stack' },
              state.warning && notice(t('warning'), 'negative'),
              item ? h(Detail, { key: item.id, item, t: translate, readOnly: true, stale: true, view: { kind: 'catalog' }, loadContract })
                : op ? record() : list())),
          !item && (op ? h(Pager, { key: 'record', page: matches.page, size: recordSize, total: matches.total, disabled: busy,
            onChange: (page, size) => {
              setRecordPage(size === recordSize ? page : 1); setRecordSize(size);
              resultHeading.current.scrollIntoView({ block: 'start', container: 'nearest' });
            } })
            : state.loaded && h(Pager, { key: 'list', page, size, total: state.total, disabled: busy,
              onChange: (page, size) => model.list({ page, size }) })));
      };
    }

    return { createHistoryPanel, controller, filterItems, itemPage, destinationLabel };
  },
});

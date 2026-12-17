window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.history.js',
  factory() {
    const kinds = ['first-publish', 'sync', 'retry', 'delete', 'ignore', 'unignore'];
    const statuses = ['running', 'success', 'partial', 'failed', 'uncertain', 'cancelled'];
    const canVerify = (op) => op?.status === 'uncertain' && (!op.verification || op.verification.status === 'still-unknown');
    const copy = {
      'first-publish': ['首次发布', 'First upload'], sync: ['同步', 'Sync'], retry: ['重试', 'Retry'],
      delete: ['删除', 'Delete'], ignore: ['忽略', 'Ignore'], unignore: ['解除忽略', 'Unignore'],
      create: ['新增', 'Create'], update: ['更新', 'Update'], pending: ['等待处理', 'Pending'],
      success: ['成功', 'Succeeded'], failed: ['失败', 'Failed'], partial: ['部分成功', 'Partial success'],
      missingRemote: ['最近一次核对时，Apifox 中未找到此接口。', 'Not found in Apifox at the last check.'],
      pastResult: ['这里记录操作当时的结果。回到工作台重新扫描可核对 Apifox 现状。', 'These are past results. Rescan in the workspace to check Apifox.'],
      uncertain: ['待核实', 'Uncertain'], cancelled: ['已取消', 'Cancelled'], running: ['进行中', 'In progress'],
      skipped: ['跳过', 'Skipped'], confirmed: ['已确认', 'Confirmed'], 'still-unknown': ['仍待核实', 'Still uncertain'],
      allKinds: ['全部操作', 'All operations'], allStatuses: ['全部状态', 'All statuses'],
      records: ['记录数', 'Records'], operation: ['操作 ID', 'Operation ID'],
      refreshHistory: ['刷新记录', 'Refresh history'], verify: ['刷新状态', 'Refresh status'],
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
      moreRows: ['显示更多接口', 'Show more endpoints'],
      management: ['历史记录管理', 'Manage history'],
      clear: ['清除当前会话和项目的历史', 'Clear history for this session and project'],
      clearHint: ['将永久清除当前会话在此项目和分支下的全部历史，包括筛选外的记录。远端文档、本地确认和扫描缓存不受影响。',
        'Permanently clears all history for this session, project and branch, including filtered records. Remote docs, local confirmations and scan cache are unaffected.'],
      confirmClear: ['确认清除全部历史', 'Confirm clearing all history'], keep: ['保留记录', 'Keep history'],
      cleared: ['已清除当前会话和项目的历史。', 'History cleared for this session and project.'],
      historyError: ['无法访问本地历史，请检查存储权限和磁盘空间后刷新。', 'Cannot access local history. Check storage permissions and disk space, then refresh.'],
      checkFailed: ['请查看当前接口和 Apifox 的实际状态。', 'Review the current endpoint and its status in Apifox.'],
    };

    function controller(api, target, publish, onClear) {
      let state = { kind: '', status: '', cursors: [], rows: [], total: 0 };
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
        update({ busy: false, code });
      }
      const start = () => {
        if (disposed || state.busy) return false;
        update({ busy: true, code: null, confirming: false, cleared: false });
        return true;
      };
      async function list({ status = state.status, kind = state.kind, cursors = [] } = {}) {
        if (!start()) return;
        const result = await call('historyList', { status: status ? [status] : [], kind: kind ? [kind] : [],
          ...(cursors.length && { cursor: cursors.at(-1) }) });
        if (!result?.ok) return fail(result);
        const { rows, total, nextCursor, truncatedRange, corrupt, warning } = result;
        update({ busy: false, loaded: true, status, kind, cursors, rows, total, nextCursor, truncatedRange, corrupt, warning });
      }
      async function detail(operationId, verify = false) {
        if (verify && (!canVerify(state.operation) || state.operation.operationId !== operationId)) return;
        if (!start()) return;
        const result = await call(verify ? 'historyVerify' : 'historyDetail', { operationId });
        const op = result?.operation;
        if (!result?.ok || op?.operationId !== operationId || op.scopeKey !== target.scopeKey || op.target?.projectId !== target.projectId) {
          return fail(result?.ok ? { code: 'PLAN_CHANGED' } : result);
        }
        const { items, ...summary } = op;
        update({ operation: op, busy: false, warning: result.warning || state.warning,
          rows: state.rows.map((row) => row.operationId === operationId ? summary : row) });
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
        update({ busy: false, loaded: true, status: '', kind: '', cursors: [], rows: [], total: 0, nextCursor: null,
          warning: null, corrupt: false, truncatedRange: false, cleared: true });
      }
      return { list, detail, current, clear, dispose() { disposed = true; },
        confirm(value) { if (!state.busy && !state.operation && state.loaded) update({ confirming: value }); },
        back() {
          if (state.busy) return;
          if (state.item) return update({ item: null, code: null });
          update({ operation: null, code: null });
          if (!state.loaded) return list();
        },
      };
    }

    function createHistoryPanel(React, api, errors, Detail) {
      const { createElement: h, useEffect, useRef, useState } = React;
      const flow = (...children) => h('div', { className: 'apx-flow' }, ...children);
      const note = (text, role = 'status') => h('p', { role }, text);
      const time = (value) => new Date(value).toLocaleString();
      const failures = new Map([...errors, ['HISTORY_NOT_FOUND', 'missingRecord'], ['MISSING_ENDPOINT', 'missingEndpoint'],
        ['STORAGE_ERROR', 'historyError'], ['HOST_FAILURE', 'hostFailure'], ['PLAN_CHANGED', 'projectChanged']]);

      return function HistoryPanel({ target, operationId, t: translate, language, loadContract, disabled, onClear }) {
        const t = (key) => copy[key]?.[language] ?? translate(key);
        const [state, publish] = useState({ busy: true });
        const [limit, setLimit] = useState(50);
        const ref = useRef(null);
        useEffect(() => {
          const model = ref.current = controller(api, target, publish, onClear);
          if (operationId) void model.detail(operationId);
          else void model.list();
          return () => model.dispose();
        }, []);
        const model = ref.current;
        if (!model) return note(t('working'));
        const { operation: op, item, busy, code, kind, status, rows, cursors, nextCursor } = state;
        const button = (key, onClick, blocked = false, props) => h('button', { type: 'button', onClick, disabled: busy || blocked, ...props }, t(key));
        const filter = (field, label, values) => h('select', { 'aria-label': t(label), value: state[field], disabled: busy,
          onChange: (e) => model.list({ [field]: e.target.value }) },
        h('option', { value: '' }, t(label)), ...values.map((key) => h('option', { value: key, key }, t(key))));
        const failure = (key) => `${t(failures.get(key) ?? 'checkFailed')} (${key})`;
        const summary = ({ startedAt, target, kind, status, summary: counts, verification }) => h('div', { className: 'apx-stack' },
          flow(h('strong', null, `${t(kind)} (${counts.selected})`), h('strong', { className: status === 'failed' ? 'apx-danger' : '' }, t(status)), time(startedAt)),
          h('span', null, `${target.projectName || 'Apifox'} (#${target.projectId}) · ${target.branchName || t('defaultValue')} · ${t('branchId')} ${target.branchId ?? t('defaultValue')}`),
          h('span', null, [ `${t('success')} ${counts.succeeded}`, `${t('failed')} ${counts.failed}`,
            counts.uncertain && `${t('uncertain')} ${counts.uncertain}`, counts.skipped && `${t('skipped')} ${counts.skipped}`].filter(Boolean).join(' · ')),
          verification && h('strong', null, `${t('verification')} · ${t(verification.status)} · ${time(verification.checkedAt)}`));
        const facts = new Map(op?.verification?.facts?.map(({ endpointId, status }) => [endpointId, status]));
        const body = () => {
          if (item) return h(Detail, { key: item.id, item, t: translate, readOnly: true, stale: true, view: { kind: 'catalog' }, loadContract });
          if (op) return h(React.Fragment, null,
            summary(op), h('small', null, `${t('operation')} ${op.operationId} · ${t('moduleId')} ${op.target.moduleId ?? t('defaultValue')}`,
              op.finishedAt && ` · ${time(op.finishedAt)}`),
            op.error?.code && note(failure(op.error.code), 'alert'),
            op.status === 'uncertain' && note(t('localCheck')),
            canVerify(op) && flow(button('verify', () => model.detail(op.operationId, true))),
            ...op.items.slice(0, limit).map(({ endpointId, action, result, code, remoteMissing }) =>
              h('div', { className: 'apx-box apx-stack', key: endpointId },
                flow(h('strong', null, endpointId), `${t(action)} · ${t(result)}`),
                remoteMissing && note(t('missingRemote')),
                code && h('p', null, failure(code)),
                facts.has(endpointId) && h('strong', null, `${t('verification')} · ${t(facts.get(endpointId))}`),
                flow(button('currentEndpoint', () => model.current(endpointId), false, { 'aria-label': `${t('currentEndpoint')} ${endpointId}` })))),
            op.items.length > limit && button('moreRows', () => setLimit(limit + 50)));
          if (!state.loaded) return null;
          return h(React.Fragment, null,
            note(t('pastResult')),
            state.cleared && note(t('cleared')),
            state.truncatedRange && note(t('trimmed')), state.corrupt && note(t('corrupt'), 'alert'),
            !rows.length && !busy && !code && note(t(kind || status || cursors.length ? 'noMatch' : 'empty')),
            ...rows.map((row) => h('div', { key: row.operationId, className: 'apx-row' },
              h('button', { type: 'button', disabled: busy, onClick: () => { setLimit(50); void model.detail(row.operationId); } }, summary(row)))),
            flow(`${t('records')} ${state.total}`, (cursors.length > 0 || nextCursor) && flow(
              button('previous', () => model.list({ cursors: cursors.slice(0, -1) }), !cursors.length), cursors.length + 1,
              button('next', () => model.list({ cursors: [...cursors, nextCursor] }), !nextCursor))),
            h('details', { onToggle: (e) => { if (!e.target.open) model.confirm(false); } }, h('summary', null, t('management')),
              state.confirming ? h('div', { className: 'apx-box apx-stack' }, note(t('clearHint'), 'alert'),
                flow(button('keep', () => model.confirm(false), false, { autoFocus: true }),
                  button('confirmClear', model.clear, disabled, { className: 'apx-danger' })))
                : button('clear', () => model.confirm(true), disabled || (!state.total && !kind && !status && !state.corrupt), { className: 'apx-danger' })));
        };
        return h('section', { className: 'apx-screen', 'aria-busy': busy },
          op ? flow(button(item ? 'backRecord' : 'backList', model.back),
            !item && button('refreshHistory', () => model.detail(op.operationId)))
            : flow(filter('kind', 'allKinds', kinds), filter('status', 'allStatuses', statuses), button('refreshHistory', () => model.list())),
          busy && note(t('working')), code && note(failure(code), 'alert'), state.warning && note(t('warning'), 'alert'),
          h('div', { key: item?.id ?? op?.operationId ?? JSON.stringify([kind, status, cursors.at(-1)]),
            className: 'apx-scroll apx-stack' }, body()));
      };
    }
    return { createHistoryPanel, controller };
  },
});

window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.changes.js',
  factory() {
    const filters = ['all', 'pending', 'catalog', 'modified', 'added', 'removed', 'failed', 'uncertain', 'ignored'];
    const combined = (kind) => kind === 'all' || kind === 'pending';
    const needsNetwork = (action) => action === 'sync' || action === 'delete';
    const actions = { sync: 'canSync', ignore: 'canIgnore', unignore: 'canUnignore', delete: 'canDelete' };
    const confirms = { sync: 'confirm', ignore: 'confirmIgnore', unignore: 'confirmUnignore', delete: 'confirmDelete' };
    const hints = { ignore: 'ignoreHint', unignore: 'restoreHint', delete: 'deletionRisk' };
    const pair = ({ id, version }) => ({ id, version });
    const kindKey = (key) => key === 'removed' ? 'removedEndpoint' : key === 'failed' ? 'failedCount' : key;
    const removed = (item) => item.kind === 'removed' || item.underlyingKind === 'removed';
    const supports = (item, action) => item.kind !== 'uncertain' && item[actions[action]] === true
      && (action !== 'delete' || removed(item)) && (action !== 'sync' || !removed(item));
    const selectable = (item) => Object.keys(actions).some((action) => supports(item, action));
    const pageItems = ({ kind, items }) => items.filter((item) => selectable(item)
      && (!combined(kind) || item.kind === 'modified'));

    function filterOptions({ counts, allCount, kind, query, total }, t) {
      return filters.map((key) => {
        const count = key === 'all' ? allCount : key === 'pending' ? counts?.changed : key === 'catalog' ? counts?.total : counts?.[key];
        const label = `${t(key === 'pending' ? 'dailyPending' : kindKey(key))} (${count ?? '—'})`;
        const alternative = combined(kind) && total === 0 && !query.trim() && count > 0
          && (key === 'uncertain' || key === 'ignored');
        return { key, label, alternative };
      });
    }

    function validPlan(plan, action, projectId, selection) {
      const matches = (ids) => ids?.length === selection.size && new Set(ids).size === selection.size
        && ids.every((id) => selection.has(id));
      if (!plan?.planId || plan.action !== action || plan.projectId !== projectId || plan.total !== selection.size
        || !Array.isArray(plan.ids) || !matches(plan.ids)) return false;
      return action !== 'delete' || (Array.isArray(plan.remote) && matches(plan.remote.map((entry) => entry.id))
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
      ctx.get('sidebarRight').openResource(`dsh-resource://file/session/${address}`, options);
    }

    function controller(api, target, publish, refresh, errors) {
      let state = { page: 1, kind: 'all', query: '', items: [], total: 0, selection: new Map() };
      let disposed = false;
      let sequence = 0;
      let loading = false;
      let pendingRefresh = false;
      let entryKind;
      let offline = false;
      const update = (patch) => {
        state = { ...state, ...patch };
        if (!disposed) publish(state);
      };
      const call = async (method, args) => {
        try { return await api[method]({ ...target, ...args }); }
        catch { return { ok: false, code: 'HOST_FAILURE' }; }
      };
      const message = (code, fallback) => ['DELETE_UNAVAILABLE', 'REMOTE_MISMATCH'].includes(code)
        ? 'deleteUnavailable' : errors.get(code) ?? fallback;

      async function list(params = {}, poll = false) {
        if (disposed) return;
        if (poll && (loading || state.writing)) { pendingRefresh = true; return; }
        if (state.writing) return;
        pendingRefresh = false;
        const { refresh: rescan, ...filter } = params;
        const ticket = ++sequence;
        loading = true;
        if (!poll || !state.version) update({ ...filter, loading: true, items: [], version: null, plan: null });
        const { page, kind, query, version, selection } = state;
        const result = await call('changeList', { page, kind, query, selected: [...selection.values()].map(pair),
          ...(rescan && { refresh: true }), ...(poll && version && { knownVersion: version }) });
        if (disposed || ticket !== sequence) return;
        loading = false;
        // A newer scan finished while this list request was still in flight.
        if (pendingRefresh) return list({}, true);
        if (!result?.ok) {
          update({ loading: false, items: [], version: null, plan: null, failure: message(result?.code, 'listError') });
          return;
        }
        const switched = state.scopeKey && result.scopeKey !== state.scopeKey;
        const valid = new Map(result.validSelected.map((entry) => [entry.id, entry]));
        const next = new Map(state.selection);
        const dropped = [];
        for (const [id, item] of next) {
          // A background read may predate the user's most recent click.
          const entry = valid.get(id);
          if (switched || (selection.get(id) === item && entry?.version !== item.version)) {
            next.delete(id);
            dropped.push(id);
          } else if (selection.get(id) === item && entry.kind !== item.kind) {
            // A failure can keep the same version on another page.
            next.set(id, { ...item, kind: entry.kind });
          }
        }
        const items = result.unchanged ? state.items : result.items;
        for (const item of items) {
          if (kind !== 'catalog' && next.has(item.id)) {
            if (next.get(item.id).version === item.version && selectable(item)) next.set(item.id, item);
            else { next.delete(item.id); dropped.push(item.id); }
          }
        }
        update({ items, version: result.version, scopeKey: result.scopeKey, counts: result.counts, allCount: result.allCount, total: result.total,
          loading: false, failure: null, selection: next, ...(dropped.length && { dropped, plan: null }),
          ...(switched && { plan: null, notice: 'projectChanged' }) });
        const last = Math.max(1, Math.ceil(result.total / 20));
        if (page > last) return list({ page: last });
      }

      // Apply the entry filter only on open or a new navigation, never on a scan notification.
      function onStatus(open, initialKind) {
        if (!open) {
          entryKind = undefined;
          return update({ plan: null });
        }
        const kind = filters.includes(initialKind) ? initialKind : 'all';
        const entering = entryKind !== kind;
        entryKind = kind;
        if (entering && !state.writing) return list({ kind, page: 1, query: '' });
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
        update({ selection, notice: null, dropped: [] });
      }

      async function submit(action, planId) {
        const { plan, selection } = state;
        if (disposed || state.writing || state.loading || !state.version || !selection.size || state.kind === 'catalog'
          || (offline && needsNetwork(action))
          || (planId ? plan?.planId !== planId || plan.action !== action : plan)
          || ![...selection.values()].every((item) => supports(item, action))) return;
        sequence++;
        loading = false;
        update({ writing: true, plan: null, notice: null, dropped: [], deletion: null });
        const result = planId ? await call('changeCommit', { planId })
          : await call('changePrepare', { action, selected: [...selection.values()].map(pair) });
        if (disposed) return;
        if (!planId && result?.ok && validPlan(result.plan, action, target.projectId, selection)) {
          update({ writing: false, plan: result.plan });
          if (pendingRefresh) return list({}, true);
          return;
        }
        const fallback = planId ? 'writeRisk' : result?.ok ? 'planChanged' : 'changeFailed';
        update({ deletion: action === 'delete' && planId && result?.deleted ? result : null });
        update({ writing: false, notice: planId && result?.ok ? 'processed' : message(result?.code, fallback) });
        refresh();
        await list();
      }
      return { list, choose, submit, onStatus, setOffline(value) { offline = value; },
        dismiss: () => update({ plan: null }), dispose() { disposed = true; } };
    }

    function createPanel(ctx, React, api, errors) {
      const { createElement: h, useEffect, useRef, useState } = React;
      const group = (...children) => h('div', { className: 'apifox-session-picker__actions' }, ...children);
      const box = { className: 'apifox-session-picker__publish' };
      const button = (label, onClick, disabled = false, props) => h('button', { type: 'button', onClick, disabled, ...props }, label);
      const note = (text, role = 'status') => h('p', { role }, text);
      const scroll = { style: { maxHeight: '14rem', overflowY: 'auto', overflowWrap: 'anywhere' } };

      function ChangeRow({ t, target, item, checked, locked, choose }) {
        const [detail, setDetail] = useState(null);
        const [sourceStatus, setSourceStatus] = useState(null);
        const active = useRef(false);
        useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
        const params = { ...target, ...pair(item) };
        async function expand() {
          if (detail) return setDetail(null);
          setDetail({ loading: true });
          try {
            const result = await api.changeDetail(params);
            if (active.current) setDetail(result?.ok ? result : { error: true });
          } catch { if (active.current) setDetail({ error: true }); }
        }
        async function open() {
          setSourceStatus('working');
          try {
            const result = await api.changeSource(params);
            if (!active.current) return;
            if (!result?.ok) throw new Error();
            openSource(ctx, target.sessionId, result.source);
            setSourceStatus(null);
          } catch { if (active.current) setSourceStatus('sourceMissing'); }
        }
        const show = (value, path) => {
          if (path.endsWith('.required') && ['true', 'false'].includes(value)) return t(value === 'true' ? 'required' : 'optional');
          return value ?? '—';
        };
        const location = item.source;
        const hint = item.kind === 'failed' ? 'checkRemote' : item.kind === 'uncertain' ? 'checkUncertain' : null;
        return h('div', box,
          h('label', { style: { gridTemplateColumns: 'auto minmax(0,1fr)', alignItems: 'center', overflowWrap: 'anywhere' } },
            h('input', { type: 'checkbox', checked, disabled: locked || !selectable(item),
              style: { width: '1em', minHeight: '1em' }, onChange: (event) => choose([item], event.target.checked) }),
            h('strong', null, item.id)),
          h('p', null, [t(kindKey(item.kind)), item.kind === 'failed' && item.underlyingKind !== 'none'
            && t(kindKey(item.underlyingKind)), item.summary].filter(Boolean).join(' · ')),
          h('p', { className: 'apifox-session-picker__status' }, hint ? t(hint) : item.reasons.slice(0, 2).join(' · ')),
          removed(item) && item.kind !== 'ignored' && !item.canDelete && h('p', null, t('deleteUnavailable')),
          group(button(t(detail ? 'hideDetail' : 'detail'), expand, detail?.loading, { 'aria-expanded': Boolean(detail) }),
            location && button(`${t('source')} · ${location.file}${location.line ? ':' + location.line : ''}`, open,
              removed(item) || sourceStatus === 'working')),
          sourceStatus && note(t(sourceStatus)),
          detail?.loading && note(t('loadingChanges')),
          detail?.error && note(t('listError'), 'alert'),
          detail?.ok && h('div', scroll,
            ...detail.reasons.slice(hint ? 0 : 2).map((reason, index) => h('p', { key: 'reason' + index }, reason)),
            ...detail.details.map(({ area, path, operation, before, after }, index) => h('p', { key: index },
              `${t(area)} · ${path} · ${t(operation === 'changed' ? 'changeValue' : operation === 'removed' ? 'removedField' : operation)}`,
              (before !== undefined || after !== undefined) && h('strong', null, ` ${show(before, path)} → ${show(after, path)}`)))));
      }

      function preview(t, plan, model, disabled) {
        const { action, ids, remote } = plan;
        const fields = { destination: `${plan.projectName || 'Apifox'} (#${plan.projectId})`, root: plan.root,
          branch: plan.branch, branchId: plan.branchId, moduleId: plan.moduleId,
          targetEndpointFolderId: plan.targetEndpointFolderId, targetSchemaFolderId: plan.targetSchemaFolderId,
          ...(action === 'sync' && { overwriteBehavior: t(plan.overwriteBehavior) }) };
        return h('div', box, h('strong', null, `${t(action)} (${plan.total})`),
          h('dl', null, ...Object.entries(fields).flatMap(([key, value]) => [
            h('dt', { key }, t(key)), h('dd', { key: key + '-value' }, value ?? t('defaultValue')),
          ])),
          h('div', scroll, ...(action === 'delete'
            ? remote.map(({ id, remoteId }) => h('p', { key: id }, `${id} · ${t('remoteId')} ${remoteId}`))
            : ids.map((id) => h('p', { key: id }, id)))),
          hints[action] && h('p', null, t(hints[action])),
          group(button(t('dismiss'), model.dismiss), button(t(confirms[action]), () => model.submit(action, plan.planId), disabled)));
      }

      return function Panel({ sessionId, projectId, status, open, t, disabled, refresh, check, manual, outdated,
        initialKind, offline = false }) {
        const [view, setView] = useState(null);
        const ref = useRef(null);
        const target = { sessionId, projectId, revision: status.revision };
        useEffect(() => {
          const model = controller(api, target, setView, refresh, errors);
          ref.current = model;
          return () => model.dispose();
        }, [sessionId, projectId, status.revision]);
        useEffect(() => { ref.current.setOffline(offline); }, [offline, sessionId, projectId, status.revision]);
        useEffect(() => {
          void ref.current.onStatus(open, initialKind);
        }, [open, initialKind, sessionId, projectId, status.revision, status.lastCheckedAt, status.scan?.lastCompletedAt]);
        if (!view || !open) return null;
        const model = ref.current;
        const { items, kind, page, query, total, selection, plan, writing, loading, deletion } = view;
        const readOnly = kind === 'catalog';
        const selected = readOnly ? [] : [...selection.values()];
        const available = Object.keys(actions).filter((action) => selected.every((item) => supports(item, action)));
        const candidates = readOnly ? [] : pageItems(view);
        const checked = candidates.every((item) => selection.has(item.id));
        const locked = Boolean(writing || plan);
        const blocked = (action) => disabled || writing || loading || !view.version || (offline && needsNetwork(action));
        const options = filterOptions(view, t);
        const empty = !loading && !view.failure && !outdated && total === 0;
        const alternatives = empty ? options.filter((option) => option.alternative) : [];
        const last = Math.max(1, Math.ceil(total / 20));
        const pager = last > 1 && group(button(t('previous'), () => model.list({ page: page - 1 }), locked || loading || page <= 1),
          h('span', null, `${page} / ${last}`), button(t('next'), () => model.list({ page: page + 1 }), locked || loading || page >= last));
        return h('div', { className: 'apifox-session-picker__local', 'aria-busy': Boolean(writing || loading) },
          h('label', null, t('searchChanges'), h('input', { type: 'search', value: query, disabled: locked, maxLength: 200,
            onChange: (event) => void model.list({ query: event.target.value, page: 1 }) })),
          h('label', null, t('filter'), h('select', { value: kind, disabled: locked,
            onChange: (event) => void model.list({ kind: event.target.value, page: 1 }) },
          ...options.map(({ key, label }) => h('option', { key, value: key }, label)))),
          outdated && note(t('outdated')),
          query.trim() && !loading && !view.failure && !outdated && note(`${t('matches')} · ${total}`),
          group(check && button(t(manual ? 'checkingNow' : 'refreshList'), check,
            Boolean(locked || loading || disabled || manual)),
            candidates.length > 0 && button(t(checked ? 'clearPage' : combined(kind) ? 'selectSafe' : 'selectPage'),
              () => model.choose(candidates, !checked), locked)),
          (loading || writing) && note(t(writing ? 'working' : 'loadingChanges')),
          view.failure && note(t(view.failure), 'alert'),
          view.notice && note(t(view.notice)),
          deletion && h('div', scroll, h('p', null, t('deleted'), ' · ', deletion.deleted.join(', ') || '—'),
            h('p', null, t('remaining'), ' · ', deletion.remaining?.join(', ') || '—')),
          view.dropped?.length > 0 && h('div', scroll, note(`${t('staleSelection')} · ${view.dropped.join(', ')}`)),
          !readOnly && group(h('strong', null, `${t('selected')} · ${selected.length}`),
            selected.length > 0 && button(t('clearSelection'), () => model.choose(selected, false), locked || loading)),
          selected.some((item) => item.kind === 'failed') && h('p', null, t('risk')),
          selected.length > 0 && !available.length && h('p', null, t('mixed')),
          plan ? preview(t, plan, model, blocked(plan.action)) : selected.length > 0 && group(...available.map((action) =>
            button(t(action), () => model.submit(action), blocked(action), { key: action }))),
          empty && note(t('emptyList')),
          alternatives.length > 0 && group(...alternatives.map(({ key, label }) =>
            button(label, () => model.list({ kind: key, page: 1 }), locked, { key }))),
          pager,
          ...items.map((item) => readOnly ? h('div', { ...box, key: item.id },
            h('strong', { style: { overflowWrap: 'anywhere' } }, item.id),
            h('p', null, [t(kindKey(item.kind)), item.summary].filter(Boolean).join(' · ')))
            : h(ChangeRow, { key: JSON.stringify([item.id, item.version]), item, target, t, locked,
            checked: selection.has(item.id), choose: model.choose })),
          pager);
      };
    }
    return { createPanel, controller, filterOptions, pageItems, validPlan, openSource };
  },
});

window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.notice-badge.js',
  factory() {
    const slot = 'conversation.session.header.utilities';
    const locale = 'apifoxDocs.notices';
    const copy = {
      pending: ['Apifox 待处理路径 {count} 条，打开工作台', 'Apifox pending paths: {count}. Open review'],
      title: ['Apifox 接口变化', 'Apifox API changes'],
      added: ['新增 {count}', '{count} added'],
      modified: ['修改 {count}', '{count} modified'],
      removed: ['移除 {count}', '{count} removed'],
      failed: ['操作失败 {count}', '{count} failed'],
      localAdded: ['本地新增 {count}', '{count} added locally'],
      localModified: ['本地修改 {count}', '{count} modified locally'],
      localRemoved: ['本地移除 {count}', '{count} removed locally'],
      reviewRequired: ['需核对 {count}', 'Needs review: {count}'],
      localPending: ['其中本地变化 {count}', 'Includes {count} with local changes'],
      unread: ['有新变化', 'New changes'],
      error: ['暂时无法打开变更工作台，请重试。', 'Could not open review. Try again.'],
    };
    const dictionaries = Object.fromEntries(['zh', 'en'].map((lang, i) => [lang,
      Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[i]])),
    ]));

    const categories = ['added', 'modified', 'removed', 'failed', 'localAdded', 'localModified', 'localRemoved', 'reviewRequired'];
    const positive = (value) => Number.isSafeInteger(value) && value > 0;
    // Only the host knows which paths overlap. Older hosts only returned pending.
    const countOf = (status) => status?.badgeCount ?? Math.max(status?.pending ?? 0, status?.localPending ?? 0);

    function registerNoticeBadge(ctx, React, api) {
      const { createElement: h, useEffect, useState, useRef } = React;
      ctx.effect(() => ctx.locale.register(locale, dictionaries));
      const t = ctx.locale.bind(locale);
      function Badge({ sessionId }) {
        const [snapshot, setSnapshot] = useState(null);
        const [error, setError] = useState(false);
        const openRef = useRef(null);
        useEffect(() => {
          let disposed = false, reading = false, requested = false, opening = false;
          let active = !document.hidden;
          let delivered, currentRoute;
          function dismiss() { delivered?.dismiss?.(); delivered = undefined; }
          function isCurrent(route) {
            return !disposed && currentRoute && currentRoute.scopeKey === route.scopeKey
              && currentRoute.revision === route.revision;
          }
          function clearBadge() {
            if (disposed) return;
            currentRoute = undefined;
            setSnapshot(null);
            setError(false);
            dismiss();
          }
          async function open(route) {
            if (disposed || opening || !isCurrent(route)) return;
            opening = true;
            setError(false);
            try {
              const result = await api.noticeOpen(route);
              if (!isCurrent(route)) return;
              dismiss();
              setError(!result.ok || !api.openWorkspace(result));
              request();
            } catch { if (isCurrent(route)) setError(true); }
            finally { opening = false; }
          }
          async function refresh() {
            let adapter, desktop = false;
            try {
              adapter = await api.loadNotifications();
              desktop = adapter?.getCapabilities().desktop === true;
            } catch { /* Badge remains useful without a desktop API. */ }
            if (disposed) return;
            const result = await api.noticeStatus({ sessionId, active, desktop });
            if (disposed) return;
            if (!result.ok) return clearBadge();
            const { route, claim, summary } = result;
            if (!isCurrent(route) || currentRoute.signature !== route.signature || !countOf(result)) setError(false);
            currentRoute = route;
            setSnapshot(result);
            if (!desktop || !result.unread || delivered?.scopeKey !== route.scopeKey) dismiss();
            if (!claim || !desktop) return;
            const ack = (value) => api.noticeAck({ ...route, claim, delivered: value }).catch(() => {});
            const body = categories.filter((kind) => positive(summary?.[kind]))
              .map((kind) => t(kind, { count: summary[kind] })).join(' · ');
            dismiss();
            if (!body || !positive(route.projectId)) return ack('badge');
            try {
              const response = adapter.publish({ title: `${t('title')} · #${route.projectId}`, body, tag: route.scopeKey,
                onClick: () => open(route), onError: () => ack('badge') });
              delivered = { ...response, scopeKey: route.scopeKey };
              await ack(response.delivered);
            } catch { await ack('badge'); }
          }
          function request() {
            if (disposed) return;
            if (reading) { requested = true; return; }
            reading = true;
            // Background reads may fail during reconnect. Only a user action can fail to open the workbench.
            void refresh().catch(clearBadge).finally(() => {
              reading = false;
              if (requested) { requested = false; request(); }
            });
          }
          // The mounted session header stays subscribed when the side panel or window is hidden.
          function focus() { if (!document.hidden) { active = true; request(); } }
          window.addEventListener('focus', focus);
          document.addEventListener('visibilitychange', focus);
          const unsubscribe = api.subscribeStatus(sessionId, request);
          openRef.current = open;
          request();
          return () => {
            disposed = true;
            openRef.current = null;
            unsubscribe?.();
            window.removeEventListener('focus', focus);
            document.removeEventListener('visibilitychange', focus);
            dismiss();
          };
        }, [sessionId]);
        const count = countOf(snapshot);
        const label = [snapshot?.unread && t('unread'), t('pending', { count }),
          positive(snapshot?.localPending) && t('localPending', { count: snapshot.localPending })].filter(Boolean).join(' · ');
        return h(React.Fragment, null,
          count > 0 && h('button', { type: 'button', className: 'apx-notice', 'data-unread': snapshot.unread,
            title: error ? t('error') : label, 'aria-label': label, onClick: () => openRef.current?.(snapshot.route) },
            h('style', null, (api.uiCss ?? '') + `
              .apx-notice { display:inline-flex; align-items:center; gap:6px; min-height:28px; padding:3px 9px; cursor:pointer; font:inherit; font-size:12px; font-weight:500; font-variant-numeric:tabular-nums; border-radius:8px; border:1px solid var(--apx-border); color:var(--apx-muted); background:transparent; white-space:nowrap; }
              .apx-notice[data-unread=true] { color:var(--apx-accent); background:var(--apx-soft); border-color:transparent; }
              .apx-notice:hover { color:var(--apx-ink); background:var(--apx-subtle); }
              .apx-notice:focus-visible { outline:2px solid var(--apx-accent); outline-offset:2px; }
              .apx-notice span { font-weight:400; }
            `),
            api.icon?.(snapshot.unread ? 'bell' : 'layers', 15), h('span', null, 'Apifox'), count),
          count > 0 && error && h('span', { role: 'alert' }, t('error')));
      }
      return ctx.slots.inject(slot, () => {
        const unregister = ctx.slots.register({ name: slot, id: 'apifox-docs-badge', order: -9, locale },
          ({ sessionId }) => h(Badge, { key: sessionId, sessionId }));
        api.setNoticeBadgeAvailable(true);
        return () => { api.setNoticeBadgeAvailable(false); unregister?.(); };
      });
    }
    return { registerNoticeBadge };
  },
});

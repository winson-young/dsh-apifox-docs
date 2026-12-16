window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.notice-badge.js',
  factory() {
    const slot = 'conversation.session.header.utilities';
    const locale = 'apifoxDocs.notices';
    const copy = {
      pending: ['Apifox 有 {count} 项待处理，打开工作台', '{count} pending in Apifox. Open review'],
      title: ['Apifox 接口变化', 'Apifox API changes'],
      added: ['新增 {count}', '{count} added'],
      modified: ['修改 {count}', '{count} modified'],
      removed: ['移除 {count}', '{count} removed'],
      failed: ['操作失败 {count}', '{count} failed'],
      unread: ['有新变化', 'New changes'],
      error: ['暂时无法打开变更工作台，请重试。', 'Could not open review. Try again.'],
    };
    const dictionaries = Object.fromEntries(['zh', 'en'].map((lang, i) => [lang,
      Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[i]])),
    ]));

    function registerNoticeBadge(ctx, React, api) {
      const { createElement: h, useEffect, useState, useRef } = React;
      ctx.effect(() => ctx.locale.register(locale, dictionaries));
      const t = ctx.locale.bind(locale);
      function Badge({ sessionId }) {
        const [snapshot, setSnapshot] = useState(null);
        const [error, setError] = useState(false);
        const controller = useRef(null);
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
            let adapter;
            try { adapter = await api.loadNotifications(); } catch { /* Badge remains useful without a desktop API. */ }
            if (disposed) return;
            const desktop = adapter?.getCapabilities().desktop === true;
            const result = await api.noticeStatus({ sessionId, active, desktop });
            if (disposed) return;
            if (!result.ok) return clearBadge();
            const { route, claim, summary } = result;
            if (!isCurrent(route) || currentRoute.signature !== route.signature || !result.pending) setError(false);
            currentRoute = route;
            setSnapshot(result);
            if (!result.unread || delivered?.scopeKey !== route.scopeKey) dismiss();
            if (!claim || !desktop) return;
            const ack = (value) => api.noticeAck({ ...route, claim, delivered: value }).catch(() => {});
            const body = ['added', 'modified', 'removed', 'failed'].filter((kind) => summary[kind])
              .map((kind) => t(kind, { count: summary[kind] })).join(' · ');
            dismiss();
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
          controller.current = { open, request };
          request();
          return () => {
            disposed = true;
            controller.current = null;
            unsubscribe?.();
            window.removeEventListener('focus', focus);
            document.removeEventListener('visibilitychange', focus);
            dismiss();
          };
        }, [sessionId]);
        const count = snapshot?.pending ?? 0;
        const label = (snapshot?.unread ? `${t('unread')} · ` : '') + t('pending', { count });
        return h(React.Fragment, null,
          count > 0 && h('button', { type: 'button', title: error ? t('error') : label,
            'aria-label': label, onClick: () => controller.current?.open(snapshot.route),
            style: { color: 'inherit', cursor: 'pointer', display: 'inline-flex', gap: '4px', alignItems: 'center',
              background: 'var(--dsw-alias-fill-secondary)', border: '1px solid var(--dsw-alias-separator-primary)',
              padding: '3px 7px', borderRadius: '8px', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } },
            'Apifox', snapshot.unread && h('span', { 'aria-hidden': true, style: { color: 'var(--dsw-alias-brand-primary)' } }, '●'), count),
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

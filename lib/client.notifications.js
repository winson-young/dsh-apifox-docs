window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.notifications.js',
  factory() {
    function getCapabilities(badge = false) {
      try {
        const Notification = globalThis.Notification;
        if (globalThis.isSecureContext === true && typeof Notification === 'function') {
          const permission = Notification.permission;
          const desktop = permission === 'granted';
          if (desktop || permission === 'denied' || (permission === 'default' && typeof Notification.requestPermission === 'function')) {
            const clickRouting = desktop && 'onclick' in (Notification.prototype ?? {});
            return { desktop, badge, clickRouting, permission };
          }
        }
      } catch { /* A restricted web view may block access to the API. */ }
      return { desktop: false, badge, clickRouting: false, permission: 'unsupported' };
    }

    // Called directly from the settings checkbox, while the user gesture is active.
    async function requestPermission() {
      if (getCapabilities().permission === 'default') {
        try { await globalThis.Notification.requestPermission(); } catch { /* Permission stays off. */ }
      }
      return getCapabilities().desktop;
    }

    function publish({ title, body, tag, onClick, onError }, badge = false) {
      const fallback = { delivered: badge ? 'badge' : 'none' };
      if (!getCapabilities().desktop) return fallback;
      let notice;
      function dismiss() {
        const current = notice;
        notice = undefined;
        try { current?.close(); } catch { /* Already closed or no longer available. */ }
      }
      async function finish(callback) {
        if (!notice) return;
        dismiss();
        try { await callback?.(); } catch { /* The badge remains available. */ }
      }
      try {
        notice = new globalThis.Notification(title, { body, tag });
        notice.onclick = () => {
          if (!notice) return;
          try { window.focus(); } catch { /* Window activation is best effort. */ }
          return finish(onClick);
        };
        notice.onerror = () => finish(onError);
        notice.onclose = () => { notice = undefined; };
        return { delivered: 'desktop', dismiss };
      } catch {
        dismiss();
        return fallback;
      }
    }

    return { getCapabilities, requestPermission, publish };
  },
});

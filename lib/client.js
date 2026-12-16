window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  factory(require) {
    const { createElement: h, useEffect, useId, useRef, useState, useSyncExternalStore } = require('react');
    const namespace = 'apifox-docs';
    const locale = 'settings.apifoxDocs';

    // The cursor is only a wake-up signal. Read authoritative data through autoStatus.
    function subscribeStatus(rpc, sessionId, notify) {
      if (!rpc?.call || typeof AbortController === 'undefined') return;
      let stopped = false, controller, retry, fallback, timeout, since;
      async function follow() {
        while (!stopped) {
          controller = new AbortController();
          timeout = setTimeout(() => controller.abort(), since === undefined ? 1000 : 25000);
          try {
            const args = since === undefined ? { sessionId } : { sessionId, since };
            const response = await rpc.call('/apifox-docs', 'watchStatusChanged', args, controller.signal);
            if (stopped) return;
            const value = response?.ok && response.value;
            if (!value?.ok || typeof value.cursor !== 'string' || typeof value.changed !== 'boolean') throw new Error();
            clearInterval(fallback);
            fallback = undefined;
            notify(); // Also reconcile on the 20s heartbeat.
            since = value.cursor;
          } catch {
            if (stopped) return;
            since = undefined;
            if (!fallback) {
              notify();
              fallback = setInterval(notify, 1000);
            }
            retry = setTimeout(follow, 5000);
            return;
          } finally { clearTimeout(timeout); }
        }
      }
      void follow();
      return () => {
        stopped = true;
        controller?.abort();
        clearTimeout(timeout);
        clearTimeout(retry);
        clearInterval(fallback);
      };
    }

    const fields = [
      ['enabled', 'checkbox'],
      ['adapter', ['auto', 'php']],
      ['include', 'lines'],
      ['exclude', 'lines'],
      ['watch', 'checkbox'],
      ['incrementalScan', ['auto', 'off', 'on', 'shadow']],
      ['overwriteBehavior', ['AUTO_MERGE', 'OVERWRITE_EXISTING']],
    ];
    const fieldKinds = new Map(fields);
    const copy = {
      title: ['Apifox 文档', 'Apifox Docs'],
      intro: ['连接 Apifox 后，在「会话面板 → Apifox 文档」绑定本地目录。新会话会沿用该目录的默认项目。', 'After connecting, link a local folder under Session panel → Apifox Docs. New sessions use the folder’s default project.'],
      connection: ['Apifox 连接', 'Apifox connection'],
      accessToken: ['API Key', 'API key'],
      tokenHint: ['在 Apifox 的个人设置中创建访问令牌。', 'Create a personal access token in your Apifox settings.'],
      environmentTokenHint: ['当前使用宿主环境变量 APIFOX_ACCESS_TOKEN。请在宿主环境中更换。', 'The host’s APIFOX_ACCESS_TOKEN is in use. Change it in the host environment.'],
      connect: ['连接并获取项目', 'Connect and load projects'],
      replace: ['更换并获取项目', 'Replace key and load projects'],
      verifying: ['正在连接…', 'Connecting…'],
      checking: ['正在检查连接…', 'Checking connection…'],
      connected: ['已连接', 'Connected'],
      disconnected: ['未连接', 'Not connected'],
      unknownConnection: ['连接状态未知', 'Connection unknown'],
      projectCount: ['可访问项目', 'Accessible projects'],
      refresh: ['刷新项目', 'Refresh projects'],
      refreshing: ['正在刷新…', 'Refreshing…'],
      cached: ['已缓存', 'Cached'],
      clearToken: ['清除已存 API Key', 'Remove saved API key'],
      clearConfirm: ['清除后将无法刷新项目或同步文档，直到再次设置 API Key。', 'Refreshing projects and syncing docs will require another API key.'],
      clearEnvironmentConfirm: ['清除后仍会使用宿主环境变量中的 API Key。', 'The API key from the host environment will still be used.'],
      confirmClear: ['确认清除', 'Confirm removal'],
      clearing: ['正在清除…', 'Removing…'],
      cancel: ['取消', 'Cancel'],
      enterToken: ['请输入 API Key。', 'Enter an API key.'],
      savedTokenUnverified: ['API Key 已保存，暂未完成验证。', 'The API key was saved. Verification is incomplete.'],
      authFailed: ['Apifox 未接受此 API Key。请检查访问令牌，或创建新令牌后重试。', 'Apifox rejected this API key. Check the access token or create a new one and try again.'],
      timeout: ['获取项目超时，请刷新重试。', 'Loading projects timed out. Refresh to try again.'],
      network: ['暂时无法获取项目。请检查网络后刷新。', 'Could not load projects. Check your connection and refresh.'],
      hostFailure: ['无法与 DSH 的 Apifox 插件通信。请重新加载插件后刷新。', 'Cannot reach the Apifox plugin in DSH. Reload the plugin and refresh.'],
      rateLimited: ['Apifox 请求过于频繁，请稍后刷新。', 'Apifox rate limit reached. Retry later.'],
      serviceError: ['Apifox 服务暂时异常，请稍后刷新。', 'Apifox service unavailable. Retry later.'],
      invalidResponse: ['Apifox 返回的项目列表格式异常。', 'Unexpected project list from Apifox.'],
      empty: ['此 API Key 当前可访问的项目为零。请检查 Apifox 项目权限。', 'This API key has access to zero projects. Check your Apifox project permissions.'],
      projectFailure: ['无法获取 Apifox 项目。请刷新后重试。', 'Could not load Apifox projects. Refresh and try again.'],
      serviceUnavailable: ['项目服务暂不可用。', 'The project service is currently unavailable.'],
      scanning: ['扫描与监听', 'Scanning and watching'],
      enabled: ['启用 Apifox 文档', 'Enable Apifox Docs'],
      watch: ['监听文件改动', 'Watch for file changes'],
      incrementalScan: ['增量扫描', 'Incremental scanning'],
      off: ['关闭（全量解析）', 'Off (full parse)'],
      on: ['开启（缓存解析结果）', 'On (cache parsed files)'],
      shadow: ['对照全量结果（诊断）', 'Compare to full scan (diagnostic)'],
      cacheHint: ['自动模式从 100 个候选文件开始缓存。缓存可能包含源码片段，可在项目诊断中清理。', 'Auto caches projects with 100+ candidate files. Cached data may include source fragments. Clear it in project diagnostics.'],
      reminders: ['变更提醒', 'Change notifications'],
      askOnChange: ['有新变化时提醒我', 'Notify me of new changes'],
      reminderHint: ['通过系统通知提醒，不会调用 AI，也不会自动同步。', 'Desktop notifications won’t call AI or sync automatically.'],
      badgeHint: ['在 Apifox 文档入口显示待处理数量。', 'The Apifox Docs entry shows the pending count.'],
      desktopOff: ['系统提醒已关闭。', 'Desktop notifications are off.'],
      panelOnly: ['当前版本仅支持在面板内查看变更。', 'This version can only show changes in the panel.'],
      unsupportedNotifications: ['当前环境不支持系统通知。', 'Desktop notifications are unavailable in this environment.'],
      notificationLoadFailed: ['通知组件加载失败，请重新打开设置重试。', 'Could not load notifications. Reopen settings to try again.'],
      permissionPending: ['尚未允许系统通知，可再次勾选重试。', 'Notifications are still off. Check the box again to retry.'],
      permissionDenied: ['系统通知未授权，可在系统设置中允许。', 'Desktop notifications are blocked. Allow them in system settings.'],
      permissionDeniedBadge: ['系统通知未授权，可在系统设置中允许；角标仍会提示。', 'Allow desktop notifications in system settings. The badge still shows pending changes.'],
      checkingPermission: ['正在检查通知权限…', 'Checking notification permission…'],
      requestingPermission: ['请在系统提示中允许通知…', 'Allow notifications in the system prompt…'],
      reminderSaved: ['提醒设置已保存。', 'Notification setting saved.'],
      adapter: ['扫描适配器', 'Scan adapter'],
      auto: ['自动识别', 'Auto-detect'],
      php: ['PHP', 'PHP'],
      include: ['扫描范围', 'Include patterns'],
      exclude: ['排除范围', 'Exclude patterns'],
      patternsHint: ['每行一个匹配模式', 'One glob pattern per line'],
      sync: ['同步策略', 'Sync policy'],
      overwriteBehavior: ['已有接口的处理方式', 'How to handle existing endpoints'],
      AUTO_MERGE: ['合并更新', 'Merge updates'],
      OVERWRITE_EXISTING: ['覆盖已有接口', 'Overwrite existing endpoints'],
      advanced: ['高级选项', 'Advanced options'],
      save: ['保存设置', 'Save settings'],
      saving: ['正在保存…', 'Saving…'],
      saved: ['设置已保存。', 'Settings saved.'],
      unchanged: ['没有需要保存的修改。', 'No changes to save.'],
      rejected: ['未能保存。请检查输入，或重新载入最新设置后再试。', 'Could not save. Check your inputs or reload the latest settings and try again.'],
      offline: ['无法连接设置服务，请重试。', 'Could not reach the settings service. Try again.'],
      reload: ['丢弃修改并重新载入', 'Discard changes and reload'],
      reloaded: ['已载入最新设置。', 'Latest settings loaded.'],
      stale: ['设置已在别处修改。请重新载入后再编辑。', 'Settings changed elsewhere. Reload them before editing.'],
      readOnly: ['当前设置为只读。', 'These settings are read-only.'],
      unavailable: ['暂时无法读取插件设置。', 'Plugin settings are currently unavailable.'],
      loading: ['正在读取插件设置…', 'Loading plugin settings…'],
    };
    const dictionaries = Object.fromEntries(['zh', 'en'].map((language, index) => [language,
      Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[index]])),
    ]));
    const css = [
      '.apifox-settings { display:grid; gap:16px; min-width:0; padding:8px 0; color:var(--dsw-alias-label-primary); }',
      '.apifox-settings :is(h2, h3, p) { margin:0; }',
      '.apifox-settings > header { display:grid; gap:4px; }',
      '.apifox-settings h2 { font-size:20px; font-weight:600; line-height:28px; }',
      '.apifox-settings h3 { font-size:14px; font-weight:600; line-height:22px; }',
      '.apifox-settings__muted { color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.55; overflow-wrap:anywhere; }',
      '.apifox-settings__section { display:grid; gap:8px; min-width:0; }',
      '.apifox-settings__card, .apifox-settings__advanced { min-width:0; padding:16px; border:1px solid var(--dsw-alias-settings-card-stroke); border-radius:12px; background:var(--dsw-alias-settings-card-fill); }',
      '.apifox-settings__card, .apifox-settings__body { display:grid; gap:14px; }',
      '.apifox-settings__body { padding:0; margin:0; border:0; min-inline-size:0; }',
      '.apifox-settings__row, .apifox-settings__actions { display:flex; align-items:center; flex-wrap:wrap; gap:8px 12px; }',
      '.apifox-settings__row { justify-content:space-between; }',
      '.apifox-settings__badge { padding:3px 9px; border-radius:999px; background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-secondary); font-size:12px; font-weight:500; line-height:1.5; }',
      '.apifox-settings__badge[data-connected=true] { color:var(--dsw-alias-state-business-primary); }',
      '.apifox-settings__projects { display:flex; flex-wrap:wrap; align-items:center; gap:6px; font-size:13px; }',
      '.apifox-settings__projects strong { font-variant-numeric:tabular-nums; }',
      '.apifox-settings__token-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }',
      '.apifox-settings__token-row input { flex:1 1 210px; width:auto; max-width:100%; }',
      '.apifox-settings__separator { border-top:1px solid var(--dsw-alias-border-l2); padding-top:12px; }',
      '.apifox-settings__grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap:12px; }',
      '.apifox-settings__field { display:grid; align-content:start; gap:5px; min-width:0; font-size:13px; }',
      '.apifox-settings__input { width:100%; min-width:0; box-sizing:border-box; min-height:34px; padding:6px 10px; border:1px solid var(--dsw-alias-border-l4); border-radius:8px; background:var(--dsw-alias-bg-layer-1); color:inherit; font:inherit; }',
      '.apifox-settings textarea { resize:vertical; }',
      '.apifox-settings__check { display:flex; align-items:center; gap:8px; width:fit-content; min-height:28px; font-size:13px; cursor:pointer; }',
      '.apifox-settings__check input { margin:0; accent-color:var(--dsw-alias-state-business-primary); }',
      '.apifox-settings__advanced summary { font-size:13px; font-weight:500; cursor:pointer; }',
      '.apifox-settings__advanced[open] > summary { margin-bottom:16px; }',
      '.apifox-settings__status:empty { display:none; }',
      '.apifox-settings button { min-height:34px; padding:6px 12px; border:1px solid var(--dsw-alias-border-l3); border-radius:8px; background:transparent; color:inherit; font:inherit; font-size:13px; cursor:pointer; }',
      '.apifox-settings button:hover:not(:disabled) { background:var(--dsw-alias-interactive-bg-hover); }',
      '.apifox-settings button.apifox-settings__quiet { border-color:transparent; }',
      '.apifox-settings button[type=submit] { border-color:transparent; background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-foreground); }',
      '.apifox-settings button[type=submit]:hover:not(:disabled) { background:var(--dsw-alias-button-primary-hover); }',
      '.apifox-settings :focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:2px; }',
      '.apifox-settings :is(input, select, textarea, button):disabled { opacity:.55; cursor:default; }',
    ].join('\n');

    function advancedChanges(data, previous) {
      const operations = [];
      for (const [key, kind] of fields) {
        const text = String(data.get(key) ?? '');
        if (key === 'incrementalScan' && (!text || (text === 'auto' && previous[key] == null))) continue;
        let value = kind === 'checkbox' ? data.has(key) : text;
        if (kind === 'lines') {
          const lines = text.split(/\r?\n/);
          if (lines.join('\n') === (previous[key] ?? []).join('\n')) continue;
          value = lines.map((line) => line.trim()).filter(Boolean);
        }
        if (JSON.stringify(value) !== JSON.stringify(previous[key])) {
          operations.push({ op: 'set', path: [key], value });
        }
      }
      return operations;
    }

    function renderField(key, value, t, hintId) {
      const kind = fieldKinds.get(key);
      if (kind === 'checkbox') {
        return h('label', { key, className: 'apifox-settings__check' },
          h('input', { name: key, type: 'checkbox', defaultChecked: value }), t(key));
      }
      const props = { name: key, className: 'apifox-settings__input', defaultValue: value ?? '', 'aria-describedby': hintId };
      const input = kind === 'lines'
        ? h('textarea', { ...props, defaultValue: (value ?? []).join('\n'), rows: 4, spellCheck: false })
        : h('select', props, kind.map((item) => h('option', { key: item, value: item }, t(item))));
      return h('label', { key, className: 'apifox-settings__field' }, t(key), input);
    }

    function section(id, title, ...children) {
      return h('section', { className: 'apifox-settings__section', 'aria-labelledby': id },
        h('h3', { id }, title), h('div', { className: 'apifox-settings__card' }, ...children));
    }

    function projectProblem({ ok, code, projects }) {
      switch (code) {
        case 'TOKEN_MISSING': return '';
        case 'AUTH_FAILED': return 'authFailed';
        case 'TIMEOUT': return 'timeout';
        case 'NETWORK': return 'network';
        case 'RATE_LIMITED': return 'rateLimited';
        case 'SERVICE_ERROR': return 'serviceError';
        case 'INVALID_RESPONSE': return 'invalidResponse';
        case 'EMPTY': return 'empty';
        default: return ok ? (projects.length === 0 ? 'empty' : '') : 'projectFailure';
      }
    }

    async function readConnection(api, method) {
      try {
        const result = await api[method]({});
        if (typeof result?.ok !== 'boolean' || typeof result?.connected !== 'boolean' || !Array.isArray(result?.projects)) {
          return { problem: 'projectFailure' };
        }
        return { result, problem: projectProblem(result) };
      } catch {
        return { problem: 'hostFailure' };
      }
    }

    function Connection({ api, form, current, t }) {
      const id = useId();
      const [connection, setConnection] = useState({});
      const [busy, setBusy] = useState('');
      const [token, setToken] = useState('');
      const [confirmClear, setConfirmClear] = useState(false);
      const [message, setMessage] = useState('');
      const [savedUnverified, setSavedUnverified] = useState(false);
      const inFlight = useRef(false);
      const request = useRef(0);
      const clearButton = useRef(null);
      const confirmButton = useRef(null);
      const tokenInput = useRef(null);
      const refreshButton = useRef(null);
      const focusAfterClear = useRef(false);
      const available = typeof api?.overview === 'function' && typeof api?.refresh === 'function';

      useEffect(() => {
        const version = ++request.current;
        if (available) {
          setConnection({});
          void readConnection(api, 'overview').then((next) => {
            if (version === request.current) setConnection(next);
          });
        }
        return () => { request.current += 1; };
      }, [api, available]);

      useEffect(() => {
        if (busy) return;
        if (confirmClear) confirmButton.current?.focus();
        else if (focusAfterClear.current) {
          focusAfterClear.current = false;
          (clearButton.current ?? tokenInput.current ?? refreshButton.current)?.focus();
        }
      }, [confirmClear, busy]);

      const { result } = connection;
      const checking = available && !result && !connection.problem && !busy;
      const connected = result?.connected === true;
      const environmentToken = result?.tokenSource === 'environment';
      const savedToken = Boolean(current.user?.accessToken) || (result?.tokenSource === 'config' && !current.base?.accessToken);
      const canEdit = available && current.writable && !busy && !checking;
      const hasProjectCount = connected || (result?.cached && result.projects.length > 0);
      const canRefresh = available && !checking && result?.code !== 'TOKEN_MISSING';
      const problem = message || (available ? connection.problem : 'serviceUnavailable');
      const status = busy === 'verifying' || busy === 'clearing' ? busy : checking ? 'checking'
        : !result ? 'unknownConnection' : connected ? 'connected' : 'disconnected';

      async function run(action, operation) {
        if (!available || inFlight.current) return;
        if (operation && !current.writable) return;
        inFlight.current = true;
        setBusy(action);
        setMessage('');
        let version = request.current;
        try {
          if (operation) {
            if (!await form.mutate([operation], current.revision)) {
              setMessage('rejected');
              return;
            }
            setToken('');
            setSavedUnverified(action === 'verifying');
            setConfirmClear(false);
            if (version !== request.current) return;
            setConnection({});
          }
          version = ++request.current;
          const next = await readConnection(api, 'refresh');
          if (version === request.current) {
            setConnection(next);
            if (next.result?.ok || next.result?.code === 'EMPTY' || next.result?.code === 'TOKEN_MISSING') {
              setSavedUnverified(false);
            }
          }
        } catch {
          setMessage('offline');
        } finally {
          inFlight.current = false;
          setBusy('');
        }
      }

      function connect(event) {
        event.preventDefault();
        if (!canEdit || environmentToken || confirmClear) return;
        const value = token.trim();
        if (!value) {
          setMessage('enterToken');
          return;
        }
        return run('verifying', { op: 'set', path: ['accessToken'], value });
      }

      return h('section', { className: 'apifox-settings__card', 'aria-labelledby': `${id}-connection`, 'aria-busy': Boolean(busy || checking) },
        h('div', { className: 'apifox-settings__row' },
          h('h3', { id: `${id}-connection` }, t('connection')),
          h('span', { className: 'apifox-settings__badge', 'data-connected': status === 'connected', role: 'status' }, t(status))),
        environmentToken
          ? h('p', { className: 'apifox-settings__muted' }, t('environmentTokenHint'))
          : h('form', { className: 'apifox-settings__field', onSubmit: connect },
            h('label', { htmlFor: `${id}-token` }, t('accessToken')),
            h('div', { className: 'apifox-settings__token-row' },
              h('input', {
                id: `${id}-token`, name: 'accessToken', className: 'apifox-settings__input', type: 'password',
                ref: tokenInput,
                autoComplete: 'new-password', spellCheck: false, value: token, disabled: !canEdit || confirmClear,
                onChange: (event) => { setToken(event.target.value); setMessage(''); }, 'aria-describedby': `${id}-token-hint`,
              }),
              h('button', { type: 'submit', disabled: !canEdit || confirmClear || !token.trim() }, t(savedToken ? 'replace' : 'connect'))),
            h('p', { id: `${id}-token-hint`, className: 'apifox-settings__muted' }, t(current.writable ? 'tokenHint' : 'readOnly'))),
        (hasProjectCount || canRefresh || savedToken) && h('div', { className: 'apifox-settings__row apifox-settings__separator' },
          h('div', { className: 'apifox-settings__projects', role: 'status' }, hasProjectCount && [
            h('span', { key: 'label' }, t('projectCount')),
            h('strong', { key: 'count' }, result.projects.length),
            result.cached && h('span', { key: 'cached', className: 'apifox-settings__muted' }, t('cached')),
          ]),
          h('div', { className: 'apifox-settings__actions' },
            canRefresh && h('button', { ref: refreshButton, type: 'button', disabled: Boolean(busy || confirmClear), onClick: () => run('refreshing') },
              t(busy === 'refreshing' ? 'refreshing' : 'refresh')),
            savedToken && !confirmClear && h('button', { ref: clearButton, type: 'button', className: 'apifox-settings__quiet', disabled: !canEdit,
              onClick: () => { focusAfterClear.current = true; setConfirmClear(true); setMessage(''); },
            }, t('clearToken')))),
        confirmClear && h('div', { className: 'apifox-settings__body' },
          h('p', { id: `${id}-clear`, className: 'apifox-settings__muted' }, t(environmentToken ? 'clearEnvironmentConfirm' : 'clearConfirm')),
          h('div', { className: 'apifox-settings__actions' },
            h('button', { ref: confirmButton, type: 'button', disabled: !canEdit, 'aria-describedby': `${id}-clear`,
              onClick: () => run('clearing', { op: 'unset', path: ['accessToken'] }),
            }, t('confirmClear')),
            h('button', { type: 'button', disabled: Boolean(busy), onClick: () => setConfirmClear(false) }, t('cancel')))),
        h('p', { role: problem === 'empty' ? 'status' : 'alert', className: 'apifox-settings__muted apifox-settings__status' },
          problem && savedUnverified ? `${t('savedTokenUnverified')} ${t(problem)}` : problem ? t(problem) : ''));
    }

    function NotificationSettings({ api, form, current, t }) {
      const id = useId();
      const [adapter, setAdapter] = useState();
      const [busy, setBusy] = useState('');
      const [message, setMessage] = useState('');
      const active = useRef(false);
      const inFlight = useRef(false);
      const badge = useSyncExternalStore(api.subscribeNoticeBadge, api.getNoticeBadgeAvailable);
      useEffect(() => {
        active.current = true;
        let disposed = false;
        void api.loadNotifications().then((loaded) => {
          if (!disposed) setAdapter(loaded);
        }).catch(() => { if (!disposed) setAdapter(null); });
        return () => { disposed = true; active.current = false; };
      }, [api]);

      const permission = useSyncExternalStore(subscribePermission, () => adapter?.getCapabilities().permission);
      const allowed = permission === 'granted';
      const canEnable = allowed || permission === 'default';
      const checked = allowed && current.value.askOnChange === true;
      function feedback() {
        if (busy) return busy;
        if (adapter === null) return 'notificationLoadFailed';
        if (permission === 'unsupported') return 'unsupportedNotifications';
        if (permission === 'denied') return badge ? 'permissionDeniedBadge' : 'permissionDenied';
        if (!current.writable && canEnable) return 'readOnly';
        if (message === 'permissionPending' && allowed) return '';
        return message;
      }

      async function change(event) {
        if (inFlight.current || !current.writable || !canEnable) return;
        const value = event.target.checked;
        inFlight.current = true;
        setMessage('');
        try {
          if (value) {
            if (!allowed) setBusy('requestingPermission');
            if (!await adapter.requestPermission()) {
              setMessage('permissionPending');
              return;
            }
            if (!active.current) return;
          }
          setBusy('saving');
          const ok = await form.mutate([{ op: 'set', path: ['askOnChange'], value }], current.revision);
          setMessage(ok ? 'reminderSaved' : 'rejected');
        } catch {
          setMessage('offline');
        } finally {
          inFlight.current = false;
          setBusy('');
        }
      }

      const status = feedback();
      const fallback = !badge ? 'panelOnly' : permission === 'denied' ? 'desktopOff' : 'badgeHint';
      return section(`${id}-title`, t('reminders'),
        adapter === undefined ? h('p', { className: 'apifox-settings__muted', role: 'status' }, t('checkingPermission'))
          : canEnable ? h('div', { className: 'apifox-settings__field' },
            h('label', { className: 'apifox-settings__check' },
              h('input', { type: 'checkbox', name: 'askOnChange', checked, disabled: !current.writable || Boolean(busy),
                'aria-describedby': `${id}-hint`, onChange: change }), t('askOnChange')),
            h('p', { className: 'apifox-settings__muted', id: `${id}-hint` }, t('reminderHint')))
          : h('p', { className: 'apifox-settings__muted' }, t(fallback)),
        h('p', { role: 'status', className: 'apifox-settings__muted apifox-settings__status' }, status ? t(status) : ''));
    }

    function subscribePermission(notify) {
      window.addEventListener?.('focus', notify);
      return () => window.removeEventListener?.('focus', notify);
    }

    function advancedValues({ value }) {
      return Object.fromEntries(fields.map(([key]) => [key, value[key]]));
    }

    function Advanced({ form, current, t }) {
      const id = useId();
      const [editor, setEditor] = useState(() => ({ values: advancedValues(current), key: 0 }));
      const [message, setMessage] = useState('');
      const [saving, setSaving] = useState(false);
      const inFlight = useRef(false);
      const stale = fields.some(([key]) => JSON.stringify(editor.values[key]) !== JSON.stringify(current.value[key]));
      const locked = !current.writable || stale;
      const status = saving ? 'saving' : !current.writable ? 'readOnly' : stale ? 'stale' : message;
      const field = (key, hintId) => renderField(key, editor.values[key], t, hintId);

      function reload(nextMessage) {
        const latest = form.getSnapshot();
        if (latest.status === 'ready' && latest.value) {
          setEditor((previous) => ({ values: advancedValues(latest), key: previous.key + 1 }));
        }
        setMessage(nextMessage);
      }

      async function save(event) {
        event.preventDefault();
        if (locked || inFlight.current) return;
        const operations = advancedChanges(new FormData(event.currentTarget), editor.values);
        if (!operations.length) {
          setMessage('unchanged');
          return;
        }
        inFlight.current = true;
        setSaving(true);
        try {
          if (await form.mutate(operations, current.revision)) reload('saved');
          else setMessage('rejected');
        } catch {
          setMessage('offline');
        } finally {
          inFlight.current = false;
          setSaving(false);
        }
      }

      return h('details', { className: 'apifox-settings__advanced' },
        h('summary', null, t('advanced')),
        h('form', { className: 'apifox-settings__body', onSubmit: save, 'aria-busy': saving },
          h('fieldset', { key: editor.key, className: 'apifox-settings__body', disabled: locked || saving, 'aria-label': t('advanced') },
            section(`${id}-scanning`, t('scanning'),
              h('div', null, field('enabled'), field('watch')),
              field('adapter'),
              field('incrementalScan', `${id}-cache`),
              h('p', { id: `${id}-cache`, className: 'apifox-settings__muted' }, t('cacheHint')),
              h('p', { id: `${id}-patterns`, className: 'apifox-settings__muted' }, t('patternsHint')),
              h('div', { className: 'apifox-settings__grid' }, field('include', `${id}-patterns`), field('exclude', `${id}-patterns`))),
            section(`${id}-sync`, t('sync'), field('overwriteBehavior'))),
          h('div', { className: 'apifox-settings__actions' },
            h('button', { type: 'submit', disabled: locked || saving }, t(saving ? 'saving' : 'save')),
            h('button', { type: 'button', disabled: saving, onClick: () => reload('reloaded') }, t('reload'))),
          h('p', { role: 'status', className: 'apifox-settings__muted apifox-settings__status' }, status ? t(status) : '')));
    }

    function Settings({ api, form, t }) {
      const current = useSyncExternalStore((listener) => form.subscribe(listener), () => form.getSnapshot());
      return h('div', { className: 'apifox-settings' },
        h('style', null, css),
        h('header', null, h('h2', null, t('title')), h('p', { className: 'apifox-settings__muted' }, t('intro'))),
        current.status === 'ready' && current.value
          ? [h(Connection, { key: 'connection', api, form, current, t }),
            h(NotificationSettings, { key: 'reminders', api, form, current, t }),
            h(Advanced, { key: 'advanced', form, current, t })]
          : h('p', { role: 'status' }, t(current.status === 'unavailable' ? 'unavailable' : 'loading')));
    }

    return {
      inject: ['slots', 'locale', 'configForms', 'connection', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(locale, dictionaries));
        const t = ctx.locale.bind(locale);
        const form = ctx.configForms.get(namespace);
        const methods = ['overview', 'refresh', 'recommend', 'bind', 'autoStatus', 'checkNow', 'retry', 'selectRoot', 'pauseWatch', 'resumeWatch',
          'publishPlan', 'publishConfirm', 'publishCancel',
          'noticeStatus', 'noticeOpen', 'noticeAck', 'clearCache',
          'changeList', 'changeDetail', 'changePrepare', 'changeCommit', 'changeSource',
          'historyList', 'historyDetail', 'historyVerify', 'historySummarize', 'historyClear'];
        const api = Object.fromEntries(methods.map((method) => [method, async (args) => {
          const response = await ctx.connection.rpc.call('/apifox-docs', method, args);
          if (!response.ok) throw new Error('Apifox project request failed');
          return response.value;
        }]));
        api.subscribeStatus = (sessionId, notify) => subscribeStatus(ctx.connection.rpc, sessionId, notify);
        let badge = false;
        const listeners = new Set();
        api.getNoticeBadgeAvailable = () => badge;
        api.subscribeNoticeBadge = (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        };
        api.setNoticeBadgeAvailable = (available) => {
          if (badge === available) return;
          badge = available;
          for (const listener of listeners) listener();
        };
        api.loadNotifications = async () => {
          const adapter = await require.async('./client.notifications.js');
          return {
            getCapabilities: () => adapter.getCapabilities(badge),
            requestPermission: adapter.requestPermission,
            publish: (event) => adapter.publish(event, badge),
          };
        };
        ctx.effect(() => ctx.configForms.whileServed([namespace], () =>
          ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: namespace,
            order: 40,
            label: () => t('title'),
            locale,
            inject: () => ({ form, api }),
          }, Settings))));
        api.loadHistory = () => require.async('./client.history.js');
        api.loadContract = () => require.async('./client.contract.js');
        const loadChanges = () => require.async('./client.changes.js');
        const register = (load, name) => ctx.effect(() => {
          let disposed = false;
          let dispose;
          void load().then((chunk) => {
            if (!disposed) dispose = chunk[name](ctx, require('react'), api, loadChanges);
          }).catch((error) => {
            if (!disposed) ctx.logger('apifox-docs').warn(`Could not load Apifox ${name}`, error);
          });
          return () => {
            disposed = true;
            dispose?.();
          };
        });
        register(() => require.async('./client.session-picker.js'), 'registerSessionPicker');
        register(() => require.async('./client.notice-badge.js'), 'registerNoticeBadge');
      },
    };
  },
});

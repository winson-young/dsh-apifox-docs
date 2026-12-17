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
      manageKey: ['管理 API Key', 'Manage API key'],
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
    // Inline strokes follow the host text color and scale with the control.
    const glyphs = {
      search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
      refresh: 'M20 10a8 8 0 1 0-1 6M20 4v6h-6',
      filter: 'M3 5h18l-7 8v6l-4 2v-8Z',
      close: 'M6 6l12 12M6 18 18 6',
      chevronDown: 'm6 9 6 6 6-6',
      chevronRight: 'm9 6 6 6-6 6',
      left: 'm15 6-6 6 6 6',
      right: 'm9 6 6 6-6 6',
      back: 'M20 12H4m7-7-7 7 7 7',
      check: 'm4 12 5 5L20 6',
      plus: 'M4 12h16M12 4v16',
      minus: 'M4 12h16',
      cloud: 'M7 19a5 5 0 1 1-1-10 6.5 6.5 0 0 1 12.8 1A4.5 4.5 0 0 1 18 19Z',
      upload: 'M12 16V3m-5 5 5-5 5 5M3 15v5h18v-5',
      download: 'M12 3v13m-5-5 5 5 5-5M3 15v5h18v-5',
      link: 'M10 7l3-3a5 5 0 0 1 7 7l-3 3m-3 3-3 3a5 5 0 0 1-7-7l3-3m2 5 6-6',
      unlink: 'm13 4 1-1a5 5 0 0 1 7 7l-2 2M5 12l-2 2a5 5 0 0 0 7 7l2-2M3 3l18 18',
      key: 'M14 14a6 6 0 1 0-4-4l-7 7v4h4v-3h3v-2Zm3-7h.01',
      eye: 'M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
      eyeOff: 'M3 3l18 18M6 6q-3 2-4 6 5 9 15 6m-7-13q7-2 12 7l-2 3m-11-6a4 4 0 0 0 6 6',
      folder: 'M2 7V5h7l3 3h10v11H2ZM2 11h20',
      branch: 'M6 3v12m3 3a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm0 0q9 0 9-9m3-3a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
      layers: 'm2 7 10-5 10 5-10 5Zm0 5 10 5 10-5M2 17l10 5 10-5',
      settings: 'M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm6 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
      bell: 'M5 10a7 7 0 0 1 14 0q0 5 2 7H3q2-2 2-7Zm5 10q2 3 4 0',
      alert: 'M12 3 1.7 20h20.6ZM12 10v4m0 3h.01',
      history: 'M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l4 2',
      trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15m-9 4v7m4-7v7',
      copy: 'M8 8h13v13H8ZM4 15H3V3h12v1',
      external: 'M14 3h7v7m0-7L10 14M9 5H4v15h15v-5',
      file: 'M5 3h9l5 5v13H5ZM14 3v6h5m-10 4h6m-6 4h4',
      code: 'm7 7-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
      list: 'M8 6h13M8 12h13M8 18h13M3 6h.4M3 12h.4M3 18h.4',
      pause: 'M8 5v14M16 5v14',
      play: 'M6 4v16l13-8Z',
      retry: 'M3 4v6h6M3 10a9 9 0 1 1 1 7',
      more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
      arrowUpDown: 'M7 20V4L3 8m4-4 4 4m6-4v16l4-4m-4 4-4-4',
      box: 'm12 2 9 5v10l-9 5-9-5V7Zm0 20V12L3 7m9 5 9-5',
      inbox: 'M2 13 6 4h12l4 9v7H2Zm0 0h6l2 3h4l2-3h6',
      shield: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM8 12l3 3 5-6',
      sync: 'M21 4v6h-6m6 0A9 9 0 0 0 4 8m-1 12v-6h6m-6 0a9 9 0 0 0 17 2',
      edit: 'M3 21l1-5L17 3l4 4L8 20ZM14 6l4 4',
      activity: 'M2 12h5l3-9 4 18 3-9h5',
      circle: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Z',
      checkCircle: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM8 12l3 3 5-6',
      xCircle: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9l6 6m0-6-6 6',
      info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 16v-4m0-4h.01',
      error: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 8v5m0 3h.01',
      help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 10a3 3 0 1 1 5 2q-2 1-2 2m0 3h.01',
      clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2',
    };
    function icon(name, size = 16) {
      if (!glyphs[name]) return null;
      return h('svg', { className: 'apx-glyph', width: size, height: size, viewBox: '0 0 24 24',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: false }, h('path', { d: glyphs[name] }));
    }

    const uiCss = `
      :where(.apifox-settings, .apifox-session-picker, .apx-workbench, .apx-notice) {
        --apx-surface: var(--dsw-alias-bg-layer-1, Canvas);
        --apx-ink: var(--dsw-alias-label-primary, CanvasText);
        --apx-muted: var(--dsw-alias-label-secondary, GrayText);
        --apx-border: var(--dsw-alias-border-l2, color-mix(in srgb, var(--apx-ink) 12%, transparent));
        --apx-accent: color-mix(in srgb, var(--dsw-alias-state-business-primary, LinkText) 82%, var(--apx-ink));
        --apx-good: color-mix(in srgb, var(--dsw-alias-state-success-primary, CanvasText) 68%, var(--apx-ink));
        --apx-warn: color-mix(in srgb, var(--dsw-alias-state-warn-primary, CanvasText) 62%, var(--apx-ink));
        --apx-danger: color-mix(in srgb, var(--dsw-alias-state-error-primary, CanvasText) 80%, var(--apx-ink));
        --apx-soft: color-mix(in srgb, var(--apx-accent) 9%, var(--apx-surface));
        --apx-subtle: color-mix(in srgb, var(--apx-ink) 3.5%, var(--apx-surface));
        accent-color: var(--apx-accent);
      }
      .apx-glyph { flex: none; vertical-align: middle; pointer-events: none; }
      :where(.apx-workbench, .apifox-settings, .apifox-session-picker) { scrollbar-color:color-mix(in srgb,var(--apx-ink) 22%,transparent) transparent; }
      :where(.apx-workbench, .apifox-settings, .apifox-session-picker) * { scrollbar-width:thin; }
      body[data-ds-dark-theme] :where(.apx-workbench, .apifox-settings, .apifox-session-picker) { color-scheme:dark; }
      .apx-workbench .apx-schema-children > button { color:var(--apx-accent); background:var(--apx-soft); border:0; border-radius:6px; cursor:pointer; padding:6px 10px; font:inherit; }
      .apx-workbench .apx-schema { min-width:0; overflow-wrap:anywhere; }
      .apx-workbench .apx-schema-line { display:flex; align-items:center; flex-wrap:wrap; gap:4px 8px; min-height:32px; list-style:none; font-size:12px; padding:4px; border-radius:6px; }
      .apx-workbench summary.apx-schema-line { cursor:pointer; }
      .apx-workbench summary.apx-schema-line:hover { background:var(--apx-subtle); }
      .apx-workbench .apx-schema[open] > summary > svg { transform:rotate(90deg); }
      .apx-workbench .apx-schema-line strong { font:600 12px/1.5 ui-monospace,Consolas,monospace; }
      .apx-workbench .apx-schema-line code { color:var(--apx-accent); background:var(--apx-soft); padding:1px 6px; border-radius:5px; }
      .apx-workbench .apx-schema-line b { color:var(--apx-danger); }
      .apx-workbench .apx-schema-notes { padding:0 4px 5px; color:var(--apx-muted); font-size:12px; }
      .apx-workbench .apx-schema-children { border-inline-start:1px solid var(--apx-border); margin-inline-start:9px; padding-inline-start:7px; }
    `;

    const css = uiCss + `
      .apifox-settings { container-type:inline-size; display:grid; gap:16px; padding:8px 0 24px; max-width:780px; margin-inline:auto; color:var(--apx-ink); font-size:13px; line-height:1.55; overflow-wrap:anywhere; }
      .apifox-settings, .apifox-settings * { min-width:0; box-sizing:border-box; }
      .apifox-settings :is(h2,h3,p) { margin:0; }
      .apifox-settings h2 { font-size:20px; font-weight:600; line-height:1.45; letter-spacing:-.02em; }
      .apifox-settings h3, .apifox-settings summary { display:flex; align-items:center; gap:9px; font-size:15px; font-weight:600; }
      .apifox-settings :is(h3,summary) .apx-glyph { color:var(--apx-muted); }
      .apifox-settings__hero { display:flex; align-items:center; gap:14px; padding-bottom:4px; }
      .apifox-settings__hero > .apx-glyph { padding:10px; border-radius:14px; color:var(--apx-accent); background:var(--apx-soft); }
      .apifox-settings__hero p { margin-top:4px; }
      .apifox-settings__muted { color:var(--apx-muted); font-size:12px; line-height:1.6; }
      .apifox-settings__card, .apifox-settings__advanced, .apifox-settings__section { background:var(--dsw-alias-settings-card-fill,var(--apx-surface)); border:1px solid var(--apx-border); border-radius:14px; padding:18px 20px; }
      .apifox-settings :is(section,form,fieldset) { display:grid; gap:16px; }
      .apifox-settings fieldset { margin:0; border:none; padding:0; min-inline-size:0; }
      .apifox-settings__section > .apifox-settings__card, .apifox-settings fieldset section { display:grid; gap:12px; padding:0; border:none; background:none; }
      .apifox-settings__row, .apifox-settings__actions, .apifox-settings__token-row, .apifox-settings__projects { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
      .apifox-settings__row { justify-content:space-between; }
      .apifox-settings__badge { display:inline-flex; gap:6px; align-items:center; color:var(--apx-muted); font-size:12px; font-weight:500; }
      .apifox-settings__badge::before { content:""; width:7px; height:7px; border-radius:50%; background:currentColor; }
      .apifox-settings__badge[data-connected=true] { color:var(--apx-good); }
      .apifox-settings__projects strong { font-size:18px; font-variant-numeric:tabular-nums; font-weight:600; }
      .apifox-settings__projects .apx-glyph { color:var(--apx-accent); }
      .apifox-settings__separator, .apifox-settings fieldset > section + section { padding-top:14px; border-top:1px solid var(--apx-border); }
      .apifox-settings__grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr)); gap:14px; }
      .apifox-settings .apifox-settings__field { display:grid; align-content:start; gap:6px; }
      .apifox-settings__input { width:100%; min-height:36px; padding:7px 10px; border:1px solid var(--dsw-alias-border-l4,var(--apx-border)); border-radius:8px; background:var(--apx-surface); color:inherit; font:inherit; }
      .apifox-settings__token-row input { width:auto; flex:1 1 190px; }
      .apifox-settings textarea { resize:vertical; font:12px/1.65 ui-monospace,Consolas,monospace; }
      .apifox-settings__check { display:flex; align-items:center; justify-content:space-between; gap:10px; min-height:30px; cursor:pointer; }
      .apifox-settings__check input { appearance:none; flex:none; order:1; width:34px; height:20px; border-radius:10px; border:1px solid transparent; background:color-mix(in srgb,var(--apx-ink) 30%,var(--apx-surface)); cursor:pointer; margin:0; }
      .apifox-settings__check input::before { content:""; display:block; margin:2px; width:14px; height:14px; background:var(--dsw-alias-label-on-color,Canvas); border-radius:50%; }
      .apifox-settings__check input:checked { background:var(--apx-accent); }
      .apifox-settings__check input:checked::before { margin-inline-start:16px; }
      .apifox-settings summary { list-style:none; cursor:pointer; min-height:30px; border-radius:5px; }
      .apifox-settings summary .apx-glyph:last-child { margin-inline-start:auto; }
      .apifox-settings details[open] > summary .apx-glyph:last-child { transform:rotate(180deg); }
      .apifox-settings details[open] > summary { margin-bottom:16px; }
      .apifox-settings__keys summary { font-size:13px; font-weight:500; }
      .apifox-settings__keys .apifox-settings__actions { margin-top:12px; }
      .apifox-settings__body .apifox-settings__actions { margin-top:0; }
      .apifox-settings__status:empty { display:none; }
      .apifox-settings__status:not(:empty), .apifox-settings__confirm { padding:10px 12px; border-radius:8px; background:var(--apx-subtle); }
      .apifox-settings__confirm, .apifox-settings__status[role=alert] { color:var(--apx-danger); background:color-mix(in srgb,var(--apx-danger) 7%,var(--apx-surface)); }
      .apifox-settings__confirm { display:grid; gap:12px; }
      .apifox-settings button { display:inline-flex; align-items:center; gap:7px; justify-content:center; min-height:34px; max-width:100%; white-space:normal; padding:6px 12px; border:1px solid var(--apx-border); border-radius:8px; color:inherit; background:var(--apx-surface); font:inherit; font-weight:500; cursor:pointer; }
      .apifox-settings button .apx-glyph { order:-1; }
      .apifox-settings button.apifox-settings__quiet { border-color:transparent; background:none; color:var(--apx-danger); }
      .apifox-settings button:hover:not(:disabled) { background:var(--apx-subtle); }
      .apifox-settings button[type=submit] { background:var(--dsw-alias-button-primary-fill,var(--apx-ink)); color:var(--dsw-alias-label-primary-foreground,var(--apx-surface)); }
      .apifox-settings button[type=submit]:hover:not(:disabled) { background:var(--dsw-alias-button-primary-hover,var(--apx-ink)); }
      .apifox-settings button.apifox-settings__remove { border-color:currentColor; }
      .apifox-settings :focus-visible { outline:2px solid var(--apx-accent); outline-offset:2px; }
      .apifox-settings :disabled { cursor:default; }
      .apifox-settings :is(button,input,select,textarea):disabled { opacity:.54; }
      @container (max-width:430px) {
        .apifox-settings :is(.apifox-settings__advanced,.apifox-settings__section,section.apifox-settings__card) { padding:14px; }
        .apifox-settings__hero { align-items:flex-start; }
        .apifox-settings__token-row > * { flex:1 1 100%; }
        .apifox-settings__hero > .apx-glyph { display:none; }
      }
      @media (forced-colors:active) { .apifox-settings__check input { appearance:auto; } .apifox-settings__check input::before { display:none; } }
    `;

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
          h('input', { name: key, type: 'checkbox', role: 'switch', defaultChecked: value }), t(key));
      }
      const props = { name: key, className: 'apifox-settings__input', defaultValue: value ?? '', 'aria-describedby': hintId };
      const input = kind === 'lines'
        ? h('textarea', { ...props, defaultValue: (value ?? []).join('\n'), rows: 4, spellCheck: false })
        : h('select', props, kind.map((item) => h('option', { key: item, value: item }, t(item))));
      return h('label', { key, className: 'apifox-settings__field' }, t(key), input);
    }

    function section(id, title, glyph, ...children) {
      return h('section', { className: 'apifox-settings__section', 'aria-labelledby': id },
        h('h3', { id }, icon(glyph, 18), title), h('div', { className: 'apifox-settings__card' }, ...children));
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

      const collapsed = connected && savedToken && !environmentToken && !problem;
      const keyEditor = environmentToken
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
              h('button', { type: 'submit', disabled: !canEdit || confirmClear || !token.trim() }, t(savedToken ? 'replace' : 'connect'), icon('link'))),
            h('p', { id: `${id}-token-hint`, className: 'apifox-settings__muted' }, t(current.writable ? 'tokenHint' : 'readOnly')));

      return h('section', { className: 'apifox-settings__card', 'aria-labelledby': `${id}-connection`, 'aria-busy': Boolean(busy || checking) },
        h('div', { className: 'apifox-settings__row' },
          h('h3', { id: `${id}-connection` }, icon('cloud', 18), t('connection')),
          h('span', { className: 'apifox-settings__badge', 'data-connected': status === 'connected', role: 'status' }, t(status))),
        (hasProjectCount || canRefresh) && h('div', { className: 'apifox-settings__row apifox-settings__separator' },
          h('div', { className: 'apifox-settings__projects', role: 'status' }, hasProjectCount && h('span', null, icon('layers')), hasProjectCount && [
            h('span', { key: 'label' }, t('projectCount')),
            h('strong', { key: 'count' }, result.projects.length),
            result.cached && h('span', { key: 'cached', className: 'apifox-settings__muted' }, t('cached')),
          ]),
          h('div', { className: 'apifox-settings__actions' },
            canRefresh && h('button', { ref: refreshButton, type: 'button', disabled: Boolean(busy || confirmClear), onClick: () => run('refreshing') },
              t(busy === 'refreshing' ? 'refreshing' : 'refresh'), icon('refresh', 15)))),
        h(collapsed ? 'details' : 'div', { className: 'apifox-settings__keys' },
          collapsed && h('summary', null, icon('key'), t('manageKey'), icon('chevronDown')),
          keyEditor,
          savedToken && !confirmClear && h('div', { className: 'apifox-settings__actions' },
            h('button', { ref: clearButton, type: 'button', className: 'apifox-settings__quiet', disabled: !canEdit,
              onClick: () => { focusAfterClear.current = true; setConfirmClear(true); setMessage(''); },
            }, t('clearToken'), icon('trash', 15)))),
        confirmClear && h('div', { className: 'apifox-settings__confirm' },
          h('p', { id: `${id}-clear`, className: 'apifox-settings__muted' }, t(environmentToken ? 'clearEnvironmentConfirm' : 'clearConfirm')),
          h('div', { className: 'apifox-settings__actions' },
            h('button', { className: 'apifox-settings__remove', ref: confirmButton, type: 'button', disabled: !canEdit, 'aria-describedby': `${id}-clear`,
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
      return section(`${id}-title`, t('reminders'), 'bell',
        adapter === undefined ? h('p', { className: 'apifox-settings__muted', role: 'status' }, t('checkingPermission'))
          : canEnable ? h('div', { className: 'apifox-settings__field' },
            h('label', { className: 'apifox-settings__check' },
              h('input', { type: 'checkbox', role: 'switch', name: 'askOnChange', checked, disabled: !current.writable || Boolean(busy),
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
        h('summary', null, icon('settings', 18), t('advanced'), icon('chevronDown')),
        h('form', { className: 'apifox-settings__body', onSubmit: save, 'aria-busy': saving },
          h('fieldset', { key: editor.key, className: 'apifox-settings__body', disabled: locked || saving, 'aria-label': t('advanced') },
            section(`${id}-scanning`, t('scanning'), 'activity',
              h('div', { className: 'apifox-settings__grid' }, field('enabled'), field('watch')),
              h('div', { className: 'apifox-settings__grid' }, field('adapter'), field('incrementalScan', `${id}-cache`)),
              h('p', { id: `${id}-cache`, className: 'apifox-settings__muted' }, t('cacheHint')),
              h('p', { id: `${id}-patterns`, className: 'apifox-settings__muted' }, t('patternsHint')),
              h('div', { className: 'apifox-settings__grid' }, field('include', `${id}-patterns`), field('exclude', `${id}-patterns`))),
            section(`${id}-sync`, t('sync'), 'sync', field('overwriteBehavior'))),
          h('div', { className: 'apifox-settings__actions' },
            h('button', { type: 'submit', disabled: locked || saving }, t(saving ? 'saving' : 'save')),
            h('button', { type: 'button', disabled: saving, onClick: () => reload('reloaded') }, t('reload'))),
          h('p', { role: 'status', className: 'apifox-settings__muted apifox-settings__status' }, status ? t(status) : '')));
    }

    function Settings({ api, form, t }) {
      const current = useSyncExternalStore((listener) => form.subscribe(listener), () => form.getSnapshot());
      return h('div', { className: 'apifox-settings' },
        h('style', null, css),
        h('header', { className: 'apifox-settings__hero' }, icon('layers', 46),
          h('div', null, h('h2', null, t('title')), h('p', { className: 'apifox-settings__muted' }, t('intro')))),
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
        api.icon = icon;
        api.uiCss = uiCss;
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

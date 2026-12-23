window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.folders.js',
  factory() {
    const copy = {
      saved: ['已保存', 'Saved'], learned: ['自动学习', 'Learned'],
      intro: ['本机相同 Apifox 项目、分支和模块共用。新接口优先匹配最长的完整路径前缀，不移动已有接口。',
        'Shared locally by Apifox project, branch and module. New endpoints use the longest matching prefix. Existing endpoints stay in place.'],
      statusFailed: ['项目状态读取失败，暂时不能修改映射。请返回工作台重试。', 'Project status unavailable. Return to the workbench and retry before editing.'],
      refreshDraft: ['保留前缀并刷新目录', 'Refresh folders and keep prefix'],
      MAPPING_LIMIT: ['映射最多 1,000 条、合计 1 MiB。请删除不再使用的规则或缩短内容。',
        'Mappings are limited to 1,000 rules and 1 MiB total. Remove unused rules or shorten them.'],
      inferred: ['按本次导出中归属一致的路径推断，仅供参考。已保存的映射优先。',
        'Read-only suggestions from consistent paths in this export. Saved mappings take priority.'],
      limited: ['自动学习结果不完整。', 'Only some learned prefixes are available.'],
      fixed: ['已指定接口目录 ID，优先于以下规则：', 'The fixed endpoint folder ID takes priority over these rules:'],
      refresh: ['刷新目录', 'Refresh folders'], refreshing: ['正在读取 Apifox 目录…', 'Loading Apifox folders…'],
      unavailable: ['未能核对 Apifox 目录。仍可查看和删除本地映射；新增或编辑前请刷新目录。',
        'Could not verify Apifox folders. You can still view and delete local mappings. Refresh before adding or editing.'],
      invisible: ['本次导出不可见，不能自动归类', 'Not in this export. Cannot auto-assign.'],
      noFolders: ['本次导出没有可选目录。空目录不会出现在导出中。', 'No selectable folders. Empty folders are not visible in exports.'],
      search: ['搜索 URL 前缀或目录路径', 'Search URL prefixes or folder paths'],
      empty: ['暂无已保存的映射', 'No saved mappings'], noLearned: ['暂无一致的路径前缀', 'No consistent prefixes'],
      add: ['新增映射', 'Add mapping'], edit: ['编辑', 'Edit'], remove: ['删除', 'Delete'],
      prefix: ['URL 前缀', 'URL prefix'], path: ['Apifox 目录', 'Apifox folder'],
      prefixHelp: ['以 / 开头，不带末尾斜杠、参数或通配符，最多 512 个字符。',
        'Start with /. Omit the trailing slash, parameters and wildcards. Up to 512 characters.'],
      scope: ['只列出本次导出可见的目录，不能保存根目录。', 'Only folders in this export can be selected. Root cannot be saved.'],
      removeHint: ['只删除本机的这条映射，不会删除 Apifox 目录或接口。', 'Remove this local mapping only. No folders or endpoints will be deleted in Apifox.'],
      confirm: ['确认删除', 'Confirm delete'], save: ['保存', 'Save'], cancel: ['取消', 'Cancel'],
      discard: ['放弃修改', 'Discard changes'], keep: ['继续编辑', 'Keep editing'],
      pending: ['放弃尚未保存的修改？', 'Discard unsaved changes?'], reload: ['放弃并刷新', 'Discard and refresh'],
      done: ['映射已保存。', 'Mapping saved.'], deleted: ['本地映射已删除。', 'Local mapping deleted.'],
      INVALID_TARGET: ['请填写有效的静态 URL 前缀并选择目录。', 'Enter a valid static URL prefix and choose a folder.'],
      MAPPING_EXISTS: ['前缀已存在，请编辑原映射或改用其他前缀。', 'Prefix already saved. Edit that mapping or use another prefix.'],
      PLAN_CHANGED: ['映射或绑定已变更。请刷新后重新核对，不会覆盖其他修改。', 'Mappings or binding changed. Refresh and review to avoid overwriting changes.'],
      FOLDER_NOT_FOUND: ['最新导出中找不到该目录，请重新选择。', 'Folder missing from the latest export. Choose another folder.'],
      REMOTE_UNAVAILABLE: ['无法核对目录，请检查网络和导出权限后重试。', 'Cannot verify folders. Check connectivity and export permissions, then retry.'],
      STORAGE_ERROR: ['无法读写本地映射，请检查存储空间和权限后重试。', 'Cannot access local mappings. Check free space and permissions, then retry.'],
      SYNC_BUSY: ['同步正在进行，请稍后重试。', 'Sync in progress. Retry later.'],
    };

    const isRule = row => typeof row?.prefix === 'string' && typeof row.path === 'string';
    function valid(result, target) {
      return result?.ok && result.projectId === target.projectId && result.scopeKey === target.scopeKey
        && typeof result.mappingRevision === 'string' && result.mappingRevision
        && ['checked', 'unavailable', 'unchecked'].includes(result.remoteCheck)
        && Array.isArray(result.mappings) && result.mappings.every(isRule)
        && Array.isArray(result.learned) && result.learned.every(isRule)
        && Array.isArray(result.directories) && result.directories.every(path => typeof path === 'string' && path);
    }

    function controller(api, target, publish) {
      let disposed = false;
      let state = {};
      const update = patch => { state = { ...state, ...patch }; publish(state); };
      const call = async args => {
        try { return await api.folderMappings({ ...target, ...args }); } catch { return null; }
      };
      async function refresh(revision) {
        if (disposed || state.busy) return;
        if (!target.scopeKey || !target.revision) return update({ busy: false, error: 'PLAN_CHANGED' });
        update({ busy: true, stale: false, error: null, notice: null });
        let result = await call({ action: 'refresh' });
        if (disposed) return;
        if (!result || result.code === 'REMOTE_UNAVAILABLE') result = await call({ action: 'list' });
        if (disposed) return;
        if (revision) {
          if (!valid(result, target) || result.mappingRevision !== revision) {
            update({ busy: false, stale: true, error: 'PLAN_CHANGED' });
            return;
          }
          if (result.remoteCheck !== 'checked') {
            update({ busy: false, error: 'REMOTE_UNAVAILABLE' });
            return;
          }
        } else if (!valid(result, target)) {
          update({ busy: false, data: null, error: result?.ok ? 'PLAN_CHANGED' : result?.code || 'hostFailure' });
          return;
        }
        update({ busy: false, stale: false, data: result });
        return result;
      }
      async function save(draft) {
        if (disposed || state.busy || state.stale || !state.data || draft.revision !== state.data.mappingRevision) return;
        const { action, prefix, path, revision, originalPrefix } = draft;
        if (action !== 'remove' && (state.data.remoteCheck !== 'checked' || !state.data.directories.includes(path))) return;
        update({ busy: true, error: null, notice: null });
        const result = await call({ action, mappingRevision: revision, prefix, ...(action !== 'remove' && { path }),
          ...(action === 'edit' && { originalPrefix }) });
        if (disposed) return;
        if (!valid(result, target)) {
          const error = result?.ok ? 'PLAN_CHANGED' : result?.code || 'hostFailure';
          const data = error === 'FOLDER_NOT_FOUND' ? { ...state.data, directories: state.data.directories.filter(p => p !== path) } : state.data;
          update({ busy: false, error, data, stale: ['BINDING_CHANGED', 'PLAN_CHANGED', 'NOT_READY'].includes(error) });
          return false;
        }
        // Local deletion has no export. Keep the folders from this page's last successful check.
        const data = action === 'remove' ? { ...state.data, mappings: result.mappings, mappingRevision: result.mappingRevision } : result;
        update({ busy: false, data, notice: action === 'remove' ? 'deleted' : 'done' });
        return data;
      }
      return { refresh, save, clear() { if (!disposed && !state.busy) update({ error: null, notice: null }); },
        dispose() { disposed = true; } };
    }

    function createFolderPanel(React, api, Pager, { Dialog, folderPicker, button, note, placeholder, flow }) {
      const { createElement: h, useEffect, useRef, useState } = React;
      const icon = name => api.icon?.(name);
      return function FolderPanel({ target, t: translate, language, disabled }) {
        const t = key => copy[key]?.[language] ?? translate(key);
        const ref = useRef(null);
        const [view, setView] = useState({ busy: true });
        const [draft, edit] = useState(null);
        const [filter, setFilter] = useState({});
        useEffect(() => {
          const model = controller(api, target, setView);
          ref.current = model;
          void model.refresh();
          return model.dispose;
        }, [target.sessionId, target.projectId, target.revision, target.scopeKey]);
        const model = ref.current;
        const { data, busy, error, notice, stale } = view;
        const checked = data?.remoteCheck === 'checked';
        const directories = new Set(checked ? data.directories : []);
        const locked = !!(busy || disabled || stale);
        const full = data?.mappings.length >= 1000;
        const progress = text => flow(h('progress', { 'aria-label': text }), note(text));
        const failure = error && note(t(stale ? 'PLAN_CHANGED' : Object.hasOwn(copy, error) ? error : 'hostFailure'), 'alert');
        const { query = '', learned = false, page = 1, size = 20 } = filter;
        const source = (learned ? data?.learned : data?.mappings) ?? [];
        const needle = query.trim().toLowerCase();
        const rows = needle ? source.filter(row => [row.prefix, row.path].some(value => value.toLowerCase().includes(needle))) : source;
        const current = Math.min(page, Math.ceil(rows.length / size) || 1);
        function start(action, row = { prefix: '', path: '' }) {
          model.clear();
          edit({ action, prefix: row.prefix, path: row.path, originalPrefix: row.prefix, originalPath: row.path,
            revision: data.mappingRevision, picker: {} });
        }
        function editor() {
          const { action, prefix, path, originalPrefix, originalPath, discard, picker } = draft;
          const removing = action === 'remove';
          const changed = prefix !== originalPrefix || path !== originalPath;
          const duplicate = prefix !== originalPrefix && data.mappings.some(row => row.prefix === prefix);
          const invalidPrefix = prefix && (prefix.length > 512 || !prefix.startsWith('/') || prefix.endsWith('/')
            || prefix.includes('//') || /[\s?#{}:*\\]/u.test(prefix) || prefix.split('/').some(part => part === '.' || part === '..'));
          const exit = () => { edit(null); if (stale) void model.refresh(); else model.clear(); };
          const close = () => changed ? edit({ ...draft, discard: !discard }) : exit();
          const change = patch => { if (error !== 'FOLDER_NOT_FOUND' || patch.path) model.clear(); edit({ ...draft, ...patch }); };
          const refreshDraft = async () => {
            const latest = await model.refresh(draft.revision);
            if (latest) edit({ ...draft, picker: {}, path: latest.directories.includes(path) ? path : '' });
          };
          const submit = async () => {
            const saved = !locked && await model.save(draft);
            if (saved) {
              edit(null);
              if (!removing) {
                const index = saved.mappings.findIndex(row => row.prefix === prefix);
                setFilter({ size, page: Math.floor(Math.max(0, index) / size) + 1 });
              }
            }
          };
          const invalid = !removing && (!changed || !prefix || invalidPrefix || !directories.has(path) || duplicate || error === 'FOLDER_NOT_FOUND');
          return h(Dialog, { title: t(action), close, busy, size: removing ? '' : 'aps-wide', glyph: removing ? 'trash' : 'folder' },
            h('div', { className: 'aps-body' }, removing ? h(React.Fragment, null,
              h('code', null, prefix), flow(icon('folder'), path), note(t('removeHint'), 'status', 'warn')) : h(React.Fragment, null,
              h('label', { className: 'aps-stack' }, t('prefix'), h('input', { 'data-initial': true, className: 'aps-input',
                value: prefix, placeholder: '/api/orders', disabled: locked || discard, spellCheck: false,
                'aria-invalid': Boolean(duplicate || invalidPrefix),
                onChange: event => change({ prefix: event.target.value }) }), h('small', null, t('prefixHelp'))),
              invalidPrefix && note(t('INVALID_TARGET'), 'alert'),
              duplicate && note(t('MAPPING_EXISTS'), 'alert'),
              h('div', { className: 'aps-stack' }, flow(h('strong', null, t('path')), icon('folder'), path || t('chooseFolder')),
                path && !directories.has(path) && note(t('invisible'), 'status', 'warn'), h('small', null, t('scope'))),
              folderPicker(data.directories, { ...picker, selected: path }, patch => edit({ ...draft, picker: { ...picker, ...patch } }),
                path => change({ path }), !!(locked || discard)))),
            h('footer', { className: 'aps-foot' },
              discard ? h(React.Fragment, null, note(t('pending'), 'status', 'warn'), button(t('keep'), close),
                button(t('discard'), exit, false, { className: 'apx-danger' })) : h(React.Fragment, null,
                busy ? progress(t('working')) : failure,
                !removing && !busy && !stale && (error === 'FOLDER_NOT_FOUND' || error === 'REMOTE_UNAVAILABLE' || !directories.size)
                  && button(t('refreshDraft'), refreshDraft, false, { glyph: 'refresh' }),
                button(t('cancel'), close, busy, { 'data-initial': removing || undefined }),
                stale ? button(t('reload'), exit) : button(t(removing ? 'confirm' : 'save'), submit, locked || invalid,
                  { className: removing ? 'apx-danger' : 'apx-primary', glyph: removing ? 'trash' : 'check' }))));
        }
        function row(item) {
          const { prefix, path } = item;
          const action = (key, glyph, blocked) => button(t(key), () => start(key, item), blocked,
            { glyph, className: key === 'edit' ? 'apx-link' : 'apx-danger', 'aria-label': `${t(key)} · ${prefix}` });
          return h('div', { key: prefix, className: 'apx-entry' }, h('div', { className: 'apx-bar' },
            h('code', { className: 'apx-route-title', style: { flex: '1 1 220px' } }, prefix),
            h('div', { className: 'apx-stack', style: { flex: '2 1 260px', gap: 4 } }, flow(icon('folder'), path),
              checked && !directories.has(path) && h('span', { className: 'apx-tone', 'data-tone': 'warn' }, t('invisible'))),
            !learned && flow(action('edit', 'edit', locked || !directories.size), action('remove', 'trash', locked))));
        }
        const tab = (value, label, count) => button(`${t(label)} · ${count ?? '—'}`, () => setFilter({ learned: value, size }),
          false, { className: 'apx-plain', 'aria-pressed': value === learned });
        return h('section', { className: 'apx-scroll apx-stack', style: { paddingBlock: 12 }, 'aria-busy': busy },
          h('div', { className: 'apx-bar' }, flow(tab(false, 'saved', data?.mappings.length), tab(true, 'learned', checked ? data.learned.length : null)),
            flow(button(t('refresh'), () => void model.refresh(), busy, { glyph: 'refresh' }),
              button(t('add'), () => start('add'), locked || !directories.size || full, { className: 'apx-primary', glyph: 'plus' }))),
          h('small', null, t(learned ? 'inferred' : 'intro')),
          data?.fixedFolderId != null && note(`${t('fixed')} ${data.fixedFolderId}`, 'status', 'warn'),
          disabled && note(t(disabled === 'statusFailed' ? disabled : 'SYNC_BUSY'), 'status', 'warn'),
          full && note(t('MAPPING_LIMIT'), 'status', 'warn'),
          !draft && (busy ? progress(t('refreshing')) : failure || (notice && note(t(notice), 'status', 'good'))),
          data && !checked && !busy && note(t('unavailable'), 'status', 'warn'),
          checked && !directories.size && note(t('noFolders'), 'status', 'warn'),
          learned && data?.truncated && note(t('limited'), 'status', 'warn'),
          (source.length > 0 || !!query) && h('label', { className: 'apx-search' }, icon('search'), h('input', { type: 'search',
            value: query, 'aria-label': t('search'), placeholder: t('search'),
            onChange: event => setFilter({ learned, size, query: event.target.value }) })),
          data && (rows.length ? h('div', null, ...rows.slice((current - 1) * size, current * size).map(row))
            : (checked || !learned) && placeholder('folder', t(needle ? 'noPaths' : learned ? 'noLearned' : 'empty'))),
          rows.length > 10 && h(Pager, { page: current, size, total: rows.length,
            onChange: (page, size) => setFilter({ ...filter, page, size }) }),
          draft && editor());
      };
    }
    return { createFolderPanel, controller };
  },
});

window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  factory(require) {
    const { createElement: h, useState, useSyncExternalStore } = require('react');
    const namespace = 'apifox-docs';
    const fields = [
      ['enabled', '启用插件', 'checkbox'],
      ['projectId', 'Apifox 项目 ID', 'number'],
      ['adapter', '扫描适配器', ['auto', 'php']],
      ['include', '扫描范围（每行一个匹配模式）', 'lines'],
      ['exclude', '排除范围（每行一个匹配模式）', 'lines'],
      ['watch', '监听文件改动（M5 生效）', 'checkbox'],
      ['askOnChange', '发现变更时主动询问（M5 生效）', 'checkbox'],
      ['overwriteBehavior', '接口覆盖策略', ['AUTO_MERGE', 'OVERWRITE_EXISTING']],
      ['targetEndpointFolderId', '目标接口目录 ID', 'number'],
      ['targetSchemaFolderId', '目标模型目录 ID', 'number'],
      ['branchId', '目标分支 ID', 'number'],
      ['moduleId', '目标模块 ID', 'number'],
    ];

    function changes(data, previous) {
      const operations = [];
      for (const [key, , kind] of fields) {
        const text = String(data.get(key) ?? '');
        let value = text;
        if (kind === 'checkbox') value = data.has(key);
        if (kind === 'number') value = text === '' ? undefined : Number(text);
        if (kind === 'lines') {
          const lines = text.split(/\r?\n/);
          if (lines.join('\n') === (previous[key] ?? []).join('\n')) continue;
          value = lines.map((line) => line.trim()).filter(Boolean);
        }
        if (JSON.stringify(value) !== JSON.stringify(previous[key])) {
          operations.push(value === undefined ? { op: 'unset', path: [key] } : { op: 'set', path: [key], value });
        }
      }
      const token = String(data.get('accessToken') ?? '').trim();
      if (data.has('clearToken')) operations.push({ op: 'unset', path: ['accessToken'] });
      else if (token) operations.push({ op: 'set', path: ['accessToken'], value: token });
      return operations;
    }

    function renderField([key, label, kind], value) {
      if (kind === 'checkbox') {
        return h('label', { key }, h('input', { name: key, type: 'checkbox', defaultChecked: value }), ' ', label);
      }
      const props = { name: key, defaultValue: value ?? '', style: { width: '100%', boxSizing: 'border-box' } };
      let input;
      if (kind === 'lines') input = h('textarea', { ...props, defaultValue: (value ?? []).join('\n'), rows: 4 });
      else if (Array.isArray(kind)) input = h('select', props, kind.map((item) => h('option', { key: item, value: item }, item)));
      else input = h('input', { ...props, type: kind, min: 1, max: Number.MAX_SAFE_INTEGER, step: 1 });
      return h('label', { key, style: { display: 'grid', gap: '0.25rem' } }, label, input);
    }

    function Editor({ form, snapshot, current, reload }) {
      const [saving, setSaving] = useState(false);
      const [message, setMessage] = useState('');
      const values = snapshot.value;

      async function save(event) {
        event.preventDefault();
        if (!current.writable || saving) return;
        const operations = changes(new FormData(event.currentTarget), values);
        if (operations.length === 0) {
          setMessage('没有待保存的修改。');
          return;
        }
        setSaving(true);
        setMessage('');
        try {
          if (await form.mutate(operations, snapshot.revision)) reload('已保存。');
          else setMessage('未能保存。若配置已在别处修改，载入最新设置后再试。');
        } catch {
          setMessage('无法连接设置服务。请重试。');
        } finally {
          setSaving(false);
        }
      }

      return h('form', { onSubmit: save },
        h('fieldset', {
          disabled: !current.writable || saving,
          style: { display: 'grid', gap: '0.75rem', padding: 0, margin: 0, border: 0, minWidth: 0 },
        },
        ...fields.map((field) => renderField(field, values[field[0]])),
        h('label', { style: { display: 'grid', gap: '0.25rem' } }, 'Apifox 访问令牌',
          h('input', { name: 'accessToken', type: 'password', autoComplete: 'new-password', placeholder: '留空保留原值' })),
        h('label', null, h('input', { name: 'clearToken', type: 'checkbox' }), ' 清除当前配置保存的令牌'),
        h('div', { style: { display: 'flex', gap: '0.5rem', flexWrap: 'wrap' } },
          h('button', { type: 'submit' }, saving ? '保存中…' : '保存'),
          h('button', { type: 'button', onClick: () => reload('已载入最新设置。') }, '载入最新设置'))),
        h('p', { role: 'status' }, current.writable ? message : '当前设置为只读。'));
    }

    function Settings({ form }) {
      const current = useSyncExternalStore((listener) => form.subscribe(listener), () => form.getSnapshot());
      if (current.status === 'unavailable') return h('p', null, '插件设置暂不可用。');
      if (current.status !== 'ready' || !current.value) return h('p', null, '正在读取插件设置…');
      return h(ReadySettings, { form, current });
    }

    function ReadySettings({ form, current }) {
      const [editor, setEditor] = useState(() => ({ snapshot: current, key: 0, message: '' }));
      function reload(message) {
        const snapshot = form.getSnapshot();
        if (snapshot.status === 'ready' && snapshot.value) {
          setEditor((previous) => ({ snapshot, key: previous.key + 1, message }));
        }
      }
      return h('div', null,
        h('p', { role: 'status' }, editor.message),
        h(Editor, { key: editor.key, form, snapshot: editor.snapshot, current, reload }));
    }

    return {
      inject: ['slots', 'configForms'],
      apply(ctx) {
        const form = ctx.configForms.get(namespace);
        ctx.effect(() => ctx.configForms.whileServed([namespace], () =>
          ctx.slots.inject('plugins.item', () => ctx.slots.register({
            name: 'plugins.item',
            id: namespace,
            label: 'Apifox 文档',
          }, ({ view }) => view === 'summary'
            ? '配置 Apifox 项目和接口同步选项。'
            : h(Settings, { form })))));
      },
    };
  },
});

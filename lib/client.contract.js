window.__ModuleLoader__.load({
  id: 'dsh-apifox-docs',
  chunk: 'client.contract.js',
  factory() {
    function createContractTree({ createElement: h, useState }) {
      return function Field({ value, label, required, depth = 0 }) {
        const [expanded, setExpanded] = useState(depth === 0);
        const [limit, setLimit] = useState(40);
        const { properties, items, oneOf, anyOf, allOf, additionalProperties, not, type, required: names, ...info } = value;
        const children = Object.entries(properties ?? {}).map(([key, child]) => [key, child, names?.includes(key)]);
        for (const [key, child] of Object.entries({ items, additionalProperties, not })) {
          if (child !== undefined) children.push([key, child]);
        }
        for (const [key, list] of Object.entries({ oneOf, anyOf, allOf })) {
          list?.forEach((child, i) => children.push([`${key} ${i + 1}`, child]));
        }
        const kind = typeof value === 'boolean' ? String(value) : type ?? (properties ? 'object' : items ? 'array' : '');
        const title = [h('strong', { key: 'name' }, label, required && ' *'), ' ', h('code', { key: 'type' }, kind)];
        const notes = Object.entries(info).map(([key, item]) => h('div', { key },
          h('small', null, key, ' · '), typeof item === 'string' ? item : JSON.stringify(item)));
        if (!children.length) return h('div', null, ...title, ...notes);
        return h('details', { open: expanded, onToggle: (event) => setExpanded(event.currentTarget.open) },
          h('summary', null, ...title, ` (${children.length})`), ...notes,
          expanded && h('div', { style: { paddingInlineStart: depth < 6 ? 12 : 0 } },
            ...children.slice(0, limit).map(([name, schema, mandatory], i) => h(Field, { key: i,
              value: schema, label: name, required: mandatory, depth: depth + 1 })),
            limit < children.length && h('button', { type: 'button', onClick: () => setLimit(limit + 40) },
              `+ ${Math.min(40, children.length - limit)} (${limit}/${children.length})`)));
      };
    }
    return { createContractTree };
  },
});

import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, table, field, card, listOf } from './_ui.js';

function parseLines(text) { return text.split('\n').map((s) => s.trim()).filter(Boolean); }

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const result = h('div');
  const catalogBox = h('div');
  root.append(pageHeader('MCP', 'Model Context Protocol servers', button('Refresh', () => load())), body, result, catalogBox);

  function addForm() {
    const name = h('input', { type: 'text', class: 'dp-input', placeholder: 'server-name', autocomplete: 'off' });
    const transport = h('select', { class: 'dp-input' }, ['stdio', 'http'].map((t) => h('option', { value: t, text: t })));
    transport.value = 'stdio';
    const command = h('input', { type: 'text', class: 'dp-input', placeholder: 'command (stdio)' });
    const args = h('textarea', { class: 'dp-input', rows: '2', placeholder: 'args, one per line (stdio)' });
    const url = h('input', { type: 'text', class: 'dp-input', placeholder: 'https://… (http)' });
    const submit = async () => {
      if (!name.value.trim()) { ctx.toast('Server name is required', 'error'); return; }
      const payload = { name: name.value.trim(), transport: transport.value, enabled: true };
      if (transport.value === 'stdio') { payload.command = command.value.trim(); payload.args = parseLines(args.value); }
      else payload.url = url.value.trim();
      const r = await act(ctx, ctx.api('/api/mcp/servers', { method: 'POST', body: payload }), 'Server added');
      if (r.ok) load();
    };
    return h('form', { class: 'dp-card dp-form', onsubmit: (e) => { e.preventDefault(); submit(); } },
      h('h3', { class: 'dp-card-title', text: 'Add server' }),
      h('div', { class: 'dp-row dp-wrap' }, field('Name', name), field('Transport', transport), field('Command', command), field('URL', url)),
      field('Args', args), h('div', { class: 'dp-row' }, button('Add server', submit, { primary: true })));
  }

  function showTest(name, d) {
    const tools = listOf(d, 'tools');
    clear(result).append(card(`Test: ${name}`,
      h('p', null, badge(d.ok ? 'ok' : 'failed', d.ok ? 'ok' : 'bad'), ' ', d.error || ''),
      h('p', { class: 'dp-muted', text: `${tools.length} tools, ${listOf(d, 'prompts').length} prompts, ${listOf(d, 'resources').length} resources` }),
      tools.length ? h('ul', { class: 'dp-list' }, tools.map((t) => h('li', null, h('span', { class: 'dp-mono', text: t.name }), t.description ? ` — ${t.description}` : ''))) : null,
      button('Close', () => clear(result))));
  }

  async function loadCatalog() {
    clear(catalogBox);
    const res = await ctx.api('/api/mcp/catalog');
    if (!res.ok) return;
    const items = listOf(res.data, 'catalog', 'servers');
    if (!items.length) return;
    catalogBox.append(card('Catalog', table([
      { label: 'Name', render: (c) => c.name || c.id },
      { label: 'Description', render: (c) => c.description },
      {
        label: 'Actions',
        render: (c) => button('Install', async () => {
          const r = await act(ctx, ctx.api('/api/mcp/catalog/install', { method: 'POST', body: { id: c.id || c.name, name: c.name || c.id } }), 'Installed');
          if (r.ok) load();
        }),
      },
    ], items)));
  }

  async function load() {
    clear(result);
    loadCatalog();
    await loadInto(body, () => getOrThrow(ctx, '/api/mcp/servers'), (el, data) => {
      el.append(addForm());
      const servers = listOf(data, 'servers');
      if (!servers.length) { el.append(emptyState('No MCP servers configured')); return; }
      el.append(table([
        { label: 'Name', render: (s) => s.name },
        { label: 'Transport', render: (s) => s.transport },
        { label: 'Target', render: (s) => (s.transport === 'http' ? s.url : [s.command, ...(s.args || [])].filter(Boolean).join(' ')) },
        { label: 'State', render: (s) => badge(s.enabled ? 'enabled' : 'disabled', s.enabled ? 'ok' : '') },
        {
          label: 'Actions',
          render: (s) => h('div', { class: 'dp-row-actions' },
            button(s.enabled ? 'Disable' : 'Enable', async () => {
              const r = await act(ctx, ctx.api(`/api/mcp/servers/${encodeURIComponent(s.name)}/enabled`, { method: 'PUT', body: { enabled: !s.enabled } }));
              if (r.ok) load();
            }),
            button('Test', async () => {
              const r = await ctx.api(`/api/mcp/servers/${encodeURIComponent(s.name)}/test`, { method: 'POST', body: {} });
              if (!r.ok) { ctx.toast(errMsg(r, 'Test failed'), 'error'); return; }
              showTest(s.name, r.data || {});
            }),
            button('Delete', async () => {
              if (!ctx.confirm(`Delete MCP server "${s.name}"?`)) return;
              const r = await act(ctx, ctx.api(`/api/mcp/servers/${encodeURIComponent(s.name)}`, { method: 'DELETE' }), 'Server deleted');
              if (r.ok) load();
            }, { danger: true })),
        },
      ], servers));
    });
  }
  await load();
}

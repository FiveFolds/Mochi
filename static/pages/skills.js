import {
  h,
  clear,
  pageHeader,
  loadInto,
  getOrThrow,
  errMsg,
  emptyBox,
  button,
  pillBadge,
  icon,
  act,
  table,
  field,
  card,
  listOf,
} from './_ui.js';

function parseLines(text) {
  return String(text || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function renderSkillsMcpView(root, ctx, primaryMode = 'skills') {
  const body = h('div', { class: 'dp-body' });
  const connectSlot = h('div');
  const skillCreateSlot = h('div');
  const detailSlot = h('div');
  let showConnect = false;
  let showNewSkill = false;

  const header = pageHeader(
    'Skills & MCP',
    'Installed agent skills, Model Context Protocol servers, and tool permissions',
    button('Reload Registry', () => load()),
    button('Connect MCP Server', () => {
      showConnect = !showConnect;
      renderConnectPanel();
    }, { primary: true, icon: 'add' }),
  );

  root.append(header, body);

  let cachedCatalog = [];

  function renderConnectPanel() {
    clear(connectSlot);
    if (!showConnect) return;
    const name = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'server-name', autocomplete: 'off' });
    const transport = h('select', { class: 'dp-input' }, ['stdio', 'http'].map((t) => h('option', { value: t, text: t })));
    transport.value = 'stdio';
    const command = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'npx or binary path (stdio)' });
    const args = h('textarea', { class: 'dp-input dp-mono', rows: '2', placeholder: 'args, one per line (stdio)' });
    const url = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'https://… (http)' });
    const submit = async () => {
      if (!name.value.trim()) {
        ctx.toast('Server name is required', 'error');
        return;
      }
      const payload = { name: name.value.trim(), transport: transport.value, enabled: true };
      if (transport.value === 'stdio') {
        payload.command = command.value.trim();
        payload.args = parseLines(args.value);
      } else {
        payload.url = url.value.trim();
      }
      const r = await act(ctx, ctx.api('/api/mcp/servers', { method: 'POST', body: payload }), 'MCP server added');
      if (r.ok) {
        showConnect = false;
        clear(connectSlot);
        load();
      }
    };

    const formCard = h(
      'form',
      {
        class: 'dp-card dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      h('div', { class: 'dp-card-header', style: 'margin-bottom:14px' },
        h('h3', { class: 'dp-card-title', style: 'margin:0', text: 'Connect MCP Server' }),
        button('Close', () => { showConnect = false; clear(connectSlot); }, { size: 'sm' })),
      h('div', { class: 'dp-grid-2' }, field('Name', name), field('Transport', transport), field('Command', command), field('URL', url)),
      field('Args', args),
      h('div', { class: 'dp-row' }, button('Connect server', submit, { primary: true })),
    );
    connectSlot.append(formCard);

    if (cachedCatalog.length) {
      connectSlot.append(
        card(
          'Built-in MCP Catalog',
          table([
            { label: 'Name', render: (c) => c.name || c.id },
            { label: 'Description', render: (c) => c.description },
            {
              label: 'Action',
              render: (c) =>
                button('Install', async () => {
                  const r = await act(ctx, ctx.api('/api/mcp/catalog/install', { method: 'POST', body: { id: c.id || c.name, name: c.name || c.id } }), 'Installed');
                  if (r.ok) {
                    showConnect = false;
                    clear(connectSlot);
                    load();
                  }
                }, { size: 'sm' }),
            },
          ], cachedCatalog),
        ),
      );
    }
  }

  function renderSkillCreateForm() {
    clear(skillCreateSlot);
    if (!showNewSkill) return;
    const id = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'skill-id', autocomplete: 'off' });
    const content = h('textarea', { class: 'dp-input dp-mono', rows: '4', placeholder: '# Skill instructions (markdown)' });
    const submit = async () => {
      if (!id.value.trim() || !content.value.trim()) {
        ctx.toast('Skill id and content are required', 'error');
        return;
      }
      const r = await act(ctx, ctx.api('/api/skills', { method: 'POST', body: { id: id.value.trim(), content: content.value } }), 'Skill created');
      if (r.ok) {
        showNewSkill = false;
        clear(skillCreateSlot);
        load();
      }
    };
    skillCreateSlot.append(
      h(
        'form',
        {
          class: 'dp-card dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            submit();
          },
        },
        h('div', { class: 'dp-card-header', style: 'margin-bottom:12px' },
          h('h3', { class: 'dp-card-title', style: 'margin:0', text: 'Create Agent Skill' }),
          button('Close', () => { showNewSkill = false; clear(skillCreateSlot); }, { size: 'sm' })),
        field('Skill ID', id),
        field('Markdown Instructions', content),
        h('div', { class: 'dp-row' }, button('Create skill', submit, { primary: true })),
      ),
    );
  }

  function configureServer(s) {
    clear(detailSlot);
    const testOutput = h('div');
    const enabled = s.enabled !== false;
    detailSlot.append(
      card(
        `Configure MCP Server: ${s.name}`,
        h('p', { class: 'dp-mono dp-muted', style: 'margin-bottom:12px', text: `${s.transport || 'stdio'} · ${s.transport === 'http' ? s.url || '—' : [s.command, ...(s.args || [])].filter(Boolean).join(' ') || '—'}` }),
        h('div', { class: 'dp-row' },
          button(enabled ? 'Disable server' : 'Enable server', async () => {
            const r = await act(ctx, ctx.api(`/api/mcp/servers/${encodeURIComponent(s.name)}/enabled`, { method: 'PUT', body: { enabled: !enabled } }));
            if (r.ok) load();
          }),
          button('Test connection', async () => {
            clear(testOutput).append(h('div', { class: 'dp-state dp-loading', text: `Probing ${s.name}…` }));
            const r = await ctx.api(`/api/mcp/servers/${encodeURIComponent(s.name)}/test`, { method: 'POST', body: {} });
            clear(testOutput);
            if (!r.ok) {
              ctx.toast(errMsg(r, 'Test failed'), 'error');
              testOutput.append(h('div', { class: 'dp-state dp-error', text: errMsg(r, 'Test failed') }));
              return;
            }
            const d = r.data || {};
            const tools = listOf(d, 'tools');
            testOutput.append(
              h('div', { style: 'margin-top:12px' },
                h('p', null, pillBadge(d.ok ? 'Connected' : 'Failed', d.ok ? 'ok' : 'bad'), ' ', d.error || `${tools.length} tools discovered`),
                tools.length ? h('ul', { class: 'dp-list', style: 'margin-top:8px' }, tools.map((t) => h('li', null, h('span', { class: 'dp-mono', text: t.name }), t.description ? ` — ${t.description}` : ''))) : null),
            );
          }, { primary: true }),
          button('Delete', async () => {
            if (!ctx.confirm(`Delete MCP server "${s.name}"?`)) return;
            const r = await act(ctx, ctx.api(`/api/mcp/servers/${encodeURIComponent(s.name)}`, { method: 'DELETE' }), 'Server deleted');
            if (r.ok) load();
          }, { danger: true }),
          button('Close', () => clear(detailSlot))),
        testOutput,
      ),
    );
  }

  async function viewSkill(s) {
    clear(detailSlot).append(h('div', { class: 'dp-state dp-loading', text: `Loading ${s.id}…` }));
    const res = await ctx.api(`/api/skills/${encodeURIComponent(s.id)}`);
    clear(detailSlot);
    if (!res.ok) {
      detailSlot.append(h('div', { class: 'dp-state dp-error', text: errMsg(res) }));
      return;
    }
    const d = res.data || {};
    const content = h('textarea', { class: 'dp-input dp-mono', rows: '10' });
    content.value = d.content || '';
    content.disabled = Boolean(d.locked);
    const save = async () => {
      const r = await act(ctx, ctx.api(`/api/skills/${encodeURIComponent(s.id)}/content`, { method: 'PUT', body: { content: content.value, actor: 'user' } }), 'Skill saved');
      if (r.ok) load();
    };
    detailSlot.append(
      card(
        `Skill: ${s.name || s.id}`,
        d.locked ? h('p', { class: 'dp-muted', style: 'margin-bottom:8px', text: 'Locked skills cannot be edited by the agent.' }) : null,
        content,
        h('div', { class: 'dp-row', style: 'margin-top:10px' },
          d.locked ? null : button('Save', save, { primary: true }),
          button(s.locked ? 'Unlock' : 'Lock', async () => {
            const r = await act(ctx, ctx.api(`/api/skills/${encodeURIComponent(s.id)}/lock`, { method: 'PUT', body: { locked: !s.locked } }));
            if (r.ok) load();
          }),
          button('Delete', async () => {
            if (!ctx.confirm(`Delete skill "${s.id}"?`)) return;
            const r = await act(ctx, ctx.api(`/api/skills/${encodeURIComponent(s.id)}`, { method: 'DELETE' }), 'Skill deleted');
            if (r.ok) load();
          }, { danger: true }),
          button('Close', () => clear(detailSlot))),
      ),
    );
  }

  async function load() {
    clear(detailSlot);
    await loadInto(
      body,
      async () => {
        if (primaryMode === 'mcp') {
          const [mcpData, catalogRes, skillsRes] = await Promise.all([
            getOrThrow(ctx, '/api/mcp/servers'),
            ctx.api('/api/mcp/catalog'),
            ctx.api('/api/skills'),
          ]);
          return {
            servers: listOf(mcpData, 'servers'),
            catalog: catalogRes.ok ? listOf(catalogRes.data, 'catalog', 'servers') : [],
            skills: skillsRes.ok ? listOf(skillsRes.data, 'skills') : [],
          };
        }
        const [skillsData, toolsetsRes, mcpRes, catalogRes] = await Promise.all([
          getOrThrow(ctx, '/api/skills'),
          ctx.api('/api/tools/toolsets'),
          ctx.api('/api/mcp/servers'),
          ctx.api('/api/mcp/catalog'),
        ]);
        return {
          skills: listOf(skillsData, 'skills'),
          toolsets: toolsetsRes.ok ? listOf(toolsetsRes.data, 'toolsets') : [],
          servers: mcpRes.ok ? listOf(mcpRes.data, 'servers') : [],
          catalog: catalogRes.ok ? listOf(catalogRes.data, 'catalog', 'servers') : [],
        };
      },
      (el, { servers, catalog, skills, toolsets = [] }) => {
        cachedCatalog = catalog;
        el.append(connectSlot, detailSlot);

        // Section 1: MCP Servers
        const mcpSection = h('section', { class: 'dp-section', 'aria-label': 'MCP Servers' },
          h('div', { class: 'dp-section-header' },
            h('h2', { class: 'dp-section-title', text: 'MCP Servers' }),
            h('span', { class: 'dp-mono dp-muted tabular-nums', text: `${servers.length} configured` })));

        if (servers.length) {
          const grid = h('div', { class: 'dp-grid-3' });
          for (const s of servers) {
            const connected = s.enabled !== false;
            const target = s.transport === 'http' ? (s.url || 'http') : `${s.transport || 'stdio'} · ${s.command || 'cmd'}`;
            const toolCountText = Number.isFinite(Number(s.toolCount))
              ? `${Number(s.toolCount)} tools`
              : Array.isArray(s.tools)
                ? `${s.tools.length} tools`
                : `${s.transport || 'stdio'} transport`;
            grid.append(
              h('article', { class: 'dp-card dp-card-flex' },
                h('div', { class: 'dp-kv-list', style: 'gap:8px' },
                  h('header', { class: 'dp-card-header' },
                    h('h3', { class: 'dp-card-title', text: s.name }),
                    pillBadge(connected ? 'Connected' : 'Standby', connected ? 'ok' : 'warn')),
                  h('code', { class: 'dp-mono dp-muted', text: target })),
                h('footer', { class: 'dp-card-footer' },
                  h('span', { class: 'dp-mono dp-muted tabular-nums', text: toolCountText }),
                  h('button', { type: 'button', class: 'dp-action-link', text: 'Configure', onclick: () => configureServer(s) }))),
            );
          }
          mcpSection.append(grid);
        } else {
          mcpSection.append(emptyBox('No MCP servers configured. Click Connect MCP Server to add one or install from the catalog.'));
        }
        el.append(mcpSection);

        // Section 2: Agent Skills
        const activeCount = skills.filter((s) => s.enabled !== false).length;
        const skillsSection = h('section', { class: 'dp-section', 'aria-label': 'Agent Skills' },
          h('div', { class: 'dp-section-header' },
            h('h2', { class: 'dp-section-title', text: 'Agent Skills' }),
            h('div', { class: 'dp-row', style: 'margin:0;align-items:center' },
              h('span', { class: 'dp-mono dp-muted tabular-nums', text: `${activeCount} active` }),
              button('New Skill', () => { showNewSkill = !showNewSkill; renderSkillCreateForm(); }, { size: 'sm', icon: 'add' }))),
          skillCreateSlot);

        if (skills.length) {
          const listEl = h('div', { class: 'dp-divided-list' });
          for (const s of skills) {
            const toggle = h('input', {
              type: 'checkbox',
              checked: Boolean(s.enabled),
              onchange: async () => {
                const r = await act(ctx, ctx.api(`/api/skills/${encodeURIComponent(s.id)}/toggle`, { method: 'PUT', body: { enabled: Boolean(toggle.checked) } }));
                if (r.ok) load();
                else toggle.checked = Boolean(s.enabled);
              },
            });
            listEl.append(
              h('div', { class: 'dp-divided-item', style: 'align-items:center' },
                h('div', { class: 'dp-kv-list', style: 'gap:4px;min-width:0;flex:1' },
                  h('div', { class: 'dp-row', style: 'margin:0;align-items:center;gap:8px' },
                    h('span', { style: 'font-size:15px;font-weight:600;color:var(--on-surface)', text: s.name || s.id }),
                    h('span', { class: 'dp-chip', text: s.scope || s.category || 'sandbox' }),
                    s.locked ? pillBadge('Locked', 'warn', { dot: false }) : null),
                  h('span', { class: 'dp-muted', text: s.description || 'Reusable markdown agent instruction skill' })),
                h('div', { class: 'dp-row-actions', style: 'flex-shrink:0' },
                  h('button', { type: 'button', class: 'dp-action-link', style: 'color:var(--on-surface-variant);margin-right:8px', text: 'Inspect', onclick: () => viewSkill(s) }),
                  h('label', { class: 'dp-inline', style: 'cursor:pointer;color:var(--on-surface);font-weight:500' }, toggle, h('span', { text: 'Enabled' })))),
            );
          }
          skillsSection.append(listEl);
        } else {
          skillsSection.append(emptyBox('No agent skills installed.'));
        }
        el.append(skillsSection);

        if (toolsets.length) {
          el.append(
            card('Runtime Toolsets', table([
              { label: 'Toolset', render: (t) => t.label || t.name },
              { label: 'Description', render: (t) => t.description },
              { label: 'State', render: (t) => pillBadge(t.active ? 'Active' : (t.configured ? 'Configured' : 'Inactive'), t.active ? 'ok' : 'neutral') },
            ], toolsets)),
          );
        }
      },
    );
  }

  await load();
}

export async function render(root, ctx) {
  return renderSkillsMcpView(root, ctx, 'skills');
}

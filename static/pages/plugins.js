/**
 * static/pages/plugins.js — Mochi Plugin Store & Plugin Creator
 *
 * Three tabs:
 * 1. Installed Plugins — enable/disable built-in (anime, services, example) and custom plugins.
 * 2. Plugin Store — browse & 1-click scaffold curated plugin templates.
 * 3. Plugin Creator — build & scan a new custom Kamakura plugin with generated TypeScript code.
 */

import { h, clear, pageHeader, button, pillBadge, field, act, emptyBox } from './_ui.js';

export async function render(root, ctx) {
  let activeTab = 'installed';
  let storeCategory = 'all';
  let storeSearch = '';
  let data = { enabledPlugins: [], installed: [], store: [] };
  let generatedCode = '';

  const wrap = h('div', { class: 'dp-body' });
  const tabsBar = h('div', { class: 'setup-preset-row', role: 'tablist', style: 'margin-bottom:14px' });
  const content = h('div', { class: 'dp-section' });

  wrap.append(tabsBar, content);
  root.append(
    pageHeader(
      'Plugins & Store',
      'Enable built-in plugins (anime, services, example), install templates from the store, or scaffold custom plugins',
      button('Create Plugin', () => {
        activeTab = 'create';
        draw();
      }, { primary: true, icon: 'add' }),
      button('Refresh', () => load(), { icon: 'refresh' }),
    ),
    wrap,
  );

  async function load() {
    const res = await ctx.api('/api/plugins');
    if (res.ok && res.data) {
      data = res.data;
    } else {
      ctx.toast(res.data?.error || 'Could not load plugins', 'error');
    }
    draw();
  }

  function renderTabs() {
    clear(tabsBar);
    const tabs = [
      { id: 'installed', label: `Installed (${data.installed.length})` },
      { id: 'store', label: `Plugin Store (${data.store.length})` },
      { id: 'create', label: 'Plugin Creator' },
    ];
    for (const t of tabs) {
      tabsBar.append(
        h('button', {
          type: 'button',
          role: 'tab',
          'aria-selected': activeTab === t.id ? 'true' : 'false',
          class: `dp-cat-pill${activeTab === t.id ? ' active' : ''}`,
          text: t.label,
          onclick: () => {
            activeTab = t.id;
            draw();
          },
        }),
      );
    }
  }

  function renderInstalled() {
    if (!data.installed.length) {
      content.append(emptyBox('No plugins found.'));
      return;
    }
    const grid = h('div', { class: 'plugins-grid' });
    for (const p of data.installed) {
      const badges = [
        pillBadge(p.builtin ? 'Built-in' : 'Custom', p.builtin ? 'info' : 'ok'),
        pillBadge(p.enabled ? 'Enabled' : 'Disabled', p.enabled ? 'ok' : 'warn'),
        ...(p.workerOnly ? [pillBadge('Worker-only', 'info')] : []),
      ];
      const missingNote = p.missingRequires?.length
        ? h('div', { class: 'dp-muted', style: 'font-size:12px;color:#f59e0b;margin-top:6px', text: `Missing env: ${p.missingRequires.join(', ')}` })
        : null;
      const actions = [];
      if (p.builtin) {
        actions.push(
          button(
            p.enabled ? 'Disable' : 'Enable',
            async () => {
              const res = await act(
                ctx,
                ctx.api(`/api/plugins/${encodeURIComponent(p.name)}/toggle`, {
                  method: 'POST',
                  body: { enabled: !p.enabled },
                }),
                `${p.name} ${p.enabled ? 'disabled' : 'enabled'} (restart Core to apply)`,
              );
              if (res.ok) await load();
            },
            { primary: !p.enabled, size: 'sm' },
          ),
        );
      }
      if (!p.builtin) {
        if (p.code) {
          actions.push(
            button('Copy TS', async () => {
              try {
                await navigator.clipboard.writeText(p.code);
                ctx.toast(`Copied ${p.name}/index.ts`, 'success');
              } catch {
                ctx.toast('Clipboard unavailable', 'error');
              }
            }, { size: 'sm' }),
          );
        }
        actions.push(
          button('Delete', async () => {
            const res = await act(ctx, ctx.api(`/api/plugins/${encodeURIComponent(p.name)}`, { method: 'DELETE' }), `Deleted ${p.name}`);
            if (res.ok) await load();
          }, { size: 'sm', danger: true }),
        );
      }

      grid.append(
        h(
          'div',
          { class: 'plugin-card' },
          h('div', { class: 'dp-row dp-between', style: 'margin:0 0 6px;gap:8px;align-items:flex-start' },
            h('div', null,
              h('strong', { text: p.displayName || p.name }),
              h('span', { class: 'dp-mono dp-muted', style: 'font-size:11.5px;margin-left:8px', text: `${p.name} v${p.version}` }),
            ),
            h('div', { class: 'dp-row', style: 'margin:0;gap:4px;flex-wrap:wrap;justify-content:flex-end' }, ...badges),
          ),
          h('p', { class: 'dp-muted', style: 'font-size:12.5px;margin:4px 0 8px;line-height:1.45', text: p.description || '' }),
          h('div', { class: 'dp-mono dp-muted', style: 'font-size:11.5px', text: `Permissions: ${(p.permissions || []).join(', ')}${p.guestTools?.length ? ` · Guest tools: ${p.guestTools.join(', ')}` : ''}` }),
          ...(missingNote ? [missingNote] : []),
          h('div', { class: 'dp-row', style: 'margin-top:auto;padding-top:10px;gap:6px' }, ...actions),
        ),
      );
    }
    content.append(grid);
  }

  function renderStore() {
    const categories = ['all', ...Array.from(new Set(data.store.map((t) => (t.category || 'custom').toLowerCase())))];
    const searchInput = h('input', {
      type: 'search',
      class: 'dp-input',
      style: 'max-width:300px',
      placeholder: 'Search plugin templates…',
      value: storeSearch,
      oninput: (e) => {
        storeSearch = e.target.value;
        renderStoreGrid();
      },
    });
    const catRow = h('div', { class: 'dp-row', style: 'gap:6px;flex-wrap:wrap;margin:0' });
    const gridHost = h('div');

    function renderCategoryPills() {
      clear(catRow);
      for (const cat of categories) {
        const label = cat === 'all' ? 'All' : cat.charAt(0).toUpperCase() + cat.slice(1);
        catRow.append(
          h('button', {
            type: 'button',
            class: `dp-cat-pill${storeCategory === cat ? ' active' : ''}`,
            text: label,
            onclick: () => {
              storeCategory = cat;
              renderCategoryPills();
              renderStoreGrid();
            },
          }),
        );
      }
    }

    function renderStoreGrid() {
      clear(gridHost);
      const q = storeSearch.trim().toLowerCase();
      const filtered = data.store.filter((tpl) => {
        const cat = (tpl.category || 'custom').toLowerCase();
        if (storeCategory !== 'all' && cat !== storeCategory) return false;
        if (!q) return true;
        return `${tpl.name} ${tpl.displayName} ${tpl.description} ${cat}`.toLowerCase().includes(q);
      });
      if (!filtered.length) {
        gridHost.append(emptyBox('No templates match your filter.'));
        return;
      }
      const grid = h('div', { class: 'plugins-grid' });
      for (const tpl of filtered) {
        grid.append(
          h(
            'div',
            { class: 'plugin-card' },
            h('div', { class: 'dp-row dp-between', style: 'margin:0 0 6px;gap:8px;align-items:flex-start' },
              h('strong', { text: tpl.displayName }),
              pillBadge(tpl.installed ? 'Installed' : tpl.category, tpl.installed ? 'ok' : 'info'),
            ),
            h('p', { class: 'dp-muted', style: 'font-size:12.5px;margin:4px 0 8px;line-height:1.45', text: tpl.description }),
            h('div', { class: 'dp-mono dp-muted', style: 'font-size:11.5px', text: `Tools: ${(tpl.tools || []).map((t) => t.name).join(', ') || 'none'}` }),
            h('div', { class: 'dp-row', style: 'margin-top:auto;padding-top:10px' },
              button(tpl.installed ? 'Re-scaffold' : 'Install Template', async () => {
                const res = await act(
                  ctx,
                  ctx.api('/api/plugins/create', { method: 'POST', body: { template: tpl.name } }),
                  `Scaffolded plugin "${tpl.name}"`,
                );
                if (res.ok) {
                  generatedCode = res.data?.plugin?.code || '';
                  activeTab = 'installed';
                  await load();
                }
              }, { primary: !tpl.installed, size: 'sm' }),
            ),
          ),
        );
      }
      gridHost.append(grid);
    }

    renderCategoryPills();
    renderStoreGrid();
    content.append(
      h('div', { class: 'dp-row dp-between', style: 'margin:0 0 12px;gap:10px;flex-wrap:wrap' }, catRow, searchInput),
      gridHost,
    );
  }

  function renderCreator() {
    const nameInput = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'my-plugin (lowercase, hyphens)' });
    const displayInput = h('input', { type: 'text', class: 'dp-input', placeholder: 'My Custom Plugin' });
    const descInput = h('input', { type: 'text', class: 'dp-input', placeholder: 'What does this plugin do?' });
    const toolNameInput = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'my_tool_action' });
    const toolDescInput = h('input', { type: 'text', class: 'dp-input', placeholder: 'Describe when Mochi should call this tool' });
    const requiresInput = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'OPTIONAL_API_KEY, SECOND_KEY' });
    const workerOnlyCb = h('input', { type: 'checkbox', checked: true });
    const permTools = h('input', { type: 'checkbox', checked: true });
    const permContext = h('input', { type: 'checkbox' });
    const permHooks = h('input', { type: 'checkbox' });

    const codeOut = h('pre', {
      class: 'dp-code-block',
      style: 'margin:0;min-height:320px;max-height:540px;overflow:auto;font-size:12px;line-height:1.5',
      text: generatedCode || '// Generated TypeScript plugin code will appear here after creation.\n// Includes strict PluginManifest, Zod schema, and security-scanned tool handler.',
    });

    const onSubmit = async (e) => {
      e.preventDefault();
      const permissions = [
        ...(permTools.checked ? ['tools'] : []),
        ...(permContext.checked ? ['context'] : []),
        ...(permHooks.checked ? ['hooks'] : []),
      ];
      const requires = requiresInput.value.split(',').map((s) => s.trim()).filter(Boolean);
      const tools = toolNameInput.value.trim()
        ? [{ name: toolNameInput.value.trim(), description: toolDescInput.value.trim() || descInput.value.trim() }]
        : [];
      const res = await act(
        ctx,
        ctx.api('/api/plugins/create', {
          method: 'POST',
          body: {
            name: nameInput.value.trim(),
            displayName: displayInput.value.trim() || nameInput.value.trim(),
            description: descInput.value.trim(),
            permissions,
            workerOnly: workerOnlyCb.checked,
            requires,
            tools,
          },
        }),
        `Created custom plugin "${nameInput.value.trim()}"`,
      );
      if (res.ok && res.data?.plugin) {
        generatedCode = res.data.plugin.code || '';
        codeOut.textContent = generatedCode;
        await load();
      }
    };

    const formPanel = h(
      'form',
      { class: 'dp-card dp-form', onsubmit: onSubmit },
      h('h3', { class: 'dp-card-title', style: 'margin:0 0 12px', text: 'Create a New Mochi Plugin' }),
      h('div', { class: 'dp-grid-2' }, field('Plugin Slug', nameInput), field('Display Name', displayInput)),
      field('Description', descInput),
      h('div', { class: 'dp-grid-2' }, field('Primary Tool Name', toolNameInput), field('Tool Description', toolDescInput)),
      field('Required Env Keys (optional, comma-separated)', requiresInput),
      h('div', { class: 'dp-row', style: 'gap:16px;margin:8px 0 12px;flex-wrap:wrap' },
        h('label', { class: 'dp-inline' }, permTools, h('span', { text: 'tools' })),
        h('label', { class: 'dp-inline' }, permContext, h('span', { text: 'context' })),
        h('label', { class: 'dp-inline' }, permHooks, h('span', { text: 'hooks' })),
        h('label', { class: 'dp-inline' }, workerOnlyCb, h('span', { text: 'Worker-only (sandbox safe)' })),
      ),
      h('div', { class: 'dp-row' }, button('Generate & Save Plugin', () => {}, { primary: true, type: 'submit' })),
    );

    const previewPanel = h(
      'div',
      { class: 'dp-card' },
      h('div', { class: 'dp-row dp-between', style: 'margin:0 0 10px' },
        h('h3', { class: 'dp-card-title', style: 'margin:0', text: 'Generated TypeScript Output' }),
        button('Copy TS', async () => {
          if (!generatedCode) {
            ctx.toast('Generate a plugin first', 'info');
            return;
          }
          try {
            await navigator.clipboard.writeText(generatedCode);
            ctx.toast('Copied generated TypeScript', 'success');
          } catch {
            ctx.toast('Clipboard unavailable', 'error');
          }
        }, { size: 'sm' }),
      ),
      codeOut,
    );

    content.append(h('div', { class: 'plugin-creator-split' }, formPanel, previewPanel));
  }

  function draw() {
    renderTabs();
    clear(content);
    if (activeTab === 'installed') renderInstalled();
    else if (activeTab === 'store') renderStore();
    else renderCreator();
  }

  await load();
}

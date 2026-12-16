/**
 * static/pages/plugins.js — Mochi Plugin Store & Plugin Creator
 *
 * Three segments:
 * 1. Installed — enable/disable built-in (anime, services, example) and manage custom plugins.
 * 2. Plugin Store — search, filter by category, and 1-click scaffold curated plugin templates.
 * 3. Plugin Creator — scaffold & scan a custom Kamakura plugin with generated TypeScript output.
 */

import {
  h,
  clear,
  pageHeader,
  toolbar,
  card,
  button,
  badge,
  pillBadge,
  segmentedTabs,
  field,
  codeBlock,
  banner,
  openDrawer,
  confirmDialog,
  loadingState,
  emptyState,
  errorState,
  act,
} from './_ui.js';

export async function mount(root, ctx) {
  let activeTab = 'installed';
  let storeCategory = 'all';
  let storeSearch = '';
  let data = { enabledPlugins: [], installed: [], store: [] };
  let loadError = '';
  let loading = true;
  let generatedCode = '';

  const wrap = h('div', { class: 'dp-body' });
  const tabsHost = h('div', { class: 'dp-toolbar-tabs' });
  const content = h('div', { class: 'dp-section' });

  wrap.append(tabsHost, content);
  root.append(
    pageHeader(
      'Plugins & Store',
      'Enable built-in plugins, install curated templates, or scaffold custom TypeScript plugins',
      button(
        'Refresh',
        () => load(),
        { ghost: true, icon: 'refresh' },
      ),
      button(
        'Create Plugin',
        () => {
          activeTab = 'create';
          draw();
        },
        { primary: true, icon: 'plus' },
      ),
    ),
    wrap,
  );

  async function load() {
    loading = true;
    loadError = '';
    if (!data.installed.length && !data.store.length) {
      clear(content);
      content.append(loadingState('Loading plugins…'));
    }
    try {
      const res = await ctx.api('/api/plugins');
      if (res && res.ok && res.data) {
        data = {
          enabledPlugins: Array.isArray(res.data.enabledPlugins) ? res.data.enabledPlugins : [],
          installed: Array.isArray(res.data.installed) ? res.data.installed : [],
          store: Array.isArray(res.data.store) ? res.data.store : [],
        };
      } else {
        loadError = (res && res.data && res.data.error) || 'Could not load plugins.';
        ctx.toast(loadError, 'error');
      }
    } catch (err) {
      loadError = (err && err.message) || 'Could not load plugins.';
      ctx.toast(loadError, 'error');
    } finally {
      loading = false;
      draw();
    }
  }

  function renderTabs() {
    clear(tabsHost);
    tabsHost.append(
      segmentedTabs(
        [
          { id: 'installed', label: 'Installed', count: data.installed.length },
          { id: 'store', label: 'Plugin Store', count: data.store.length },
          { id: 'create', label: 'Plugin Creator' },
        ],
        activeTab,
        (nextId) => {
          activeTab = nextId;
          draw();
        },
      ),
    );
  }

  function openCodeDrawer(plugin) {
    openDrawer({
      title: `${plugin.displayName || plugin.name}`,
      subtitle: `${plugin.name}/index.ts`,
      body: codeBlock(plugin.code || '', { lang: 'typescript', copy: true }),
    });
  }

  function renderInstalled() {
    if (!data.installed.length) {
      content.append(
        emptyState(
          'No plugins installed',
          'Browse the Plugin Store or scaffold a custom plugin to get started.',
          button(
            'Browse Plugin Store',
            () => {
              activeTab = 'store';
              draw();
            },
            { primary: true },
          ),
        ),
      );
      return;
    }

    const grid = h('div', { class: 'dp-grid' });
    for (const p of data.installed) {
      const badges = [
        badge(p.builtin ? 'Built-in' : 'Custom', p.builtin ? 'info' : 'accent'),
        pillBadge(p.enabled ? 'Enabled' : 'Disabled', p.enabled ? 'ok' : 'neutral'),
        ...(p.workerOnly ? [badge('Worker-only', 'mono')] : []),
      ];

      const missingBanner =
        Array.isArray(p.missingRequires) && p.missingRequires.length
          ? banner(`Missing env: ${p.missingRequires.join(', ')}`, 'warn')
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
      } else {
        if (p.code) {
          actions.push(
            button('View Source', () => openCodeDrawer(p), { size: 'sm', icon: 'code' }),
          );
        }
        actions.push(
          button(
            'Delete',
            async () => {
              const confirmed = await confirmDialog({
                title: `Delete plugin "${p.name}"?`,
                message: 'This removes the custom plugin files from disk. Built-in plugins are unaffected.',
                confirmLabel: 'Delete plugin',
                danger: true,
              });
              if (!confirmed) return;
              const res = await act(
                ctx,
                ctx.api(`/api/plugins/${encodeURIComponent(p.name)}`, { method: 'DELETE' }),
                `Deleted ${p.name}`,
              );
              if (res.ok) await load();
            },
            { size: 'sm', danger: true, icon: 'trash' },
          ),
        );
      }

      const perms = Array.isArray(p.permissions) && p.permissions.length ? p.permissions.join(', ') : 'none';
      const guestMeta =
        Array.isArray(p.guestTools) && p.guestTools.length ? ` · Guest tools: ${p.guestTools.join(', ')}` : '';

      const pluginCard = h(
        'section',
        { class: `dp-card dp-card-flex${p.enabled ? ' dp-card-active' : ''}` },
        h(
          'div',
          { class: 'dp-card-header' },
          h(
            'div',
            { class: 'dp-stack-xs' },
            h('h2', { class: 'dp-card-title', text: p.displayName || p.name }),
            h('span', { class: 'dp-mono dp-muted', text: `${p.name}${p.version ? ` v${p.version}` : ''}` }),
          ),
          h('div', { class: 'dp-card-actions' }, ...badges),
        ),
        p.description ? h('p', { class: 'dp-muted dp-wrap-text', text: p.description }) : null,
        h('div', { class: 'dp-mono dp-muted dp-wrap-text', text: `Permissions: ${perms}${guestMeta}` }),
        missingBanner,
        h('div', { class: 'dp-card-footer dp-row-actions' }, ...actions),
      );
      grid.append(pluginCard);
    }
    content.append(grid);
  }

  function renderStore() {
    const categories = ['all', ...Array.from(new Set(data.store.map((t) => (t.category || 'custom').toLowerCase())))];

    const searchInput = h('input', {
      type: 'search',
      class: 'dp-input dp-search-input',
      placeholder: 'Search plugin templates…',
      'aria-label': 'Search plugin templates',
      value: storeSearch,
      oninput: (e) => {
        storeSearch = e.target.value;
        renderStoreGrid();
      },
    });

    const catHost = h('div', { class: 'dp-toolbar-tabs' });
    const gridHost = h('div', { class: 'dp-section' });

    function renderCategoryTabs() {
      clear(catHost);
      catHost.append(
        segmentedTabs(
          categories.map((cat) => ({
            id: cat,
            label: cat === 'all' ? 'All' : cat.charAt(0).toUpperCase() + cat.slice(1),
          })),
          storeCategory,
          (nextCat) => {
            storeCategory = nextCat;
            renderCategoryTabs();
            renderStoreGrid();
          },
        ),
      );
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
        gridHost.append(
          emptyState(
            'No templates match your filter',
            'Clear the search or switch category to view all available templates.',
            storeSearch || storeCategory !== 'all'
              ? button('Clear filters', () => {
                  storeSearch = '';
                  storeCategory = 'all';
                  searchInput.value = '';
                  renderCategoryTabs();
                  renderStoreGrid();
                })
              : null,
          ),
        );
        return;
      }

      const grid = h('div', { class: 'dp-grid' });
      for (const tpl of filtered) {
        const toolsText =
          Array.isArray(tpl.tools) && tpl.tools.length
            ? tpl.tools.map((t) => t.name).join(', ')
            : 'none';

        grid.append(
          h(
            'section',
            { class: `dp-card dp-card-flex${tpl.installed ? ' dp-card-active' : ''}` },
            h(
              'div',
              { class: 'dp-card-header' },
              h('h2', { class: 'dp-card-title', text: tpl.displayName || tpl.name }),
              pillBadge(tpl.installed ? 'Installed' : tpl.category || 'Custom', tpl.installed ? 'ok' : 'info'),
            ),
            h('p', { class: 'dp-muted dp-wrap-text', text: tpl.description || '' }),
            h('div', { class: 'dp-mono dp-muted dp-wrap-text', text: `Tools: ${toolsText}` }),
            h(
              'div',
              { class: 'dp-card-footer dp-row-actions' },
              button(
                tpl.installed ? 'Re-scaffold' : 'Install Template',
                async () => {
                  const res = await act(
                    ctx,
                    ctx.api('/api/plugins/create', { method: 'POST', body: { template: tpl.name } }),
                    `Scaffolded plugin "${tpl.name}"`,
                  );
                  if (res.ok) {
                    generatedCode = (res.data && res.data.plugin && res.data.plugin.code) || '';
                    activeTab = 'installed';
                    await load();
                  }
                },
                { primary: !tpl.installed, size: 'sm', icon: 'plus' },
              ),
            ),
          ),
        );
      }
      gridHost.append(grid);
    }

    renderCategoryTabs();
    renderStoreGrid();
    content.append(
      toolbar(h('div', { class: 'dp-search-box' }, searchInput), catHost),
      gridHost,
    );
  }

  function renderCreator() {
    const nameInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'my-plugin (lowercase, hyphens)',
      required: true,
    });
    const displayInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'My Custom Plugin',
    });
    const descInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'What does this plugin do?',
    });
    const toolNameInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'my_tool_action',
    });
    const toolDescInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Describe when Mochi should call this tool',
    });
    const requiresInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'OPTIONAL_API_KEY, SECOND_KEY',
    });

    const permTools = h('input', { type: 'checkbox', checked: true });
    const permContext = h('input', { type: 'checkbox' });
    const permHooks = h('input', { type: 'checkbox' });
    const workerOnlyCb = h('input', { type: 'checkbox', checked: true });

    const codeHost = h('div', { class: 'dp-section' });
    function renderGeneratedPreview() {
      clear(codeHost);
      codeHost.append(
        codeBlock(
          generatedCode ||
            '// Generated TypeScript plugin code will appear here after creation.\n// Includes strict PluginManifest, Zod schema, and security-scanned tool handler.',
          { lang: 'typescript', copy: Boolean(generatedCode) },
        ),
      );
    }
    renderGeneratedPreview();

    const onSubmit = async (e) => {
      e.preventDefault();
      const slug = nameInput.value.trim();
      if (!slug) {
        ctx.toast('Plugin slug is required', 'warning');
        return;
      }
      const permissions = [
        ...(permTools.checked ? ['tools'] : []),
        ...(permContext.checked ? ['context'] : []),
        ...(permHooks.checked ? ['hooks'] : []),
      ];
      const requires = requiresInput.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const tools = toolNameInput.value.trim()
        ? [{ name: toolNameInput.value.trim(), description: toolDescInput.value.trim() || descInput.value.trim() }]
        : [];
      const res = await act(
        ctx,
        ctx.api('/api/plugins/create', {
          method: 'POST',
          body: {
            name: slug,
            displayName: displayInput.value.trim() || slug,
            description: descInput.value.trim(),
            permissions,
            workerOnly: workerOnlyCb.checked,
            requires,
            tools,
          },
        }),
        `Created custom plugin "${slug}"`,
      );
      if (res.ok && res.data && res.data.plugin) {
        generatedCode = res.data.plugin.code || '';
        renderGeneratedPreview();
        await load();
      }
    };

    const formEl = h(
      'form',
      { class: 'dp-form', onsubmit: onSubmit },
      h('div', { class: 'dp-grid-2' }, field('Plugin Slug', nameInput), field('Display Name', displayInput)),
      field('Description', descInput),
      h(
        'div',
        { class: 'dp-grid-2' },
        field('Primary Tool Name', toolNameInput),
        field('Tool Description', toolDescInput),
      ),
      field('Required Env Keys (optional, comma-separated)', requiresInput),
      h(
        'div',
        { class: 'dp-card-actions' },
        h('label', { class: 'dp-inline' }, permTools, h('span', { text: 'tools' })),
        h('label', { class: 'dp-inline' }, permContext, h('span', { text: 'context' })),
        h('label', { class: 'dp-inline' }, permHooks, h('span', { text: 'hooks' })),
        h('label', { class: 'dp-inline' }, workerOnlyCb, h('span', { text: 'Worker-only (sandbox safe)' })),
      ),
      h(
        'div',
        { class: 'dp-row-actions' },
        button('Generate & Save Plugin', () => {}, { primary: true, type: 'submit', icon: 'plus' }),
      ),
    );

    content.append(
      h(
        'div',
        { class: 'dp-grid-2' },
        card({ title: 'Create a New Plugin', subtitle: 'Generates a scanned TypeScript scaffold under src/plugins/.' }, formEl),
        card({ title: 'Generated TypeScript Output', subtitle: 'Read-only preview of the scaffolded plugin.' }, codeHost),
      ),
    );
  }

  function draw() {
    renderTabs();
    clear(content);
    if (loading && !data.installed.length && !data.store.length) {
      content.append(loadingState('Loading plugins…'));
      return;
    }
    if (loadError && !data.installed.length && !data.store.length) {
      content.append(errorState(loadError, () => load()));
      return;
    }
    if (activeTab === 'installed') renderInstalled();
    else if (activeTab === 'store') renderStore();
    else renderCreator();
  }

  await load();
}

export const render = mount;

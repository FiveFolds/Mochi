/**
 * static/pages/skills.js - Dedicated Agent Skills & Runtime Toolsets Page
 *
 * Wired 100% to /api/skills* and /api/tools/toolsets (MCP lives on #mcp).
 * Divided list layout, separate labeled Enabled & Locked controls (toggling
 * lock preserves enabled state), lock reason displayed in editor, and zero
 * inline style attributes (strict CSP safe).
 */

import {
  h,
  clear,
  icon,
  pageHeader,
  toolbar,
  card,
  metricGrid,
  metricTile,
  button,
  badge,
  pillBadge,
  segmentedTabs,
  table,
  field,
  toggleSwitch,
  banner,
  openDrawer,
  confirmDialog,
  loadingState,
  emptyBox,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  listOf,
  fmtNum,
  fmtRelative,
  debounce,
} from './_ui.js';

const SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function isActionOk(res) {
  return Boolean(res && res.ok && !(res.data && res.data.ok === false));
}

export async function mount(container, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const metricsHost = h('div');
  const tabsHost = h('div', { class: 'dp-toolbar-tabs' });
  const resultsEl = h('div', { class: 'dp-section' });

  let activeTab = 'skills';
  let searchQuery = '';
  let statusFilter = 'all';
  let latestData = null;
  let loader = null;

  const searchInput = h('input', {
    type: 'search',
    class: 'dp-input dp-search-input',
    placeholder: 'Filter skills or toolsets…',
    'aria-label': 'Filter skills or toolsets',
    autocomplete: 'off',
  });

  const statusSelect = h(
    'select',
    { class: 'dp-select', 'aria-label': 'Filter by state' },
    [
      { v: 'all', l: 'All states' },
      { v: 'enabled', l: 'Enabled only' },
      { v: 'disabled', l: 'Disabled only' },
      { v: 'locked', l: 'Locked only' },
    ].map((o) => h('option', { value: o.v, text: o.l })),
  );

  const applyFilter = debounce(() => {
    searchQuery = searchInput.value.trim().toLowerCase();
    if (latestData) drawActivePane(resultsEl, latestData);
  }, 150);

  searchInput.addEventListener('input', applyFilter);
  statusSelect.addEventListener('change', () => {
    statusFilter = statusSelect.value;
    if (latestData) drawActivePane(resultsEl, latestData);
  });

  function clearFiltersAndFocus() {
    searchInput.value = '';
    searchQuery = '';
    statusFilter = 'all';
    statusSelect.value = 'all';
    if (typeof applyFilter.cancel === 'function') applyFilter.cancel();
    if (latestData) drawActivePane(resultsEl, latestData);
    if (typeof searchInput.focus === 'function') searchInput.focus();
  }

  function renderTabs(data) {
    clear(tabsHost);
    const skills = listOf(data, 'skills');
    const toolsets = listOf(data, 'toolsets');
    tabsHost.append(
      segmentedTabs(
        [
          { id: 'skills', label: 'Installed Skills', count: skills.length },
          { id: 'toolsets', label: 'Toolsets', count: toolsets.length },
        ],
        activeTab,
        (next) => {
          activeTab = next;
          statusSelect.hidden = activeTab !== 'skills';
          if (latestData) drawActivePane(resultsEl, latestData);
        },
      ),
    );
    statusSelect.hidden = activeTab !== 'skills';
  }

  function renderMetrics(data) {
    clear(metricsHost);
    const skills = listOf(data, 'skills');
    const toolsets = listOf(data, 'toolsets');
    const enabledCount = skills.filter((s) => s.enabled !== false).length;
    const lockedCount = skills.filter((s) => Boolean(s.locked)).length;
    const activeToolsets = toolsets.filter((t) => Boolean(t.active)).length;
    metricsHost.append(
      metricGrid(
        metricTile('Installed skills', fmtNum(skills.length), `${fmtNum(enabledCount)} enabled`),
        metricTile('Locked skills', fmtNum(lockedCount), 'Protected from agent edits'),
        metricTile('Runtime toolsets', fmtNum(toolsets.length), `${fmtNum(activeToolsets)} active`),
        metricTile('Categories', fmtNum(new Set(skills.map((s) => s.category || 'general')).size), 'Skill namespaces'),
      ),
    );
  }

  function openCreateSkillDrawer() {
    const errHost = h('div');
    const idInput = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'e.g. code-review-checklist', autocomplete: 'off' });
    const nameInput = h('input', { type: 'text', class: 'dp-input', placeholder: 'Display name', autocomplete: 'off' });
    const categoryInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: 'general', placeholder: 'general', autocomplete: 'off' });
    const descInput = h('input', { type: 'text', class: 'dp-input', placeholder: 'Concise description of when to apply this skill' });
    const tagsInput = h('input', { type: 'text', class: 'dp-input', placeholder: 'Comma-separated tags (optional)' });
    const contentInput = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '12',
      placeholder: '# Skill Instructions\n\nDescribe the workflow, constraints, and checks…',
    });
    let enabled = true;
    let locked = false;

    let drawerHandle = null;
    const submit = async () => {
      clear(errHost);
      const id = idInput.value.trim();
      const category = categoryInput.value.trim() || 'general';
      const content = contentInput.value;
      if (!SKILL_ID_RE.test(id)) {
        errHost.append(banner('Skill ID must be lowercase alphanumeric, dashes, or underscores (1–64 chars).', 'danger'));
        return;
      }
      if (!SKILL_ID_RE.test(category)) {
        errHost.append(banner('Category must be lowercase alphanumeric, dashes, or underscores.', 'danger'));
        return;
      }
      if (!content.trim()) {
        errHost.append(banner('Skill Markdown content is required.', 'danger'));
        return;
      }
      const tags = tagsInput.value
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const res = await act(
        ctx,
        ctx.api('/api/skills', {
          method: 'POST',
          body: {
            id,
            name: nameInput.value.trim() || id,
            category,
            description: descInput.value.trim(),
            content,
            tags,
            enabled,
            locked,
          },
        }),
        `Skill "${nameInput.value.trim() || id}" created`,
      );
      if (isActionOk(res)) {
        drawerHandle?.close();
        activeTab = 'skills';
        await reload(true);
      } else {
        errHost.append(banner(errMsg(res, 'Could not create skill'), 'danger'));
      }
    };

    drawerHandle = openDrawer({
      title: 'Create skill',
      subtitle: 'Store a Markdown SKILL.md under DATA_DIR/skills',
      body: h(
        'form',
        {
          class: 'dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            submit();
          },
        },
        errHost,
        h('div', { class: 'dp-grid-2' }, field('Skill ID', idInput), field('Category', categoryInput)),
        field('Display name', nameInput),
        field('Description', descInput),
        field('Tags', tagsInput, 'Comma-separated keywords.'),
        field('Markdown content (SKILL.md)', contentInput, 'Max 128 KiB. Scanned for credentials and unsafe directives.'),
        h(
          'div',
          { class: 'dp-row' },
          toggleSwitch(enabled, (v) => { enabled = v; }, 'Enabled'),
          toggleSwitch(locked, (v) => { locked = v; }, 'Locked'),
        ),
      ),
      footer: h(
        'div',
        { class: 'dp-row' },
        button('Cancel', () => drawerHandle?.close(), { ghost: true }),
        button('Create skill', submit, { primary: true, icon: 'plus' }),
      ),
    });
  }

  async function openEditSkillDrawer(skill) {
    const bodyHost = h('div', { class: 'dp-section' }, loadingState(`Loading ${skill.name || skill.id}…`));
    const footerHost = h('div', { class: 'dp-row' });
    let drawerHandle = null;
    drawerHandle = openDrawer({
      title: skill.name || skill.id,
      subtitle: `${skill.category || 'general'}/${skill.id}/SKILL.md · ${skill.provenance || 'user'}`,
      body: bodyHost,
      footer: footerHost,
    });

    const res = await ctx.api(`/api/skills/${encodeURIComponent(skill.id)}`);
    clear(bodyHost);
    clear(footerHost);
    if (!res.ok) {
      bodyHost.append(banner(errMsg(res, 'Failed to load skill'), 'danger'));
      footerHost.append(button('Close', () => drawerHandle.close()));
      return;
    }

    const d = res.data || {};
    const errHost = h('div');
    const contentInput = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '16',
    });
    contentInput.value = d.content || '';
    contentInput.disabled = Boolean(d.locked);

    const save = async () => {
      clear(errHost);
      if (!contentInput.value.trim()) {
        errHost.append(banner('Skill content cannot be empty.', 'danger'));
        return;
      }
      const saveRes = await act(
        ctx,
        ctx.api(`/api/skills/${encodeURIComponent(skill.id)}/content`, {
          method: 'PUT',
          body: { content: contentInput.value, actor: 'user' },
        }),
        `Saved "${skill.name || skill.id}"`,
      );
      if (isActionOk(saveRes)) {
        drawerHandle.close();
        await reload(true);
      } else {
        errHost.append(banner(errMsg(saveRes, 'Failed to save content'), 'danger'));
      }
    };

    const lockReason =
      d.provenance === 'bundled'
        ? 'This bundled skill is locked to protect its Markdown instructions from automated or accidental edits. Unlock it to modify SKILL.md (its enabled state will stay unchanged).'
        : 'This skill is locked so automated agent turns cannot overwrite SKILL.md. Unlock it to edit its Markdown content (its enabled state will stay unchanged).';

    bodyHost.append(
      errHost,
      d.locked ? banner(lockReason, 'warn') : null,
      d.description ? h('p', { class: 'dp-muted', text: d.description }) : null,
      field('SKILL.md content', contentInput),
    );

    footerHost.append(
      button('Close', () => drawerHandle.close(), { ghost: true }),
      d.locked
        ? button(
            'Unlock skill',
            async () => {
              const r = await act(
                ctx,
                ctx.api(`/api/skills/${encodeURIComponent(skill.id)}/lock`, { method: 'PUT', body: { locked: false } }),
                'Skill unlocked',
              );
              if (isActionOk(r)) {
                drawerHandle.close();
                await reload(true);
                openEditSkillDrawer({ ...skill, locked: false });
              }
            },
            { icon: 'unlock' },
          )
        : button('Save content', save, { primary: true }),
    );
  }

  function drawSkillsPane(target, skills) {
    const filtered = skills.filter((s) => {
      if (statusFilter === 'enabled' && !s.enabled) return false;
      if (statusFilter === 'disabled' && s.enabled) return false;
      if (statusFilter === 'locked' && !s.locked) return false;
      if (searchQuery) {
        const hay = [s.id, s.name, s.description, s.category, s.provenance, ...(s.tags || [])].join(' ').toLowerCase();
        if (!hay.includes(searchQuery)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      target.append(
        emptyBox(
          skills.length ? 'No skills match your current filter.' : 'No agent skills installed yet.',
          skills.length
            ? button('Clear filters', clearFiltersAndFocus, { size: 'sm' })
            : button('Create skill', () => openCreateSkillDrawer(), { primary: true, size: 'sm', icon: 'plus' }),
        ),
      );
      return;
    }

    const listEl = h('div', { class: 'dp-divided-list' });
    for (const s of filtered) {
      const displayTitle = s.name || s.id;
      const pathHint = `skills/${s.category || 'general'}/${s.id}/SKILL.md`;
      const enabledSwitch = toggleSwitch(
        Boolean(s.enabled),
        async (next, e) => {
          const res = await act(
            ctx,
            ctx.api(`/api/skills/${encodeURIComponent(s.id)}/toggle`, { method: 'PUT', body: { enabled: next } }),
            next ? `Enabled "${displayTitle}"` : `Disabled "${displayTitle}"`,
          );
          if (isActionOk(res)) {
            s.enabled = next;
            await reload(true);
          } else if (e && e.target) {
            e.target.checked = Boolean(s.enabled);
          }
        },
        'Enabled',
      );
      const lockedSwitch = toggleSwitch(
        Boolean(s.locked),
        async (next, e) => {
          const preservedEnabled = Boolean(s.enabled);
          const res = await act(
            ctx,
            ctx.api(`/api/skills/${encodeURIComponent(s.id)}/lock`, { method: 'PUT', body: { locked: next } }),
            next ? `Locked "${displayTitle}"` : `Unlocked "${displayTitle}"`,
          );
          if (isActionOk(res)) {
            s.locked = next;
            s.enabled = preservedEnabled;
            await reload(true);
          } else if (e && e.target) {
            e.target.checked = Boolean(s.locked);
          }
        },
        'Locked',
      );

      listEl.append(
        h(
          'article',
          { class: 'dp-divided-item' },
          h(
            'div',
            { class: 'dp-between' },
            h(
              'div',
              { class: 'dp-stack' },
              h(
                'div',
                { class: 'dp-row' },
                h('strong', { text: displayTitle }),
                badge(s.category || 'general', 'mono'),
                badge(s.provenance || 'user', 'info'),
                s.locked ? pillBadge('Locked', 'warn', { dot: false }) : null,
                ...(s.tags || []).slice(0, 4).map((t) => badge(`#${t}`)),
              ),
              h('p', { class: 'dp-muted dp-wrap-text', text: s.description || 'Reusable Markdown instruction skill.' }),
              h(
                'div',
                { class: 'dp-row' },
                h('code', { class: 'dp-mono dp-muted', text: pathHint }),
                h('span', { class: 'dp-muted tabular-nums', text: `Used ${fmtNum(s.usageCount || 0)}×` }),
                s.updatedAt ? h('span', { class: 'dp-muted tabular-nums', text: `Updated ${fmtRelative(s.updatedAt)}` }) : null,
              ),
            ),
            h(
              'div',
              { class: 'dp-row-actions' },
              enabledSwitch,
              lockedSwitch,
              button('Edit', () => openEditSkillDrawer(s), { size: 'sm', icon: 'edit' }),
              button(
                'Delete',
                async () => {
                  const ok = await confirmDialog({
                    title: `Delete ${displayTitle}`,
                    message: `Permanently delete skill "${displayTitle}" (${s.id})?`,
                    confirmLabel: 'Delete skill',
                    danger: true,
                  });
                  if (!ok) return;
                  const res = await act(ctx, ctx.api(`/api/skills/${encodeURIComponent(s.id)}`, { method: 'DELETE' }), `Deleted "${displayTitle}"`);
                  if (isActionOk(res)) await reload(true);
                },
                { size: 'sm', danger: true, icon: 'trash' },
              ),
            ),
          ),
        ),
      );
    }

    target.append(card({ title: 'Installed skills', subtitle: `${fmtNum(filtered.length)} shown` }, listEl));
  }

  function drawToolsetsPane(target, toolsets) {
    const filtered = toolsets.filter((t) => {
      if (!searchQuery) return true;
      const toolNames = (t.tools || []).map((x) => `${x.name} ${x.description || ''}`).join(' ');
      const hay = `${t.name || ''} ${t.label || ''} ${t.description || ''} ${toolNames}`.toLowerCase();
      return hay.includes(searchQuery);
    });

    if (!filtered.length) {
      target.append(
        emptyBox(
          toolsets.length ? 'No toolsets match your search.' : 'No runtime toolsets reported.',
          toolsets.length ? button('Clear search', clearFiltersAndFocus, { size: 'sm' }) : null,
        ),
      );
      return;
    }

    for (const ts of filtered) {
      const tools = Array.isArray(ts.tools) ? ts.tools : [];
      const stateBadge = ts.active
        ? pillBadge('Active', 'ok')
        : ts.configured
          ? pillBadge('Configured', 'info')
          : pillBadge('Inactive', 'neutral', { dot: false });

      target.append(
        card(
          {
            title: ts.label || ts.name,
            subtitle: ts.description || '',
            action: stateBadge,
          },
          ts.statusReason ? h('p', { class: 'dp-muted', text: ts.statusReason }) : null,
          Array.isArray(ts.requirements) && ts.requirements.length
            ? h(
                'div',
                { class: 'dp-row' },
                h('span', { class: 'dp-muted', text: 'Requirements:' }),
                ...ts.requirements.map((r) => badge(r, 'mono')),
              )
            : null,
          tools.length
            ? table(
                [
                  { label: 'Tool', render: (tool) => h('code', { class: 'dp-mono', text: tool.name }) },
                  { label: 'Scope', render: (tool) => badge(tool.scope || 'both', 'mono') },
                  { label: 'Description', render: (tool) => h('span', { class: 'dp-wrap-text', text: tool.description || '—' }) },
                ],
                tools,
              )
            : emptyBox('No individual tools exposed by this toolset.'),
        ),
      );
    }
  }

  function drawActivePane(target, data) {
    clear(target);
    if (activeTab === 'skills') {
      drawSkillsPane(target, listOf(data, 'skills'));
    } else {
      drawToolsetsPane(target, listOf(data, 'toolsets'));
    }
  }

  const filterBar = toolbar(
    tabsHost,
    h('label', { class: 'dp-search-box' }, icon('search', 16, 'dp-search-icon'), searchInput),
    statusSelect,
  );

  wrap.append(metricsHost, filterBar, resultsEl);
  container.append(
    pageHeader(
      'Skills & Toolsets',
      'Reusable Markdown instruction skills and active runtime toolsets',
      button('Refresh', () => reload(true), { ghost: true, icon: 'refresh' }),
      button('New skill', () => openCreateSkillDrawer(), { primary: true, icon: 'plus' }),
    ),
    wrap,
  );

  const fetchAll = async () => {
    const [skillsData, toolsetsRes] = await Promise.all([
      getOrThrow(ctx, '/api/skills'),
      ctx.api('/api/tools/toolsets'),
    ]);
    return {
      skills: listOf(skillsData, 'skills'),
      toolsets: toolsetsRes.ok ? listOf(toolsetsRes.data, 'toolsets') : [],
    };
  };

  const drawAll = (el, data) => {
    latestData = data;
    renderMetrics(data);
    renderTabs(data);
    drawActivePane(el, data);
  };

  async function reload(silent = false) {
    if (loader && typeof loader.refresh === 'function') {
      await loader.refresh(silent);
    } else {
      loader = await loadInto(resultsEl, fetchAll, drawAll);
    }
  }

  await reload(false);

  return () => {
    if (typeof applyFilter.cancel === 'function') applyFilter.cancel();
  };
}

export const render = mount;

import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, table, field, card, listOf, fmtNum } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const detail = h('div');
  const toolsets = h('div');
  const search = h('input', { type: 'search', class: 'dp-input', placeholder: 'Filter skills…', 'aria-label': 'Filter skills', autocomplete: 'off' });
  let all = [];
  let drawList = () => {};
  search.addEventListener('input', () => drawList());
  root.append(pageHeader('Skills', 'Reusable instructions and toolsets', search, button('Refresh', () => load())), body, detail, toolsets);

  function createForm() {
    const id = h('input', { type: 'text', class: 'dp-input', placeholder: 'skill-id', autocomplete: 'off' });
    const content = h('textarea', { class: 'dp-input dp-mono', rows: '4', placeholder: '# Skill instructions (markdown)' });
    const submit = async () => {
      if (!id.value.trim() || !content.value.trim()) { ctx.toast('Skill id and content are required', 'error'); return; }
      const r = await act(ctx, ctx.api('/api/skills', { method: 'POST', body: { id: id.value.trim(), content: content.value } }), 'Skill created');
      if (r.ok) load();
    };
    return h('form', { class: 'dp-card dp-form', onsubmit: (e) => { e.preventDefault(); submit(); } },
      h('h3', { class: 'dp-card-title', text: 'New skill' }), field('ID', id), field('Content', content),
      h('div', { class: 'dp-row' }, button('Create skill', submit, { primary: true })));
  }

  async function view(s) {
    const res = await ctx.api(`/api/skills/${encodeURIComponent(s.id)}`);
    if (!res.ok) { clear(detail).append(h('div', { class: 'dp-state dp-error', text: errMsg(res) })); return; }
    const d = res.data || {};
    const content = h('textarea', { class: 'dp-input dp-mono', rows: '10' });
    content.value = d.content || '';
    content.disabled = Boolean(d.locked);
    const save = async () => {
      const r = await act(ctx, ctx.api(`/api/skills/${encodeURIComponent(s.id)}/content`, { method: 'PUT', body: { content: content.value, actor: 'user' } }), 'Skill saved');
      if (r.ok) load();
    };
    clear(detail).append(card(`Skill: ${s.id}`, d.locked ? h('p', { class: 'dp-muted', text: 'Locked skills cannot be edited by the agent.' }) : null, content,
      h('div', { class: 'dp-row' }, button('Save', save, { primary: true }), button('Close', () => clear(detail)))));
  }

  async function loadToolsets() {
    clear(toolsets);
    const res = await ctx.api('/api/tools/toolsets');
    if (!res.ok) return;
    const sets = listOf(res.data, 'toolsets');
    toolsets.append(card('Toolsets', sets.length ? table([
      { label: 'Toolset', render: (t) => t.label || t.name },
      { label: 'Description', render: (t) => t.description },
      { label: 'State', render: (t) => badge(t.active ? 'active' : (t.configured ? 'configured' : 'inactive'), t.active ? 'ok' : '') },
    ], sets) : emptyState('No toolsets reported')));
  }

  async function load() {
    clear(detail);
    loadToolsets();
    await loadInto(body, () => getOrThrow(ctx, '/api/skills'), (el, data) => {
      all = listOf(data, 'skills');
      el.append(createForm());
      const listBox = h('div');
      el.append(listBox);
      drawList = () => {
        clear(listBox);
        const q = search.value.trim().toLowerCase();
        const items = all.filter((s) => !q || `${s.id} ${s.name || ''} ${s.category || ''} ${s.description || ''}`.toLowerCase().includes(q));
        if (!items.length) { listBox.append(emptyState(all.length ? 'No skills match your filter' : 'No skills installed')); return; }
        listBox.append(table([
          { label: 'Skill', render: (s) => h('div', null, h('div', { text: s.name || s.id }), h('div', { class: 'dp-field-hint', text: s.description || '' })) },
          { label: 'Category', render: (s) => s.category },
          { label: 'Source', render: (s) => s.provenance },
          { label: 'Uses', render: (s) => (s.usageCount !== undefined ? fmtNum(s.usageCount) : undefined) },
          {
            label: 'State',
            render: (s) => h('span', null, badge(s.enabled ? 'enabled' : 'disabled', s.enabled ? 'ok' : ''), ' ', s.locked ? badge('locked', 'warn') : null),
          },
          {
            label: 'Actions',
            render: (s) => h('div', { class: 'dp-row-actions' },
              button(s.enabled ? 'Disable' : 'Enable', async () => {
                const r = await act(ctx, ctx.api(`/api/skills/${encodeURIComponent(s.id)}/toggle`, { method: 'PUT', body: { enabled: !s.enabled } }));
                if (r.ok) load();
              }),
              button(s.locked ? 'Unlock' : 'Lock', async () => {
                const r = await act(ctx, ctx.api(`/api/skills/${encodeURIComponent(s.id)}/lock`, { method: 'PUT', body: { locked: !s.locked } }));
                if (r.ok) load();
              }),
              button('View', () => view(s)),
              button('Delete', async () => {
                if (!ctx.confirm(`Delete skill "${s.id}"?`)) return;
                const r = await act(ctx, ctx.api(`/api/skills/${encodeURIComponent(s.id)}`, { method: 'DELETE' }), 'Skill deleted');
                if (r.ok) load();
              }, { danger: true })),
          },
        ], items));
      };
      drawList();
    });
  }
  await load();
}

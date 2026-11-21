import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, table, field, card, listOf } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const detail = h('div');
  root.append(pageHeader('Profiles', 'Persona, model and tool presets', button('Refresh', () => load())), body, detail);

  function createForm() {
    const id = h('input', { type: 'text', class: 'dp-input', placeholder: 'profile-id', autocomplete: 'off' });
    const name = h('input', { type: 'text', class: 'dp-input', placeholder: 'Display name' });
    const submit = async () => {
      if (!id.value.trim()) { ctx.toast('Profile id is required', 'error'); return; }
      const res = await act(ctx, ctx.api('/api/profiles', { method: 'POST', body: { id: id.value.trim(), displayName: name.value.trim() || undefined } }), 'Profile created');
      if (res.ok) load();
    };
    return h('form', { class: 'dp-card dp-form', onsubmit: (e) => { e.preventDefault(); submit(); } },
      h('div', { class: 'dp-row dp-wrap' }, field('ID', id), field('Display name', name), button('Create profile', submit, { primary: true })));
  }

  async function edit(p) {
    clear(detail).append(loadingEl());
    const res = await ctx.api(`/api/profiles/${encodeURIComponent(p.id)}`);
    if (!res.ok) { clear(detail).append(h('div', { class: 'dp-state dp-error', text: errMsg(res) })); return; }
    const d = res.data || {};
    const model = h('input', { type: 'text', class: 'dp-input', autocomplete: 'off' });
    model.value = d.model || '';
    const desc = h('input', { type: 'text', class: 'dp-input' });
    desc.value = d.description || '';
    const soul = h('textarea', { class: 'dp-input dp-mono', rows: '6' });
    soul.value = d.soul || '';
    const save = async () => {
      const r = await act(ctx, ctx.api(`/api/profiles/${encodeURIComponent(p.id)}`, { method: 'PATCH', body: { model: model.value.trim() || null, description: desc.value, soul: soul.value || null } }), 'Profile saved');
      if (r.ok) load();
    };
    clear(detail).append(card(`Edit ${d.displayName || p.id}`,
      field('Model', model), field('Description', desc), field('Soul / system persona', soul),
      h('div', { class: 'dp-row' }, button('Save', save, { primary: true }), button('Close', () => clear(detail)))));
  }

  function loadingEl() { return h('div', { class: 'dp-state dp-loading', text: 'Loading…' }); }

  async function load() {
    clear(detail);
    await loadInto(body, async () => {
      const [list, active] = await Promise.all([getOrThrow(ctx, '/api/profiles'), ctx.api('/api/profiles/active')]);
      let activeId = '';
      if (active.ok && active.data) {
        const a = active.data;
        activeId = a.id || (typeof a.active === 'string' ? a.active : (a.active && a.active.id) || '');
      }
      return { profiles: listOf(list, 'profiles'), activeId };
    }, (el, { profiles, activeId }) => {
      el.append(createForm());
      if (!profiles.length) { el.append(emptyState('No profiles')); return; }
      el.append(table([
        { label: 'Profile', render: (p) => h('span', null, p.displayName || p.id, ' ', p.id === activeId ? badge('active', 'ok') : null, p.isDefault ? badge('default') : null) },
        { label: 'Model', render: (p) => p.model },
        { label: 'Description', render: (p) => p.description },
        {
          label: 'Actions',
          render: (p) => h('div', { class: 'dp-row-actions' },
            p.id === activeId ? null : button('Activate', async () => {
              const r = await act(ctx, ctx.api('/api/profiles/active', { method: 'POST', body: { id: p.id } }), `${p.id} activated`);
              if (r.ok) load();
            }),
            button('Edit', () => edit(p)),
            button('Export', async () => {
              const r = await ctx.api(`/api/profiles/${encodeURIComponent(p.id)}/export`);
              if (!r.ok) { ctx.toast(errMsg(r), 'error'); return; }
              ctx.download(`profile-${p.id}.json`, JSON.stringify(r.data, null, 2));
            }),
            p.isDefault ? null : button('Delete', async () => {
              if (!ctx.confirm(`Delete profile "${p.id}"?`)) return;
              const r = await act(ctx, ctx.api(`/api/profiles/${encodeURIComponent(p.id)}`, { method: 'DELETE' }), 'Profile deleted');
              if (r.ok) load();
            }, { danger: true })),
        },
      ], profiles));
    });
  }
  await load();
}

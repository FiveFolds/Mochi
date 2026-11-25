import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, pillBadge, icon, act, field, card, listOf } from './_ui.js';

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const createSlot = h('div');
  const body = h('div', { class: 'dp-section' });
  const detail = h('div');
  wrap.append(createSlot, body, detail);
  root.append(pageHeader('Personas & Profiles', 'Agent identities, system prompts, and isolated runtime profiles', button('Create Profile', () => { createSlot.firstChild ? clear(createSlot) : createSlot.append(createForm()); }, { primary: true, icon: 'add' })), wrap);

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
      if (!profiles.length) { el.append(emptyState('No profiles')); return; }
      const grid = h('section', { class: 'dp-grid-3', 'aria-label': 'Runtime profiles' });
      for (const p of profiles) {
        const active = p.id === activeId;
        grid.append(h('article', { class: `dp-card dp-card-flex${active ? ' dp-card-active' : ''}` },
          h('div', { class: 'dp-kv-list' },
            h('header', { class: 'dp-card-header' }, h('h2', { class: 'dp-card-title', text: p.displayName || p.id }),
              active ? pillBadge('Active', 'ok') : pillBadge('Standby', 'neutral', { dot: false })),
            h('p', { class: 'dp-muted', text: p.description || 'General-purpose operator profile' }),
            h('code', { class: 'dp-mono', text: `Model: ${p.model || 'default'}` })),
          h('footer', { class: 'dp-card-footer' },
            h('span', { class: 'dp-mono dp-muted', text: p.soulBytes ? `${(p.soulBytes / 1024).toFixed(1)} KB persona` : p.id }),
            h('div', { class: 'dp-row-actions' },
              active ? h('button', { type: 'button', class: 'dp-action-link', onclick: () => edit(p), text: 'Edit Persona' })
                : h('button', { type: 'button', class: 'dp-action-link', text: 'Switch Profile', onclick: async () => {
                    const r = await act(ctx, ctx.api('/api/profiles/active', { method: 'POST', body: { id: p.id } }), `${p.id} activated`);
                    if (r.ok) load();
                  } }),
              h('button', { type: 'button', class: 'dp-action-link', style: 'color:var(--on-surface-variant)', text: 'Edit', onclick: () => edit(p) }),
              h('button', { type: 'button', class: 'dp-action-link', style: 'color:var(--on-surface-variant)', text: 'Export', onclick: async () => {
                const r = await ctx.api(`/api/profiles/${encodeURIComponent(p.id)}/export`);
                if (!r.ok) { ctx.toast(errMsg(r), 'error'); return; }
                ctx.download(`profile-${p.id}.json`, JSON.stringify(r.data, null, 2));
              } }),
              p.isDefault ? null : h('button', { type: 'button', class: 'dp-action-link', style: 'color:var(--on-error-container)', text: 'Delete', onclick: async () => {
                if (!ctx.confirm(`Delete profile "${p.id}"?`)) return;
                const r = await act(ctx, ctx.api(`/api/profiles/${encodeURIComponent(p.id)}`, { method: 'DELETE' }), 'Profile deleted');
                if (r.ok) load();
              } })))));
      }
      el.append(grid);
      const activeProfile = profiles.find((p) => p.id === activeId) || profiles[0];
      if (activeProfile) {
        const sizeLabel = h('span', { class: 'dp-mono dp-muted', text: activeProfile.displayName || activeProfile.id });
        const soul = h('textarea', { class: 'dp-input dp-mono', rows: '8', 'aria-label': 'Persona markdown editor' });
        ctx.api(`/api/profiles/${encodeURIComponent(activeProfile.id)}`).then((r) => {
          if (r.ok && r.data) {
            const txt = r.data.soul || '';
            soul.value = txt;
            const kb = (new TextEncoder().encode(txt).length / 1024).toFixed(1);
            sizeLabel.textContent = txt ? `${kb} KB` : (activeProfile.displayName || activeProfile.id);
          }
        });
        const save = async () => {
          const r = await act(ctx, ctx.api(`/api/profiles/${encodeURIComponent(activeProfile.id)}`, { method: 'PATCH', body: { soul: soul.value || null } }), 'Persona saved');
          if (r.ok) load();
        };
        el.append(h('section', { class: 'dp-card', 'aria-label': 'Active persona markdown' },
          h('div', { class: 'dp-card-header', style: 'margin-bottom:14px' },
            h('div', { class: 'dp-row', style: 'margin:0;align-items:center' }, icon('article', 18, 'dp-text-warn'), h('h2', { class: 'dp-card-title', style: 'margin:0', text: 'persona.md' }), sizeLabel),
            button('Save Persona', save)),
          soul));
      }
    });
  }
  await load();
}

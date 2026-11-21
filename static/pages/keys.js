import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, field } from './_ui.js';

const REVEAL_MS = 15000;

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const revealTimers = new Set();
  const category = h('select', { class: 'dp-input' }, h('option', { value: '', text: 'All categories' }));
  const showAdvanced = h('input', { type: 'checkbox' });
  category.addEventListener('change', () => load());
  showAdvanced.addEventListener('change', () => load());
  root.append(pageHeader('API Keys', 'Secrets are masked; reveal is explicit, rate-limited and audited',
    field('Category', category), h('label', { class: 'dp-inline' }, showAdvanced, ' Advanced'),
    button('Refresh', () => load())), body);

  function addForm(container) {
    const key = h('input', { type: 'text', class: 'dp-input', placeholder: 'ENV_KEY_NAME', autocomplete: 'off' });
    const value = h('input', { type: 'password', class: 'dp-input', placeholder: 'value', autocomplete: 'new-password' });
    const submit = async () => {
      const k = key.value.trim();
      if (!k || !value.value) { ctx.toast('Key name and value are required', 'error'); return; }
      const res = await act(ctx, ctx.api('/api/env', { method: 'PUT', body: { key: k, value: value.value, advanced: showAdvanced.checked || undefined } }), `${k} saved`);
      value.value = '';
      if (res.ok) { key.value = ''; load(); }
    };
    container.append(h('form', { class: 'dp-row dp-add-form', onsubmit: (e) => { e.preventDefault(); submit(); } },
      key, value, button('Add / update', submit, { primary: true })));
  }

  function row(entry) {
    const display = h('span', { class: 'dp-mono dp-secret', text: entry.isSet ? (entry.isPassword ? (entry.maskedPreview || '••••••••') : (entry.value ?? entry.maskedPreview ?? '')) : 'not set' });
    const edit = h('input', { type: 'password', class: 'dp-input dp-inline-input', placeholder: 'new value', autocomplete: 'new-password' });
    const actions = h('div', { class: 'dp-row-actions' });
    const k = entry.key;
    const save = async () => {
      if (!edit.value) return;
      const res = await act(ctx, ctx.api('/api/env', { method: 'PUT', body: { key: k, value: edit.value, advanced: entry.advanced || undefined } }), `${k} saved`);
      edit.value = '';
      if (res.ok) load();
    };
    edit.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    actions.append(edit, button('Save', save));
    if (entry.isSet && entry.isPassword) {
      const revealBtn = button('Reveal', async () => {
        const res = await ctx.api('/api/env/reveal', { method: 'POST', body: { key: k } });
        if (!res.ok) { ctx.toast(res.status === 429 ? 'Reveal rate limit reached; try again shortly' : errMsg(res), 'error'); return; }
        display.textContent = String(res.data && res.data.value);
        const t = setTimeout(() => { revealTimers.delete(t); display.textContent = entry.maskedPreview || '••••••••'; }, REVEAL_MS);
        revealTimers.add(t);
      });
      actions.append(revealBtn);
    }
    if (entry.isSet) {
      actions.append(button('Delete', async () => {
        if (!ctx.confirm(`Delete ${k}?`)) return;
        const res = await act(ctx, ctx.api('/api/env', { method: 'DELETE', body: { key: k } }), `${k} deleted`);
        if (res.ok) load();
      }, { danger: true }));
    }
    const provider = providerFromKey(k);
    if (provider && entry.isSet) {
      actions.append(button('Validate', async () => {
        const res = await ctx.api('/api/providers/validate', { method: 'POST', body: { provider } });
        if (!res.ok) { ctx.toast(errMsg(res, 'Validation failed'), 'error'); return; }
        const d = res.data || {};
        ctx.toast(d.valid ? `${k}: valid` : `${k}: ${d.error || d.note || 'invalid'}`, d.valid ? 'success' : 'error');
      }));
    }
    return h('tr', null,
      h('td', null, h('div', { class: 'dp-mono', text: k }), h('div', { class: 'dp-field-hint', text: entry.description || '' })),
      h('td', null, badge(entry.category || 'custom'), entry.restartRequired ? badge('restart', 'warn') : null, entry.advanced ? badge('advanced') : null),
      h('td', null, display),
      h('td', null, actions));
  }

  function providerFromKey(k) {
    const m = /^(?:OPENAI_|BUILDER_)?(?:([A-Z]+)_)?API_KEY$/.exec(k);
    if (!m) return '';
    const role = (m[1] || 'chat').toLowerCase();
    return ['chat', 'fast', 'worker', 'summary', 'learning', 'review', 'embedding'].includes(role) ? role : '';
  }

  async function load() {
    for (const t of revealTimers) clearTimeout(t);
    revealTimers.clear();
    const q = new URLSearchParams();
    if (category.value) q.set('category', category.value);
    if (showAdvanced.checked) q.set('advanced', 'true');
    const qs = q.toString();
    await loadInto(body, () => getOrThrow(ctx, `/api/env${qs ? '?' + qs : ''}`), (el, data) => {
      const keys = Array.isArray(data && data.keys) ? data.keys : [];
      if (data && data.usingOverlay) el.append(h('div', { class: 'dp-notice', text: 'Config directory is read-only; values are saved to the data-dir overlay.' }));
      addForm(el);
      if (!keys.length) { el.append(emptyState('No environment keys')); return; }
      // Populate category filter once.
      if (category.children.length <= 1) {
        for (const c of [...new Set(keys.map((k) => k.category).filter(Boolean))].sort()) category.append(h('option', { value: c, text: c }));
      }
      const tbody = h('tbody');
      for (const k of keys) tbody.append(row(k));
      el.append(h('div', { class: 'dp-table-wrap' }, h('table', { class: 'dp-table' },
        h('thead', null, h('tr', null, ['Key', 'Type', 'Value', 'Actions'].map((t) => h('th', { text: t })))), tbody)));
    });
  }
  await load();
  return () => { for (const t of revealTimers) clearTimeout(t); revealTimers.clear(); };
}

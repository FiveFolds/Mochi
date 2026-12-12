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
  field,
} from './_ui.js';

const REVEAL_MS = 15000;

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const body = h('div', { class: 'dp-section' });
  const addSlot = h('div');
  const revealTimers = new Set();
  const category = h('select', { class: 'dp-input' }, h('option', { value: '', text: 'All categories' }));
  const search = h('input', {
    type: 'search',
    class: 'dp-search-input',
    placeholder: 'Search environment keys...',
    'aria-label': 'Search environment keys',
    autocomplete: 'off',
  });
  const showAdvanced = h('input', { type: 'checkbox' });
  let addOpen = false;
  let drawTable = () => {};

  category.addEventListener('change', () => load());
  showAdvanced.addEventListener('change', () => load());
  search.addEventListener('input', () => drawTable());

  const toolbar = h(
    'div',
    { class: 'dp-row dp-between', style: 'align-items:flex-end;gap:14px' },
    h(
      'div',
      { class: 'dp-row', style: 'margin:0;align-items:flex-end;gap:12px' },
      field('Category', category),
      h('label', { class: 'dp-search-box', style: 'margin-bottom:12px' }, icon('search', 16, 'dp-search-icon'), search),
    ),
    h('label', { class: 'dp-inline', style: 'margin-bottom:16px;cursor:pointer' }, showAdvanced, h('span', { text: 'Include .env.advanced' })),
  );
  toolbar.querySelectorAll('.dp-field').forEach((f) => {
    f.style.minWidth = '160px';
  });

  const providerHub = h('div', { class: 'keys-provider-hub' });
  wrap.append(providerHub, toolbar, addSlot, body);
  root.append(
    pageHeader(
      'Providers & API Keys',
      'Switch between 37+ AI providers or manage audited .env credentials (values masked at rest)',
      button('Open Setup Wizard', () => {
        window.location.hash = '#setup';
      }),
      button('Add / Update Key', () => {
        addOpen = !addOpen;
        renderAddForm();
      }, { primary: true, icon: 'add' }),
      button('Refresh', () => load(), { icon: 'refresh' }),
    ),
    wrap,
  );

  async function renderProviderHub() {
    clear(providerHub);
    const res = await ctx.api('/api/providers/catalog').catch(() => ({ ok: false }));
    if (!res.ok || !res.data || !Array.isArray(res.data.providers)) {
      providerHub.hidden = true;
      return;
    }
    providerHub.hidden = false;
    const { providers, detectedProviderId, currentBaseUrl, configured } = res.data;
    const current = providers.find((p) => p.id === detectedProviderId);
    providerHub.append(
      h('div', null,
        h('div', { class: 'dp-row', style: 'margin:0 0 2px;gap:8px;align-items:center' },
          h('strong', { text: current ? `Active Provider: ${current.name}` : 'Active AI Provider' }),
          pillBadge(configured ? 'Configured' : 'Needs Setup', configured ? 'ok' : 'warn'),
        ),
        h('div', { class: 'dp-mono dp-muted', style: 'font-size:12px', text: currentBaseUrl || 'No base URL configured yet' }),
      ),
      h('div', { class: 'dp-row', style: 'margin:0;gap:8px' },
        button(`Browse ${providers.length} Providers`, () => {
          window.location.hash = '#setup';
        }, { primary: !configured, size: 'sm' }),
      ),
    );
  }
  void renderProviderHub();

  function renderAddForm() {
    clear(addSlot);
    if (!addOpen) return;
    const key = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'ENV_KEY_NAME', autocomplete: 'off' });
    const value = h('input', { type: 'password', class: 'dp-input dp-mono', placeholder: 'secret value', autocomplete: 'new-password' });
    const submit = async () => {
      const k = key.value.trim();
      if (!k || !value.value) {
        ctx.toast('Key name and value are required', 'error');
        return;
      }
      const res = await act(
        ctx,
        ctx.api('/api/env', { method: 'PUT', body: { key: k, value: value.value, advanced: showAdvanced.checked || undefined } }),
        `${k} saved`,
      );
      value.value = '';
      if (res.ok) {
        addOpen = false;
        clear(addSlot);
        load();
      }
    };
    addSlot.append(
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
          h('h3', { class: 'dp-card-title', style: 'margin:0', text: 'Set Environment Key' }),
          button('Close', () => { addOpen = false; clear(addSlot); }, { size: 'sm' })),
        h('div', { class: 'dp-grid-2' }, field('Key Name', key), field('Value', value)),
        h('div', { class: 'dp-row' }, button('Save key', submit, { primary: true })),
      ),
    );
  }

  function providerFromKey(k) {
    if (k === 'GEMINI_VIDEO_KEY') return 'gemini_video';
    if (k === 'XAI_API_KEY') return 'xai_voice';
    if (k.startsWith('BUILDER_') && k.endsWith('_API_KEY')) return 'builder';
    const m = /^(?:OPENAI_)?(?:([A-Z]+)_)?API_KEY$/.exec(k);
    if (!m) return '';
    const role = (m[1] || 'chat').toLowerCase();
    return ['chat', 'fast', 'worker', 'summary', 'learning', 'review', 'embedding', 'live', 'transcription', 'speech'].includes(role) ? role : '';
  }

  function row(entry) {
    const maskedText = entry.isSet
      ? entry.isPassword
        ? entry.maskedPreview || '••••••••'
        : entry.value ?? entry.maskedPreview ?? ''
      : 'not set';
    const display = h('span', { class: 'dp-mono dp-secret', text: maskedText });
    const edit = h('input', {
      type: 'password',
      class: 'dp-input dp-inline-input dp-mono',
      placeholder: 'new value',
      autocomplete: 'new-password',
    });
    const actions = h('div', { class: 'dp-row-actions' });
    const k = entry.key;

    const save = async () => {
      if (!edit.value) return;
      const res = await act(
        ctx,
        ctx.api('/api/env', { method: 'PUT', body: { key: k, value: edit.value, advanced: entry.advanced || undefined } }),
        `${k} saved`,
      );
      edit.value = '';
      if (res.ok) load();
    };
    edit.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        save();
      }
    });
    actions.append(edit, button('Save', save, { size: 'sm' }));

    if (entry.isSet && entry.isPassword) {
      actions.append(
        button(
          'Reveal',
          async () => {
            const res = await ctx.api('/api/env/reveal', { method: 'POST', body: { key: k } });
            if (!res.ok) {
              ctx.toast(res.status === 429 ? 'Reveal rate limit reached; try again shortly' : errMsg(res), 'error');
              return;
            }
            display.textContent = String(res.data && res.data.value);
            const t = setTimeout(() => {
              revealTimers.delete(t);
              display.textContent = entry.maskedPreview || '••••••••';
            }, REVEAL_MS);
            revealTimers.add(t);
          },
          { size: 'sm' },
        ),
      );
    }

    const provider = providerFromKey(k);
    if (provider && entry.isSet) {
      actions.append(
        button(
          'Validate',
          async () => {
            const res = await ctx.api('/api/providers/validate', { method: 'POST', body: { provider } });
            if (!res.ok) {
              ctx.toast(errMsg(res, 'Validation failed'), 'error');
              return;
            }
            const d = res.data || {};
            ctx.toast(d.valid ? `${k}: valid` : `${k}: ${d.error || d.note || 'invalid'}`, d.valid ? 'success' : 'error');
          },
          { size: 'sm' },
        ),
      );
    }

    if (entry.isSet) {
      actions.append(
        button(
          'Delete',
          async () => {
            if (!ctx.confirm(`Delete ${k}?`)) return;
            const res = await act(ctx, ctx.api('/api/env', { method: 'DELETE', body: { key: k } }), `${k} deleted`);
            if (res.ok) load();
          },
          { danger: true, size: 'sm' },
        ),
      );
    }

    return h(
      'tr',
      null,
      h('td', null, h('div', { class: 'dp-mono', text: k }), entry.description ? h('div', { class: 'dp-field-hint', text: entry.description }) : null),
      h('td', null,
        h('div', { class: 'dp-row', style: 'margin:0;gap:4px' },
          h('span', { class: 'dp-chip', text: entry.category || 'custom' }),
          entry.restartRequired ? pillBadge('Restart', 'warn', { dot: false }) : null,
          entry.advanced ? pillBadge('Advanced', 'neutral', { dot: false }) : null)),
      h('td', null, display),
      h('td', null, actions),
    );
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
      if (category.children.length <= 1) {
        for (const c of [...new Set(keys.map((k) => k.category).filter(Boolean))].sort()) {
          category.append(h('option', { value: c, text: c }));
        }
      }

      const tableSlot = h('div');
      if (data && data.usingOverlay) {
        el.append(h('div', { class: 'dp-notice', text: 'Config directory is read-only; values are saved to the data-dir overlay.' }));
      }
      el.append(tableSlot);

      drawTable = () => {
        clear(tableSlot);
        const needle = search.value.trim().toLowerCase();
        const filtered = keys.filter((k) => !needle || `${k.key} ${k.category || ''} ${k.description || ''}`.toLowerCase().includes(needle));
        if (!filtered.length) {
          tableSlot.append(emptyBox(keys.length ? 'No environment keys match your filter' : 'No environment keys'));
          return;
        }
        const tbody = h('tbody');
        for (const k of filtered) tbody.append(row(k));
        tableSlot.append(
          h(
            'div',
            { class: 'dp-table-wrap' },
            h('table', { class: 'dp-table' },
              h('thead', null, h('tr', null, ['Key', 'Scope', 'Value', 'Actions'].map((t) => h('th', { text: t })))),
              tbody),
          ),
        );
      };

      drawTable();
    });
  }

  await load();
  return () => {
    for (const t of revealTimers) clearTimeout(t);
    revealTimers.clear();
  };
}

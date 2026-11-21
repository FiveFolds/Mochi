import { h, clear, pageHeader, loadInto, errMsg, emptyState, button, badge, field, card, table, act } from './_ui.js';

function getPath(obj, path) {
  return String(path).split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

function setPath(obj, path, value) {
  const parts = String(path).split('.');
  let cur = obj;
  parts.slice(0, -1).forEach((k) => {
    if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  });
  cur[parts[parts.length - 1]] = value;
}

/** Build an input for a schema field. Returns { el, read() } where read() yields the typed value or throws. */
function buildInput(f, value) {
  const v = value === undefined ? f.defaultValue : value;
  switch (f.type) {
    case 'boolean': {
      const el = h('input', { type: 'checkbox', checked: Boolean(v) });
      return { el, read: () => Boolean(el.checked) };
    }
    case 'enum':
    case 'select': {
      const el = h('select', { class: 'dp-input' }, (f.options || []).map((o) => h('option', { value: o, text: o || '(default)' })));
      el.value = String(v ?? '');
      return { el, read: () => el.value };
    }
    case 'integer':
    case 'number': {
      const el = h('input', {
        type: 'number',
        class: 'dp-input',
        min: f.min,
        max: f.max,
        step: f.valueType === 'integer' || f.type === 'integer' ? '1' : 'any',
        value: v ?? '',
      });
      return {
        el,
        read: () => {
          const n = Number(el.value);
          if (el.value === '' || !Number.isFinite(n)) throw new Error(`${f.label}: enter a valid number`);
          return n;
        },
      };
    }
    case 'string[]':
    case 'list': {
      if (f.valueType === 'record') {
        const el = h('textarea', { class: 'dp-input dp-mono', rows: '3', placeholder: '{"key": "value"}' });
        el.value = JSON.stringify(v && typeof v === 'object' && !Array.isArray(v) ? v : {}, null, 2);
        return {
          el,
          read: () => {
            try {
              const parsed = JSON.parse(el.value || '{}');
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
              return parsed;
            } catch {
              throw new Error(`${f.label}: must be a JSON object`);
            }
          },
        };
      }
      const el = h('textarea', { class: 'dp-input', rows: '2', placeholder: 'one per line' });
      el.value = Array.isArray(v) ? v.join('\n') : '';
      return { el, read: () => el.value.split('\n').map((s) => s.trim()).filter(Boolean) };
    }
    case 'record': {
      const el = h('textarea', { class: 'dp-input dp-mono', rows: '3', placeholder: '{"key": "value"}' });
      el.value = JSON.stringify(v && typeof v === 'object' ? v : {}, null, 2);
      return {
        el,
        read: () => {
          try {
            const parsed = JSON.parse(el.value || '{}');
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
            return parsed;
          } catch {
            throw new Error(`${f.label}: must be a JSON object`);
          }
        },
      };
    }
    default: {
      const long = (f.maxBytes || 0) > 1024;
      const el = long
        ? h('textarea', { class: 'dp-input', rows: '3' })
        : h('input', { type: 'text', class: 'dp-input', autocomplete: 'off' });
      el.value = v === undefined || v === null ? '' : String(v);
      return { el, read: () => el.value };
    }
  }
}

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const notice = h('div', { class: 'dp-notice', hidden: true, role: 'status' });
  const search = h('input', {
    type: 'search',
    class: 'dp-input',
    placeholder: 'Filter settings…',
    'aria-label': 'Filter settings',
    autocomplete: 'off',
  });
  let viewMode = 'form'; // 'form' | 'raw' | 'diff'

  root.append(pageHeader('Config', 'Schema-driven runtime configuration (Form, Raw JSON & Diff viewer)', search, button('Reload', () => load())), notice, body);

  async function load() {
    await loadInto(
      body,
      async () => {
        const [schema, cfg, raw] = await Promise.all([
          ctx.api('/api/config/schema'),
          ctx.api('/api/config'),
          ctx.api('/api/config/raw'),
        ]);
        if (!schema.ok) throw new Error(errMsg(schema, 'Failed to load config schema'));
        if (!cfg.ok) throw new Error(errMsg(cfg, 'Failed to load config'));
        return {
          schema: schema.data || {},
          config: (cfg.data && cfg.data.config) || {},
          rawText: raw.ok && raw.data ? String(raw.data.content || raw.data.raw || JSON.stringify(cfg.data?.config ?? {}, null, 2)) : '',
        };
      },
      (el, { schema, config, rawText }) => {
        const fields = Array.isArray(schema.fields) ? schema.fields : [];
        const categories = Array.isArray(schema.categoryMeta)
          ? schema.categoryMeta
          : Array.isArray(schema.categories)
          ? schema.categories
          : [];
        if (!fields.length) {
          el.append(emptyState('No configurable fields'));
          return;
        }
        const catList = categories.map((c) => (typeof c === 'string' ? { id: c, label: c } : c));
        for (const f of fields) if (!catList.some((c) => c.id === f.category)) catList.push({ id: f.category, label: f.category });

        let active = catList[0].id;
        const inputs = new Map();
        const modeBar = h('div', { class: 'dp-row dp-between', style: 'margin-bottom:10px;' });
        const tabs = h('div', { class: 'dp-tabs', role: 'tablist' });
        const form = h('form', { class: 'dp-form', novalidate: true });
        const rawPane = h('div', { hidden: true });
        const diffPane = h('div', { hidden: true });

        for (const f of fields) {
          const path = f.path || `${f.category}.${f.key}`;
          const current = getPath(config, path);
          const inp = buildInput(f, current);
          const defJson = JSON.stringify(f.type === 'boolean' ? Boolean(f.defaultValue) : f.defaultValue);
          const initJson = JSON.stringify(f.type === 'boolean' ? Boolean(current ?? f.defaultValue) : current ?? f.defaultValue);
          inputs.set(path, { f, read: inp.read, el: inp.el, initial: initJson, defaultJson: defJson });
        }

        function drawModeBar() {
          clear(modeBar);
          const modeBtns = h(
            'div',
            { class: 'dp-tabs', style: 'border-bottom:none;margin:0;' },
            ['form', 'raw', 'diff'].map((m) =>
              h('button', {
                type: 'button',
                class: `dp-tab${viewMode === m ? ' active' : ''}`,
                onclick: () => {
                  viewMode = m;
                  drawModeBar();
                  updatePanes();
                },
                text: m === 'form' ? 'Form Editor' : m === 'raw' ? 'Raw JSON Editor' : 'Diff vs Defaults',
              }),
            ),
          );
          const resetCatBtn = button('Reset category to defaults', async () => {
            if (!ctx.confirm(`Reset all "${active}" settings to their default values?`)) return;
            const r = await act(ctx, ctx.api('/api/config/reset', { method: 'POST', body: { category: active } }), `Reset ${active} to defaults`);
            if (r.ok) load();
          });
          modeBar.append(modeBtns, resetCatBtn);
        }

        function drawTabs() {
          clear(tabs);
          for (const c of catList) {
            tabs.append(
              h('button', {
                type: 'button',
                role: 'tab',
                class: `dp-tab${c.id === active ? ' active' : ''}`,
                'aria-selected': c.id === active ? 'true' : 'false',
                onclick: () => {
                  active = c.id;
                  drawTabs();
                  drawFields();
                },
                text: c.label || c.id,
              }),
            );
          }
        }

        function drawFields() {
          clear(form);
          const q = search.value.trim().toLowerCase();
          const meta = catList.find((c) => c.id === active);
          if (!q && meta && meta.description) form.append(h('p', { class: 'dp-muted', text: meta.description }));
          const list = fields.filter((f) => {
            if (q) {
              return `${f.path || ''} ${f.key || ''} ${f.label || ''} ${f.description || ''} ${f.envVar || ''}`.toLowerCase().includes(q);
            }
            return f.category === active;
          });
          if (!list.length) {
            form.append(emptyState(q ? 'No settings match your search filter' : 'No fields in this category'));
            return;
          }
          for (const f of list) {
            const path = f.path || `${f.category}.${f.key}`;
            const entry = inputs.get(path);
            const isBool = f.type === 'boolean';
            const labelRow = h(
              'span',
              { class: 'dp-field-label' },
              f.label || f.key,
              ' ',
              f.envVar ? h('code', { class: 'dp-mono dp-muted', style: 'font-size:11px;', text: f.envVar }) : null,
              ' ',
              f.restartRequired ? badge('restart required', 'warn') : badge('hot-reload', 'ok'),
            );
            const reset = h('button', {
              type: 'button',
              class: 'dp-link',
              text: 'Reset to default',
              title: 'Restore default value',
              onclick: () => {
                const fresh = buildInput(f, f.defaultValue);
                if (isBool) entry.el.checked = Boolean(f.defaultValue);
                else entry.el.value = fresh.el.value;
              },
            });
            form.append(
              h(
                'div',
                { class: `dp-field${isBool ? ' dp-field-inline' : ''}` },
                labelRow,
                entry.el,
                h('span', { class: 'dp-field-hint' }, f.description || '', ' ', reset),
              ),
            );
          }
        }

        function drawRawPane() {
          clear(rawPane);
          const editor = h('textarea', {
            class: 'dp-input dp-mono',
            rows: '18',
            style: 'width:100%;font-size:12.5px;line-height:1.5;',
          });
          editor.value = rawText || JSON.stringify(config, null, 2);
          const saveRaw = async () => {
            const r = await act(ctx, ctx.api('/api/config/raw', { method: 'PUT', body: { content: editor.value } }), 'Raw configuration saved');
            if (r.ok) load();
          };
          rawPane.append(
            card(
              'Raw Configuration JSON',
              h('p', { class: 'dp-muted', text: 'Edit full dashboard-config.json directly. Schema and secret guards run before saving.' }),
              editor,
              h('div', { class: 'dp-row', style: 'margin-top:10px;' }, button('Save raw JSON', saveRaw, { primary: true })),
            ),
          );
        }

        function drawDiffPane() {
          clear(diffPane);
          const diffs = [];
          for (const [path, e] of inputs) {
            let currentJson = e.initial;
            try {
              currentJson = JSON.stringify(e.read());
            } catch {
              /* use initial */
            }
            if (currentJson !== e.defaultJson || currentJson !== e.initial) {
              diffs.push({
                path,
                label: e.f.label || e.f.key,
                defaultVal: e.defaultJson,
                savedVal: e.initial,
                currentVal: currentJson,
                unsaved: currentJson !== e.initial,
              });
            }
          }
          diffPane.append(
            card(
              `Modified & Overridden Settings (${diffs.length})`,
              diffs.length
                ? table(
                    [
                      { label: 'Setting', render: (d) => h('div', null, h('strong', { text: d.label }), ' ', h('code', { class: 'dp-mono dp-muted', text: d.path })) },
                      { label: 'Default', render: (d) => h('code', { class: 'dp-mono', text: d.defaultVal }) },
                      { label: 'Saved', render: (d) => h('code', { class: 'dp-mono', text: d.savedVal }) },
                      { label: 'Pending Form Value', render: (d) => h('code', { class: 'dp-mono', text: d.currentVal }) },
                      { label: 'State', render: (d) => (d.unsaved ? badge('unsaved change', 'warn') : badge('overridden', 'ok')) },
                    ],
                    diffs,
                  )
                : emptyState('All settings currently match built-in defaults.'),
            ),
          );
        }

        function updatePanes() {
          const isForm = viewMode === 'form';
          tabs.hidden = !isForm;
          form.hidden = !isForm;
          actions.hidden = !isForm;
          rawPane.hidden = viewMode !== 'raw';
          diffPane.hidden = viewMode !== 'diff';
          if (viewMode === 'raw') drawRawPane();
          if (viewMode === 'diff') drawDiffPane();
        }

        async function save() {
          const patch = {};
          const changed = [];
          try {
            for (const [path, e] of inputs) {
              const val = e.read();
              if (JSON.stringify(val) !== e.initial) {
                setPath(patch, path, val);
                changed.push([path, val]);
              }
            }
          } catch (err) {
            ctx.toast(err.message, 'error');
            return;
          }
          if (!changed.length) {
            ctx.toast('No changes to save', 'info');
            return;
          }
          const res = await act(ctx, ctx.api('/api/config', { method: 'PUT', body: patch }), 'Configuration saved');
          if (res.ok) {
            for (const [path, val] of changed) inputs.get(path).initial = JSON.stringify(val);
            const rr = res.data && Array.isArray(res.data.restartRequired) ? res.data.restartRequired : [];
            notice.hidden = !rr.length;
            notice.textContent = rr.length ? `Restart required for: ${rr.join(', ')}` : '';
          }
        }

        search.oninput = () => {
          if (viewMode !== 'form') {
            viewMode = 'form';
            drawModeBar();
            updatePanes();
          }
          drawFields();
        };

        form.addEventListener('submit', (e) => {
          e.preventDefault();
          save();
        });
        const actions = h(
          'div',
          { class: 'dp-row' },
          button('Save changes', save, { primary: true }),
          button('View diff', () => {
            viewMode = 'diff';
            drawModeBar();
            updatePanes();
          }),
        );
        el.append(modeBar, tabs, form, actions, rawPane, diffPane);
        drawModeBar();
        drawTabs();
        drawFields();
      },
    );
  }
  await load();
}

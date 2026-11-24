import {
  h,
  clear,
  pageHeader,
  loadInto,
  errMsg,
  emptyBox,
  button,
  badge,
  pillBadge,
  segmentedTabs,
  icon,
  table,
  card,
  act,
} from './_ui.js';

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
      const el = h('select', { class: 'dp-input dp-mono' }, (f.options || []).map((o) => h('option', { value: o, text: o || '(default)' })));
      el.value = String(v ?? '');
      return { el, read: () => el.value };
    }
    case 'integer':
    case 'number': {
      const el = h('input', {
        type: 'number',
        class: 'dp-input dp-mono',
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
      const el = h('textarea', { class: 'dp-input dp-mono', rows: '2', placeholder: 'one per line' });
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
        ? h('textarea', { class: 'dp-input', rows: '2' })
        : h('input', { type: 'text', class: 'dp-input dp-mono', autocomplete: 'off' });
      el.value = v === undefined || v === null ? '' : String(v);
      return { el, read: () => el.value };
    }
  }
}

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body dp-body-narrow' });
  const body = h('div', { class: 'dp-section' });
  const notice = h('div', { class: 'dp-notice', hidden: true, role: 'status' });
  const search = h('input', {
    type: 'search',
    class: 'dp-search-input',
    placeholder: 'Filter settings...',
    'aria-label': 'Filter settings',
    autocomplete: 'off',
  });
  const mobileSearch = h('input', {
    type: 'search',
    class: 'dp-search-input',
    placeholder: 'Filter settings...',
    'aria-label': 'Filter settings mobile',
    autocomplete: 'off',
  });
  let viewMode = 'form';
  let activeCategory = 'general';
  let resetHandler = () => {};

  const searchBox = h('label', { class: 'dp-search-box' }, icon('search', 16, 'dp-search-icon'), search);
  const mobileSearchBox = h('label', { class: 'dp-search-box dp-mobile-only', style: 'width:100%' }, icon('search', 16, 'dp-search-icon'), mobileSearch);

  wrap.append(notice, mobileSearchBox, body);
  root.append(
    pageHeader(
      'Config',
      'Schema-driven runtime configuration (Form, Raw JSON, and Diff viewer)',
      searchBox,
      button('Reload', () => load()),
      button('Reset category to defaults', () => resetHandler()),
    ),
    wrap,
  );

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
          sources: (cfg.data && cfg.data.sources) || {},
          envVars: (cfg.data && cfg.data.envVars) || {},
          rawText: raw.ok && raw.data ? String(raw.data.content || raw.data.raw || JSON.stringify(cfg.data?.config ?? {}, null, 2)) : '',
        };
      },
      (el, { schema, config, sources, envVars, rawText }) => {
        const fields = Array.isArray(schema.fields) ? schema.fields : [];
        const categories = Array.isArray(schema.categoryMeta)
          ? schema.categoryMeta
          : Array.isArray(schema.categories)
            ? schema.categories
            : [];
        if (!fields.length) {
          el.append(emptyBox('No configurable fields'));
          return;
        }
        const catList = categories.map((c) => (typeof c === 'string' ? { id: c, label: c } : c));
        for (const f of fields) if (!catList.some((c) => c.id === f.category)) catList.push({ id: f.category, label: f.category });

        let active = catList.some((c) => c.id === activeCategory) ? activeCategory : catList[0].id;
        activeCategory = active;
        resetHandler = async () => {
          if (!ctx.confirm(`Reset all "${active}" settings to their default values?`)) return;
          const r = await act(ctx, ctx.api('/api/config/reset', { method: 'POST', body: { category: active } }), `Reset ${active} to defaults`);
          if (r.ok) {
            if (typeof window !== 'undefined' && typeof window.refreshDashboardConfig === 'function') {
              window.refreshDashboardConfig();
            }
            load();
          }
        };

        const inputs = new Map();
        const modeBar = h('div');
        const tabs = h('div', { class: 'dp-cat-pills', role: 'tablist', 'aria-label': 'Config categories' });
        const form = h('form', { class: 'dp-form', style: 'gap:16px', novalidate: true });
        const rawPane = h('div', { hidden: true });
        const diffPane = h('div', { hidden: true });

        function sourceBadge(src) {
          if (src === 'override') return pillBadge('override', 'primary', { dot: false });
          if (src === 'env') return pillBadge('env', 'ok', { dot: false });
          return pillBadge('default', 'neutral', { dot: false });
        }

        for (const f of fields) {
          const path = f.path || `${f.category}.${f.key}`;
          const current = getPath(config, path);
          const source = getPath(sources, path) || 'default';
          const envVar = f.envVar || getPath(envVars, path) || '';
          const isEnvLocked = source === 'env';
          const isEmptyString = (f.type === 'string' || f.type === 'enum' || f.type === 'select') && (current === undefined || current === null || current === '');
          const inp = buildInput(f, current);
          if (isEmptyString && inp.el && (inp.el.tagName === 'INPUT' || inp.el.tagName === 'TEXTAREA')) {
            inp.el.placeholder = 'not set';
          }
          if (isEnvLocked && inp.el) {
            inp.el.disabled = true;
            inp.el.setAttribute('aria-readonly', 'true');
            inp.el.title = envVar
              ? `Controlled by ${envVar} — change it in your environment file`
              : 'Controlled by environment — change it in your environment file';
          }
          const defJson = JSON.stringify(f.type === 'boolean' ? Boolean(f.defaultValue) : f.defaultValue);
          const initJson = JSON.stringify(f.type === 'boolean' ? Boolean(current ?? f.defaultValue) : current ?? f.defaultValue);
          inputs.set(path, {
            f,
            read: inp.read,
            el: inp.el,
            initial: initJson,
            defaultJson: defJson,
            source,
            envVar,
            isEmptyString,
          });
          if (f.category === 'dashboard' && typeof window !== 'undefined') {
            const previewDashboard = () => {
              if (typeof window.applyDashboardPrefs !== 'function') return;
              try {
                const val = inp.read();
                window.applyDashboardPrefs({ [f.key]: val }, { persistLocal: false });
              } catch {
                /* ignore invalid intermediate input */
              }
            };
            const target = inp.el.querySelector?.('input[type="checkbox"]') || inp.el;
            target.addEventListener('change', previewDashboard);
            if (f.key === 'customCss') target.addEventListener('input', previewDashboard);
          }
        }

        function drawModeBar() {
          clear(modeBar);
          modeBar.append(
            segmentedTabs(
              [
                { id: 'form', label: 'Form Editor' },
                { id: 'raw', label: 'Raw JSON Editor' },
                { id: 'diff', label: 'Diff vs Defaults' },
              ],
              viewMode,
              (m) => {
                viewMode = m;
                updatePanes();
              },
            ),
          );
        }

        function drawTabs() {
          clear(tabs);
          for (const c of catList) {
            tabs.append(
              h('button', {
                type: 'button',
                role: 'tab',
                class: `dp-cat-pill${c.id === active ? ' active' : ''}`,
                'aria-selected': c.id === active ? 'true' : 'false',
                onclick: () => {
                  active = c.id;
                  activeCategory = active;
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
          const list = fields.filter((f) => {
            if (q) {
              return `${f.path || ''} ${f.key || ''} ${f.label || ''} ${f.description || ''} ${f.envVar || ''}`.toLowerCase().includes(q);
            }
            return f.category === active;
          });
          if (!list.length) {
            form.append(emptyBox(q ? 'No settings match your search filter' : 'No fields in this category'));
            return;
          }

          const container = h('section', { class: 'dp-divided-list', 'aria-label': `${active} settings` });
          for (const f of list) {
            const path = f.path || `${f.category}.${f.key}`;
            const entry = inputs.get(path);
            const isBool = f.type === 'boolean';
            const isEnvLocked = entry.source === 'env';
            const envHint = isEnvLocked
              ? h('span', {
                  class: 'dp-field-hint',
                  text: entry.envVar
                    ? `Controlled by ${entry.envVar} — change it in your environment file.`
                    : 'Controlled by environment — change it in your environment file.',
                })
              : null;

            if (isBool) {
              container.append(
                h('div', { class: 'dp-divided-item', style: 'align-items:center' },
                  h('div', { class: 'dp-kv-list', style: 'gap:4px' },
                    h('div', { class: 'dp-row', style: 'margin:0;align-items:center;gap:8px;flex-wrap:wrap' },
                      h('span', { class: 'dp-field-label', style: 'font-size:15px;font-weight:600', text: f.label || f.key }),
                      entry.envVar ? h('code', { class: 'dp-mono dp-muted', text: entry.envVar }) : null,
                      sourceBadge(entry.source),
                      f.restartRequired ? pillBadge('Restart required', 'warn') : null),
                    f.description ? h('span', { class: 'dp-field-hint', text: f.description }) : null,
                    envHint),
                  h('label', { class: 'dp-inline', style: `${isEnvLocked ? 'cursor:not-allowed;opacity:0.75;' : 'cursor:pointer;'}color:var(--on-surface);font-weight:500;flex-shrink:0` },
                    entry.el,
                    h('span', { text: 'Enabled' }))),
              );
            } else {
              const resetBtn = !isEnvLocked && entry.source === 'override'
                ? h('button', {
                    type: 'button',
                    class: 'dp-action-link',
                    style: 'font-size:11px',
                    text: 'Reset to default',
                    title: entry.envVar
                      ? `Remove override and fall back to ${entry.envVar} or default`
                      : 'Restore default value',
                    onclick: async () => {
                      const r = await act(
                        ctx,
                        ctx.api('/api/config/reset', { method: 'POST', body: { keys: [path] } }),
                        `Reset ${f.label || f.key}`,
                      );
                      if (r.ok) {
                        if (typeof window !== 'undefined' && typeof window.refreshDashboardConfig === 'function') {
                          window.refreshDashboardConfig();
                        }
                        load();
                      }
                    },
                  })
                : !isEnvLocked
                  ? h('button', {
                      type: 'button',
                      class: 'dp-action-link',
                      style: 'font-size:11px',
                      text: 'Reset to default',
                      title: 'Restore default value',
                      onclick: () => {
                        const fresh = buildInput(f, f.defaultValue);
                        entry.el.value = fresh.el.value;
                        entry.el.dispatchEvent(new Event('change', { bubbles: true }));
                      },
                    })
                  : null;
              container.append(
                h('div', { class: 'dp-divided-item', style: 'flex-direction:column;align-items:stretch;gap:8px' },
                  h('div', { class: 'dp-row dp-between', style: 'margin:0' },
                    h('div', { class: 'dp-row', style: 'margin:0;align-items:center;gap:8px;flex-wrap:wrap' },
                      h('span', { class: 'dp-field-label', style: 'font-size:15px;font-weight:600', text: f.label || f.key }),
                      entry.envVar ? h('code', { class: 'dp-mono dp-muted', text: entry.envVar }) : null,
                      sourceBadge(entry.source),
                      entry.isEmptyString ? h('span', { class: 'dp-chip', text: 'not set' }) : null,
                      f.restartRequired ? pillBadge('Restart required', 'warn') : pillBadge('Hot-reload', 'ok')),
                    resetBtn),
                  entry.el,
                  f.description ? h('span', { class: 'dp-field-hint', text: f.description }) : null,
                  envHint),
              );
            }
          }
          form.append(container);
        }

        function drawRawPane() {
          clear(rawPane);
          const editor = h('textarea', {
            class: 'dp-input dp-mono',
            rows: '18',
            style: 'width:100%;font-size:12.5px;line-height:1.5',
          });
          editor.value = rawText || JSON.stringify(config, null, 2);
          const saveRaw = async () => {
            const r = await act(ctx, ctx.api('/api/config/raw', { method: 'PUT', body: { content: editor.value } }), 'Raw configuration saved');
            if (r.ok) {
              if (typeof window !== 'undefined' && typeof window.refreshDashboardConfig === 'function') {
                window.refreshDashboardConfig();
              }
              load();
            }
          };
          rawPane.append(
            card(
              'Raw Configuration JSON',
              h('p', { class: 'dp-muted', style: 'margin-bottom:10px', text: 'Edit full dashboard-config.json directly. Schema and secret guards run before saving.' }),
              editor,
              h('div', { class: 'dp-row', style: 'margin-top:12px' }, button('Save raw JSON', saveRaw, { primary: true })),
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
                source: e.source,
              });
            }
          }
          diffPane.append(
            card(
              `Modified & Overridden Settings (${diffs.length})`,
              diffs.length
                ? table([
                    { label: 'Setting', render: (d) => h('div', null, h('strong', { text: d.label }), ' ', h('code', { class: 'dp-mono dp-muted', text: d.path })) },
                    { label: 'Default', render: (d) => h('code', { class: 'dp-mono', text: d.defaultVal }) },
                    { label: 'Saved', render: (d) => h('code', { class: 'dp-mono', text: d.savedVal }) },
                    { label: 'Pending Form Value', render: (d) => h('code', { class: 'dp-mono', text: d.currentVal }) },
                    { label: 'State', render: (d) => (d.unsaved ? badge('unsaved change', 'warn') : badge(d.source === 'env' ? 'env' : 'overridden', 'ok')) },
                  ], diffs)
                : emptyBox('All settings currently match built-in defaults.'),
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
              if (e.source === 'env') continue;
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
            if (typeof window !== 'undefined') {
              if (patch.dashboard && typeof window.applyDashboardPrefs === 'function') {
                window.applyDashboardPrefs({ ...(config.dashboard || {}), ...patch.dashboard }, { persistLocal: true });
                Object.assign(config.dashboard || (config.dashboard = {}), patch.dashboard);
              }
              if (patch.models && typeof patch.models.chatModel === 'string' && typeof window.setActiveModelPill === 'function') {
                window.setActiveModelPill(patch.models.chatModel.trim() || 'not set');
              }
            }
            load();
          }
        }

        const handleSearch = (val) => {
          search.value = val;
          mobileSearch.value = val;
          if (viewMode !== 'form') {
            viewMode = 'form';
            drawModeBar();
            updatePanes();
          }
          drawFields();
        };
        search.oninput = () => handleSearch(search.value);
        mobileSearch.oninput = () => handleSearch(mobileSearch.value);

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
        updatePanes();
      },
    );
  }

  await load();
}

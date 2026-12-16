/**
 * static/pages/config.js - Schema-driven Configuration editor, separate Raw JSON mode,
 * source provenance badges, sticky dirty-changes bar, and Reset-to-Defaults diff preview.
 */

import {
  h,
  clear,
  icon,
  pageHeader,
  toolbar,
  card,
  button,
  badge,
  segmentedTabs,
  table,
  toggleSwitch,
  banner,
  openDrawer,
  confirmDialog,
  emptyBox,
  loadInto,
  act,
  errMsg,
  debounce,
} from './_ui.js';

const THEME_OPTIONS = [
  { value: 'default', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const FONT_PREFERRED = [
  { value: 'instrument-sans', fallback: 'system', label: 'Instrument Sans' },
  { value: 'system', fallback: 'ibm-plex', label: 'System' },
  { value: 'alata', fallback: 'space-grotesk', label: 'Alata' },
];

function getPath(obj, path) {
  return String(path)
    .split('.')
    .reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

function setPath(obj, path, value) {
  const parts = String(path).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
}

function formatVal(v) {
  if (v === undefined || v === null || v === '') return '(empty)';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function resolveSelectOptions(f, currentVal) {
  const rawOptions = Array.isArray(f.options) ? f.options : [];
  const curStr = currentVal === undefined || currentVal === null ? '' : String(currentVal);

  if (f.path === 'dashboard.theme' || (f.category === 'dashboard' && f.key === 'theme')) {
    const allowed = new Set(rawOptions);
    const items = THEME_OPTIONS.filter((o) => !allowed.size || allowed.has(o.value));
    if (curStr && !items.some((o) => o.value === curStr)) {
      items.push({ value: curStr, label: `${curStr} (legacy)` });
    }
    return items;
  }

  if (f.path === 'dashboard.font' || (f.category === 'dashboard' && f.key === 'font')) {
    const allowed = new Set(rawOptions);
    const items = [];
    const usedValues = new Set();
    for (const pref of FONT_PREFERRED) {
      let chosen = null;
      if (!allowed.size || allowed.has(pref.value)) chosen = pref.value;
      else if (pref.fallback && allowed.has(pref.fallback)) chosen = pref.fallback;
      if (chosen && !usedValues.has(chosen)) {
        usedValues.add(chosen);
        items.push({ value: chosen, label: pref.label });
      }
    }
    if (curStr && !items.some((o) => o.value === curStr)) {
      items.push({ value: curStr, label: `${curStr} (legacy)` });
    }
    return items.length ? items : rawOptions.map((o) => ({ value: o, label: o || '(default)' }));
  }

  const items = rawOptions.map((o) => ({ value: o, label: o || '(default)' }));
  if (curStr && !items.some((o) => o.value === curStr)) {
    items.push({ value: curStr, label: `${curStr} (custom)` });
  }
  return items;
}

function buildInput(f, value) {
  const v = value === undefined ? f.defaultValue : value;
  const changeListeners = [];
  const emitChange = () => {
    for (const fn of changeListeners) fn();
  };

  if (f.type === 'boolean') {
    let current = Boolean(v);
    const sw = toggleSwitch(current, (checked) => {
      current = Boolean(checked);
      emitChange();
    }, '', { ariaLabel: f.label || f.key });
    const inputEl = sw.querySelector?.('input[type="checkbox"]') || null;
    return {
      el: sw,
      read: () => (inputEl ? Boolean(inputEl.checked) : current),
      write: (next) => {
        current = Boolean(next);
        if (inputEl) inputEl.checked = current;
      },
      bindChange: (fn) => changeListeners.push(fn),
      setDisabled: (disabled, title) => {
        if (inputEl) {
          inputEl.disabled = Boolean(disabled);
          if (disabled) inputEl.setAttribute('aria-readonly', 'true');
        }
        sw.classList.toggle('is-disabled', Boolean(disabled));
        if (title) sw.title = title;
      },
    };
  }

  if (f.type === 'enum' || f.type === 'select') {
    const opts = resolveSelectOptions(f, v);
    const el = h(
      'select',
      { class: 'dp-select', 'aria-label': f.label || f.key },
      opts.map((o) => h('option', { value: o.value, text: o.label })),
    );
    el.value = String(v ?? '');
    el.addEventListener('change', emitChange);
    return {
      el,
      read: () => el.value,
      write: (next) => {
        el.value = String(next ?? '');
      },
      bindChange: (fn) => changeListeners.push(fn),
      setDisabled: (disabled, title) => {
        el.disabled = Boolean(disabled);
        if (disabled) el.setAttribute('aria-readonly', 'true');
        if (title) el.title = title;
      },
    };
  }

  if (f.type === 'integer' || f.type === 'number') {
    const isInt = f.valueType === 'integer' || f.type === 'integer';
    const el = h('input', {
      type: 'number',
      class: 'dp-input dp-mono tabular-nums',
      'aria-label': f.label || f.key,
      min: f.min,
      max: f.max,
      step: isInt ? '1' : 'any',
      value: v === undefined || v === null ? '' : String(v),
    });
    el.addEventListener('input', emitChange);
    el.addEventListener('change', emitChange);
    return {
      el,
      read: () => {
        const n = Number(el.value);
        if (el.value === '' || !Number.isFinite(n)) {
          throw new Error(`${f.label || f.key}: enter a valid number`);
        }
        return isInt ? Math.trunc(n) : n;
      },
      write: (next) => {
        el.value = next === undefined || next === null ? '' : String(next);
      },
      bindChange: (fn) => changeListeners.push(fn),
      setDisabled: (disabled, title) => {
        el.disabled = Boolean(disabled);
        if (disabled) el.setAttribute('aria-readonly', 'true');
        if (title) el.title = title;
      },
    };
  }

  if (f.type === 'record' || (f.type === 'list' && f.valueType === 'record')) {
    const el = h('textarea', {
      class: 'dp-textarea dp-mono',
      'aria-label': f.label || f.key,
      rows: '3',
      placeholder: '{"key": "value"}',
    });
    el.value = JSON.stringify(v && typeof v === 'object' && !Array.isArray(v) ? v : {}, null, 2);
    el.addEventListener('input', emitChange);
    el.addEventListener('change', emitChange);
    return {
      el,
      read: () => {
        try {
          const parsed = JSON.parse(el.value || '{}');
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('not an object');
          }
          return parsed;
        } catch {
          throw new Error(`${f.label || f.key}: must be a valid JSON object`);
        }
      },
      write: (next) => {
        el.value = JSON.stringify(next && typeof next === 'object' && !Array.isArray(next) ? next : {}, null, 2);
      },
      bindChange: (fn) => changeListeners.push(fn),
      setDisabled: (disabled, title) => {
        el.disabled = Boolean(disabled);
        if (disabled) el.setAttribute('aria-readonly', 'true');
        if (title) el.title = title;
      },
    };
  }

  if (f.type === 'string[]' || f.type === 'list') {
    const el = h('textarea', {
      class: 'dp-textarea dp-mono',
      'aria-label': f.label || f.key,
      rows: '2',
      placeholder: 'One entry per line',
    });
    el.value = Array.isArray(v) ? v.join('\n') : '';
    el.addEventListener('input', emitChange);
    el.addEventListener('change', emitChange);
    return {
      el,
      read: () =>
        el.value
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      write: (next) => {
        el.value = Array.isArray(next) ? next.join('\n') : '';
      },
      bindChange: (fn) => changeListeners.push(fn),
      setDisabled: (disabled, title) => {
        el.disabled = Boolean(disabled);
        if (disabled) el.setAttribute('aria-readonly', 'true');
        if (title) el.title = title;
      },
    };
  }

  const isLong = (f.maxBytes || 0) > 1024;
  const el = isLong
    ? h('textarea', { class: 'dp-textarea dp-mono', 'aria-label': f.label || f.key, rows: '3', placeholder: 'Not set' })
    : h('input', { type: 'text', class: 'dp-input dp-mono', 'aria-label': f.label || f.key, autocomplete: 'off', placeholder: 'Not set' });
  el.value = v === undefined || v === null ? '' : String(v);
  el.addEventListener('input', emitChange);
  el.addEventListener('change', emitChange);
  return {
    el,
    read: () => el.value,
    write: (next) => {
      el.value = next === undefined || next === null ? '' : String(next);
    },
    bindChange: (fn) => changeListeners.push(fn),
    setDisabled: (disabled, title) => {
      el.disabled = Boolean(disabled);
      if (disabled) el.setAttribute('aria-readonly', 'true');
      if (title) el.title = title;
    },
  };
}

function sourceBadge(src, activeProfile) {
  if (src === 'env') return badge('env', 'info');
  if (src === 'override') {
    return activeProfile ? badge('profile', 'accent') : badge('file', 'ok');
  }
  return badge('default');
}

export async function mount(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const bannerSlot = h('div');
  const categoryBarSlot = h('div', { class: 'dp-toolbar-tabs' });
  const body = h('div', { class: 'dp-section' });
  // Sticky positioning lives directly on the slot inside the full .dp-body column
  const stickySlot = h('div', {
    class: 'dp-sticky-bar',
    hidden: true,
    role: 'region',
    'aria-label': 'Unsaved changes',
  });

  const searchInput = h('input', {
    type: 'search',
    class: 'dp-input dp-search-input',
    placeholder: 'Search settings by name, key, or env var…',
    'aria-label': 'Search settings',
    autocomplete: 'off',
  });
  const searchBox = h('div', { class: 'dp-search-box' }, icon('search', 16, 'dp-search-icon'), searchInput);

  let viewMode = 'schema'; // 'schema' | 'raw'
  let activeCategory = 'general';
  let onModeOrSearchChange = () => {};
  let onResetDefaults = () => {};
  let loader = null;

  const debouncedSearch = debounce(() => onModeOrSearchChange(), 160);
  searchInput.addEventListener('input', debouncedSearch);

  const modeTabs = segmentedTabs(
    [
      { id: 'schema', label: 'Schema' },
      { id: 'raw', label: 'Raw JSON' },
    ],
    viewMode,
    (nextMode) => {
      viewMode = nextMode;
      searchBox.hidden = viewMode !== 'schema';
      categoryBarSlot.hidden = viewMode !== 'schema';
      onModeOrSearchChange();
    },
  );

  const topToolbar = toolbar(modeTabs, searchBox);

  function showRestartBanner(keys) {
    clear(bannerSlot);
    if (!Array.isArray(keys) || !keys.length) return;
    bannerSlot.append(
      banner(
        `Restart required to apply changes to: ${keys.join(', ')}`,
        'warn',
        button('Dismiss', () => clear(bannerSlot), { size: 'sm', ghost: true }),
      ),
    );
  }

  wrap.append(bannerSlot, topToolbar, categoryBarSlot, body, stickySlot);
  root.append(
    pageHeader(
      'Configuration',
      'Current runtime settings, provenance sources, and override persistence',
      button('Reset to Defaults', () => onResetDefaults()),
      button('Reload', () => loader && loader.refresh(false), { ghost: true, icon: 'refresh' }),
    ),
    wrap,
  );

  function notifyDashboardRefresh() {
    if (typeof window !== 'undefined' && typeof window.refreshDashboardConfig === 'function') {
      window.refreshDashboardConfig();
    }
  }

  loader = await loadInto(
    body,
    async () => {
      const [schemaRes, cfgRes, rawRes] = await Promise.all([
        ctx.api('/api/config/schema'),
        ctx.api('/api/config'),
        ctx.api('/api/config/raw'),
      ]);
      if (!schemaRes.ok) throw new Error(errMsg(schemaRes, 'Failed to load configuration schema'));
      if (!cfgRes.ok) throw new Error(errMsg(cfgRes, 'Failed to load configuration'));
      return {
        schema: schemaRes.data || {},
        config: (cfgRes.data && cfgRes.data.config) || {},
        sources: (cfgRes.data && cfgRes.data.sources) || {},
        envVars: (cfgRes.data && cfgRes.data.envVars) || {},
        profile: cfgRes.data && cfgRes.data.profile ? String(cfgRes.data.profile) : '',
        raw: rawRes.ok && rawRes.data ? rawRes.data : null,
      };
    },
    (el, data) => {
      const { schema, config, sources, envVars, profile, raw } = data;
      const fields = Array.isArray(schema.fields) ? schema.fields : [];
      const rawCats = Array.isArray(schema.categoryMeta)
        ? schema.categoryMeta
        : Array.isArray(schema.categories)
          ? schema.categories
          : [];

      if (!fields.length) {
        clear(categoryBarSlot);
        clear(stickySlot);
        stickySlot.hidden = true;
        el.append(emptyBox('No configurable fields available.'));
        return;
      }

      const catList = rawCats.map((c) => (typeof c === 'string' ? { id: c, label: c, description: '' } : c));
      for (const f of fields) {
        if (!catList.some((c) => c.id === f.category)) {
          catList.push({ id: f.category, label: f.category, description: '' });
        }
      }

      if (!catList.some((c) => c.id === activeCategory)) {
        activeCategory = catList[0].id;
      }

      const inputs = new Map();
      const contentHost = h('div', { class: 'dp-section' });

      for (const f of fields) {
        const path = f.path || `${f.category}.${f.key}`;
        const current = getPath(config, path);
        const source = getPath(sources, path) || 'default';
        const envVar = f.envVar || getPath(envVars, path) || '';
        const isEnvLocked = source === 'env';
        const ctrl = buildInput(f, current);

        if (isEnvLocked) {
          ctrl.setDisabled(
            true,
            envVar
              ? `Controlled by ${envVar} in environment`
              : 'Controlled by environment variable',
          );
        }

        const initialVal = f.type === 'boolean' ? Boolean(current ?? f.defaultValue) : current ?? f.defaultValue;
        const entry = {
          f,
          path,
          ctrl,
          initialVal,
          initialJson: JSON.stringify(initialVal),
          source,
          envVar,
        };
        inputs.set(path, entry);

        ctrl.bindChange(() => {
          updateDirtyBar();
          if (f.category === 'dashboard' && typeof window !== 'undefined' && typeof window.applyDashboardPrefs === 'function') {
            try {
              const val = ctrl.read();
              window.applyDashboardPrefs({ [f.key]: val }, { persistLocal: false });
            } catch {
              /* ignore invalid intermediate input */
            }
          }
        });
      }

      function computeDirty() {
        const dirty = [];
        for (const entry of inputs.values()) {
          if (entry.source === 'env') continue;
          try {
            const val = entry.ctrl.read();
            if (JSON.stringify(val) !== entry.initialJson) {
              dirty.push({ entry, val });
            }
          } catch {
            dirty.push({ entry, invalid: true });
          }
        }
        return dirty;
      }

      function discardChanges() {
        for (const entry of inputs.values()) {
          if (entry.source === 'env') continue;
          entry.ctrl.write(entry.initialVal);
        }
        updateDirtyBar();
        ctx.toast('Unsaved changes discarded', 'info');
      }

      async function saveChanges() {
        const patch = {};
        const changed = [];
        try {
          for (const entry of inputs.values()) {
            if (entry.source === 'env') continue;
            const val = entry.ctrl.read();
            if (JSON.stringify(val) !== entry.initialJson) {
              setPath(patch, entry.path, val);
              changed.push([entry, val]);
            }
          }
        } catch (err) {
          ctx.toast(err.message, 'error');
          return;
        }
        if (!changed.length) {
          ctx.toast('No unsaved changes', 'info');
          return;
        }
        const res = await act(ctx, ctx.api('/api/config', { method: 'PUT', body: patch }), 'Configuration saved');
        // Keep unsaved form values intact on failure
        if (!res.ok || (res.data && res.data.ok === false)) return;

        for (const [entry, val] of changed) {
          entry.initialVal = val;
          entry.initialJson = JSON.stringify(val);
        }
        const rr = res.data && Array.isArray(res.data.restartRequired) ? res.data.restartRequired : [];
        if (rr.length) showRestartBanner(rr);

        if (typeof window !== 'undefined') {
          if (patch.dashboard && typeof window.applyDashboardPrefs === 'function') {
            window.applyDashboardPrefs({ ...(config.dashboard || {}), ...patch.dashboard }, { persistLocal: true });
          }
          if (patch.models && typeof patch.models.chatModel === 'string' && typeof window.setActiveModelPill === 'function') {
            window.setActiveModelPill(patch.models.chatModel.trim() || 'Model…');
          }
        }
        updateDirtyBar();
        await loader.refresh(true);
      }

      function updateDirtyBar() {
        clear(stickySlot);
        if (viewMode !== 'schema') {
          stickySlot.hidden = true;
          return;
        }
        const dirty = computeDirty();
        if (!dirty.length) {
          stickySlot.hidden = true;
          return;
        }
        stickySlot.hidden = false;
        const countLabel = `${dirty.length} unsaved ${dirty.length === 1 ? 'change' : 'changes'}`;
        stickySlot.append(
          h('span', { class: 'tabular-nums dp-field-label', text: countLabel }),
          h(
            'div',
            { class: 'dp-row-actions' },
            button('Discard', discardChanges, { size: 'sm', ghost: true }),
            button('Save Changes', saveChanges, { size: 'sm', primary: true }),
          ),
        );
      }

      async function resetWithPreview(scope, title) {
        const previewRes = await ctx.api('/api/config/reset', {
          method: 'POST',
          body: { ...scope, preview: true },
        });
        if (!previewRes.ok) {
          ctx.toast(errMsg(previewRes, 'Failed to preview reset'), 'error');
          return;
        }
        const previewData = previewRes.data || {};
        const resetKeys = Array.isArray(previewData.resetKeys) ? previewData.resetKeys : [];
        if (!resetKeys.length) {
          ctx.toast('All settings in scope already match defaults', 'info');
          return;
        }

        const previewCfg = previewData.config || {};
        const rows = resetKeys.map((keyPath) => {
          const entry = inputs.get(keyPath);
          return {
            path: keyPath,
            label: entry?.f?.label || keyPath,
            current: getPath(config, keyPath),
            next: getPath(previewCfg, keyPath),
          };
        });

        let drawer = null;
        const applyBtn = button(
          `Reset ${resetKeys.length} ${resetKeys.length === 1 ? 'Setting' : 'Settings'}`,
          async () => {
            const res = await act(
              ctx,
              ctx.api('/api/config/reset', { method: 'POST', body: scope }),
              `Reset ${resetKeys.length} setting${resetKeys.length === 1 ? '' : 's'} to defaults`,
            );
            if (res.ok && !(res.data && res.data.ok === false)) {
              drawer?.close();
              const rr = res.data && Array.isArray(res.data.restartRequired) ? res.data.restartRequired : [];
              if (rr.length) showRestartBanner(rr);
              notifyDashboardRefresh();
              await loader.refresh(false);
            }
          },
          { danger: true },
        );

        drawer = openDrawer({
          title: title || 'Preview Reset to Defaults',
          subtitle: `${resetKeys.length} overridden setting${resetKeys.length === 1 ? '' : 's'} will be restored to default values.`,
          body: table(
            [
              {
                label: 'Setting',
                render: (r) =>
                  h('div', { class: 'dp-stack' }, h('strong', { text: r.label }), h('code', { class: 'dp-mono dp-muted', text: r.path })),
              },
              { label: 'Current', render: (r) => h('code', { class: 'dp-mono dp-wrap-text', text: formatVal(r.current) }) },
              { label: 'Default', render: (r) => h('code', { class: 'dp-mono dp-wrap-text', text: formatVal(r.next) }) },
            ],
            rows,
          ),
          footer: h(
            'div',
            { class: 'dp-row-actions' },
            button('Cancel', () => drawer?.close(), { ghost: true }),
            applyBtn,
          ),
        });
      }

      onResetDefaults = () => {
        if (viewMode === 'raw') {
          resetWithPreview({}, 'Reset All Settings to Defaults');
        } else {
          const catMeta = catList.find((c) => c.id === activeCategory);
          resetWithPreview({ category: activeCategory }, `Reset "${catMeta?.label || activeCategory}" to Defaults`);
        }
      };

      function drawCategoryTabs() {
        clear(categoryBarSlot);
        categoryBarSlot.hidden = viewMode !== 'schema';
        categoryBarSlot.append(
          segmentedTabs(
            catList.map((c) => ({ id: c.id, label: c.label || c.id })),
            activeCategory,
            (nextCat) => {
              activeCategory = nextCat;
              drawContent();
            },
          ),
        );
      }

      function drawRawEditor() {
        const editor = h('textarea', {
          class: 'dp-textarea dp-mono',
          rows: '20',
          'aria-label': 'Raw configuration JSON',
        });
        editor.value =
          raw && typeof raw.content === 'string' && raw.content.trim()
            ? raw.content
            : JSON.stringify(config, null, 2);

        const saveRaw = async () => {
          const res = await act(
            ctx,
            ctx.api('/api/config/raw', { method: 'PUT', body: { content: editor.value } }),
            'Raw configuration saved',
          );
          if (res.ok && !(res.data && res.data.ok === false)) {
            const rr = res.data && Array.isArray(res.data.restartRequired) ? res.data.restartRequired : [];
            if (rr.length) showRestartBanner(rr);
            notifyDashboardRefresh();
            await loader.refresh(false);
          }
        };

        contentHost.append(
          card(
            {
              title: 'Raw JSON Configuration',
              subtitle: raw && raw.path ? `File: ${raw.path}` : 'Direct dashboard-config.json editor',
              action: button('Save Raw JSON', saveRaw, { primary: true, size: 'sm' }),
            },
            banner('Schema validation and secret guards run automatically before persisting.', 'info'),
            editor,
          ),
        );
      }

      function drawFormFields() {
        const q = searchInput.value.trim().toLowerCase();
        const filtered = fields.filter((f) => {
          if (q) {
            return `${f.path || ''} ${f.key || ''} ${f.label || ''} ${f.description || ''} ${f.envVar || ''} ${f.category || ''}`
              .toLowerCase()
              .includes(q);
          }
          return f.category === activeCategory;
        });

        if (!filtered.length) {
          contentHost.append(
            emptyBox(
              q ? `No settings match "${searchInput.value.trim()}".` : 'No settings in this category.',
              q
                ? button(
                    'Clear search',
                    () => {
                      searchInput.value = '';
                      drawContent();
                      if (typeof searchInput.focus === 'function') searchInput.focus();
                    },
                    { size: 'sm' },
                  )
                : null,
            ),
          );
          return;
        }

        const catMeta = catList.find((c) => c.id === activeCategory);
        const listEl = h('div', { class: 'dp-divided-list' });

        for (const f of filtered) {
          const path = f.path || `${f.category}.${f.key}`;
          const entry = inputs.get(path);
          const isEnvLocked = entry.source === 'env';

          const metaBadges = h(
            'div',
            { class: 'dp-row' },
            h('span', { class: 'dp-field-label', text: f.label || f.key }),
            sourceBadge(entry.source, profile),
            f.restartRequired ? badge('Restart required', 'warn') : badge('Hot-reload', 'ok'),
            entry.envVar ? badge(entry.envVar, 'mono') : null,
          );

          const singleResetBtn =
            !isEnvLocked && entry.source === 'override'
              ? button(
                  'Reset',
                  async () => {
                    const ok = await confirmDialog({
                      title: `Reset ${f.label || f.key}?`,
                      message: `Remove persisted override for "${path}" and restore default (${formatVal(f.defaultValue)}).`,
                      confirmLabel: 'Reset Setting',
                    });
                    if (!ok) return;
                    const r = await act(
                      ctx,
                      ctx.api('/api/config/reset', { method: 'POST', body: { keys: [path] } }),
                      `Reset ${f.label || f.key}`,
                    );
                    if (r.ok && !(r.data && r.data.ok === false)) {
                      const rr = r.data && Array.isArray(r.data.restartRequired) ? r.data.restartRequired : [];
                      if (rr.length) showRestartBanner(rr);
                      notifyDashboardRefresh();
                      await loader.refresh(false);
                    }
                  },
                  { size: 'sm', ghost: true },
                )
              : null;

          const envHint = isEnvLocked
            ? h('div', {
                class: 'dp-field-hint',
                text: entry.envVar
                  ? `Locked by environment variable ${entry.envVar}. Update it in API Keys (.env) to change.`
                  : 'Locked by environment variable.',
              })
            : null;

          const descEl = f.description ? h('div', { class: 'dp-field-hint', text: f.description }) : null;

          if (f.type === 'boolean') {
            listEl.append(
              h(
                'div',
                { class: 'dp-divided-item dp-between' },
                h('div', { class: 'dp-stack' }, metaBadges, descEl, envHint),
                h('div', { class: 'dp-row-actions' }, singleResetBtn, entry.ctrl.el),
              ),
            );
          } else {
            listEl.append(
              h(
                'div',
                { class: 'dp-divided-item dp-stack' },
                h('div', { class: 'dp-between' }, metaBadges, singleResetBtn),
                entry.ctrl.el,
                descEl,
                envHint,
              ),
            );
          }
        }

        const cardTitle = q ? `Search Results (${filtered.length})` : catMeta?.label || activeCategory;
        const cardSub = q
          ? `Matching "${searchInput.value.trim()}" across all categories`
          : catMeta?.description || (profile ? `Profile scope: ${profile}` : '');

        contentHost.append(
          card(
            {
              title: cardTitle,
              subtitle: cardSub,
              action: profile ? badge(`profile: ${profile}`, 'accent') : null,
            },
            listEl,
          ),
        );
      }

      function drawContent() {
        clear(contentHost);
        if (viewMode === 'raw') {
          drawRawEditor();
        } else {
          drawFormFields();
        }
      }

      onModeOrSearchChange = () => {
        drawContent();
        updateDirtyBar();
      };

      drawCategoryTabs();
      drawContent();
      updateDirtyBar();
      el.append(contentHost);
    },
  );
}

export const render = mount;

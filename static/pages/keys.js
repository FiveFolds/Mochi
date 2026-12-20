/**
 * static/pages/keys.js - Secrets & .env Manager with unset vs masked distinction,
 * rate-limit-safe timed Reveal (cleared on change/close/navigation/sign-out),
 * Set/Update drawer, Unset confirmDialog, and separate Provider Validation card.
 */

import {
  h,
  clear,
  icon,
  pageHeader,
  toolbar,
  card,
  kvGrid,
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
  emptyBox,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  debounce,
} from './_ui.js';

const REVEAL_TTL_MS = 30_000;

const PROVIDER_ROLES = [
  { value: 'chat', label: 'Chat (Primary)' },
  { value: 'fast', label: 'Fast' },
  { value: 'worker', label: 'Worker' },
  { value: 'summary', label: 'Summary' },
  { value: 'learning', label: 'Learning' },
  { value: 'review', label: 'Review' },
  { value: 'embedding', label: 'Embedding' },
  { value: 'transcription', label: 'Transcription' },
  { value: 'speech', label: 'Speech (TTS)' },
  { value: 'live', label: 'Voice Live' },
  { value: 'voiceBackend', label: 'Voice Backend' },
  { value: 'builder', label: 'Builder' },
  { value: 'gemini_video', label: 'Gemini Video' },
  { value: 'stt', label: 'STT' },
  { value: 'web_tools', label: 'Web Tools' },
  { value: 'xai_voice', label: 'xAI Voice' },
];

async function copySecretText(text, ctx, label = 'Copied to clipboard') {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(String(text));
      ctx.toast(label, 'success');
      return true;
    }
  } catch {
    /* clipboard blocked */
  }
  ctx.toast('Clipboard write denied — select and copy the text manually', 'warning');
  return false;
}

export async function mount(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const bannerSlot = h('div');
  const body = h('div', { class: 'dp-section' });
  const validateSlot = h('div', { class: 'dp-section' });

  // Track every currently revealed secret so we can wipe plaintext on change, close, route change, or sign-out
  const activeRevealHiders = new Set();
  const clearAllReveals = () => {
    for (const hide of [...activeRevealHiders]) {
      try {
        hide();
      } catch {
        /* ignore detached */
      }
    }
    activeRevealHiders.clear();
  };

  const onLifecycleClear = () => clearAllReveals();
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('hashchange', onLifecycleClear);
    window.addEventListener('mochi:signout', onLifecycleClear);
    window.addEventListener('pagehide', onLifecycleClear);
  }

  let envScope = 'standard'; // 'standard' (.env) | 'advanced' (.env.advanced)
  let selectedCategory = '';
  let drawTable = () => {};
  let loader = null;

  const categorySelect = h(
    'select',
    { class: 'dp-select', 'aria-label': 'Filter by category' },
    h('option', { value: '', text: 'All categories' }),
  );
  const searchInput = h('input', {
    type: 'search',
    class: 'dp-input dp-search-input',
    placeholder: 'Filter keys by name or description…',
    'aria-label': 'Filter environment keys',
    autocomplete: 'off',
  });

  const scopeTabs = segmentedTabs(
    [
      { id: 'standard', label: '.env' },
      { id: 'advanced', label: '.env.advanced' },
    ],
    envScope,
    (next) => {
      clearAllReveals();
      envScope = next;
      if (loader) loader.refresh(false);
    },
  );

  categorySelect.addEventListener('change', () => {
    clearAllReveals();
    selectedCategory = categorySelect.value;
    if (loader) loader.refresh(false);
  });
  searchInput.addEventListener(
    'input',
    debounce(() => {
      clearAllReveals();
      drawTable();
    }, 140),
  );

  const filterToolbar = toolbar(
    scopeTabs,
    categorySelect,
    h('div', { class: 'dp-search-box' }, icon('search', 16, 'dp-search-icon'), searchInput),
  );

  function showRestartBanner(keyName) {
    clear(bannerSlot);
    bannerSlot.append(
      banner(
        `Updated ${keyName}. Restart the service to apply changes that are not hot-reloaded.`,
        'warn',
        button('Dismiss', () => clear(bannerSlot), { size: 'sm', ghost: true }),
      ),
    );
  }

  function openKeyDrawer(existingEntry = null) {
    clearAllReveals();
    const isEdit = Boolean(existingEntry);
    const keyInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'OPENAI_API_KEY',
      autocomplete: 'off',
      value: isEdit ? existingEntry.key : '',
      disabled: isEdit,
    });

    const isSecret = isEdit ? Boolean(existingEntry.isPassword) : true;
    const valInput = h('input', {
      type: isSecret ? 'password' : 'text',
      class: 'dp-input dp-mono',
      placeholder: isEdit && existingEntry.isSet
        ? isSecret
          ? 'Enter new secret value'
          : String(existingEntry.value ?? '')
        : 'Enter value',
      autocomplete: 'new-password',
    });
    if (isEdit && !isSecret && existingEntry.value !== null && existingEntry.value !== undefined) {
      valInput.value = String(existingEntry.value);
    }

    let targetFile = isEdit
      ? existingEntry.advanced ? 'advanced' : 'standard'
      : envScope;

    const targetSelect = h(
      'select',
      { class: 'dp-select' },
      h('option', { value: 'standard', text: '.env (standard)' }),
      h('option', { value: 'advanced', text: '.env.advanced' }),
    );
    targetSelect.value = targetFile;
    targetSelect.addEventListener('change', () => {
      targetFile = targetSelect.value;
    });

    const peekBtn = isSecret
      ? button(
          'Show',
          () => {
            const revealing = valInput.type === 'password';
            valInput.type = revealing ? 'text' : 'password';
            peekBtn.textContent = revealing ? 'Hide' : 'Show';
          },
          { size: 'sm', ghost: true },
        )
      : null;

    let drawer = null;
    const saveKey = async () => {
      const k = keyInput.value.trim();
      const v = valInput.value;
      if (!k) {
        ctx.toast('Key name is required', 'error');
        return;
      }
      if (!v) {
        ctx.toast('Value is required', 'error');
        return;
      }
      const res = await act(
        ctx,
        ctx.api('/api/env', {
          method: 'PUT',
          body: { key: k, value: v, advanced: targetFile === 'advanced' ? true : undefined },
        }),
        `${k} saved`,
      );
      valInput.value = '';
      if (res.ok && !(res.data && res.data.ok === false)) {
        clearAllReveals();
        drawer?.close();
        if (res.data && res.data.restartRequired) showRestartBanner(k);
        if (loader) await loader.refresh(false);
      }
    };

    const formBody = h(
      'form',
      {
        class: 'dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          saveKey();
        },
      },
      field('Key Name', keyInput, isEdit ? existingEntry.description || '' : 'Uppercase environment variable name (e.g. OPENAI_API_KEY)'),
      field(
        'Value',
        h('div', { class: 'dp-row' }, valInput, peekBtn),
        isEdit && existingEntry.defaultValue ? `Default: ${existingEntry.defaultValue}` : 'Stored privately with 0600 permissions.',
      ),
      field('Target File', targetSelect),
    );

    drawer = openDrawer({
      title: isEdit ? `Update ${existingEntry.key}` : 'Set Environment Key',
      subtitle: isEdit && existingEntry.isPassword ? 'Stored secrets are never prefilled.' : 'Write or override a key in .env',
      body: formBody,
      onClose: () => {
        valInput.value = '';
        clearAllReveals();
      },
      footer: h(
        'div',
        { class: 'dp-row-actions' },
        button('Cancel', () => drawer?.close(), { ghost: true }),
        button('Save Key', saveKey, { primary: true }),
      ),
    });
  }

  function buildValidationCard() {
    const roleSelect = h(
      'select',
      { class: 'dp-select' },
      PROVIDER_ROLES.map((r) => h('option', { value: r.value, text: r.label })),
    );
    roleSelect.value = 'chat';

    const baseUrlInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'Optional override (defaults to configured base URL)',
      autocomplete: 'off',
    });
    const modelInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'Optional model ID override',
      autocomplete: 'off',
    });

    let liveProbe = true;
    const probeToggle = toggleSwitch(
      liveProbe,
      (checked) => {
        liveProbe = Boolean(checked);
      },
      'Live network probe',
    );

    const resultSlot = h('div', { class: 'dp-stack' });

    async function runValidate() {
      const provider = roleSelect.value;
      clear(resultSlot);
      resultSlot.append(banner(`Validating ${provider} provider…`, 'info'));

      const payload = { provider, probe: liveProbe };
      if (baseUrlInput.value.trim()) payload.baseUrl = baseUrlInput.value.trim();
      if (modelInput.value.trim()) payload.model = modelInput.value.trim();

      const res = await ctx.api('/api/providers/validate', { method: 'POST', body: payload });
      clear(resultSlot);

      if (!res.ok) {
        resultSlot.append(banner(errMsg(res, 'Validation request failed'), 'danger'));
        return;
      }

      const d = res.data || {};
      const ok = d.valid === true;
      const summaryRows = [
        ['Provider', h('code', { class: 'dp-mono', text: d.provider || provider })],
        ['Status', pillBadge(ok ? 'Valid' : 'Invalid', ok ? 'ok' : 'bad')],
        ['Format Check', d.formatValid ? badge('Passed', 'ok') : badge('Failed', 'bad')],
        ['Live Probe', d.checked ? (d.reachable === false ? badge('Unreachable', 'bad') : badge('Checked', 'ok')) : badge('Format only', 'info')],
      ];
      if (d.status !== undefined) summaryRows.push(['HTTP Status', h('span', { class: 'dp-mono tabular-nums', text: String(d.status) })]);
      if (Array.isArray(d.models)) summaryRows.push(['Models Found', h('span', { class: 'tabular-nums', text: String(d.models.length) })]);
      if (d.note) summaryRows.push(['Note', d.note]);
      if (d.error) summaryRows.push(['Error', d.error]);

      resultSlot.append(kvGrid(summaryRows));
    }

    return card(
      {
        title: 'Provider Validation',
        subtitle: 'Check configured provider credentials and endpoint reachability without revealing keys',
        action: button('Validate Provider', runValidate, { primary: true, size: 'sm', icon: 'check' }),
      },
      h(
        'div',
        { class: 'dp-grid-3' },
        field('Provider Role', roleSelect),
        field('Base URL Override', baseUrlInput),
        field('Model Override', modelInput),
      ),
      h('div', { class: 'dp-row' }, probeToggle),
      resultSlot,
    );
  }

  validateSlot.append(buildValidationCard());
  wrap.append(bannerSlot, filterToolbar, body, validateSlot);
  root.append(
    pageHeader(
      'API Keys & Secrets',
      'Environment credentials and source scopes — secrets remain masked until revealed',
      button('Add Key', () => openKeyDrawer(null), { primary: true, icon: 'plus' }),
      button('Refresh', () => loader && loader.refresh(false), { ghost: true, icon: 'refresh' }),
    ),
    wrap,
  );

  function renderValueCell(entry) {
    const cell = h('div', { class: 'dp-row' });

    function drawMasked() {
      clear(cell);
      if (!entry.isSet) {
        cell.append(badge('Unset'));
        return;
      }
      // CRITICAL SECURITY: never render plaintext secret values by default and never copy a mask
      if (entry.isPassword) {
        cell.append(
          h('code', { class: 'dp-mono', text: entry.maskedPreview || '••••••••' }),
          badge('Masked', 'mono'),
        );
        return;
      }
      const plainNonSecret = entry.value !== null && entry.value !== undefined
        ? String(entry.value)
        : entry.maskedPreview || 'Set';
      cell.append(h('code', { class: 'dp-mono dp-wrap-text', text: plainNonSecret }));
    }

    drawMasked();

    return {
      el: cell,
      reveal: async () => {
        const res = await ctx.api('/api/env/reveal', { method: 'POST', body: { key: entry.key } });
        if (!res.ok) {
          if (res.status === 429) {
            const retrySec = res.data && res.data.retryAfterSeconds;
            ctx.toast(
              retrySec
                ? `Reveal rate limit reached — wait ${retrySec}s and try again.`
                : 'Reveal rate limit reached — wait a moment and try again.',
              'error',
            );
          } else {
            ctx.toast(errMsg(res, 'Failed to reveal secret'), 'error');
          }
          return;
        }

        const revealedVal = String((res.data && res.data.value) ?? '');
        clear(cell);
        let timer = null;
        let hiddenDone = false;

        const hideNow = () => {
          if (hiddenDone) return;
          hiddenDone = true;
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          activeRevealHiders.delete(hideNow);
          drawMasked();
        };

        activeRevealHiders.add(hideNow);
        cell.append(
          h('code', { class: 'dp-mono dp-wrap-text', text: revealedVal }),
          button('Copy', () => copySecretText(revealedVal, ctx, `${entry.key} copied`), { size: 'sm', icon: 'copy' }),
          button('Hide', hideNow, { size: 'sm', ghost: true, icon: 'eye_off' }),
          badge('Hides in 30s', 'warn'),
        );

        timer = setTimeout(hideNow, REVEAL_TTL_MS);
      },
    };
  }

  loader = await loadInto(
    body,
    () => {
      clearAllReveals();
      const q = new URLSearchParams();
      if (selectedCategory) q.set('category', selectedCategory);
      if (envScope === 'advanced') q.set('advanced', 'true');
      const qs = q.toString();
      return getOrThrow(ctx, `/api/env${qs ? `?${qs}` : ''}`);
    },
    (el, data) => {
      const allKeys = Array.isArray(data && data.keys) ? data.keys : [];
      const keys = envScope === 'advanced'
        ? allKeys.filter((k) => k.advanced || k.source === 'advanced')
        : allKeys;

      if (categorySelect.options.length <= 1) {
        const cats = [...new Set(allKeys.map((k) => k.category).filter(Boolean))].sort();
        for (const c of cats) {
          categorySelect.append(h('option', { value: c, text: c }));
        }
      }

      if (data && data.usingOverlay) {
        el.append(
          banner(
            `Environment directory is read-only; updates are written to overlay file (${data.overlayFile || 'data-dir'}).`,
            'info',
          ),
        );
      }

      const tableSlot = h('div');
      el.append(tableSlot);

      drawTable = () => {
        clearAllReveals();
        clear(tableSlot);
        const needle = searchInput.value.trim().toLowerCase();
        const visible = keys.filter(
          (k) => !needle || `${k.key} ${k.category || ''} ${k.description || ''}`.toLowerCase().includes(needle),
        );

        if (!visible.length) {
          tableSlot.append(
            emptyBox(
              keys.length
                ? 'No environment keys match your filter.'
                : envScope === 'advanced'
                  ? 'No .env.advanced keys configured.'
                  : 'No environment keys found.',
              needle
                ? button(
                    'Clear filter',
                    () => {
                      searchInput.value = '';
                      drawTable();
                      if (typeof searchInput.focus === 'function') searchInput.focus();
                    },
                    { size: 'sm' },
                  )
                : button('Add Key', () => openKeyDrawer(null), { primary: true, size: 'sm' }),
            ),
          );
          return;
        }

        const valueCells = new Map();
        for (const entry of visible) {
          valueCells.set(entry.key, renderValueCell(entry));
        }

        tableSlot.append(
          table(
            [
              {
                label: 'Key',
                render: (entry) =>
                  h(
                    'div',
                    { class: 'dp-stack' },
                    h('code', { class: 'dp-mono', text: entry.key }),
                    entry.description ? h('span', { class: 'dp-field-hint', text: entry.description }) : null,
                  ),
              },
              {
                label: 'Source',
                render: (entry) =>
                  h(
                    'div',
                    { class: 'dp-row' },
                    badge(entry.category || 'custom'),
                    entry.isSet && entry.source && entry.source !== 'unset' ? badge(entry.source, 'mono') : null,
                    entry.restartRequired ? badge('Restart', 'warn') : null,
                  ),
              },
              {
                label: 'Value',
                render: (entry) => valueCells.get(entry.key).el,
              },
              {
                label: 'Actions',
                align: 'right',
                render: (entry) => {
                  const vc = valueCells.get(entry.key);
                  return h(
                    'div',
                    { class: 'dp-row-actions' },
                    entry.isSet && entry.isPassword
                      ? button('Reveal', () => vc.reveal(), { size: 'sm', icon: 'eye' })
                      : null,
                    button(entry.isSet ? 'Update' : 'Set', () => openKeyDrawer(entry), { size: 'sm' }),
                    entry.isSet
                      ? button(
                          'Unset',
                          async () => {
                            const ok = await confirmDialog({
                              title: `Unset ${entry.key}?`,
                              message: `Remove "${entry.key}" from the environment file. Dependent features may stop working until it is set again.`,
                              confirmLabel: 'Unset Key',
                              danger: true,
                            });
                            if (!ok) return;
                            const res = await act(
                              ctx,
                              ctx.api('/api/env', { method: 'DELETE', body: { key: entry.key } }),
                              `${entry.key} unset`,
                            );
                            if (res.ok && !(res.data && res.data.ok === false)) {
                              clearAllReveals();
                              if (res.data && res.data.restartRequired) showRestartBanner(entry.key);
                              await loader.refresh(false);
                            }
                          },
                          { danger: true, size: 'sm' },
                        )
                      : null,
                  );
                },
              },
            ],
            visible,
          ),
        );
      };

      drawTable();
    },
  );

  return () => {
    clearAllReveals();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('hashchange', onLifecycleClear);
      window.removeEventListener('mochi:signout', onLifecycleClear);
      window.removeEventListener('pagehide', onLifecycleClear);
    }
  };
}

export const render = mount;

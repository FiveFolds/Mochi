/**
 * static/pages/mcp.js - Dedicated MCP Servers & Built-In Catalog Page
 *
 * Wired 100% to /api/mcp/servers* and /api/mcp/catalog*.
 * Strict separation of Configured/Enabled vs Verified:
 * - Shows Enabled / Disabled from real config.
 * - Shows "Untested" when no test exists for the current config signature.
 * - Shows Verified / Failed ONLY after running POST /api/mcp/servers/:name/test,
 *   and invalidates automatically on edit or config change.
 * - Places test time, elapsed ms, tool count, and error inside a native disclosure.
 * - Zero inline style attributes (strict CSP safe).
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
  listOf,
  fmtNum,
  fmtTime,
  fmtRelative,
  debounce,
} from './_ui.js';

const SERVER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MASKED_SENTINEL_RE = /^(?:«redacted|\*{3,})/i;

function isActionOk(res) {
  return Boolean(res && res.ok && !(res.data && res.data.ok === false));
}

function parseLines(text) {
  return String(text || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseCsv(text) {
  return String(text || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isMaskedValue(val) {
  return typeof val === 'string' && MASKED_SENTINEL_RE.test(val.trim());
}

/** Fingerprint of the server's active config so any edit invalidates stale test results. */
function configSignature(s) {
  if (!s || typeof s !== 'object') return '';
  return JSON.stringify({
    transport: s.transport || 'stdio',
    command: s.command || '',
    args: Array.isArray(s.args) ? s.args : [],
    url: s.url || '',
    authType: s.authType || 'none',
    envKeys: s.env && typeof s.env === 'object' ? Object.keys(s.env).sort() : [],
    headerKeys: s.headers && typeof s.headers === 'object' ? Object.keys(s.headers).sort() : [],
    updatedAt: s.updatedAt || '',
  });
}

function createKvEditor(initialMap, keyPlaceholder, valPlaceholder, addLabel) {
  const rowsHost = h('div', { class: 'dp-kv-editor' });
  const rows = [];

  function addRow(k = '', v = '') {
    const masked = isMaskedValue(v);
    const keyInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: keyPlaceholder,
      value: k,
      autocomplete: 'off',
    });
    const valInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: masked ? `${v} (preserved if blank)` : valPlaceholder,
      value: masked ? '' : v,
      autocomplete: 'off',
    });
    const entry = { keyInput, valInput, masked, originalKey: k };
    const removeBtn = button(
      'Remove',
      () => {
        const idx = rows.indexOf(entry);
        if (idx >= 0) rows.splice(idx, 1);
        rowEl.remove();
      },
      { size: 'sm', ghost: true, icon: 'trash' },
    );
    const rowEl = h('div', { class: 'dp-row' }, keyInput, valInput, removeBtn);
    rows.push(entry);
    rowsHost.append(rowEl);
  }

  const entries = initialMap && typeof initialMap === 'object' ? Object.entries(initialMap) : [];
  if (entries.length) {
    for (const [k, v] of entries) addRow(k, String(v ?? ''));
  }

  const root = h(
    'div',
    { class: 'dp-stack' },
    rowsHost,
    h('div', { class: 'dp-row' }, button(addLabel, () => addRow('', ''), { size: 'sm', ghost: true, icon: 'plus' })),
  );

  function readMap(isEdit) {
    const out = {};
    let touched = false;
    let preservedMasked = false;
    for (const r of rows) {
      const k = r.keyInput.value.trim();
      const v = r.valInput.value;
      if (!k) continue;
      if (r.masked && !v) {
        preservedMasked = true;
        continue;
      }
      out[k] = v;
      touched = true;
    }
    const origCount = entries.length;
    if (isEdit && preservedMasked && !touched && rows.length === origCount) {
      return undefined;
    }
    if (!Object.keys(out).length && !isEdit) return undefined;
    return out;
  }

  return { el: root, readMap };
}

export async function mount(container, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const metricsHost = h('div');
  const tabsHost = h('div', { class: 'dp-toolbar-tabs' });
  const resultsEl = h('div', { class: 'dp-section' });

  let activeTab = 'servers';
  let searchQuery = '';
  let latestData = null;
  let loader = null;

  /**
   * Session-only live verification results populated strictly by POST /api/mcp/servers/:name/test.
   * Keyed by server name; invalidated whenever configSignature(server) changes or after edit.
   */
  const testResults = new Map();
  const testingSet = new Set();

  const searchInput = h('input', {
    type: 'search',
    class: 'dp-input dp-search-input',
    placeholder: 'Search MCP servers or catalog…',
    'aria-label': 'Search MCP servers or catalog',
    autocomplete: 'off',
  });

  const applySearch = debounce(() => {
    searchQuery = searchInput.value.trim().toLowerCase();
    if (latestData) drawActivePane(resultsEl, latestData);
  }, 150);
  searchInput.addEventListener('input', applySearch);

  function clearSearchAndFocus() {
    searchInput.value = '';
    searchQuery = '';
    if (typeof applySearch.cancel === 'function') applySearch.cancel();
    if (latestData) drawActivePane(resultsEl, latestData);
    if (typeof searchInput.focus === 'function') searchInput.focus();
  }

  function currentProbeFor(server) {
    const entry = testResults.get(server.name);
    if (!entry) return null;
    if (entry.signature !== configSignature(server)) {
      testResults.delete(server.name);
      return null;
    }
    return entry;
  }

  function renderTabs(data) {
    clear(tabsHost);
    const servers = listOf(data, 'servers');
    const catalog = listOf(data, 'catalog');
    tabsHost.append(
      segmentedTabs(
        [
          { id: 'servers', label: 'Configured Servers', count: servers.length },
          { id: 'catalog', label: 'Catalog', count: catalog.length },
        ],
        activeTab,
        (next) => {
          activeTab = next;
          if (latestData) drawActivePane(resultsEl, latestData);
        },
      ),
    );
  }

  function renderMetrics(data) {
    clear(metricsHost);
    const servers = listOf(data, 'servers');
    const catalog = listOf(data, 'catalog');
    const enabledCount = servers.filter((s) => s.enabled !== false).length;
    let verifiedCount = 0;
    let failedCount = 0;
    for (const s of servers) {
      const tr = currentProbeFor(s);
      if (tr) {
        if (tr.ok) verifiedCount++;
        else failedCount++;
      }
    }
    metricsHost.append(
      metricGrid(
        metricTile('Configured', fmtNum(servers.length), `${fmtNum(enabledCount)} enabled`),
        metricTile('Verified', fmtNum(verifiedCount), verifiedCount ? 'Passed live test' : 'Run Test to verify', verifiedCount ? { tone: 'ok' } : {}),
        metricTile('Failed tests', fmtNum(failedCount), failedCount ? 'Inspect error details' : 'None this session', failedCount ? { tone: 'danger' } : {}),
        metricTile('Catalog', fmtNum(catalog.length), 'Installable templates'),
      ),
    );
  }

  function openInspectionDrawer(server, result) {
    const tools = listOf(result, 'tools');
    const prompts = listOf(result, 'prompts');
    const resources = listOf(result, 'resources');
    const drawerBody = h(
      'div',
      { class: 'dp-section' },
      kvGrid([
        ['Verification', pillBadge(result.ok ? 'Verified' : 'Failed', result.ok ? 'ok' : 'bad')],
        ['Tested at', fmtTime(result.testedAt)],
        ['Elapsed', `${fmtNum(result.latencyMs)} ms`],
        ['Tools', fmtNum(tools.length)],
        ['Prompts', fmtNum(prompts.length)],
        ['Resources', fmtNum(resources.length)],
      ]),
      result.error ? banner(result.error, 'danger') : null,
      card(
        { title: 'Discovered tools', subtitle: `${fmtNum(tools.length)} tools` },
        tools.length
          ? table(
              [
                { label: 'Tool', render: (t) => h('code', { class: 'dp-mono', text: t.name }) },
                { label: 'Description', render: (t) => h('span', { class: 'dp-wrap-text', text: t.description || '—' }) },
              ],
              tools,
            )
          : emptyBox('Server exposed no tools.'),
      ),
      prompts.length
        ? card(
            { title: 'Prompts', subtitle: `${fmtNum(prompts.length)} prompts` },
            table(
              [
                { label: 'Name', render: (p) => h('code', { class: 'dp-mono', text: p.name }) },
                { label: 'Description', render: (p) => p.description || '—' },
              ],
              prompts,
            ),
          )
        : null,
      resources.length
        ? card(
            { title: 'Resources', subtitle: `${fmtNum(resources.length)} resources` },
            table(
              [
                { label: 'Name', render: (r) => r.name || '—' },
                { label: 'URI', render: (r) => h('code', { class: 'dp-mono', text: r.uri || '—' }) },
              ],
              resources,
            ),
          )
        : null,
    );

    const handle = openDrawer({
      title: `Test result: ${server.name}`,
      subtitle: `${server.transport} · ${fmtRelative(result.testedAt)}`,
      body: drawerBody,
      footer: button('Close', () => handle.close()),
    });
  }

  async function runServerTest(server) {
    if (testingSet.has(server.name)) return;
    testingSet.add(server.name);
    if (latestData) drawActivePane(resultsEl, latestData);
    const sig = configSignature(server);
    const started = Date.now();
    try {
      const res = await ctx.api(`/api/mcp/servers/${encodeURIComponent(server.name)}/test`, {
        method: 'POST',
        body: {},
      });
      const latencyMs = Math.max(1, Date.now() - started);
      if (!res.ok) {
        const msg = errMsg(res, 'Connection test failed');
        testResults.set(server.name, {
          ok: false,
          signature: sig,
          latencyMs,
          tools: [],
          prompts: [],
          resources: [],
          error: msg,
          testedAt: Date.now(),
        });
        ctx.toast(`${server.name}: ${msg}`, 'error');
      } else {
        const d = res.data || {};
        const tools = listOf(d, 'tools');
        const prompts = listOf(d, 'prompts');
        const resources = listOf(d, 'resources');
        const passed = Boolean(d.ok);
        testResults.set(server.name, {
          ok: passed,
          signature: sig,
          latencyMs,
          tools,
          prompts,
          resources,
          error: d.error || undefined,
          testedAt: Date.now(),
        });
        if (passed) {
          ctx.toast(`Verified ${server.name}: ${tools.length} tools (${latencyMs} ms)`, 'success');
        } else {
          ctx.toast(`${server.name} failed: ${d.error || 'Unknown error'}`, 'error');
        }
      }
    } finally {
      testingSet.delete(server.name);
      if (latestData) {
        renderMetrics(latestData);
        drawActivePane(resultsEl, latestData);
      }
    }
  }

  function openServerDrawer(existingServer = null) {
    const isEdit = Boolean(existingServer);
    const s = existingServer || {};
    const errHost = h('div');

    const nameInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      value: s.name || '',
      placeholder: 'e.g. filesystem or context7',
      disabled: isEdit,
      autocomplete: 'off',
    });

    const transportSel = h(
      'select',
      { class: 'dp-select' },
      ['stdio', 'http', 'sse'].map((t) => h('option', { value: t, text: t, selected: (s.transport || 'stdio') === t })),
    );

    const commandInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      value: s.command || '',
      placeholder: 'npx, uvx, or absolute executable path',
      autocomplete: 'off',
    });

    const argsInput = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '4',
      placeholder: 'One argument per line\n-y\n@modelcontextprotocol/server-memory',
    });
    argsInput.value = Array.isArray(s.args) ? s.args.join('\n') : '';

    const urlInput = h('input', {
      type: 'url',
      class: 'dp-input dp-mono',
      value: s.url || '',
      placeholder: 'https://mcp.example.com/mcp',
      autocomplete: 'off',
    });

    const authSel = h(
      'select',
      { class: 'dp-select' },
      ['none', 'bearer', 'oauth'].map((a) => h('option', { value: a, text: a, selected: (s.authType || 'none') === a })),
    );

    const envEditor = createKvEditor(s.env, 'ENV_KEY', '${ENV_VAR} or value', 'Add env variable');
    const headersEditor = createKvEditor(s.headers, 'Header-Name', 'Bearer ${API_TOKEN}', 'Add header');

    const includeInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      value: Array.isArray(s.toolInclude) ? s.toolInclude.join(', ') : '',
      placeholder: 'Optional comma-separated allowlist',
      autocomplete: 'off',
    });
    const excludeInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      value: Array.isArray(s.toolExclude) ? s.toolExclude.join(', ') : '',
      placeholder: 'Optional comma-separated blocklist',
      autocomplete: 'off',
    });

    let enabled = s.enabled !== false;

    const stdioFields = h(
      'div',
      { class: 'dp-form' },
      field('Command', commandInput, 'Executable name or path (e.g. npx, uvx, node).'),
      field('Arguments (one per line)', argsInput),
      h(
        'div',
        { class: 'dp-field' },
        h('span', { class: 'dp-field-label', text: 'Environment variables' }),
        h('span', { class: 'dp-field-hint', text: 'Use ${VAR_NAME} to reference secrets stored on #keys without hardcoding them.' }),
        envEditor.el,
      ),
    );

    const remoteFields = h(
      'div',
      { class: 'dp-form' },
      h('div', { class: 'dp-grid-2' }, field('Endpoint URL', urlInput), field('Authentication type', authSel)),
      h(
        'div',
        { class: 'dp-field' },
        h('span', { class: 'dp-field-label', text: 'HTTP headers' }),
        h('span', { class: 'dp-field-hint', text: 'Supports ${ENV_VAR} placeholders (e.g. Authorization: Bearer ${MY_TOKEN}).' }),
        headersEditor.el,
      ),
    );

    function syncTransportVisibility() {
      const isStdio = transportSel.value === 'stdio';
      stdioFields.hidden = !isStdio;
      remoteFields.hidden = isStdio;
    }
    syncTransportVisibility();
    transportSel.addEventListener('change', syncTransportVisibility);

    let drawerHandle = null;
    const submit = async () => {
      clear(errHost);
      const name = isEdit ? s.name : nameInput.value.trim();
      if (!SERVER_NAME_RE.test(name)) {
        errHost.append(banner('Server name must be lowercase alphanumeric, dashes, or underscores (1–64 chars).', 'danger'));
        return;
      }

      const transport = transportSel.value;
      const payload = {
        transport,
        enabled,
      };
      if (!isEdit) payload.name = name;

      if (transport === 'stdio') {
        const command = commandInput.value.trim();
        if (!command) {
          errHost.append(banner('Command is required for stdio transport.', 'danger'));
          return;
        }
        payload.command = command;
        const args = parseLines(argsInput.value);
        if (args.length || isEdit) payload.args = args;
        const envMap = envEditor.readMap(isEdit);
        if (envMap !== undefined) payload.env = envMap;
      } else {
        const url = urlInput.value.trim();
        if (!url) {
          errHost.append(banner('Endpoint URL is required for HTTP/SSE transport.', 'danger'));
          return;
        }
        payload.url = url;
        payload.authType = authSel.value;
        const headerMap = headersEditor.readMap(isEdit);
        if (headerMap !== undefined) payload.headers = headerMap;
      }

      const inc = parseCsv(includeInput.value);
      const exc = parseCsv(excludeInput.value);
      if (inc.length || (isEdit && Array.isArray(s.toolInclude) && s.toolInclude.length)) payload.toolInclude = inc;
      if (exc.length || (isEdit && Array.isArray(s.toolExclude) && s.toolExclude.length)) payload.toolExclude = exc;

      const endpoint = isEdit ? `/api/mcp/servers/${encodeURIComponent(name)}` : '/api/mcp/servers';
      const method = isEdit ? 'PUT' : 'POST';
      const res = await act(
        ctx,
        ctx.api(endpoint, { method, body: payload }),
        isEdit ? `Updated MCP server "${name}"` : `Added MCP server "${name}"`,
      );
      if (isActionOk(res)) {
        // Invalidate any prior verification result whenever config changes
        testResults.delete(name);
        drawerHandle?.close();
        activeTab = 'servers';
        await reload(true);
      } else {
        errHost.append(banner(errMsg(res, 'Could not save MCP server'), 'danger'));
      }
    };

    drawerHandle = openDrawer({
      title: isEdit ? `Edit ${s.name}` : 'Add MCP server',
      subtitle: isEdit ? 'Saving changes clears previous verification status' : 'Configure a stdio, HTTP, or SSE server',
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
        h('div', { class: 'dp-grid-2' }, field('Server name', nameInput), field('Transport', transportSel)),
        toggleSwitch(enabled, (v) => { enabled = v; }, 'Enabled'),
        stdioFields,
        remoteFields,
        h('div', { class: 'dp-grid-2' }, field('Tool include filter', includeInput), field('Tool exclude filter', excludeInput)),
      ),
      footer: h(
        'div',
        { class: 'dp-row' },
        button('Cancel', () => drawerHandle?.close(), { ghost: true }),
        button(isEdit ? 'Save changes' : 'Add server', submit, { primary: true }),
      ),
    });
  }

  function renderTestDisclosure(server, probe) {
    if (!probe) return null;
    const summaryText = probe.ok
      ? `Last test: Verified · ${fmtNum(probe.tools.length)} tools · ${fmtNum(probe.latencyMs)} ms · ${fmtRelative(probe.testedAt)}`
      : `Last test: Failed · ${fmtNum(probe.latencyMs)} ms · ${fmtRelative(probe.testedAt)}`;

    return h(
      'details',
      { class: 'dp-disclosure', open: !probe.ok ? true : undefined },
      h('summary', { class: 'dp-muted tabular-nums', text: summaryText }),
      h(
        'div',
        { class: 'dp-stack' },
        probe.error ? banner(probe.error, 'danger') : null,
        kvGrid([
          ['Tested', fmtTime(probe.testedAt)],
          ['Elapsed', `${fmtNum(probe.latencyMs)} ms`],
          ['Discovered', `${fmtNum(probe.tools.length)} tools · ${fmtNum(probe.prompts.length)} prompts · ${fmtNum(probe.resources.length)} resources`],
        ]),
        probe.ok
          ? h('div', { class: 'dp-row' }, button('Inspect tools & prompts', () => openInspectionDrawer(server, probe), { size: 'sm', ghost: true }))
          : null,
      ),
    );
  }

  function renderServerRow(s) {
    const enabled = s.enabled !== false;
    const isTesting = testingSet.has(s.name);
    const probe = currentProbeFor(s);
    const targetText = s.transport === 'stdio'
      ? [s.command, ...(Array.isArray(s.args) ? s.args : [])].filter(Boolean).join(' ')
      : (s.url || '—');

    const envKeys = s.env && typeof s.env === 'object' ? Object.keys(s.env) : [];
    const headerKeys = s.headers && typeof s.headers === 'object' ? Object.keys(s.headers) : [];

    let verificationPill;
    if (isTesting) {
      verificationPill = pillBadge('Testing…', 'info');
    } else if (probe) {
      verificationPill = probe.ok ? pillBadge('Verified', 'ok') : pillBadge('Failed', 'bad');
    } else {
      verificationPill = badge('Untested');
    }

    const enabledSwitch = toggleSwitch(
      enabled,
      async (next, e) => {
        const res = await act(
          ctx,
          ctx.api(`/api/mcp/servers/${encodeURIComponent(s.name)}/enabled`, { method: 'PUT', body: { enabled: next } }),
          next ? `Enabled "${s.name}"` : `Disabled "${s.name}"`,
        );
        if (isActionOk(res)) {
          await reload(true);
        } else if (e && e.target) {
          e.target.checked = enabled;
        }
      },
      'Enabled',
    );

    return h(
      'article',
      { class: 'dp-divided-item' },
      h(
        'div',
        { class: 'dp-stack' },
        h(
          'div',
          { class: 'dp-between' },
          h(
            'div',
            { class: 'dp-stack' },
            h(
              'div',
              { class: 'dp-row' },
              h('strong', { text: s.name }),
              badge(s.transport || 'stdio', 'mono'),
              s.transport !== 'stdio' && s.authType && s.authType !== 'none' ? badge(`auth: ${s.authType}`, 'info') : null,
              pillBadge(enabled ? 'Enabled' : 'Disabled', enabled ? 'info' : 'neutral', { dot: false }),
              verificationPill,
            ),
            h('code', { class: 'dp-mono dp-muted dp-wrap-text', text: targetText || '—' }),
            envKeys.length || headerKeys.length
              ? h(
                  'div',
                  { class: 'dp-row' },
                  ...envKeys.map((k) => badge(`env:${k}`, 'mono')),
                  ...headerKeys.map((k) => badge(`header:${k}`, 'mono')),
                )
              : null,
          ),
          h(
            'div',
            { class: 'dp-row-actions' },
            enabledSwitch,
            button(isTesting ? 'Testing…' : 'Test', () => runServerTest(s), {
              size: 'sm',
              primary: !probe,
              disabled: isTesting,
              icon: 'play',
            }),
            button('Edit', () => openServerDrawer(s), { size: 'sm', icon: 'edit' }),
            button(
              'Remove',
              async () => {
                const ok = await confirmDialog({
                  title: `Remove ${s.name}`,
                  message: `Remove MCP server "${s.name}" from configuration?`,
                  confirmLabel: 'Remove',
                  danger: true,
                });
                if (!ok) return;
                const res = await act(ctx, ctx.api(`/api/mcp/servers/${encodeURIComponent(s.name)}`, { method: 'DELETE' }), `Removed "${s.name}"`);
                if (isActionOk(res)) {
                  testResults.delete(s.name);
                  await reload(true);
                }
              },
              { size: 'sm', danger: true, icon: 'trash' },
            ),
          ),
        ),
        renderTestDisclosure(s, probe),
      ),
    );
  }

  function drawServersPane(target, servers) {
    const filtered = servers.filter((s) => {
      if (!searchQuery) return true;
      const hay = `${s.name} ${s.transport || ''} ${s.command || ''} ${(s.args || []).join(' ')} ${s.url || ''}`.toLowerCase();
      return hay.includes(searchQuery);
    });

    if (!filtered.length) {
      target.append(
        emptyBox(
          servers.length
            ? 'No configured MCP servers match your search.'
            : 'No MCP servers configured yet. Add a custom server or install one from the Catalog tab.',
          servers.length
            ? button('Clear search', clearSearchAndFocus, { size: 'sm' })
            : h(
                'div',
                { class: 'dp-row' },
                button('Add server', () => openServerDrawer(null), { primary: true, size: 'sm', icon: 'plus' }),
                button(
                  'Browse catalog',
                  () => {
                    activeTab = 'catalog';
                    if (latestData) {
                      renderTabs(latestData);
                      drawActivePane(resultsEl, latestData);
                    }
                  },
                  { size: 'sm' },
                ),
              ),
        ),
      );
      return;
    }

    target.append(
      card(
        {
          title: 'Configured servers',
          subtitle: `${fmtNum(filtered.length)} shown · verification runs on demand`,
        },
        h('div', { class: 'dp-divided-list' }, filtered.map(renderServerRow)),
      ),
    );
  }

  function drawCatalogPane(target, catalog, servers) {
    const installedNames = new Set(servers.map((s) => s.name));
    const filtered = catalog.filter((c) => {
      if (!searchQuery) return true;
      const hay = `${c.id} ${c.name} ${c.description || ''} ${c.transport || ''}`.toLowerCase();
      return hay.includes(searchQuery);
    });

    if (!filtered.length) {
      target.append(
        emptyBox(
          catalog.length ? 'No catalog templates match your search.' : 'MCP catalog is empty.',
          catalog.length ? button('Clear search', clearSearchAndFocus, { size: 'sm' }) : null,
        ),
      );
      return;
    }

    const listEl = h('div', { class: 'dp-divided-list' });
    for (const entry of filtered) {
      const serverName = entry.name || entry.id;
      const installed = installedNames.has(serverName);
      const preview = entry.transport === 'stdio'
        ? [entry.command, ...(entry.args || [])].filter(Boolean).join(' ')
        : (entry.url || '—');
      const envKeys = entry.env && typeof entry.env === 'object' ? Object.keys(entry.env) : [];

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
                h('strong', { text: serverName }),
                badge(entry.transport || 'stdio', 'mono'),
                installed ? pillBadge('Installed', 'ok', { dot: false }) : null,
              ),
              h('p', { class: 'dp-muted dp-wrap-text', text: entry.description || '' }),
              h('code', { class: 'dp-mono dp-muted dp-wrap-text', text: preview }),
              envKeys.length
                ? h(
                    'div',
                    { class: 'dp-row' },
                    h('span', { class: 'dp-muted', text: 'Uses env:' }),
                    ...envKeys.map((k) => badge(k, 'mono')),
                  )
                : null,
            ),
            h(
              'div',
              { class: 'dp-row-actions' },
              installed
                ? button(
                    'Uninstall',
                    async () => {
                      const ok = await confirmDialog({
                        title: `Uninstall ${serverName}`,
                        message: `Remove "${serverName}" from your configured MCP servers?`,
                        confirmLabel: 'Uninstall',
                        danger: true,
                      });
                      if (!ok) return;
                      const res = await act(ctx, ctx.api(`/api/mcp/servers/${encodeURIComponent(serverName)}`, { method: 'DELETE' }), `Removed "${serverName}"`);
                      if (isActionOk(res)) {
                        testResults.delete(serverName);
                        await reload(true);
                      }
                    },
                    { size: 'sm', danger: true, icon: 'trash' },
                  )
                : button(
                    'Install',
                    async () => {
                      const res = await act(
                        ctx,
                        ctx.api('/api/mcp/catalog/install', { method: 'POST', body: { id: entry.id, name: serverName } }),
                        `Installed "${serverName}"`,
                      );
                      if (isActionOk(res)) {
                        await reload(true);
                      }
                    },
                    { size: 'sm', primary: true, icon: 'plus' },
                  ),
            ),
          ),
        ),
      );
    }

    target.append(card({ title: 'Built-in catalog', subtitle: `${fmtNum(filtered.length)} templates` }, listEl));
  }

  function drawActivePane(target, data) {
    clear(target);
    const servers = listOf(data, 'servers');
    const catalog = listOf(data, 'catalog');
    if (activeTab === 'servers') {
      drawServersPane(target, servers);
    } else {
      drawCatalogPane(target, catalog, servers);
    }
  }

  const filterBar = toolbar(
    tabsHost,
    h('label', { class: 'dp-search-box' }, icon('search', 16, 'dp-search-icon'), searchInput),
  );

  wrap.append(metricsHost, filterBar, resultsEl);
  container.append(
    pageHeader(
      'MCP Servers',
      'Model Context Protocol transports, on-demand verification, and catalog',
      button('Refresh', () => reload(true), { ghost: true, icon: 'refresh' }),
      button('Add server', () => openServerDrawer(null), { primary: true, icon: 'plus' }),
    ),
    wrap,
  );

  const fetchAll = async () => {
    const [serversData, catalogRes] = await Promise.all([
      getOrThrow(ctx, '/api/mcp/servers'),
      ctx.api('/api/mcp/catalog'),
    ]);
    return {
      servers: listOf(serversData, 'servers'),
      catalog: catalogRes.ok ? listOf(catalogRes.data, 'catalog', 'servers') : [],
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
    if (typeof applySearch.cancel === 'function') applySearch.cancel();
  };
}

export const render = mount;

import {
  h,
  clear,
  pageHeader,
  loadInto,
  getOrThrow,
  emptyBox,
  button,
  field,
  icon,
  fmtNum,
} from './_ui.js';

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const body = h('div', { class: 'dp-section' });
  const source = h(
    'select',
    { class: 'dp-input' },
    [
      { v: 'all', t: 'All logs (events + audit)' },
      { v: 'events', t: 'Events only' },
      { v: 'audit', t: 'Security audit' },
    ].map((o) => h('option', { value: o.v, text: o.t })),
  );
  const level = h(
    'select',
    { class: 'dp-input' },
    [
      { v: '', t: 'All levels' },
      { v: 'info', t: 'Info (30)' },
      { v: 'warn', t: 'Warn (40)' },
      { v: 'error', t: 'Error (50)' },
      { v: 'debug', t: 'Debug (20)' },
    ].map((l) => h('option', { value: l.v, text: l.t })),
  );
  const limit = h(
    'select',
    { class: 'dp-input' },
    ['100', '250', '500'].map((l) => h('option', { value: l, text: `${l} lines` })),
  );
  const search = h('input', {
    type: 'search',
    class: 'dp-search-input',
    placeholder: 'Search log message...',
    'aria-label': 'Search logs',
    autocomplete: 'off',
  });
  const countLabel = h('span', { class: 'dp-mono dp-muted tabular-nums', text: 'Showing 0 lines' });
  const liveToggle = h('input', { type: 'checkbox' });
  let liveTimer = null;

  source.addEventListener('change', () => load());
  level.addEventListener('change', () => load());
  limit.addEventListener('change', () => load());
  search.addEventListener('input', () => load());
  liveToggle.addEventListener('change', () => {
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
    if (liveToggle.checked) {
      const intervalMs = Math.max(1000, Math.min(60000, Number(window.__mochiDashboardPrefs?.autoRefreshIntervalMs) || 4000));
      liveTimer = setInterval(() => {
        if (root.isConnected !== false) load();
      }, intervalMs);
    }
  });

  const toolbar = h(
    'div',
    { class: 'dp-row dp-between', style: 'align-items:flex-end;gap:14px' },
    h(
      'div',
      { class: 'dp-row', style: 'margin:0;align-items:flex-end;gap:12px' },
      field('Source', source),
      field('Level', level),
      field('Limit', limit),
      h('label', { class: 'dp-search-box', style: 'margin-bottom:12px' }, icon('search', 16, 'dp-search-icon'), search),
    ),
    h('div', { style: 'margin-bottom:16px' }, countLabel),
  );
  toolbar.querySelectorAll('.dp-field').forEach((f) => {
    f.style.minWidth = '130px';
  });

  wrap.append(toolbar, body);

  root.append(
    pageHeader(
      'Logs',
      'Live runtime and security audit logs (credentials automatically scrubbed)',
      h('label', { class: 'dp-inline', style: 'cursor:pointer' }, liveToggle, h('span', { text: 'Live tail' })),
      button('Refresh', () => load(), { primary: true, icon: 'refresh' }),
    ),
    wrap,
  );

  async function load() {
    const q = new URLSearchParams();
    q.set('source', source.value || 'all');
    q.set('limit', limit.value || '100');
    if (level.value) q.set('level', level.value);
    if (search.value.trim()) q.set('q', search.value.trim());

    await loadInto(body, () => getOrThrow(ctx, `/api/logs?${q}`), (el, data) => {
      const lines = Array.isArray(data) ? data : Array.isArray(data && data.lines) ? data.lines : [];
      const total = data && Number.isFinite(Number(data.total)) ? Number(data.total) : lines.length;
      countLabel.textContent = `Showing ${fmtNum(lines.length)} of ${fmtNum(total)} lines`;

      if (!lines.length) {
        el.append(emptyBox('No log lines match the current filter'));
        return;
      }

      const pre = h('section', { class: 'dp-console dp-log', role: 'log', 'aria-label': 'Log stream' });
      for (const l of lines) {
        if (typeof l === 'string') {
          const lv = /\berror\b/i.test(l) ? 'error' : /\bwarn\b/i.test(l) ? 'warn' : 'info';
          pre.append(h('div', { class: `dp-console-row dp-log-line dp-log-${lv}` },
            h('span', { class: 'dp-console-msg', text: l })));
          continue;
        }
        const timeStr = l.time ? new Date(l.time).toISOString().slice(11, 19) : (l.timestamp || '');
        const srcTag = l.source ? `[${l.source}]` : '[events]';
        const lvNum = typeof l.level === 'number' ? l.level : null;
        const lvStr = lvNum !== null ? `[${lvNum}]` : (l.level ? `[${l.level}]` : '');
        const sev =
          (lvNum !== null && lvNum >= 50) || String(l.level || '').toLowerCase() === 'error'
            ? 'error'
            : (lvNum !== null && lvNum >= 40) || String(l.level || '').toLowerCase() === 'warn'
              ? 'warn'
              : (lvNum !== null && lvNum <= 20) || String(l.level || '').toLowerCase() === 'debug'
                ? 'debug'
                : 'info';
        const msgText = l.message || l.msg || JSON.stringify(l);

        pre.append(
          h('div', { class: `dp-console-row dp-log-line dp-log-${sev}` },
            timeStr ? h('span', { class: 'dp-console-time', text: timeStr }) : null,
            h('span', { class: `dp-console-tag dp-log-${sev}`, text: [srcTag, lvStr].filter(Boolean).join(' ') }),
            h('span', { class: `dp-console-msg dp-log-${sev}`, text: msgText })),
        );
      }
      el.append(pre);
    });
  }

  await load();
  return () => {
    if (liveTimer) clearInterval(liveTimer);
  };
}

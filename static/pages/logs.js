import { h, pageHeader, loadInto, getOrThrow, emptyState, button, field, fmtNum } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const source = h(
    'select',
    { class: 'dp-input' },
    [
      { v: 'all', t: 'All logs (events + audit)' },
      { v: 'events', t: 'Runtime events' },
      { v: 'audit', t: 'Security & env audit' },
    ].map((o) => h('option', { value: o.v, text: o.t })),
  );
  const level = h(
    'select',
    { class: 'dp-input' },
    ['', 'error', 'warn', 'info', 'debug'].map((l) => h('option', { value: l, text: l || 'all levels' })),
  );
  const limit = h(
    'select',
    { class: 'dp-input' },
    ['100', '200', '500'].map((l) => h('option', { value: l, text: `${l} lines` })),
  );
  const search = h('input', {
    type: 'search',
    class: 'dp-input',
    placeholder: 'Search log message…',
    'aria-label': 'Search logs',
    autocomplete: 'off',
  });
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
      liveTimer = setInterval(() => {
        if (root.isConnected !== false) load();
      }, 4000);
    }
  });

  root.append(
    pageHeader(
      'Logs',
      'Live runtime and security audit logs (credentials automatically scrubbed)',
      field('Source', source),
      field('Level', level),
      field('Limit', limit),
      search,
      h('label', { class: 'dp-inline' }, liveToggle, ' Live tail'),
      button('Refresh', () => load()),
    ),
    body,
  );

  async function load() {
    const q = new URLSearchParams();
    q.set('source', source.value || 'all');
    q.set('limit', limit.value || '100');
    if (level.value) q.set('level', level.value);
    if (search.value.trim()) q.set('q', search.value.trim());
    await loadInto(body, () => getOrThrow(ctx, `/api/logs?${q}`), (el, data) => {
      const lines = Array.isArray(data) ? data : Array.isArray(data && data.lines) ? data.lines : [];
      if (!lines.length) {
        el.append(emptyState('No log lines match the current filter'));
        return;
      }
      const total = data && Number.isFinite(Number(data.total)) ? Number(data.total) : lines.length;
      el.append(h('div', { class: 'dp-muted', text: `Showing ${fmtNum(lines.length)} of ${fmtNum(total)} lines` }));
      const pre = h('div', { class: 'dp-log', role: 'log' });
      for (const l of lines) {
        const text =
          typeof l === 'string'
            ? l
            : [
                l.time ? new Date(l.time).toISOString().slice(11, 19) : l.timestamp || '',
                l.source ? `[${l.source}]` : '',
                l.level ? `[${l.level}]` : '',
                l.message || l.msg || JSON.stringify(l),
              ]
                .filter(Boolean)
                .join(' ');
        const lvNum = typeof l === 'object' && l && typeof l.level === 'number' ? l.level : 30;
        const lv =
          lvNum >= 50
            ? 'error'
            : lvNum >= 40
            ? 'warn'
            : typeof l === 'object' && l && l.level
            ? String(l.level).toLowerCase()
            : /\berror\b/i.test(text)
            ? 'error'
            : '';
        pre.append(h('div', { class: `dp-log-line${lv ? ' dp-log-' + lv.replace(/[^a-z]/g, '') : ''}`, text }));
      }
      el.append(pre);
    });
  }
  await load();
  return () => {
    if (liveTimer) clearInterval(liveTimer);
  };
}

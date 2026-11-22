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
  metricTile,
  icon,
  act,
  table,
  listOf,
  fmtNum,
  fmtTime,
} from './_ui.js';

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const stats = h('section', { class: 'dp-grid-3', 'aria-label': 'Session metrics' });
  const body = h('div', { class: 'dp-section' });
  const search = h('input', {
    type: 'search',
    class: 'dp-search-input',
    placeholder: 'Search sessions...',
    'aria-label': 'Search sessions',
    autocomplete: 'off',
  });
  let timer = null;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 250);
  });

  const searchBox = h('label', { class: 'dp-search-box' }, icon('search', 16, 'dp-search-icon'), search);
  const mobileSearch = h('input', {
    type: 'search',
    class: 'dp-search-input',
    placeholder: 'Search sessions...',
    'aria-label': 'Search sessions mobile',
    autocomplete: 'off',
  });
  mobileSearch.addEventListener('input', () => {
    search.value = mobileSearch.value;
    clearTimeout(timer);
    timer = setTimeout(load, 250);
  });
  const mobileSearchBox = h('label', { class: 'dp-search-box dp-mobile-only', style: 'width:100%' }, icon('search', 16, 'dp-search-icon'), mobileSearch);

  wrap.append(mobileSearchBox, stats, body);
  root.append(
    pageHeader(
      'Sessions',
      'Conversation transcripts, full-text search, export, and lifecycle management',
      searchBox,
      button('Refresh', () => load(), { primary: true, icon: 'refresh' }),
    ),
    wrap,
  );

  async function loadStats(sessionsList) {
    const res = await ctx.api('/api/sessions/stats');
    clear(stats);
    const active = Array.isArray(sessionsList) ? sessionsList.find((s) => s.active) : null;
    if (res.ok && res.data) {
      stats.append(
        metricTile('Total sessions', fmtNum(res.data.totalSessions), 'Stored transcripts'),
        metricTile('Total messages', fmtNum(res.data.totalMessages), 'Across all threads'),
        metricTile('Active session', active ? active.title || active.id : '—', 'Current web context'),
      );
    }
  }

  async function load() {
    const q = search.value.trim();
    mobileSearch.value = search.value;
    await loadInto(
      body,
      async () => {
        if (!q) return getOrThrow(ctx, '/api/sessions');
        return getOrThrow(ctx, `/api/sessions/search?q=${encodeURIComponent(q)}`);
      },
      (el, data) => {
        const sessions = listOf(data, 'sessions', 'results');
        loadStats(sessions);
        if (!sessions.length) {
          el.append(emptyBox(q ? 'No sessions match your search filter.' : 'No chat sessions recorded yet.'));
          return;
        }
        el.append(
          table(
            [
              {
                label: 'Title',
                render: (s) =>
                  h('div', { class: 'dp-row', style: 'margin:0;align-items:center;gap:8px' },
                    h('strong', { text: s.title || s.id }),
                    s.active ? pillBadge('Active', 'ok') : null),
              },
              {
                label: 'Messages',
                render: (s) => (s.messageCount !== undefined ? fmtNum(s.messageCount) : s.count !== undefined ? fmtNum(s.count) : '—'),
              },
              { label: 'Updated', render: (s) => fmtTime(s.updatedAt || s.updated_at || s.lastActivity || s.lastAt || s.createdAt) },
              {
                label: 'Actions',
                render: (s) =>
                  h(
                    'div',
                    { class: 'dp-row-actions' },
                    button('Open', () => ctx.openSession(s.id), { size: 'sm', primary: true }),
                    button(
                      'Export',
                      async () => {
                        const r = await ctx.api(`/api/sessions/${encodeURIComponent(s.id)}/export`);
                        if (!r.ok) {
                          ctx.toast(errMsg(r), 'error');
                          return;
                        }
                        ctx.download(`session-${s.id}.json`, JSON.stringify(r.data, null, 2));
                      },
                      { size: 'sm' },
                    ),
                    button(
                      'Delete',
                      async () => {
                        if (!ctx.confirm(`Delete session "${s.title || s.id}"?`)) return;
                        const r = await act(ctx, ctx.api(`/api/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE' }), 'Session deleted');
                        if (r.ok) load();
                      },
                      { danger: true, size: 'sm' },
                    ),
                  ),
              },
            ],
            sessions,
          ),
        );
      },
    );
  }

  await load();
  return () => clearTimeout(timer);
}

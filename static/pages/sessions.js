import { h, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, table, card, kvGrid, listOf, fmtNum, fmtTime } from './_ui.js';

export async function render(root, ctx) {
  const stats = h('div', { class: 'dp-stats' });
  const body = h('div', { class: 'dp-body' });
  const search = h('input', { type: 'search', class: 'dp-input', placeholder: 'Search sessions…', 'aria-label': 'Search sessions', autocomplete: 'off' });
  let timer = null;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  root.append(pageHeader('Sessions', 'Browse, search, open and delete chat sessions', search, button('Refresh', () => load())), stats, body);

  async function loadStats() {
    const res = await ctx.api('/api/sessions/stats');
    stats.replaceChildren();
    if (res.ok && res.data) {
      stats.append(kvGrid([['Total sessions', fmtNum(res.data.totalSessions)], ['Total messages', fmtNum(res.data.totalMessages)]]));
    }
  }

  async function load() {
    const q = search.value.trim();
    loadStats();
    await loadInto(body, async () => {
      if (!q) return getOrThrow(ctx, '/api/sessions');
      return getOrThrow(ctx, `/api/sessions/search?q=${encodeURIComponent(q)}`);
    }, (el, data) => {
      const sessions = listOf(data, 'sessions', 'results');
      if (!sessions.length) { el.append(emptyState(q ? 'No sessions match your search' : 'No sessions yet')); return; }
      el.append(table([
        { label: 'Title', render: (s) => h('span', null, s.title || s.id, s.active ? ' ' : '', s.active ? badge('active', 'ok') : null) },
        { label: 'Messages', render: (s) => (s.messageCount !== undefined ? fmtNum(s.messageCount) : undefined) },
        { label: 'Updated', render: (s) => fmtTime(s.updatedAt || s.updated_at || s.lastActivity) },
        {
          label: 'Actions',
          render: (s) => h('div', { class: 'dp-row-actions' },
            button('Open', () => ctx.openSession(s.id)),
            button('Export', async () => {
              const r = await ctx.api(`/api/sessions/${encodeURIComponent(s.id)}/export`);
              if (!r.ok) { ctx.toast(errMsg(r), 'error'); return; }
              ctx.download(`session-${s.id}.json`, JSON.stringify(r.data, null, 2));
            }),
            button('Delete', async () => {
              if (!ctx.confirm(`Delete session "${s.title || s.id}"?`)) return;
              const r = await act(ctx, ctx.api(`/api/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE' }), 'Session deleted');
              if (r.ok) load();
            }, { danger: true })),
        },
      ], sessions));
    });
  }
  await load();
  return () => clearTimeout(timer);
}

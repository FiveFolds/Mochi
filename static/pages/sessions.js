/**
 * static/pages/sessions.js — Conversation Sessions Manager (#sessions)
 *
 * Wired to GET/POST/DELETE /api/sessions, GET /api/sessions/search, GET /api/sessions/stats,
 * PATCH /api/sessions/:id, GET /api/sessions/:id/export, POST /api/sessions/import,
 * and POST /api/sessions/bulk-delete.
 *
 * Session title is the Open action (no repeated green Open buttons); select-all tracks
 * visible records and mixed indeterminate state; mutations sync back to the sidebar rail.
 */

import { loadSessions as syncSidebarSessions } from '../sessions.js';
import {
  h,
  clear,
  pageHeader,
  toolbar,
  card,
  metricGrid,
  metricTile,
  button,
  badge,
  pillBadge,
  table,
  field,
  banner,
  openDrawer,
  confirmDialog,
  emptyState,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  listOf,
  fmtNum,
  fmtTime,
  fmtRelative,
} from './_ui.js';

function downloadJson(ctx, filename, data) {
  const text = JSON.stringify(data, null, 2);
  if (ctx && typeof ctx.download === 'function') {
    ctx.download(filename, text);
    return;
  }
  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    ctx.toast('File download is unavailable in this environment', 'warning');
    return;
  }
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.setAttribute('download', filename);
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(href);
}

export async function mount(container, ctx) {
  let disposed = false;
  let searchTimer = null;
  let loader = null;
  let currentSessions = [];
  let selectAllEl = null;
  const selectedIds = new Set();

  const statsSlot = h('div');
  const bulkBarSlot = h('div');
  const listSlot = h('div', { class: 'dp-section' });

  const openInChat = (sessionId) => {
    if (ctx && typeof ctx.openChatSession === 'function') {
      ctx.openChatSession(sessionId);
    } else if (ctx && typeof ctx.openSession === 'function') {
      ctx.openSession(sessionId);
    } else if (ctx && typeof ctx.navigate === 'function') {
      ctx.navigate('chat');
    }
  };

  const syncRail = async () => {
    try {
      if (ctx && typeof ctx.refreshSessions === 'function') {
        await ctx.refreshSessions();
      } else if (typeof syncSidebarSessions === 'function') {
        await syncSidebarSessions();
      }
    } catch {
      /* sidebar sync is best-effort */
    }
  };

  const refresh = async (silent = false) => {
    if (disposed || !loader || typeof loader.refresh !== 'function') return;
    await loader.refresh(silent);
  };

  const syncSelectAllCheckbox = () => {
    if (!selectAllEl) return;
    const visibleCount = currentSessions.length;
    const selectedVisible = currentSessions.filter((s) => selectedIds.has(s.id)).length;
    selectAllEl.checked = visibleCount > 0 && selectedVisible === visibleCount;
    try {
      selectAllEl.indeterminate = selectedVisible > 0 && selectedVisible < visibleCount;
    } catch {
      /* MockElement safe */
    }
  };

  const renderBulkBar = () => {
    clear(bulkBarSlot);
    syncSelectAllCheckbox();
    const visibleSelected = currentSessions.filter((s) => selectedIds.has(s.id)).map((s) => s.id);
    if (visibleSelected.length === 0) return;
    const count = visibleSelected.length;

    bulkBarSlot.append(
      banner(
        `${fmtNum(count)} session${count === 1 ? '' : 's'} selected — bulk deletion permanently removes transcripts.`,
        'info',
        h(
          'div',
          { class: 'dp-row' },
          button(
            'Clear selection',
            () => {
              selectedIds.clear();
              renderBulkBar();
              refresh(true);
            },
            { size: 'sm', ghost: true },
          ),
          button(
            `Delete ${fmtNum(count)} selected`,
            async () => {
              const ids = [...visibleSelected];
              const ok = await confirmDialog({
                title: `Delete ${fmtNum(ids.length)} selected session${ids.length === 1 ? '' : 's'}?`,
                message: `This permanently deletes ${fmtNum(ids.length)} conversation transcript${ids.length === 1 ? '' : 's'} and removes them from the sidebar. This cannot be undone.`,
                confirmLabel: `Delete ${fmtNum(ids.length)} session${ids.length === 1 ? '' : 's'}`,
                danger: true,
              });
              if (!ok) return;
              const r = await act(
                ctx,
                ctx.api('/api/sessions/bulk-delete', { method: 'POST', body: { ids } }),
                `Deleted ${fmtNum(ids.length)} session${ids.length === 1 ? '' : 's'}`,
              );
              if (r && r.ok && !(r.data && r.data.ok === false)) {
                for (const id of ids) selectedIds.delete(id);
                renderBulkBar();
                await Promise.all([refresh(false), syncRail()]);
              }
            },
            { danger: true, size: 'sm', icon: 'trash' },
          ),
        ),
      ),
    );
  };

  const openCreateDrawer = () => {
    const titleInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'e.g. Architecture review',
      autocomplete: 'off',
    });

    let drawer = null;
    const submit = async () => {
      const title = (titleInput.value || '').trim();
      const bodyPayload = title ? { title } : {};
      const res = await act(
        ctx,
        ctx.api('/api/sessions', { method: 'POST', body: bodyPayload }),
        'Session created',
      );
      if (res && res.ok && !(res.data && res.data.ok === false)) {
        if (drawer && typeof drawer.close === 'function') drawer.close();
        await Promise.all([refresh(false), syncRail()]);
      }
    };

    const form = h(
      'form',
      {
        class: 'dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      field('Session title (optional)', titleInput, 'Leave blank for default "New Chat"'),
    );

    drawer = openDrawer({
      title: 'New session',
      subtitle: 'Create a fresh conversation thread',
      body: form,
      footer: h(
        'div',
        { class: 'dp-row-actions' },
        button('Cancel', () => drawer && drawer.close(), { ghost: true }),
        button('Create session', submit, { primary: true, icon: 'plus' }),
      ),
    });
  };

  const openRenameDrawer = (session) => {
    const titleInput = h('input', {
      type: 'text',
      class: 'dp-input',
      value: session.title || '',
      placeholder: 'Session title',
      autocomplete: 'off',
    });

    let drawer = null;
    const submit = async () => {
      const nextTitle = (titleInput.value || '').trim();
      if (!nextTitle) {
        ctx.toast('Session title cannot be empty', 'warning');
        return;
      }
      const res = await act(
        ctx,
        ctx.api(`/api/sessions/${encodeURIComponent(session.id)}`, {
          method: 'PATCH',
          body: { title: nextTitle },
        }),
        'Session renamed',
      );
      if (res && res.ok && !(res.data && res.data.ok === false)) {
        if (drawer && typeof drawer.close === 'function') drawer.close();
        await Promise.all([refresh(false), syncRail()]);
      }
    };

    const form = h(
      'form',
      {
        class: 'dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      field('Title', titleInput, `Session ID: ${session.id}`),
    );

    drawer = openDrawer({
      title: 'Rename session',
      subtitle: session.title || session.id,
      body: form,
      footer: h(
        'div',
        { class: 'dp-row-actions' },
        button('Cancel', () => drawer && drawer.close(), { ghost: true }),
        button('Save title', submit, { primary: true, icon: 'check' }),
      ),
    });
  };

  const openImportDrawer = () => {
    const titleOverride = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Optional title override',
      autocomplete: 'off',
    });
    const jsonInput = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '10',
      placeholder: '{"title": "Imported chat", "messages": [{"role": "user", "text": "Hello"}, {"role": "assistant", "text": "Hi!"}]}',
    });

    const fileInput = h('input', {
      type: 'file',
      accept: '.json,application/json',
      class: 'dp-input',
      onchange: async (e) => {
        const file = e.target && e.target.files && e.target.files[0];
        if (!file || typeof file.text !== 'function') return;
        try {
          const raw = await file.text();
          jsonInput.value = raw;
        } catch {
          ctx.toast('Failed to read selected file', 'error');
        }
      },
    });

    let drawer = null;
    const submit = async () => {
      const raw = (jsonInput.value || '').trim();
      if (!raw) {
        ctx.toast('Paste or upload a session JSON payload first', 'warning');
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        ctx.toast('Invalid JSON format', 'error');
        return;
      }
      const messages = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.messages)
          ? parsed.messages
          : null;
      if (!messages || !messages.length) {
        ctx.toast('JSON must include a non-empty "messages" array', 'error');
        return;
      }
      const payload = {
        title: (titleOverride.value || '').trim() || (parsed && typeof parsed.title === 'string' ? parsed.title : 'Imported'),
        messages: messages.map((m) => ({
          role: m && m.role === 'assistant' ? 'assistant' : 'user',
          text: typeof (m && m.text) === 'string' ? m.text : '',
        })),
      };
      const res = await act(
        ctx,
        ctx.api('/api/sessions/import', { method: 'POST', body: payload }),
        'Session imported',
      );
      if (res && res.ok && !(res.data && res.data.ok === false)) {
        if (drawer && typeof drawer.close === 'function') drawer.close();
        await Promise.all([refresh(false), syncRail()]);
      }
    };

    const form = h(
      'form',
      {
        class: 'dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      field('Upload JSON file (optional)', fileInput, 'Accepts exported Mochi session JSON files'),
      field('Title override (optional)', titleOverride),
      field('Session JSON payload', jsonInput, 'Requires messages: [{ role: "user"|"assistant", text: "..." }] (max 500 messages)'),
    );

    drawer = openDrawer({
      title: 'Import session JSON',
      subtitle: 'Restore a previously exported transcript',
      body: form,
      footer: h(
        'div',
        { class: 'dp-row-actions' },
        button('Cancel', () => drawer && drawer.close(), { ghost: true }),
        button('Import session', submit, { primary: true, icon: 'upload' }),
      ),
    });
  };

  // Single unified debounced search bar OUTSIDE loadInto()
  const searchInput = h('input', {
    type: 'search',
    class: 'dp-input dp-search-input',
    placeholder: 'Search session titles and transcripts…',
    'aria-label': 'Search sessions',
    autocomplete: 'off',
    oninput: () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (!disposed) refresh(false);
      }, 240);
    },
  });

  const countLabel = h('span', { class: 'dp-muted dp-mono tabular-nums', text: '0 sessions' });

  const searchBar = toolbar(
    h('div', { class: 'dp-search-box' }, searchInput),
    button(
      'Clear',
      () => {
        if (!searchInput.value) return;
        searchInput.value = '';
        if (typeof searchInput.focus === 'function') searchInput.focus();
        refresh(false);
      },
      { size: 'sm', ghost: true },
    ),
    countLabel,
  );

  const wrap = h('div', { class: 'dp-body' }, statsSlot, searchBar, bulkBarSlot, listSlot);

  container.append(
    pageHeader(
      'Sessions',
      'Search conversation history, manage transcripts, and import or export JSON',
      button('Import JSON', openImportDrawer, { icon: 'upload', size: 'sm' }),
      button('New session', openCreateDrawer, { primary: true, icon: 'plus', size: 'sm' }),
      button('Refresh', () => refresh(false), { ghost: true, icon: 'refresh', size: 'sm' }),
    ),
    wrap,
  );

  loader = await loadInto(
    listSlot,
    async () => {
      const q = (searchInput.value || '').trim();
      const [listData, statsRes] = await Promise.all([
        q
          ? getOrThrow(ctx, `/api/sessions/search?q=${encodeURIComponent(q)}`)
          : getOrThrow(ctx, '/api/sessions'),
        ctx.api('/api/sessions/stats'),
      ]);
      return {
        query: q,
        sessions: listOf(listData, 'sessions', 'results'),
        statsOk: Boolean(statsRes && statsRes.ok && statsRes.data),
        stats: statsRes && statsRes.ok ? statsRes.data || {} : null,
      };
    },
    (el, { query, sessions, statsOk, stats }) => {
      if (disposed || typeof document === 'undefined' || container.isConnected === false) return;

      currentSessions = sessions;
      // Prune selections no longer in visible results
      const validIds = new Set(sessions.map((s) => s.id));
      for (const id of [...selectedIds]) {
        if (!validIds.has(id)) selectedIds.delete(id);
      }

      // Update stats KPI strip
      clear(statsSlot);
      const activeSession = sessions.find((s) => s && s.active) || null;
      const totalSessions = statsOk && typeof stats.totalSessions === 'number'
        ? fmtNum(stats.totalSessions)
        : !query
          ? fmtNum(sessions.length)
          : 'Unavailable';
      const totalMessages = statsOk && typeof stats.totalMessages === 'number'
        ? fmtNum(stats.totalMessages)
        : 'Unavailable';
      const lastActivityAt = statsOk ? stats.lastActivityAt : null;

      statsSlot.append(
        metricGrid(
          metricTile('Total sessions', totalSessions, 'Stored conversation threads'),
          metricTile('Total messages', totalMessages, statsOk ? 'Across all web transcripts' : 'Stats endpoint unavailable', {
            tone: statsOk ? undefined : 'warn',
          }),
          metricTile(
            'Active session',
            activeSession ? activeSession.title || activeSession.id : (statsOk && stats.activeSessionId) || '—',
            lastActivityAt ? `Last active ${fmtRelative(lastActivityAt)}` : 'No recent activity',
          ),
        ),
      );

      countLabel.textContent = query
        ? `${fmtNum(sessions.length)} match${sessions.length === 1 ? '' : 'es'}`
        : `${fmtNum(sessions.length)} session${sessions.length === 1 ? '' : 's'}`;

      if (!sessions.length) {
        selectAllEl = null;
        renderBulkBar();
        el.append(
          card(
            null,
            emptyState(
              query ? `No sessions match "${query}"` : 'No chat sessions recorded yet',
              query
                ? 'Try a different keyword or clear the search filter.'
                : 'Create a new session or import an exported JSON transcript.',
              query
                ? button(
                    'Clear search',
                    () => {
                      searchInput.value = '';
                      if (typeof searchInput.focus === 'function') searchInput.focus();
                      refresh(false);
                    },
                    { size: 'sm' },
                  )
                : button('New session', openCreateDrawer, { primary: true, icon: 'plus' }),
            ),
          ),
        );
        return;
      }

      const rowCheckboxes = new Map();
      selectAllEl = h('input', {
        type: 'checkbox',
        'aria-label': 'Select all visible sessions',
        onchange: (e) => {
          const checked = Boolean(e.target && e.target.checked);
          for (const s of currentSessions) {
            if (checked) selectedIds.add(s.id);
            else selectedIds.delete(s.id);
            const cb = rowCheckboxes.get(s.id);
            if (cb) cb.checked = checked;
          }
          renderBulkBar();
        },
      });

      const tbl = table(
        [
          {
            label: '',
            render: (s) => {
              const cb = h('input', {
                type: 'checkbox',
                checked: selectedIds.has(s.id),
                'aria-label': `Select session ${s.title || s.id}`,
                onchange: (e) => {
                  if (e.target && e.target.checked) selectedIds.add(s.id);
                  else selectedIds.delete(s.id);
                  renderBulkBar();
                },
              });
              rowCheckboxes.set(s.id, cb);
              return cb;
            },
          },
          {
            label: 'Session',
            render: (s) =>
              h(
                'div',
                { class: 'dp-stack' },
                h(
                  'div',
                  { class: 'dp-row' },
                  button(s.title || s.id, () => openInChat(s.id), {
                    ghost: true,
                    size: 'sm',
                    title: 'Open conversation in Chat',
                  }),
                  s.active ? pillBadge('Active', 'ok') : null,
                ),
                s.snippet
                  ? h('span', { class: 'dp-muted dp-wrap-text', text: s.snippet })
                  : h('span', { class: 'dp-muted dp-mono', text: s.id }),
              ),
          },
          {
            label: 'Messages',
            align: 'right',
            class: 'tabular-nums',
            render: (s) => {
              const count = s.messageCount !== undefined ? s.messageCount : s.count;
              return count !== undefined && count !== null ? badge(fmtNum(count), 'mono') : '—';
            },
          },
          {
            label: 'Updated',
            class: 'tabular-nums',
            render: (s) => {
              const ts = s.lastAt || s.updatedAt || s.updated_at || s.createdAt;
              return h('span', { title: fmtTime(ts), text: ts ? fmtRelative(ts) : '—' });
            },
          },
          {
            label: 'Actions',
            align: 'right',
            render: (s) =>
              h(
                'div',
                { class: 'dp-row-actions' },
                button('Rename', () => openRenameDrawer(s), { size: 'sm', icon: 'edit' }),
                button(
                  'Export',
                  async () => {
                    const r = await ctx.api(`/api/sessions/${encodeURIComponent(s.id)}/export`);
                    if (!r.ok) {
                      ctx.toast(errMsg(r, 'Export failed'), 'error');
                      return;
                    }
                    downloadJson(ctx, `mochi-session-${s.id}.json`, r.data);
                    ctx.toast('Session exported as JSON', 'success');
                  },
                  { size: 'sm', icon: 'download' },
                ),
                button(
                  'Delete',
                  async () => {
                    const ok = await confirmDialog({
                      title: `Delete "${s.title || s.id}"?`,
                      message: 'This conversation transcript will be permanently deleted and removed from the sidebar.',
                      confirmLabel: 'Delete session',
                      danger: true,
                    });
                    if (!ok) return;
                    const r = await act(
                      ctx,
                      ctx.api(`/api/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE' }),
                      'Session deleted',
                    );
                    if (r && r.ok && !(r.data && r.data.ok === false)) {
                      selectedIds.delete(s.id);
                      renderBulkBar();
                      await Promise.all([refresh(false), syncRail()]);
                    }
                  },
                  { danger: true, size: 'sm', icon: 'trash' },
                ),
              ),
          },
        ],
        sessions,
      );

      const firstTh = tbl.querySelector && tbl.querySelector('thead th');
      if (firstTh) {
        firstTh.append(selectAllEl);
      }

      renderBulkBar();

      el.append(
        card(
          {
            title: query ? `Search results for "${query}"` : 'Conversation sessions',
            subtitle: 'Select a title to open it in Chat, or choose rows for bulk deletion',
          },
          tbl,
        ),
      );
    },
  );

  return () => {
    disposed = true;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
  };
}

export { mount as render };

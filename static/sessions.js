/**
 * static/sessions.js - Mochi Session Rail & Active Thread Controller
 *
 * Responsibilities:
 * 1. Session state management (sessions list, activeSessionId, search query, 4-thread default cap).
 * 2. Real REST API interactions:
 *    - GET    /api/sessions
 *    - POST   /api/sessions
 *    - POST   /api/sessions/:id/switch
 *    - PATCH  /api/sessions/:id
 *    - DELETE /api/sessions/:id
 * 3. Accessible list rows (role="listitem" wrapper + native <button aria-current> + sibling actions)
 *    with inline rename (Enter commits, Escape cancels, rollback on failure) and inline 2-step delete.
 * 4. Default cap of 4 most recent threads + active (if outside 4) with "Show all (N)" / "Show fewer",
 *    full-list search that restores prior expansion on clear, and load-failure Retry state.
 */

import { icon } from './icons.js';

const DEFAULT_VISIBLE_THREADS = 4;

// ── Session State ────────────────────────────────────────────────────────────

const state = {
  sessions: [],            // Array<{ id, title, createdAt, lastAt, count, active }>
  activeSessionId: '',     // Active session ID
  searchQuery: '',         // Current lowercase filter string
  isLoading: false,
  hasLoaded: false,
  loadFailed: false,
  showAll: false,          // User-toggled expansion of thread list
  showAllBeforeSearch: null, // Remembered expansion state while filtering
  editingId: null,         // Session ID currently being renamed inline in sidebar
  confirmDeleteId: null,   // Session ID awaiting inline delete confirmation
};

let confirmResetTimer = null;
let topbarEditing = false;

let coordinator = {
  fetchWithAuth:
    typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : (typeof fetch === 'function' ? fetch : undefined),
  sendWsMessage: () => {},
  onSessionSelected: () => {},
  onSessionCreated: () => {},
  onSessionRenamed: () => {},
  onToast: null,
};

// ── Initialization ───────────────────────────────────────────────────────────

export function initSessions(options = {}) {
  coordinator = { ...coordinator, ...options };
  if (typeof options.showToast === 'function' && !options.onToast) {
    coordinator.onToast = options.showToast;
  }

  if (typeof document === 'undefined') return;

  // Hide count badge until first successful load
  syncSessionCountBadge();

  const btnNewChat = document.getElementById('btnNewChat');
  if (btnNewChat && !btnNewChat.__mochiSessionsBound) {
    btnNewChat.__mochiSessionsBound = true;
    btnNewChat.addEventListener('click', () => createSession('New Chat'));
  }

  const searchInput = document.getElementById('sessionSearch');
  const searchClear = document.getElementById('sessionSearchClear');

  const applySearch = (raw) => {
    const nextQuery = String(raw || '').trim().toLowerCase();
    const wasSearching = Boolean(state.searchQuery);
    const isSearching = Boolean(nextQuery);

    if (!wasSearching && isSearching) {
      state.showAllBeforeSearch = state.showAll;
    } else if (wasSearching && !isSearching) {
      if (state.showAllBeforeSearch !== null) {
        state.showAll = state.showAllBeforeSearch;
        state.showAllBeforeSearch = null;
      }
    }

    state.searchQuery = nextQuery;
    if (searchClear) {
      searchClear.hidden = !state.searchQuery;
    }
    renderSessionList();
  };

  if (searchInput && !searchInput.__mochiSessionsBound) {
    searchInput.__mochiSessionsBound = true;
    searchInput.addEventListener('input', (e) => {
      applySearch(e.target?.value || '');
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && searchInput.value) {
        if (e.preventDefault) e.preventDefault();
        searchInput.value = '';
        applySearch('');
      }
    });
  }

  if (searchClear && !searchClear.__mochiSessionsBound) {
    searchClear.__mochiSessionsBound = true;
    searchClear.addEventListener('click', () => {
      if (searchInput) {
        searchInput.value = '';
        if (typeof searchInput.focus === 'function') searchInput.focus();
      }
      applySearch('');
    });
  }

  bindActiveSessionTitleInlineEdit();
}

export function getActiveSessionId() {
  return state.activeSessionId;
}

export function getSessions() {
  return state.sessions.map((s) => ({ ...s }));
}

// ── REST API Interactions ────────────────────────────────────────────────────

/**
 * Loads the session list from GET /api/sessions.
 * Automatically creates an initial session when the store is empty.
 */
export async function loadSessions() {
  if (!coordinator.fetchWithAuth) return;
  state.isLoading = true;
  state.loadFailed = false;
  clearDeleteConfirmState();

  try {
    const res = await coordinator.fetchWithAuth('/api/sessions');
    if (!res || !res.ok) {
      state.loadFailed = true;
      syncSessionCountBadge();
      renderSessionList();
      return;
    }

    const list = await res.json();
    state.sessions = Array.isArray(list) ? list : [];
    state.hasLoaded = true;
    state.loadFailed = false;

    if (state.sessions.length === 0) {
      await createSession('New Chat');
      return;
    }

    const active = state.sessions.find((s) => s.active) || state.sessions[0];
    state.activeSessionId = active.id;
    state.sessions.forEach((s) => {
      s.active = s.id === state.activeSessionId;
    });

    syncSessionCountBadge();
    renderSessionList();
    updateActiveSessionTitle(active.title || 'New Chat');
    coordinator.onSessionSelected(active.id, active.title || 'New Chat', false);
  } catch {
    state.loadFailed = true;
    syncSessionCountBadge();
    renderSessionList();
  } finally {
    state.isLoading = false;
  }
}

/**
 * Creates a new session via POST /api/sessions.
 */
export async function createSession(title = 'New Chat') {
  if (!coordinator.fetchWithAuth) return null;
  clearDeleteConfirmState();
  state.editingId = null;

  try {
    const requestedTitle = typeof title === 'string' && title.trim() ? title.trim() : 'New Chat';
    const res = await coordinator.fetchWithAuth('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: requestedTitle }),
    });
    if (!res || !res.ok) {
      notifyToast('Failed to create new chat', 'error');
      return null;
    }

    const newSession = await res.json();
    const resolvedTitle = newSession.title || requestedTitle;
    state.activeSessionId = newSession.id;
    state.hasLoaded = true;
    state.loadFailed = false;

    state.sessions.forEach((s) => {
      s.active = false;
    });
    state.sessions.unshift({
      id: newSession.id,
      title: resolvedTitle,
      createdAt: newSession.createdAt || Date.now(),
      lastAt: newSession.createdAt || Date.now(),
      count: 0,
      active: true,
    });

    syncSessionCountBadge();
    renderSessionList();
    updateActiveSessionTitle(resolvedTitle);

    coordinator.sendWsMessage({ type: 'switch_session', sessionId: newSession.id });
    coordinator.onSessionCreated(newSession.id, resolvedTitle);
    closeMobileSidebarIfOpen();
    return newSession;
  } catch {
    notifyToast('Failed to create new chat', 'error');
    return null;
  }
}

/**
 * Switches the active session via POST /api/sessions/:id/switch.
 */
export async function switchSession(sessionId) {
  if (!sessionId) return;
  clearDeleteConfirmState();

  if (sessionId === state.activeSessionId) {
    const current = state.sessions.find((s) => s.id === sessionId);
    coordinator.onSessionSelected(sessionId, current?.title || 'New Chat', true);
    closeMobileSidebarIfOpen();
    return;
  }

  if (!coordinator.fetchWithAuth) return;

  try {
    const res = await coordinator.fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionId)}/switch`, {
      method: 'POST',
    });
    if (!res || !res.ok) {
      notifyToast('Could not switch session', 'error');
      return;
    }

    state.activeSessionId = sessionId;
    state.sessions.forEach((s) => {
      s.active = s.id === sessionId;
    });

    renderSessionList();

    const current = state.sessions.find((s) => s.id === sessionId);
    const title = current?.title || 'New Chat';
    updateActiveSessionTitle(title);

    coordinator.sendWsMessage({ type: 'switch_session', sessionId });
    coordinator.onSessionSelected(sessionId, title, true);
    closeMobileSidebarIfOpen();
  } catch {
    notifyToast('Could not switch session', 'error');
  }
}

/**
 * Renames a session via PATCH /api/sessions/:id.
 * Restores the last confirmed title in both sidebar and #activeSessionTitle on failure.
 */
export async function renameSession(sessionId, newTitle) {
  const existing = state.sessions.find((s) => s.id === sessionId);
  const lastConfirmedTitle = existing?.title || 'New Chat';
  const trimmed = typeof newTitle === 'string' ? newTitle.trim() : '';

  if (!sessionId || !trimmed || !coordinator.fetchWithAuth) {
    state.editingId = null;
    if (sessionId === state.activeSessionId) {
      updateActiveSessionTitle(lastConfirmedTitle);
    }
    renderSessionList();
    return false;
  }

  if (existing && existing.title === trimmed) {
    state.editingId = null;
    renderSessionList();
    if (sessionId === state.activeSessionId) {
      updateActiveSessionTitle(trimmed);
    }
    return true;
  }

  try {
    const res = await coordinator.fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: trimmed }),
    });
    if (!res || !res.ok) {
      notifyToast('Failed to rename thread', 'error');
      state.editingId = null;
      if (sessionId === state.activeSessionId) {
        updateActiveSessionTitle(lastConfirmedTitle);
      }
      renderSessionList();
      return false;
    }

    const updated = await res.json().catch(() => null);
    const resolvedTitle =
      updated && typeof updated.title === 'string' && updated.title.trim()
        ? updated.title.trim()
        : trimmed;

    if (existing) {
      existing.title = resolvedTitle;
    }
    state.editingId = null;
    renderSessionList();

    if (sessionId === state.activeSessionId) {
      updateActiveSessionTitle(resolvedTitle);
    }
    coordinator.onSessionRenamed(sessionId, resolvedTitle);
    return true;
  } catch {
    notifyToast('Failed to rename thread', 'error');
    state.editingId = null;
    if (sessionId === state.activeSessionId) {
      updateActiveSessionTitle(lastConfirmedTitle);
    }
    renderSessionList();
    return false;
  }
}

/**
 * Deletes a session via DELETE /api/sessions/:id.
 */
export async function deleteSession(sessionId, event) {
  if (event) {
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
    if (typeof event.preventDefault === 'function') event.preventDefault();
  }
  if (!sessionId || !coordinator.fetchWithAuth) return false;

  clearDeleteConfirmState();

  try {
    const res = await coordinator.fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
    if (!res || !res.ok) {
      notifyToast('Failed to delete thread', 'error');
      return false;
    }

    const wasActive = state.activeSessionId === sessionId;
    state.sessions = state.sessions.filter((s) => s.id !== sessionId);
    syncSessionCountBadge();

    if (wasActive) {
      await loadSessions();
    } else {
      renderSessionList();
    }
    notifyToast('Thread deleted', 'info');
    return true;
  } catch {
    notifyToast('Failed to delete thread', 'error');
    return false;
  }
}

// ── Inline Active Title Rename (#activeSessionTitle) ─────────────────────────

function bindActiveSessionTitleInlineEdit() {
  if (typeof document === 'undefined') return;
  const titleEl = document.getElementById('activeSessionTitle');
  if (!titleEl || titleEl.__mochiRenameBound) return;
  titleEl.__mochiRenameBound = true;

  titleEl.setAttribute('tabindex', '0');
  titleEl.setAttribute('role', 'button');
  titleEl.setAttribute('aria-label', 'Active thread title, click to rename');
  titleEl.classList.add('is-editable');

  const startEdit = () => {
    if (topbarEditing || !state.activeSessionId || !titleEl.parentNode) return;
    topbarEditing = true;

    const currentSession = state.sessions.find((s) => s.id === state.activeSessionId);
    const lastConfirmed = currentSession?.title || titleEl.textContent?.trim() || 'New Chat';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'topbar-title-input';
    input.value = lastConfirmed;
    input.setAttribute('aria-label', 'Rename active thread');
    input.setAttribute('maxlength', '120');

    titleEl.hidden = true;
    titleEl.parentNode.insertBefore(input, titleEl.nextSibling || null);

    let finished = false;
    const finish = async (save) => {
      if (finished) return;
      finished = true;
      const nextVal = String(input.value || '').trim();
      input.remove();
      titleEl.hidden = false;
      topbarEditing = false;

      if (save && nextVal && nextVal !== lastConfirmed) {
        await renameSession(state.activeSessionId, nextVal);
      } else {
        updateActiveSessionTitle(lastConfirmed);
      }
    };

    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        if (e.preventDefault) e.preventDefault();
        void finish(true);
      } else if (e.key === 'Escape') {
        if (e.preventDefault) e.preventDefault();
        void finish(false);
      }
    });
    input.addEventListener('blur', () => {
      void finish(true);
    });

    if (typeof input.focus === 'function') input.focus();
    if (typeof input.select === 'function') input.select();
  };

  titleEl.addEventListener('click', startEdit);
  titleEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      if (e.preventDefault) e.preventDefault();
      startEdit();
    }
  });
}

// ── Thread Visibility & Sidebar Rail Rendering ───────────────────────────────

function computeVisibleSessions(filtered) {
  // While searching, show all matching threads from the full loaded list
  if (state.searchQuery) {
    return { items: filtered, hasOverflow: false, totalCount: filtered.length };
  }

  // Sort by most recent activity while keeping original order for ties
  const ordered = [...filtered];
  if (state.showAll || ordered.length <= DEFAULT_VISIBLE_THREADS) {
    return {
      items: ordered,
      hasOverflow: ordered.length > DEFAULT_VISIBLE_THREADS,
      totalCount: ordered.length,
    };
  }

  // Default: 4 most recent threads + active thread if outside those 4
  const top = ordered.slice(0, DEFAULT_VISIBLE_THREADS);
  const activeInTop = top.some((s) => s.id === state.activeSessionId);
  if (!activeInTop && state.activeSessionId) {
    const active = ordered.find((s) => s.id === state.activeSessionId);
    if (active) {
      top.push(active);
    }
  }

  return {
    items: top,
    hasOverflow: ordered.length > top.length,
    totalCount: ordered.length,
  };
}

export function renderSessionList() {
  if (typeof document === 'undefined') return;
  const container = document.getElementById('sessionList');
  if (!container) return;

  container.setAttribute('role', 'list');
  container.replaceChildren();

  if (state.loadFailed && !state.hasLoaded) {
    const errBox = document.createElement('div');
    errBox.className = 'session-error';
    errBox.setAttribute('role', 'alert');

    const msg = document.createElement('span');
    msg.textContent = 'Couldn’t load threads';
    errBox.appendChild(msg);

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'session-retry-btn';
    retryBtn.textContent = 'Retry';
    retryBtn.addEventListener('click', () => loadSessions());
    errBox.appendChild(retryBtn);

    container.appendChild(errBox);
    return;
  }

  const filtered = filterSessions(state.sessions, state.searchQuery);

  if (filtered.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'session-empty';
    emptyEl.textContent = state.searchQuery ? 'No matching threads' : 'No threads yet';
    container.appendChild(emptyEl);
    return;
  }

  const { items: visibleSessions, hasOverflow, totalCount } = computeVisibleSessions(filtered);

  for (const session of visibleSessions) {
    const isActive = session.id === state.activeSessionId;
    const isEditing = state.editingId === session.id;
    const isConfirmingDelete = state.confirmDeleteId === session.id;

    // role="listitem" wrapper — never nested interactive elements
    const item = document.createElement('div');
    item.className =
      'session-item' +
      (isActive ? ' active' : '') +
      (isEditing ? ' is-editing' : '') +
      (isConfirmingDelete ? ' is-confirming' : '');
    item.setAttribute('data-id', session.id);
    item.setAttribute('role', 'listitem');

    if (isEditing) {
      const editWrap = document.createElement('div');
      editWrap.className = 'session-item-edit';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'session-rename-input';
      input.value = session.title || 'New Chat';
      input.setAttribute('aria-label', 'Rename thread');
      input.setAttribute('maxlength', '120');

      let committed = false;
      const commit = (save) => {
        if (committed) return;
        committed = true;
        if (save) {
          void renameSession(session.id, input.value);
        } else {
          state.editingId = null;
          renderSessionList();
        }
      };

      input.addEventListener('click', (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
      });
      input.addEventListener('keydown', (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          if (e.preventDefault) e.preventDefault();
          commit(true);
        } else if (e.key === 'Escape') {
          if (e.preventDefault) e.preventDefault();
          commit(false);
        }
      });
      input.addEventListener('blur', () => commit(true));

      editWrap.appendChild(input);
      item.appendChild(editWrap);

      setTimeout(() => {
        if (typeof input.focus === 'function') input.focus();
        if (typeof input.select === 'function') input.select();
      }, 0);
    } else {
      // Primary selectable native button with aria-current="true" when active
      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'session-item-btn';
      if (isActive) {
        selectBtn.setAttribute('aria-current', 'true');
      }
      selectBtn.addEventListener('click', () => {
        if (state.confirmDeleteId === session.id) return;
        switchSession(session.id);
      });

      const content = document.createElement('div');
      content.className = 'session-item-content';

      const titleEl = document.createElement('div');
      titleEl.className = 'session-item-title';
      titleEl.textContent = session.title || 'New Chat';
      titleEl.title = session.title || 'New Chat';
      titleEl.addEventListener('dblclick', (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        if (e && e.preventDefault) e.preventDefault();
        beginInlineRename(session.id);
      });
      content.appendChild(titleEl);

      const meta = document.createElement('div');
      meta.className = 'session-item-meta';

      const timeEl = document.createElement('span');
      timeEl.className = 'session-time tabular-nums';
      timeEl.textContent = formatRelativeTime(session.lastAt || session.createdAt);
      meta.appendChild(timeEl);

      const countEl = document.createElement('span');
      countEl.className = 'session-count tabular-nums';
      const count = Number(session.count) || 0;
      countEl.textContent = `${count} ${count === 1 ? 'msg' : 'msgs'}`;
      meta.appendChild(countEl);

      content.appendChild(meta);
      selectBtn.appendChild(content);
      item.appendChild(selectBtn);
    }

    // Sibling actions rail (never nested inside selectBtn)
    if (!isEditing) {
      const actions = document.createElement('div');
      actions.className = 'session-item-actions';

      if (isConfirmingDelete) {
        const stopBubble = (e) => {
          if (e && e.stopPropagation) e.stopPropagation();
          if (e.key === 'Escape') {
            if (e.preventDefault) e.preventDefault();
            clearDeleteConfirmState();
            renderSessionList();
          }
        };

        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'session-confirm-btn danger';
        confirmBtn.textContent = 'Delete';
        confirmBtn.setAttribute('aria-label', `Confirm delete ${session.title || 'thread'}`);
        confirmBtn.addEventListener('keydown', stopBubble);
        confirmBtn.addEventListener('click', (e) => deleteSession(session.id, e));

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'session-confirm-btn';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('keydown', stopBubble);
        cancelBtn.addEventListener('click', (e) => {
          if (e && e.stopPropagation) e.stopPropagation();
          clearDeleteConfirmState();
          renderSessionList();
        });

        actions.appendChild(cancelBtn);
        actions.appendChild(confirmBtn);
      } else {
        const renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'session-action-btn session-rename-btn';
        renameBtn.title = 'Rename thread';
        renameBtn.setAttribute('aria-label', `Rename ${session.title || 'thread'}`);
        const editIc = icon('edit', 13);
        if (editIc) renameBtn.appendChild(editIc);
        else renameBtn.textContent = 'Rename';
        renameBtn.addEventListener('click', (e) => {
          if (e && e.stopPropagation) e.stopPropagation();
          beginInlineRename(session.id);
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'session-action-btn delete session-delete-btn';
        deleteBtn.title = 'Delete thread';
        deleteBtn.setAttribute('aria-label', `Delete ${session.title || 'thread'}`);
        const trashIc = icon('trash', 13) || icon('delete', 13);
        if (trashIc) deleteBtn.appendChild(trashIc);
        else deleteBtn.textContent = 'Delete';
        deleteBtn.addEventListener('click', (e) => {
          if (e && e.stopPropagation) e.stopPropagation();
          armDeleteConfirm(session.id);
        });

        actions.appendChild(renameBtn);
        actions.appendChild(deleteBtn);
      }

      item.appendChild(actions);
    }

    container.appendChild(item);
  }

  // "Show all (N)" / "Show fewer" toggle when not searching and total exceeds cap
  if (!state.searchQuery && (hasOverflow || (state.showAll && totalCount > DEFAULT_VISIBLE_THREADS))) {
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'session-show-all-btn';
    toggleBtn.setAttribute('aria-expanded', state.showAll ? 'true' : 'false');
    toggleBtn.textContent = state.showAll ? 'Show fewer' : `Show all (${totalCount})`;
    toggleBtn.addEventListener('click', () => {
      state.showAll = !state.showAll;
      renderSessionList();
    });
    container.appendChild(toggleBtn);
  }
}

function beginInlineRename(sessionId) {
  clearDeleteConfirmState();
  state.editingId = sessionId;
  renderSessionList();
}

function armDeleteConfirm(sessionId) {
  clearDeleteConfirmState();
  state.editingId = null;
  state.confirmDeleteId = sessionId;
  renderSessionList();
  confirmResetTimer = setTimeout(() => {
    confirmResetTimer = null;
    if (state.confirmDeleteId === sessionId) {
      state.confirmDeleteId = null;
      renderSessionList();
    }
  }, 6000);
}

function clearDeleteConfirmState() {
  if (confirmResetTimer) {
    clearTimeout(confirmResetTimer);
    confirmResetTimer = null;
  }
  state.confirmDeleteId = null;
}

function syncSessionCountBadge() {
  if (typeof document === 'undefined') return;
  const badge = document.getElementById('sessionCountBadge');
  if (!badge) return;
  if (!state.hasLoaded || state.loadFailed) {
    badge.textContent = '';
    badge.hidden = true;
    return;
  }
  badge.hidden = false;
  badge.textContent = String(state.sessions.length);
}

// ── Exported Pure Helpers (Unit & E2E Tested) ────────────────────────────────

/**
 * Updates the active session title in #activeSessionTitle.
 * Defaults to 'New Chat' when blank, null, or non-string.
 */
export function updateActiveSessionTitle(title) {
  const resolved = typeof title === 'string' && title.trim() ? title.trim() : 'New Chat';
  if (typeof document !== 'undefined') {
    const titleEl = document.getElementById('activeSessionTitle');
    if (titleEl) {
      titleEl.textContent = resolved;
      titleEl.title = resolved;
    }
  }
  return resolved;
}

/**
 * Filters a list of session objects by title matching query case-insensitively.
 */
export function filterSessions(sessions, query) {
  if (!Array.isArray(sessions)) return [];
  const q = (typeof query === 'string' ? query : '').trim().toLowerCase();
  if (!q) return [...sessions];
  return sessions.filter((s) => {
    const title = (s && s.title ? String(s.title) : 'New Chat').toLowerCase();
    return title.includes(q);
  });
}

/**
 * Formats a numeric epoch timestamp (ms) into a concise relative label:
 * 'Just now', 'Xm ago', 'Xh ago', 'Xd ago', or short calendar date.
 */
export function formatRelativeTime(timestamp) {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
    return 'Just now';
  }

  const diffSeconds = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSeconds < 60) return 'Just now';
  if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)}m ago`;
  if (diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)}h ago`;
  if (diffSeconds < 604800) return `${Math.floor(diffSeconds / 86400)}d ago`;

  try {
    const date = new Date(timestamp);
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return 'Just now';
  }
}

function notifyToast(message, kind = 'info') {
  if (typeof coordinator.onToast === 'function') {
    try {
      coordinator.onToast(message, kind);
    } catch {
      /* ignore */
    }
  }
}

function closeMobileSidebarIfOpen() {
  if (typeof document === 'undefined') return;
  const sidebar = document.getElementById('sidebar');
  const overlay = document.getElementById('mobileOverlay');
  if (sidebar && sidebar.classList.contains('open')) {
    sidebar.classList.remove('open');
  }
  if (overlay) {
    const rightPanel = document.getElementById('rightPanel');
    if (!rightPanel || !rightPanel.classList.contains('open')) {
      overlay.classList.remove('visible');
    }
  }
}

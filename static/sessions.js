/**
 * static/sessions.js - Session State & Sidebar Controller
 * 
 * Responsibilities:
 * 1. Session state management (list of sessions, activeSessionId, search filter).
 * 2. REST API interactions:
 *    - GET /api/sessions: loads session list, auto-creates initial session if empty.
 *    - POST /api/sessions: creates new session, sets active, updates UI.
 *    - POST /api/sessions/:id/switch: switches active session, reloads messages.
 *    - DELETE /api/sessions/:id: deletes session, falls back to remaining session.
 * 3. Real-time search filtering on #sessionSearch with clear button support.
 * 4. Safe DOM rendering of #sessionList with relative timestamps and delete buttons.
 */

// ── Session State ────────────────────────────────────────────────────────────

const state = {
  sessions: [],        // Array of { id, title, createdAt, lastAt, count, active }
  activeSessionId: '', // Active session identifier
  searchQuery: '',     // Current filter string
  isLoading: false,    // Loading indicator
};

let coordinator = {
  fetchWithAuth: typeof window !== 'undefined' ? window.fetch : (typeof fetch !== 'undefined' ? fetch : undefined),
  sendWsMessage: () => {},
  onSessionSelected: () => {},
  onSessionCreated: () => {},
};

export function initSessions(options = {}) {
  coordinator = { ...coordinator, ...options };

  // "+ New Chat" button
  const btnNewChat = document.getElementById('btnNewChat');
  if (btnNewChat) {
    btnNewChat.addEventListener('click', () => createSession('New Chat'));
  }

  // Session search input
  const searchInput = document.getElementById('sessionSearch');
  const searchClear = document.getElementById('sessionSearchClear');

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value.trim().toLowerCase();
      if (searchClear) {
        searchClear.hidden = !state.searchQuery;
      }
      renderSessionList();
    });
  }

  if (searchClear) {
    searchClear.addEventListener('click', () => {
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      state.searchQuery = '';
      searchClear.hidden = true;
      renderSessionList();
    });
  }
}

export function getActiveSessionId() {
  return state.activeSessionId;
}

export function getSessions() {
  return [...state.sessions];
}

// ── REST API Interactions ────────────────────────────────────────────────────

/**
 * Loads the session list from GET /api/sessions.
 * If empty, automatically creates a new session.
 */
export async function loadSessions() {
  state.isLoading = true;
  try {
    const res = await coordinator.fetchWithAuth('/api/sessions');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const list = await res.json();
    state.sessions = Array.isArray(list) ? list : [];

    if (state.sessions.length === 0) {
      // Auto-create initial session if store is empty
      await createSession('New Chat');
      return;
    }

    // Determine active session
    const active = state.sessions.find(s => s.active) || state.sessions[0];
    state.activeSessionId = active.id;
    state.sessions.forEach(s => { s.active = (s.id === state.activeSessionId); });

    renderSessionList();
    updateActiveSessionTitle(active.title || 'New Chat');
    coordinator.onSessionSelected(active.id, active.title || 'New Chat');
  } catch (err) {
    console.error('[sessions] Failed to load sessions:', err);
  } finally {
    state.isLoading = false;
  }
}

/**
 * Creates a new session via POST /api/sessions.
 */
export async function createSession(title = 'New Chat') {
  try {
    const res = await coordinator.fetchWithAuth('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: title.trim() || 'New Chat' }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const newSession = await res.json();
    state.activeSessionId = newSession.id;

    // Prepend to local session list
    state.sessions.forEach(s => { s.active = false; });
    state.sessions.unshift({
      id: newSession.id,
      title: newSession.title || title || 'New Chat',
      createdAt: newSession.createdAt || Date.now(),
      lastAt: newSession.createdAt || Date.now(),
      count: 0,
      active: true,
    });

    renderSessionList();
    updateActiveSessionTitle(newSession.title || title || 'New Chat');

    // Notify WebSocket connection
    coordinator.sendWsMessage({ type: 'switch_session', sessionId: newSession.id });

    // Notify Chat module
    coordinator.onSessionCreated(newSession.id, newSession.title || title || 'New Chat');

    // Close mobile drawer if open
    closeMobileSidebarIfOpen();
  } catch (err) {
    console.error('[sessions] Failed to create session:', err);
  }
}

/**
 * Switches the active session via POST /api/sessions/:id/switch.
 */
export async function switchSession(sessionId) {
  if (!sessionId || sessionId === state.activeSessionId) {
    closeMobileSidebarIfOpen();
    return;
  }

  try {
    const res = await coordinator.fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionId)}/switch`, {
      method: 'POST',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    state.activeSessionId = sessionId;
    state.sessions.forEach(s => { s.active = (s.id === sessionId); });

    renderSessionList();

    const current = state.sessions.find(s => s.id === sessionId);
    const title = current ? (current.title || 'New Chat') : 'New Chat';
    updateActiveSessionTitle(title);

    // Notify WebSocket connection
    coordinator.sendWsMessage({ type: 'switch_session', sessionId });

    // Notify Chat module to load messages
    coordinator.onSessionSelected(sessionId, title, true);

    closeMobileSidebarIfOpen();
  } catch (err) {
    console.error('[sessions] Failed to switch session:', err);
  }
}

/**
 * Deletes a session via DELETE /api/sessions/:id with confirmation.
 */
export async function deleteSession(sessionId, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }

  const session = state.sessions.find(s => s.id === sessionId);
  const name = session ? (session.title || 'Untitled Chat') : 'this chat';
  if (!window.confirm(`Delete "${name}"? This cannot be undone.`)) {
    return;
  }

  try {
    const res = await coordinator.fetchWithAuth(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const wasActive = (state.activeSessionId === sessionId);

    // Remove from local list
    state.sessions = state.sessions.filter(s => s.id !== sessionId);

    if (wasActive) {
      // Re-fetch sessions from server to synchronize server-designated active session
      await loadSessions();
    } else {
      renderSessionList();
    }
  } catch (err) {
    console.error('[sessions] Failed to delete session:', err);
  }
}

// ── UI Rendering ─────────────────────────────────────────────────────────────

/**
 * Renders session items in #sessionList with real-time search filtering.
 */
export function renderSessionList() {
  if (typeof document === 'undefined') return;
  const container = document.getElementById('sessionList');
  if (!container) return;

  const filtered = filterSessions(state.sessions, state.searchQuery);

  container.replaceChildren();

  if (filtered.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'session-empty';
    emptyEl.textContent = state.searchQuery ? 'No matching sessions' : 'No chats yet';
    container.appendChild(emptyEl);
    return;
  }

  for (const session of filtered) {
    const item = document.createElement('div');
    const isActive = (session.id === state.activeSessionId);
    item.className = 'session-item' + (isActive ? ' active' : '');
    item.setAttribute('data-id', session.id);
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', isActive ? 'true' : 'false');
    item.setAttribute('tabindex', '0');

    // Click & Keyboard handlers for switching
    item.addEventListener('click', () => switchSession(session.id));
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        switchSession(session.id);
      }
    });

    // Content container
    const content = document.createElement('div');
    content.className = 'session-item-content';

    // Title
    const titleEl = document.createElement('div');
    titleEl.className = 'session-item-title';
    titleEl.textContent = session.title || 'New Chat';
    titleEl.title = session.title || 'New Chat';
    content.appendChild(titleEl);

    // Meta (timestamp + message count)
    const meta = document.createElement('div');
    meta.className = 'session-item-meta';

    const timeEl = document.createElement('span');
    timeEl.className = 'session-time';
    timeEl.textContent = formatRelativeTime(session.lastAt || session.createdAt);
    meta.appendChild(timeEl);

    const countEl = document.createElement('span');
    countEl.className = 'session-count';
    const count = session.count || 0;
    countEl.textContent = `${count} ${count === 1 ? 'msg' : 'msgs'}`;
    meta.appendChild(countEl);

    content.appendChild(meta);
    item.appendChild(content);

    // Delete button with trash SVG icon
    const actions = document.createElement('div');
    actions.className = 'session-item-actions';

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'session-action-btn delete session-delete-btn';
    deleteBtn.type = 'button';
    deleteBtn.title = 'Delete session';
    deleteBtn.setAttribute('aria-label', `Delete session ${session.title || ''}`);
    deleteBtn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="3 6 5 6 21 6"/>
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
      </svg>
    `;
    deleteBtn.addEventListener('click', (e) => deleteSession(session.id, e));
    actions.appendChild(deleteBtn);
    item.appendChild(actions);

    container.appendChild(item);
  }
}

/**
 * Updates the top header title in the center panel.
 */
export function updateActiveSessionTitle(title) {
  const resolved = (typeof title === 'string' && title.trim()) ? title.trim() : 'New Chat';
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
  return sessions.filter(s => {
    const title = (s && s.title ? String(s.title) : 'New Chat').toLowerCase();
    return title.includes(q);
  });
}

/**
 * Formats a numeric epoch timestamp (ms) into a clean, human-readable relative string.
 */
export function formatRelativeTime(timestamp) {
  if (!timestamp || typeof timestamp !== 'number') return 'Just now';

  const diffSeconds = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSeconds < 60) return 'Just now';
  if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)}m ago`;
  if (diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)}h ago`;
  if (diffSeconds < 604800) return `${Math.floor(diffSeconds / 86400)}d ago`;

  const date = new Date(timestamp);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function closeMobileSidebarIfOpen() {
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

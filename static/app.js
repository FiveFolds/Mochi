/**
 * static/app.js - Mochi Web UI Application Coordinator, Open WebUI Shell & Hermes Dashboard Router
 *
 * Responsibilities:
 * 1. Token discovery, localStorage persistence, and address bar cleanup.
 * 2. Authorized REST API helper (fetchWithAuth) with active profile scoping (?profile=<id>).
 * 3. WebSocket lifecycle management with exponential backoff and status indicators.
 * 4. WebSocket event routing to Chat, Sessions, and UI error handlers.
 * 5. Right-panel edge toggle, left-sidebar collapse, and layout preference persistence.
 * 6. Responsive mobile drawer navigation and theme switcher.
 * 7. Open WebUI Settings Modal & Ctrl+K Command Palette.
 * 8. 17-page Hermes Dashboard + Mochi Memories & Sandbox Control router.
 */

import { initSessions, loadSessions, getActiveSessionId, updateActiveSessionTitle, switchSession, createSession } from './sessions.js';
import { initChat, handleStreamToken, handleToolCall, handleToolResult, handleMessage, loadSessionMessages, clearMessages } from './chat.js';
import { initWorkspace } from './workspace.js';
import { h, clear, badge, button } from './pages/_ui.js';

// ── Token Management ─────────────────────────────────────────────────────────

const TOKEN_STORAGE_KEY = 'mochi_token';
let selectedProfileId = 'default';

export function initAuth() {
  const urlParams = new URLSearchParams(window.location.search);
  const tokenFromUrl = urlParams.get('token');

  if (tokenFromUrl) {
    localStorage.setItem(TOKEN_STORAGE_KEY, tokenFromUrl);
    const cleanUrl = window.location.pathname + window.location.hash;
    window.history.replaceState(null, '', cleanUrl);
    return tokenFromUrl;
  }

  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function getToken() {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export async function fetchWithAuth(url, options = {}) {
  const token = getToken();
  const headers = new Headers(options.headers || {});

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(url, { ...options, headers });

  if (response.status === 401) {
    console.warn('[app] HTTP 401 Unauthorized for', url);
    setConnectionStatus('disconnected', 'Unauthorized');
    promptForToken();
  }

  return response;
}

function promptForToken() {
  const current = getToken();
  const input = window.prompt('Access Token required. Please enter your DEBUG_WEBCHAT_TOKEN:', current);
  if (input !== null && input.trim()) {
    setToken(input.trim());
    window.location.reload();
  }
}

// ── WebSocket Lifecycle & Reconnection ───────────────────────────────────────

let ws = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let isExplicitDisconnect = false;

const INITIAL_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 30000;
const BACKOFF_FACTOR = 1.5;

export function connectWebSocket() {
  if (isExplicitDisconnect) return;
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  setConnectionStatus('connecting', 'Connecting...');

  const token = getToken();
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const queryParam = token ? `?token=${encodeURIComponent(token)}` : '';
  const wsUrl = `${protocol}//${window.location.host}/ws${queryParam}`;

  try {
    ws = new WebSocket(wsUrl);
  } catch (err) {
    console.error('[app] WebSocket constructor error:', err);
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    const authToken = getToken();
    if (authToken) {
      ws.send(JSON.stringify({ type: 'auth', token: authToken }));
    }
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      console.warn('[app] Received malformed WebSocket message:', event.data);
      return;
    }
    dispatchWebSocketEvent(msg);
  };

  ws.onclose = (event) => {
    ws = null;
    if (event.code === 4401) {
      console.error('[app] WebSocket authentication rejected by server (code 4401)');
      setConnectionStatus('disconnected', 'Auth failed');
      setToken('');
      promptForToken();
      return;
    }

    if (!isExplicitDisconnect) {
      setConnectionStatus('disconnected', 'Disconnected');
      scheduleReconnect();
    }
  };

  ws.onerror = (err) => {
    console.error('[app] WebSocket error:', err);
  };
}

function scheduleReconnect() {
  if (reconnectTimer || isExplicitDisconnect || typeof document === 'undefined') return;

  const delay =
    Math.min(MAX_RECONNECT_DELAY_MS, INITIAL_RECONNECT_DELAY_MS * Math.pow(BACKOFF_FACTOR, reconnectAttempts)) +
    Math.floor(Math.random() * 500);

  reconnectAttempts++;
  const seconds = Math.round(delay / 1000);
  setConnectionStatus('disconnected', `Reconnecting (${seconds}s)...`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, delay);
}

export function sendWsMessage(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  console.warn('[app] Cannot send WebSocket message: connection not open', payload);
  return false;
}

// ── WebSocket Event Dispatching ──────────────────────────────────────────────

function dispatchWebSocketEvent(msg) {
  if (!msg || typeof msg !== 'object') return;

  switch (msg.type) {
    case 'auth_ok':
      reconnectAttempts = 0;
      setConnectionStatus('connected', 'Ready');
      break;
    case 'token':
      handleStreamToken(msg.sessionId, msg.delta);
      break;
    case 'tool_call':
      handleToolCall(msg);
      break;
    case 'tool_result':
      handleToolResult(msg);
      break;
    case 'message':
      handleMessage(msg);
      break;
    case 'switch_ok':
      console.log('[app] Session switched to:', msg.sessionId);
      break;
    case 'error':
      console.error('[app] Server error event:', msg.error);
      showToast(msg.error || 'Server error', 'error');
      break;
    default:
      console.warn('[app] Unhandled WebSocket message type:', msg.type, msg);
  }
}

// ── UI Connection State Indicator ────────────────────────────────────────────

export function setConnectionStatus(state, label) {
  if (typeof document === 'undefined') return;
  const badgeEl = document.getElementById('sessionStatus') || document.getElementById('connectionStatus');
  const dot = document.querySelector('#sessionStatus .status-dot') || document.getElementById('connectionDot');
  const text = document.getElementById('sessionStatusText') || document.getElementById('connectionText');

  if (dot) {
    dot.className = 'status-dot';
    if (state === 'connecting') {
      dot.classList.add('connecting');
    } else if (state === 'disconnected') {
      dot.classList.add('disconnected');
    }
  }

  if (text) {
    text.textContent = label || (state === 'connected' ? 'Ready' : state);
  }

  if (badgeEl) {
    badgeEl.title = label || state;
  }
}

// ── Panel Toggles (Right Workspace & Left Sidebar Collapse) ──────────────────

const WORKSPACE_PANEL_STORAGE_KEY = 'mochi-workspace-panel';
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'mochi-sidebar-collapsed';

export function initWorkspacePanelToggle() {
  const isCompact = () => window.innerWidth <= 900;

  const savedState = localStorage.getItem(WORKSPACE_PANEL_STORAGE_KEY);
  if (savedState === 'closed') {
    document.documentElement.setAttribute('data-workspace-panel', 'closed');
  } else if (savedState === 'open') {
    document.documentElement.setAttribute('data-workspace-panel', 'open');
  }

  const btnToggle = document.getElementById('btnWorkspacePanelEdgeToggle');
  if (btnToggle) {
    btnToggle.addEventListener('click', () => {
      if (isCompact()) {
        toggleMobileWorkspace();
      } else {
        toggleDesktopWorkspace();
      }
    });
  }

  const btnSidebarCollapse = document.getElementById('btnToggleSidebarCollapse');
  if (btnSidebarCollapse) {
    btnSidebarCollapse.addEventListener('click', () => {
      if (currentPage !== 'chat') {
        window.location.hash = '#chat';
        return;
      }
      const collapsed = document.documentElement.getAttribute('data-sidebar-collapsed') === 'true';
      const next = collapsed ? 'false' : 'true';
      document.documentElement.setAttribute('data-sidebar-collapsed', next);
      localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, next);
    });
  }

  const btnQuickMemories = document.getElementById('btnQuickMemories');
  if (btnQuickMemories) {
    btnQuickMemories.addEventListener('click', () => {
      window.location.hash = '#memories';
    });
  }

  const btnQuickSandbox = document.getElementById('btnQuickSandbox');
  if (btnQuickSandbox) {
    btnQuickSandbox.addEventListener('click', () => {
      window.location.hash = '#sandbox';
    });
  }

  document.querySelectorAll('[data-shortcut-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-shortcut-page');
      if (target) window.location.hash = `#${target}`;
    });
  });
}

function toggleDesktopWorkspace() {
  const current = document.documentElement.getAttribute('data-workspace-panel');
  const next = current === 'closed' ? 'open' : 'closed';
  document.documentElement.setAttribute('data-workspace-panel', next);
  localStorage.setItem(WORKSPACE_PANEL_STORAGE_KEY, next);

  const btn = document.getElementById('btnWorkspacePanelEdgeToggle');
  if (btn) {
    btn.classList.toggle('active', next === 'open');
  }
}

function toggleMobileWorkspace() {
  const rightPanel = document.getElementById('rightPanel');
  const overlay = document.getElementById('mobileOverlay');
  if (!rightPanel) return;

  const isOpen = rightPanel.classList.toggle('open');
  if (overlay) {
    overlay.classList.toggle('visible', isOpen);
  }

  const sidebar = document.getElementById('sidebar');
  if (sidebar && isOpen) {
    sidebar.classList.remove('open');
  }
}

// ── Mobile Drawers & Backdrop ────────────────────────────────────────────────

export function initMobileDrawers() {
  const btnMenu = document.getElementById('btnMobileMenu');
  const btnSidebarClose = document.getElementById('btnMobileSidebarClose');
  const btnWorkspaceClose = document.getElementById('btnMobileWorkspaceClose');
  const overlay = document.getElementById('mobileOverlay');
  const sidebar = document.getElementById('sidebar');
  const rightPanel = document.getElementById('rightPanel');

  if (btnMenu) {
    btnMenu.addEventListener('click', () => {
      if (sidebar) {
        const isOpen = sidebar.classList.toggle('open');
        if (overlay) overlay.classList.toggle('visible', isOpen);
      }
      if (rightPanel) rightPanel.classList.remove('open');
    });
  }

  if (btnSidebarClose) {
    btnSidebarClose.addEventListener('click', () => {
      if (sidebar) sidebar.classList.remove('open');
      if (overlay) overlay.classList.remove('visible');
    });
  }

  if (btnWorkspaceClose) {
    btnWorkspaceClose.addEventListener('click', () => {
      if (rightPanel) rightPanel.classList.remove('open');
      if (overlay) overlay.classList.remove('visible');
    });
  }

  if (overlay) {
    overlay.addEventListener('click', () => {
      if (sidebar) sidebar.classList.remove('open');
      if (rightPanel) rightPanel.classList.remove('open');
      overlay.classList.remove('visible');
    });
  }
}

// ── Theme Switcher ───────────────────────────────────────────────────────────

export function initThemeToggle() {
  const btnTheme = document.getElementById('btnThemeToggle');
  const themeLabel = document.getElementById('themeLabel');

  function updateThemeUI(isDark) {
    if (themeLabel) {
      themeLabel.textContent = isDark ? 'Dark Theme' : 'Light Theme';
    }
  }

  const isInitiallyDark = document.documentElement.classList.contains('dark');
  updateThemeUI(isInitiallyDark);

  if (btnTheme) {
    btnTheme.addEventListener('click', () => {
      const isDark = document.documentElement.classList.toggle('dark');
      localStorage.setItem('mochi-theme', isDark ? 'dark' : 'light');
      updateThemeUI(isDark);
    });
  }
}

// ── Notification / Toast Display ─────────────────────────────────────────────

export function showToast(message, type = 'info') {
  if (typeof document === 'undefined') return;
  let toastContainer = document.getElementById('toastContainer');
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'toastContainer';
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }

  const toast = document.createElement('div');
  toast.className = `toast-item toast-${type}`;
  toast.textContent = message;
  toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('toast-fade-out');
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// ── Profile Switcher ─────────────────────────────────────────────────────────

export async function initProfileSwitcher() {
  const switcher = document.getElementById('profileSwitcher');
  if (!switcher) return;

  switcher.addEventListener('change', async () => {
    selectedProfileId = switcher.value || 'default';
    try {
      await apiRequest('/api/profiles/active', { method: 'POST', body: { id: selectedProfileId } });
    } catch {
      /* ignore */
    }
    if (currentPage && currentPage !== 'chat') {
      showPage(currentPage);
    }
  });

  try {
    const res = await apiRequest('/api/profiles');
    if (res.ok && res.data && Array.isArray(res.data.profiles)) {
      const active = res.data.active || 'default';
      selectedProfileId = active;
      switcher.replaceChildren();
      for (const p of res.data.profiles) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.displayName || p.id;
        if (p.id === active) opt.selected = true;
        switcher.appendChild(opt);
      }
      const activeProf = res.data.profiles.find((p) => p.id === active);
      const pill = document.getElementById('activeModelPill');
      if (pill && activeProf && activeProf.model) {
        pill.textContent = activeProf.model;
      }
    }
  } catch {
    /* ignore */
  }
}

// ── Dashboard Router (hash routes: #status, #chat, #memories, #sandbox, ...) ─

export const DASHBOARD_PAGES = [
  'status',
  'chat',
  'memories',
  'sandbox',
  'config',
  'keys',
  'sessions',
  'logs',
  'analytics',
  'cron',
  'profiles',
  'skills',
  'mcp',
  'webhooks',
  'pairing',
  'channels',
  'system',
];
export const DEFAULT_PAGE = 'chat';

const PAGE_TITLES = {
  status: 'Status',
  chat: 'Chat',
  memories: 'Memories',
  sandbox: 'Sandbox Control',
  config: 'Config',
  keys: 'API Keys',
  sessions: 'Sessions',
  logs: 'Logs',
  analytics: 'Analytics',
  cron: 'Cron',
  profiles: 'Profiles',
  skills: 'Skills',
  mcp: 'MCP',
  webhooks: 'Webhooks',
  pairing: 'Pairing',
  channels: 'Channels',
  system: 'System',
};

const PAGE_LOADERS = {
  status: () => import('./pages/status.js'),
  memories: () => import('./pages/memories.js'),
  sandbox: () => import('./pages/sandbox.js'),
  config: () => import('./pages/config.js'),
  keys: () => import('./pages/keys.js'),
  sessions: () => import('./pages/sessions.js'),
  logs: () => import('./pages/logs.js'),
  analytics: () => import('./pages/analytics.js'),
  cron: () => import('./pages/cron.js'),
  profiles: () => import('./pages/profiles.js'),
  skills: () => import('./pages/skills.js'),
  mcp: () => import('./pages/mcp.js'),
  webhooks: () => import('./pages/webhooks.js'),
  pairing: () => import('./pages/pairing.js'),
  channels: () => import('./pages/channels.js'),
  system: () => import('./pages/system.js'),
};

let currentPage = '';
let navSeq = 0;
let pageCleanup = null;

export function parseRoute(hash) {
  const raw = String(hash || '').replace(/^#\/?/, '').split(/[?/]/)[0].toLowerCase();
  return DASHBOARD_PAGES.includes(raw) ? raw : DEFAULT_PAGE;
}

function withProfileQuery(path) {
  const switcher = typeof document !== 'undefined' ? document.getElementById('profileSwitcher') : null;
  const prof = (switcher && switcher.value) || selectedProfileId;
  if (!prof || prof === 'default') return path;
  if (path === '/api/config' || path.startsWith('/api/config?') || path === '/api/env' || path.startsWith('/api/env?')) {
    if (path.includes('profile=')) return path;
    return path + (path.includes('?') ? '&' : '?') + `profile=${encodeURIComponent(prof)}`;
  }
  return path;
}

export async function apiRequest(path, options = {}) {
  const scopedPath = withProfileQuery(path);
  const init = { method: options.method || 'GET', headers: {} };
  if (options.body !== undefined) {
    init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    init.headers['Content-Type'] = 'application/json';
  }
  try {
    const res = await fetchWithAuth(scopedPath, init);
    let data = null;
    try {
      const text = await res.text();
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: 'Network error' } };
  }
}

function downloadText(filename, text) {
  try {
    if (typeof Blob === 'undefined' || !URL.createObjectURL) throw new Error('unsupported');
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    showToast('Download is not supported in this environment', 'error');
  }
}

const pageContext = {
  api: apiRequest,
  toast: (message, type) => showToast(message, type),
  confirm: (message) => window.confirm(message),
  download: downloadText,
  navigate: (page) => {
    window.location.hash = `#${page}`;
  },
  openSession: async (sessionId) => {
    try {
      await switchSession(sessionId);
    } catch {
      /* surfaced by sessions.js */
    }
    window.location.hash = '#chat';
  },
};

function runPageCleanup() {
  const fn = pageCleanup;
  pageCleanup = null;
  if (typeof fn === 'function') {
    try {
      fn();
    } catch {
      /* ignore cleanup errors */
    }
  }
}

async function showPage(page) {
  if (typeof document === 'undefined') return;
  const seq = ++navSeq;
  const layout = document.getElementById('appLayout');
  const host = document.getElementById('dashPage');
  currentPage = page;

  document.querySelectorAll('.dash-nav-link').forEach((link) => {
    const active = link.getAttribute('data-page') === page;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  document.title = page === 'chat' ? 'Mochi' : `Mochi — ${PAGE_TITLES[page]}`;
  runPageCleanup();

  if (page === 'chat' || !host) {
    if (host) {
      host.hidden = true;
      host.replaceChildren();
    }
    if (layout) layout.hidden = false;
    return;
  }

  if (layout) layout.hidden = true;
  host.hidden = false;
  host.setAttribute('data-active-page', page);
  const root = document.createElement('div');
  root.className = `dash-page-inner dash-page-${page}`;
  host.replaceChildren(root);

  try {
    const mod = await PAGE_LOADERS[page]();
    if (seq !== navSeq || typeof document === 'undefined') return;
    const cleanup = await mod.render(root, pageContext);
    if (seq !== navSeq) {
      if (typeof cleanup === 'function') {
        try {
          cleanup();
        } catch {
          /* ignore */
        }
      }
      return;
    }
    pageCleanup = typeof cleanup === 'function' ? cleanup : null;
  } catch (err) {
    if (seq !== navSeq || typeof document === 'undefined') return;
    const box = document.createElement('div');
    box.className = 'dp-state dp-error';
    box.setAttribute('role', 'alert');
    box.textContent = `Failed to load ${PAGE_TITLES[page]}: ${err && err.message ? err.message : 'unknown error'}`;
    root.replaceChildren(box);
  }
}

export function getCurrentPage() {
  return currentPage;
}

export function initRouter() {
  document.querySelectorAll('.dash-nav-link').forEach((link) => {
    link.addEventListener('click', (event) => {
      const page = link.getAttribute('data-page');
      if (!page) return;
      if (event && event.preventDefault) event.preventDefault();
      if (parseRoute(window.location.hash) === page && window.location.hash) {
        showPage(page);
      } else {
        window.location.hash = `#${page}`;
        if (parseRoute(window.location.hash) !== page) showPage(page);
      }
    });
  });
  window.addEventListener('hashchange', () => showPage(parseRoute(window.location.hash)));
  return showPage(parseRoute(window.location.hash));
}

// ── Open WebUI Settings Modal & Command Palette (Ctrl+K) ────────────────────

export function initModalsAndShortcuts() {
  const backdrop = document.getElementById('owuiModalBackdrop');
  const dialog = document.getElementById('owuiModalDialog');
  const btnCmd = document.getElementById('btnCommandPalette');
  const btnSettings = document.getElementById('btnOpenSettingsModal');

  function closeModal() {
    if (backdrop) backdrop.hidden = true;
    if (dialog) clear(dialog);
  }

  function openCommandPalette() {
    if (!backdrop || !dialog) return;
    clear(dialog);
    const input = h('input', {
      type: 'search',
      class: 'dp-input',
      placeholder: 'Jump to page, run action, or switch theme…',
      autocomplete: 'off',
      style: 'width:100%;font-size:14px;padding:10px 12px;',
    });
    const list = h('div', { class: 'owui-cmd-list' });

    const items = [
      ...DASHBOARD_PAGES.map((p) => ({
        title: `Go to ${PAGE_TITLES[p]}`,
        sub: `#${p}`,
        run: () => {
          closeModal();
          window.location.hash = `#${p}`;
        },
      })),
      {
        title: 'Start New Chat Session',
        sub: 'Create a fresh conversation',
        run: () => {
          closeModal();
          window.location.hash = '#chat';
          createSession('New Chat');
        },
      },
      {
        title: 'Toggle Dark / Light Theme',
        sub: 'Switch appearance mode',
        run: () => {
          closeModal();
          document.getElementById('btnThemeToggle')?.click();
        },
      },
      {
        title: 'Toggle Workspace Files Panel',
        sub: 'Show or hide right file explorer',
        run: () => {
          closeModal();
          document.getElementById('btnWorkspacePanelEdgeToggle')?.click();
        },
      },
    ];

    function renderItems(q = '') {
      clear(list);
      const needle = q.trim().toLowerCase();
      const matched = items.filter((it) => !needle || `${it.title} ${it.sub}`.toLowerCase().includes(needle));
      for (const it of matched) {
        list.append(
          h(
            'button',
            {
              type: 'button',
              class: 'owui-cmd-item',
              onclick: it.run,
            },
            h('span', { class: 'owui-cmd-title', text: it.title }),
            h('span', { class: 'owui-cmd-sub', text: it.sub }),
          ),
        );
      }
    }

    input.addEventListener('input', () => renderItems(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeModal();
      if (e.key === 'Enter') {
        const first = list.querySelector('.owui-cmd-item');
        if (first) first.click();
      }
    });

    dialog.append(
      h(
        'div',
        { class: 'owui-modal-header' },
        h('h3', { text: 'Quick Switch & Commands' }),
        button('Close', closeModal),
      ),
      h('div', { class: 'owui-modal-body' }, input, list),
    );
    renderItems();
    backdrop.hidden = false;
    input.focus();
  }

  function openSettingsModal() {
    if (!backdrop || !dialog) return;
    clear(dialog);
    const isDark = document.documentElement.classList.contains('dark');
    dialog.append(
      h(
        'div',
        { class: 'owui-modal-header' },
        h('h3', { text: 'Mochi Workspace Settings' }),
        button('Close', closeModal),
      ),
      h(
        'div',
        { class: 'owui-modal-body' },
        h(
          'div',
          { class: 'dp-grid' },
          h(
            'div',
            { class: 'dp-card' },
            h('h4', { class: 'dp-card-title', text: 'Appearance & Layout' }),
            h('p', { class: 'dp-muted', text: `Current theme: ${isDark ? 'Dark' : 'Light'}` }),
            h(
              'div',
              { class: 'dp-row', style: 'margin-top:8px;' },
              button('Toggle Theme', () => {
                document.getElementById('btnThemeToggle')?.click();
                openSettingsModal();
              }),
              button('Full Dashboard Config', () => {
                closeModal();
                window.location.hash = '#config';
              }, { primary: true }),
            ),
          ),
          h(
            'div',
            { class: 'dp-card' },
            h('h4', { class: 'dp-card-title', text: 'Memory & Personalization' }),
            h('p', { class: 'dp-muted', text: 'Manage owner facts, learned lessons, self-corrections & Hindsight knowledge pages.' }),
            h(
              'div',
              { class: 'dp-row', style: 'margin-top:8px;' },
              button('Open Memories', () => {
                closeModal();
                window.location.hash = '#memories';
              }, { primary: true }),
              button('Personas & Profiles', () => {
                closeModal();
                window.location.hash = '#profiles';
              }),
            ),
          ),
          h(
            'div',
            { class: 'dp-card' },
            h('h4', { class: 'dp-card-title', text: 'Sandbox & Execution' }),
            h('p', { class: 'dp-muted', text: 'Configure container resource limits, egress firewall rules, and owner permissions.' }),
            h(
              'div',
              { class: 'dp-row', style: 'margin-top:8px;' },
              button('Open Sandbox Control', () => {
                closeModal();
                window.location.hash = '#sandbox';
              }, { primary: true }),
              button('API Keys & Secrets', () => {
                closeModal();
                window.location.hash = '#keys';
              }),
            ),
          ),
        ),
      ),
    );
    backdrop.hidden = false;
  }

  if (btnCmd) btnCmd.addEventListener('click', openCommandPalette);
  if (btnSettings) btnSettings.addEventListener('click', openSettingsModal);
  if (backdrop) {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
  }

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      document.getElementById('btnToggleSidebarCollapse')?.click();
    } else if (e.key === 'Escape' && backdrop && !backdrop.hidden) {
      closeModal();
    }
  });
}

// ── Application Bootstrapper ─────────────────────────────────────────────────

async function bootstrap() {
  initAuth();
  initWorkspacePanelToggle();
  initMobileDrawers();
  initThemeToggle();
  initModalsAndShortcuts();

  initSessions({
    fetchWithAuth,
    sendWsMessage,
    onSessionSelected: (sessionId, sessionTitle) => {
      updateActiveSessionTitle(sessionTitle);
      loadSessionMessages(sessionId);
    },
    onSessionCreated: (sessionId, sessionTitle) => {
      updateActiveSessionTitle(sessionTitle);
      clearMessages();
      const input = document.getElementById('messageInput');
      if (input) input.focus();
    },
  });

  initChat({
    fetchWithAuth,
    sendWsMessage,
    getActiveSessionId,
  });

  initWorkspace({
    fetchWithAuth,
  });

  initProfileSwitcher();
  initRouter();
  connectWebSocket();
  await loadSessions();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}

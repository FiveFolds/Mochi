/**
 * static/app.js - Kamakura / Mochi Web UI Coordinator, Auth Gate, WS & Router
 *
 * Responsibilities:
 * 1. Honest single-owner auth (?token= discovery, HttpOnly cookie sessions, sign-out).
 * 2. Authorized fetch helper with profile scoping (?profile=<id>).
 * 3. WebSocket lifecycle (cookie OR token auth, backoff reconnect, WS error recovery).
 * 4. 3-pane workspace toggles, mobile drawers, theme & dashboard preference sync.
 * 5. Live Model Switcher, Command Palette (⌘K), and real keyboard shortcuts.
 * 6. 17-route Dashboard router with automatic page cleanup callbacks.
 */

import * as sessionsMod from './sessions.js';
import * as chatMod from './chat.js';
import * as workspaceMod from './workspace.js';
import { h, clear, button, icon, openDrawer, registerOverlay, closeAllOverlays, hasOpenOverlay } from './pages/_ui.js';
import { initMotion, animateModalOpen, animatePopoverOpen, animatePulse } from './motion.js';
import { maybeAutoOpenSetup, openSetupWizard } from './setup.js';

const {
  initSessions,
  loadSessions,
  getActiveSessionId,
  getSessions,
  switchSession,
  createSession,
  formatRelativeTime,
} = sessionsMod;

const {
  initChat,
  handleStreamToken,
  handleToolCall,
  handleToolResult,
  handleMessage,
  loadSessionMessages,
  clearMessages,
  exportActiveChatMarkdown,
} = chatMod;

const { initWorkspace } = workspaceMod;

// ── State & Storage Keys ─────────────────────────────────────────────────────

const TOKEN_STORAGE_KEY = 'mochi_token';
const THEME_STORAGE_KEY = 'mochi-theme';
const WORKSPACE_PANEL_STORAGE_KEY = 'mochi-workspace-panel';
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'mochi-sidebar-collapsed';

let selectedProfileId = 'default';
let hasCookieSession = false;
let authStatusCache = { passwordConfigured: false, sessionAuthenticated: false };
let latestAppStatus = null;
let workspaceInitialized = false;
let modalController = null;
let updateThemeUIHelper = () => {};

function readStorage(storage, key) {
  try {
    return storage && typeof storage.getItem === 'function' ? storage.getItem(key) || '' : '';
  } catch {
    return '';
  }
}

function writeStorage(storage, key, val) {
  try {
    if (!storage) return;
    if (val) storage.setItem(key, val);
    else storage.removeItem(key);
  } catch {
    /* ignore storage errors */
  }
}

// ── Auth & Session Lifecycle ─────────────────────────────────────────────────

export function initAuth() {
  if (typeof window === 'undefined' || !window.location) return getToken();
  const urlParams = new URLSearchParams(window.location.search);
  const profileFromUrl = urlParams.get('profile');
  if (profileFromUrl && profileFromUrl.trim()) {
    selectedProfileId = profileFromUrl.trim();
  }

  const tokenFromUrl = urlParams.get('token');
  if (tokenFromUrl) {
    setToken(tokenFromUrl, true);
    urlParams.delete('token');
    const remaining = urlParams.toString();
    const cleanUrl = window.location.pathname + (remaining ? `?${remaining}` : '') + window.location.hash;
    window.history?.replaceState?.(null, '', cleanUrl);
    return tokenFromUrl;
  }

  return getToken();
}

export function getToken() {
  const local = typeof localStorage !== 'undefined' ? readStorage(localStorage, TOKEN_STORAGE_KEY) : '';
  if (local) return local;
  const sess = typeof sessionStorage !== 'undefined' ? readStorage(sessionStorage, TOKEN_STORAGE_KEY) : '';
  return sess;
}

export function setToken(token, persistent = true) {
  const hasLocal = typeof localStorage !== 'undefined';
  const hasSess = typeof sessionStorage !== 'undefined';
  if (!token) {
    if (hasLocal) writeStorage(localStorage, TOKEN_STORAGE_KEY, '');
    if (hasSess && (!hasLocal || sessionStorage !== localStorage)) {
      writeStorage(sessionStorage, TOKEN_STORAGE_KEY, '');
    }
    return;
  }
  if (persistent) {
    if (hasLocal) writeStorage(localStorage, TOKEN_STORAGE_KEY, token);
    if (hasSess && (!hasLocal || sessionStorage !== localStorage)) {
      writeStorage(sessionStorage, TOKEN_STORAGE_KEY, '');
    }
  } else {
    if (hasSess) writeStorage(sessionStorage, TOKEN_STORAGE_KEY, token);
    if (hasLocal && (!hasSess || sessionStorage !== localStorage)) {
      writeStorage(localStorage, TOKEN_STORAGE_KEY, '');
    }
  }
}

function showLoginError(message, isInfo = false) {
  if (typeof document === 'undefined') return;
  const errEl = document.getElementById('loginError');
  if (!errEl) return;
  if (!message) {
    errEl.hidden = true;
    errEl.textContent = '';
    errEl.classList.remove('is-info');
    return;
  }
  errEl.textContent = message;
  errEl.classList.toggle('is-info', Boolean(isInfo));
  errEl.hidden = false;
}

function syncLoginFormLabels() {
  if (typeof document === 'undefined') return;
  const label = document.getElementById('loginCredentialLabel');
  const input = document.getElementById('loginTokenInput');
  const hostPill = document.getElementById('loginHostPill');
  const hasPw = Boolean(authStatusCache?.passwordConfigured);

  if (label) {
    label.textContent = hasPw ? 'Access Token or Operator Password' : 'Access Token';
  }
  if (input) {
    input.setAttribute('placeholder', hasPw ? 'Enter token or operator password' : 'Enter access token');
  }
  if (hostPill && typeof window !== 'undefined' && window.location?.host) {
    hostPill.textContent = window.location.host;
  }
}

export function showLoginScreen(message = '', isInfo = false) {
  if (typeof document === 'undefined') return;
  ++navSeq;
  runPageCleanup();
  closeAllOverlays();
  closeMobileDrawers();
  const loginScreen = document.getElementById('loginScreen');
  const appShell = document.getElementById('appShell');

  syncLoginFormLabels();
  showLoginError(message, isInfo);

  if (appShell) appShell.hidden = true;
  if (loginScreen) loginScreen.hidden = false;

  const tokenInput = document.getElementById('loginTokenInput');
  if (tokenInput && typeof tokenInput.focus === 'function') {
    tokenInput.focus();
  }
}

function hideLoginScreen() {
  if (typeof document === 'undefined') return;
  const loginScreen = document.getElementById('loginScreen');
  const appShell = document.getElementById('appShell');
  showLoginError('');
  if (loginScreen) loginScreen.hidden = true;
  if (appShell) appShell.hidden = false;
}

function isShellReady() {
  if (typeof document === 'undefined') return Boolean(getToken() || hasCookieSession);
  const loginScreen = document.getElementById('loginScreen');
  if (loginScreen && !loginScreen.hidden) return false;
  const appShell = document.getElementById('appShell');
  if (appShell && appShell.hidden) return false;
  return Boolean(getToken() || hasCookieSession);
}

function initLoginUI() {
  if (typeof document === 'undefined') return;
  const form = document.getElementById('loginForm');
  const tokenInput = document.getElementById('loginTokenInput');
  const toggleBtn = document.getElementById('btnToggleLoginToken');
  const pairingBox = document.getElementById('loginPairingCheckbox');
  const submitBtn = document.getElementById('btnLoginSubmit');

  if (toggleBtn && tokenInput && !toggleBtn.__mochiBound) {
    toggleBtn.__mochiBound = true;
    toggleBtn.addEventListener('click', () => {
      const revealing = tokenInput.type === 'password';
      tokenInput.type = revealing ? 'text' : 'password';
      toggleBtn.setAttribute('aria-pressed', revealing ? 'true' : 'false');
      toggleBtn.setAttribute('aria-label', revealing ? 'Hide credential' : 'Reveal credential');
      const ic = icon(revealing ? 'eye_off' : 'eye', 16);
      if (ic) toggleBtn.replaceChildren(ic);
    });
  }

  if (form && tokenInput && !form.__mochiBound) {
    form.__mochiBound = true;
    form.addEventListener('submit', async (e) => {
      if (e && e.preventDefault) e.preventDefault();
      const candidate = (tokenInput.value || '').trim();
      if (!candidate) {
        showLoginError('Enter your access token or operator password to sign in.');
        if (typeof tokenInput.focus === 'function') tokenInput.focus();
        return;
      }

      showLoginError('');
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Signing in…';
      }

      try {
        const keepPaired = pairingBox ? Boolean(pairingBox.checked) : true;
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passwordOrToken: candidate, keepPaired }),
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => null);
          if (res.status === 429) {
            showLoginError(errData?.error || 'Too many failed attempts. Wait a minute before trying again.');
          } else if (res.status === 401) {
            showLoginError(errData?.error || 'Invalid access token or operator password.');
          } else {
            showLoginError(errData?.error || `Authentication failed (HTTP ${res.status}).`);
          }
          return;
        }

        // Never persist entered passwords into localStorage.mochi_token.
        // Authentication now rides on the HttpOnly mochi_session cookie.
        setToken('');
        hasCookieSession = true;
        tokenInput.value = '';
        hideLoginScreen();
        await bootAuthenticatedApp({ skipVerify: true, cookieSession: true });
      } catch {
        showLoginError('Unable to reach the Mochi server. Check that the service is running.');
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Sign in';
        }
      }
    });
  }
}

function handleUnauthorized(reason, isInfo = false) {
  setToken('');
  hasCookieSession = false;
  if (typeof fetch === 'function') {
    fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  }
  disconnectWebSocket();
  showLoginScreen(reason, isInfo);
}

async function signOut() {
  setToken('');
  hasCookieSession = false;
  disconnectWebSocket();
  try {
    if (typeof fetch === 'function') {
      await fetch('/api/auth/logout', { method: 'POST' });
    }
  } catch {
    /* ignore */
  }
  showLoginScreen('Signed out.', true);
}

export async function fetchWithAuth(url, options = {}) {
  const token = getToken();
  const headers = new Headers(options.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(url, { ...options, headers });

  if (response.status === 401) {
    setConnectionStatus('disconnected', 'Unauthorized');
    handleUnauthorized('Your session expired or was rejected. Please sign in again.');
  }

  return response;
}

// ── WebSocket Lifecycle & Reconnection ───────────────────────────────────────

let ws = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let isExplicitDisconnect = false;

const INITIAL_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 30000;
const BACKOFF_FACTOR = 1.5;

function disconnectWebSocket() {
  isExplicitDisconnect = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    ws = null;
  }
}

export function connectWebSocket() {
  if (isExplicitDisconnect) return;
  const token = getToken();
  if (!token && !hasCookieSession) return;
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  setConnectionStatus('connecting', 'Connecting…');

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // Open bare /ws when cookie-authenticated; attach ?token= ONLY when token is stored
  const queryParam = token ? `?token=${encodeURIComponent(token)}` : '';
  const wsUrl = `${protocol}//${window.location.host}/ws${queryParam}`;

  try {
    ws = new WebSocket(wsUrl);
  } catch {
    setConnectionStatus('disconnected', 'Offline');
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
      return;
    }
    dispatchWebSocketEvent(msg);
  };

  ws.onclose = (event) => {
    ws = null;
    if (event.code === 4401) {
      setConnectionStatus('disconnected', 'Auth failed');
      handleUnauthorized('Authentication rejected by server. Please sign in again.');
      return;
    }

    if (!isExplicitDisconnect) {
      chatMod.setResponding?.(false);
      setConnectionStatus('disconnected', 'Offline');
      scheduleReconnect();
    }
  };

  ws.onerror = () => {
    /* onclose handles reconnect cleanly without noisy console.error */
  };
}

function scheduleReconnect() {
  if (reconnectTimer || isExplicitDisconnect || typeof document === 'undefined') return;
  if (!getToken() && !hasCookieSession) return;

  const delay =
    Math.min(MAX_RECONNECT_DELAY_MS, INITIAL_RECONNECT_DELAY_MS * Math.pow(BACKOFF_FACTOR, reconnectAttempts)) +
    Math.floor(Math.random() * 500);

  reconnectAttempts++;
  const seconds = Math.max(1, Math.round(delay / 1000));
  setConnectionStatus('disconnected', `Reconnecting (${seconds}s)…`);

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
  return false;
}

function dispatchWebSocketEvent(msg) {
  if (!msg || typeof msg !== 'object') return;

  switch (msg.type) {
    case 'auth_ok':
      reconnectAttempts = 0;
      setConnectionStatus('connected', 'Ready');
      break;
    case 'token':
      setConnectionStatus('connected', 'Streaming…');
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
      if (msg.role !== 'user') {
        setConnectionStatus('connected', 'Ready');
      }
      break;
    case 'switch_ok':
      break;
    case 'error':
      chatMod.setResponding?.(false);
      setConnectionStatus('connected', 'Ready');
      showToast(msg.error || 'Server error', 'error');
      break;
    default:
      break;
  }
}

export function setConnectionStatus(state, label) {
  if (typeof document === 'undefined') return;
  const badgeEl = document.getElementById('sessionStatus');
  const dot = document.querySelector('#sessionStatus .status-dot');
  const text = document.getElementById('sessionStatusText');

  if (dot) {
    dot.className = 'status-dot';
    if (state === 'connecting') dot.classList.add('connecting');
    else if (state === 'disconnected') dot.classList.add('disconnected');
  }

  if (text) {
    text.textContent = label || (state === 'connected' ? 'Ready' : state);
  }

  if (badgeEl) {
    badgeEl.title = label || state;
  }
}

// ── Panel Toggles, Sidebar Collapse & Mobile Drawers ─────────────────────────

function syncPanelControls() {
  const compact = typeof window !== 'undefined' && window.innerWidth <= 900;
  const root = document.documentElement;
  const sidebarOpen = compact
    ? document.getElementById('sidebar')?.classList.contains('open')
    : root.getAttribute('data-sidebar-collapsed') !== 'true';
  const filesOpen = compact
    ? document.getElementById('rightPanel')?.classList.contains('open')
    : root.getAttribute('data-workspace-panel') !== 'closed';
  for (const id of ['btnSidebarToggle', 'btnDesktopMenuToggle', 'btnMobileMenu', 'mobileDashMenuBtn']) {
    document.getElementById(id)?.setAttribute('aria-expanded', String(Boolean(sidebarOpen)));
  }
  const files = document.getElementById('btnWorkspacePanelEdgeToggle');
  if (files) {
    files.classList.toggle('active', Boolean(filesOpen));
    files.setAttribute('aria-expanded', String(Boolean(filesOpen)));
  }
}

function toggleDesktopWorkspace() {
  const current = document.documentElement.getAttribute('data-workspace-panel');
  const next = current === 'closed' ? 'open' : 'closed';
  document.documentElement.setAttribute('data-workspace-panel', next);
  if (typeof localStorage !== 'undefined') writeStorage(localStorage, WORKSPACE_PANEL_STORAGE_KEY, next);

  syncPanelControls();
}

function toggleMobileWorkspace() {
  const rightPanel = document.getElementById('rightPanel');
  const overlay = document.getElementById('mobileOverlay');
  const sidebar = document.getElementById('sidebar');
  if (!rightPanel) return;

  const isOpen = rightPanel.classList.toggle('open');
  if (overlay) overlay.classList.toggle('visible', isOpen);
  if (sidebar && isOpen) sidebar.classList.remove('open');
  syncPanelControls();
}

function closeMobileDrawers() {
  if (typeof document === 'undefined') return;
  const sidebar = document.getElementById('sidebar');
  const rightPanel = document.getElementById('rightPanel');
  const overlay = document.getElementById('mobileOverlay');
  if (sidebar) sidebar.classList.remove('open');
  if (rightPanel) rightPanel.classList.remove('open');
  if (overlay) overlay.classList.remove('visible');
  syncPanelControls();
}

function toggleDesktopSidebarCollapsed() {
  if (typeof document === 'undefined') return;
  const shell = document.getElementById('appShell');
  const collapsed = document.documentElement.getAttribute('data-sidebar-collapsed') === 'true';
  const next = !collapsed;
  if (next) {
    document.documentElement.setAttribute('data-sidebar-collapsed', 'true');
    if (shell) shell.classList.add('sidebar-collapsed');
  } else {
    document.documentElement.removeAttribute('data-sidebar-collapsed');
    if (shell) shell.classList.remove('sidebar-collapsed');
  }
  syncPanelControls();
  if (typeof localStorage !== 'undefined') {
    writeStorage(localStorage, SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
  }
}

export function initWorkspacePanelToggle() {
  if (typeof document === 'undefined') return;
  const isCompact = () => typeof window !== 'undefined' && window.innerWidth <= 900;

  const savedState = typeof localStorage !== 'undefined' ? readStorage(localStorage, WORKSPACE_PANEL_STORAGE_KEY) : '';
  if (savedState === 'closed') {
    document.documentElement.setAttribute('data-workspace-panel', 'closed');
  } else if (savedState === 'open') {
    document.documentElement.setAttribute('data-workspace-panel', 'open');
  }

  const btnToggle = document.getElementById('btnWorkspacePanelEdgeToggle');
  if (btnToggle && !btnToggle.__mochiBound) {
    btnToggle.__mochiBound = true;
    btnToggle.addEventListener('click', () => {
      if (isCompact()) toggleMobileWorkspace();
      else toggleDesktopWorkspace();
    });
  }

  syncPanelControls();
  const sidebarBtns = [
    document.getElementById('btnSidebarToggle'),
    document.getElementById('btnDesktopMenuToggle'),
  ].filter(Boolean);
  for (const btn of sidebarBtns) {
    if (btn.__mochiBound) continue;
    btn.__mochiBound = true;
    btn.addEventListener('click', toggleDesktopSidebarCollapsed);
  }
}

export function initMobileDrawers() {
  if (typeof document === 'undefined') return;
  if (typeof window !== 'undefined') {
    window.matchMedia?.('(max-width: 900px)')?.addEventListener?.('change', closeMobileDrawers);
  }
  const btnMenu = document.getElementById('btnMobileMenu');
  const btnDashMenu = document.getElementById('mobileDashMenuBtn');
  const btnMobileNewChat = document.getElementById('btnMobileNewChat');
  const btnSidebarClose = document.getElementById('btnMobileSidebarClose');
  const btnWorkspaceClose = document.getElementById('btnMobileWorkspaceClose');
  const overlay = document.getElementById('mobileOverlay');
  const sidebar = document.getElementById('sidebar');
  const rightPanel = document.getElementById('rightPanel');

  const toggleSidebarDrawer = () => {
    if (sidebar) {
      const isOpen = sidebar.classList.toggle('open');
      if (overlay) overlay.classList.toggle('visible', isOpen);
    }
    if (rightPanel) rightPanel.classList.remove('open');
    syncPanelControls();
  };

  if (btnMenu && !btnMenu.__mochiBound) {
    btnMenu.__mochiBound = true;
    btnMenu.addEventListener('click', toggleSidebarDrawer);
  }
  if (btnDashMenu && !btnDashMenu.__mochiBound) {
    btnDashMenu.__mochiBound = true;
    btnDashMenu.addEventListener('click', toggleSidebarDrawer);
  }
  if (btnMobileNewChat && !btnMobileNewChat.__mochiBound) {
    btnMobileNewChat.__mochiBound = true;
    btnMobileNewChat.addEventListener('click', () => document.getElementById('btnNewChat')?.click());
  }
  if (btnSidebarClose && !btnSidebarClose.__mochiBound) {
    btnSidebarClose.__mochiBound = true;
    btnSidebarClose.addEventListener('click', closeMobileDrawers);
  }
  if (btnWorkspaceClose && !btnWorkspaceClose.__mochiBound) {
    btnWorkspaceClose.__mochiBound = true;
    btnWorkspaceClose.addEventListener('click', closeMobileDrawers);
  }
  if (overlay && !overlay.__mochiBound) {
    overlay.__mochiBound = true;
    overlay.addEventListener('click', closeMobileDrawers);
  }
}

// ── Theme Switcher, Dashboard Prefs & Model Pill ─────────────────────────────

const DARK_DASHBOARD_THEMES = new Set([
  'default',
  'default-large',
  'nous-blue',
  'midnight',
  'ember',
  'mono',
  'cyberpunk',
  'rose',
  'dark',
]);

export function setActiveModelPill(modelId) {
  if (typeof document === 'undefined') return;
  const pill = document.getElementById('activeModelPill');
  if (!pill) return;
  const next = String(modelId || '').trim();
  pill.textContent = next || 'not set';
  if (next) {
    animatePulse(document.getElementById('btnModelSwitcher') || pill);
  }
}

export function applyDashboardPrefs(prefs = {}, { persistLocal = false } = {}) {
  if (typeof document === 'undefined') return;
  const current = (typeof window !== 'undefined' && window.__mochiDashboardPrefs) || {};
  const next = { ...current, ...(prefs && typeof prefs === 'object' ? prefs : {}) };
  if (typeof window !== 'undefined') {
    window.__mochiDashboardPrefs = next;
  }

  const root = document.documentElement;
  if (typeof next.theme === 'string' && next.theme) {
    const theme = next.theme.trim();
    const isDark =
      theme === 'light'
        ? false
        : theme === 'system'
          ? Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches)
          : DARK_DASHBOARD_THEMES.has(theme)
            ? true
            : root.classList.contains('dark');
    root.classList.toggle('dark', isDark);
    if (persistLocal && typeof localStorage !== 'undefined') {
      writeStorage(localStorage, THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    }
    updateThemeUIHelper(isDark);
  }

  if (typeof next.font === 'string') {
    if (!next.font || next.font === 'system' || next.font === 'instrument') {
      root.removeAttribute('data-dashboard-font');
    } else {
      root.setAttribute('data-dashboard-font', next.font);
    }
  }

  if (typeof next.layout === 'string') {
    if (!next.layout || next.layout === 'standard') {
      root.removeAttribute('data-dashboard-layout');
    } else {
      root.setAttribute('data-dashboard-layout', next.layout);
    }
  }

  if (typeof next.sidebarCollapsed === 'boolean') {
    const shell = document.getElementById('appShell');
    if (next.sidebarCollapsed) {
      root.setAttribute('data-sidebar-collapsed', 'true');
      if (shell) shell.classList.add('sidebar-collapsed');
    } else {
      root.removeAttribute('data-sidebar-collapsed');
      if (shell) shell.classList.remove('sidebar-collapsed');
    }
    syncPanelControls();
    if (persistLocal && typeof localStorage !== 'undefined') {
      writeStorage(localStorage, SIDEBAR_COLLAPSED_STORAGE_KEY, String(next.sidebarCollapsed));
    }
  }

  if (typeof next.customCss === 'string') {
    let styleEl = document.getElementById('mochiCustomCss');
    if (next.customCss.trim()) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'mochiCustomCss';
        document.head?.appendChild(styleEl);
      }
      styleEl.textContent = next.customCss;
    } else if (styleEl) {
      styleEl.textContent = '';
    }
  }
}

export async function refreshDashboardConfig() {
  try {
    const res = await apiRequest('/api/config');
    if (res.ok && res.data && res.data.config) {
      const cfg = res.data.config;
      if (cfg.dashboard) {
        const dash = { ...cfg.dashboard };
        const savedLocal = typeof localStorage !== 'undefined' ? readStorage(localStorage, THEME_STORAGE_KEY) : '';
        if (dash.theme === 'default' && (savedLocal === 'light' || savedLocal === 'dark')) {
          dash.theme = savedLocal;
        }
        const savedSidebar =
          typeof localStorage !== 'undefined' ? readStorage(localStorage, SIDEBAR_COLLAPSED_STORAGE_KEY) : '';
        if (dash.sidebarCollapsed === false && (savedSidebar === 'true' || savedSidebar === 'false')) {
          dash.sidebarCollapsed = savedSidebar === 'true';
        }
        applyDashboardPrefs(dash, { persistLocal: false });
      }
      if (cfg.models && typeof cfg.models.chatModel === 'string' && cfg.models.chatModel.trim()) {
        setActiveModelPill(cfg.models.chatModel.trim());
      }
    }
  } catch {
    /* ignore */
  }
}

async function refreshActiveModelFromProvider() {
  try {
    const res = await apiRequest('/api/providers/models');
    if (res.ok && res.data) {
      if (res.data.activeModel) {
        setActiveModelPill(res.data.activeModel);
      } else {
        const pill = document.getElementById('activeModelPill');
        if (pill && pill.textContent === 'Model…') pill.textContent = 'not set';
      }
    }
  } catch {
    /* ignore */
  }
}

function updateAppVersionBadge(statusPayload) {
  if (!statusPayload || typeof document === 'undefined') return;
  latestAppStatus = statusPayload;
  const verEl = document.getElementById('appVersionBadge');
  if (verEl && statusPayload.version) {
    verEl.hidden = false;
    const raw = String(statusPayload.version).trim();
    verEl.textContent = raw.startsWith('v') ? raw : `v${raw}`;
  }
  const indicator = document.getElementById('navStatusIndicator');
  if (indicator) indicator.hidden = statusPayload.storage?.healthy !== false;
  const dot = document.getElementById('navStatusDot');
  if (dot && statusPayload.storage) {
    dot.classList.toggle('degraded', statusPayload.storage.healthy === false);
  }
}

if (typeof window !== 'undefined') {
  window.applyDashboardPrefs = applyDashboardPrefs;
  window.refreshDashboardConfig = refreshDashboardConfig;
  window.setActiveModelPill = setActiveModelPill;
}

export function initThemeToggle() {
  if (typeof document === 'undefined') return;
  const btnTheme = document.getElementById('btnThemeToggle');
  const themeLabel = document.getElementById('themeLabel');

  function updateThemeUI(isDark) {
    if (themeLabel) themeLabel.textContent = isDark ? 'Dark Theme' : 'Light Theme';
    if (btnTheme) {
      btnTheme.setAttribute('aria-pressed', isDark ? 'true' : 'false');
      btnTheme.setAttribute('title', isDark ? 'Switch to Washi light theme' : 'Switch to Sumi & Pine dark theme');
    }
  }
  updateThemeUIHelper = updateThemeUI;

  const savedTheme = typeof localStorage !== 'undefined' ? readStorage(localStorage, THEME_STORAGE_KEY) : '';
  const isInitiallyDark = savedTheme !== 'light';
  document.documentElement.classList.toggle('dark', isInitiallyDark);
  updateThemeUI(isInitiallyDark);

  if (btnTheme && !btnTheme.__mochiBound) {
    btnTheme.__mochiBound = true;
    btnTheme.addEventListener('click', () => {
      const isDark = document.documentElement.classList.toggle('dark');
      const nextTheme = isDark ? 'dark' : 'light';
      if (typeof localStorage !== 'undefined') writeStorage(localStorage, THEME_STORAGE_KEY, nextTheme);
      updateThemeUI(isDark);
    });
  }
}

// ── Topbar Model Switcher ────────────────────────────────────────────────────

function initModelSwitcher() {
  if (typeof document === 'undefined') return;
  const wrap = document.getElementById('modelSwitcherWrap');
  const trigger = document.getElementById('btnModelSwitcher');
  const menu = document.getElementById('modelSwitcherMenu');
  if (!wrap || !trigger || !menu || trigger.__mochiBound) return;
  trigger.__mochiBound = true;

  let isOpen = false;
  let cachedModels = [];
  let activeModel = '';
  let providerMeta = { provider: 'openai', fetchedLive: false, note: '' };

  function closeMenu() {
    isOpen = false;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }

  async function selectModel(modelId) {
    const id = String(modelId || '').trim();
    if (!id) return;
    closeMenu();
    const res = await apiRequest('/api/providers/model', { method: 'PUT', body: { model: id } });
    if (res.ok) {
      activeModel = res.data?.activeModel || id;
      setActiveModelPill(activeModel);
      if (res.data?.reloadRequired) {
        showToast(`Saved model ${activeModel} (restart required)`, 'info');
      } else {
        showToast(`Switched model to ${activeModel}`, 'success');
      }
    } else {
      showToast(res.data?.error || 'Failed to switch model', 'error');
    }
  }

  function renderMenu(filter = '') {
    clear(menu);
    const searchInput = h('input', {
      type: 'search',
      class: 'model-switcher-search',
      placeholder: 'Filter or type model ID…',
      value: filter,
      autocomplete: 'off',
      'aria-label': 'Filter provider models',
    });

    const refreshBtn = h(
      'button',
      {
        type: 'button',
        class: 'model-switcher-refresh',
        title: 'Refresh models from provider',
        onclick: (e) => {
          e.stopPropagation();
          fetchModels(true);
        },
      },
      icon('refresh', 14),
    );

    const header = h(
      'div',
      { class: 'model-switcher-head' },
      h(
        'div',
        { class: 'model-switcher-provider' },
        h('span', { text: `Provider: ${providerMeta.provider || 'openai'}` }),
        h('span', {
          class: `model-switcher-status${providerMeta.fetchedLive ? ' live' : ''}`,
          text: providerMeta.fetchedLive ? 'Live' : 'Configured',
        }),
      ),
      refreshBtn,
    );

    const listEl = h('div', { class: 'model-switcher-list' });
    const drawList = (q) => {
      clear(listEl);
      const needle = q.trim().toLowerCase();
      const filtered = cachedModels.filter((m) => !needle || String(m.id || '').toLowerCase().includes(needle));

      if (filtered.length === 0 && !needle) {
        listEl.append(h('div', { class: 'model-switcher-empty', text: 'No models reported by provider.' }));
      } else {
        for (const m of filtered) {
          const isCurrent = m.id === activeModel;
          listEl.append(
            h(
              'button',
              {
                type: 'button',
                role: 'option',
                class: `model-switcher-item${isCurrent ? ' active' : ''}`,
                'aria-selected': isCurrent ? 'true' : 'false',
                onclick: () => selectModel(m.id),
              },
              h(
                'span',
                { class: 'model-switcher-item-main' },
                h('span', { class: 'model-switcher-item-id', text: m.id }),
                m.source === 'configured'
                  ? h('span', { class: 'model-switcher-item-tag', text: 'configured' })
                  : m.ownedBy
                    ? h('span', { class: 'model-switcher-item-tag', text: m.ownedBy })
                    : null,
              ),
              isCurrent ? icon('check', 14) : null,
            ),
          );
        }
        if (needle && !cachedModels.some((m) => String(m.id || '').toLowerCase() === needle)) {
          listEl.append(
            h(
              'button',
              {
                type: 'button',
                role: 'option',
                class: 'model-switcher-item',
                onclick: () => selectModel(q.trim()),
              },
              h('span', { class: 'model-switcher-item-id', text: `Use "${q.trim()}"` }),
              h('span', { class: 'model-switcher-item-tag', text: 'custom' }),
            ),
          );
        }
      }
    };

    searchInput.addEventListener('input', () => drawList(searchInput.value));
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && searchInput.value.trim()) {
        e.preventDefault();
        const first = listEl.querySelector('.model-switcher-item');
        if (first) first.click();
        else selectModel(searchInput.value.trim());
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu();
      }
    });

    drawList(filter);
    menu.append(
      header,
      h('div', { class: 'model-switcher-search-wrap' }, searchInput),
      listEl,
      providerMeta.note ? h('div', { class: 'model-switcher-note', text: providerMeta.note }) : null,
    );
    setTimeout(() => searchInput.focus?.(), 10);
  }

  async function fetchModels(force = false) {
    if (!force && cachedModels.length === 0) {
      clear(menu);
      menu.append(h('div', { class: 'model-switcher-empty', text: 'Loading models…' }));
    }
    const res = await apiRequest('/api/providers/models');
    if (res.ok && res.data) {
      cachedModels = Array.isArray(res.data.models) ? res.data.models : [];
      activeModel = res.data.activeModel || '';
      setActiveModelPill(activeModel);
      providerMeta = {
        provider: res.data.provider || 'openai',
        fetchedLive: Boolean(res.data.fetchedLive),
        note: res.data.note || '',
      };
      renderMenu('');
    } else {
      clear(menu);
      menu.append(h('div', { class: 'model-switcher-empty', text: 'Could not load provider models.' }));
    }
  }

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isOpen) {
      closeMenu();
      return;
    }
    isOpen = true;
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    animatePopoverOpen(menu);
    fetchModels(false);
  });

  document.addEventListener('click', (e) => {
    if (isOpen && !wrap.contains(e.target)) closeMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (isOpen && e.key === 'Escape') closeMenu();
  });
}

// ── Toasts ───────────────────────────────────────────────────────────────────

export function showToast(message, type = 'info') {
  if (typeof document === 'undefined' || !message) return;
  let toastContainer = document.getElementById('toastContainer');
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'toastContainer';
    toastContainer.className = 'toast-stack';
    document.body?.appendChild(toastContainer);
  }

  const toast = document.createElement('div');
  toast.className = `toast-item toast-${type}`;
  toast.textContent = String(message);
  toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('toast-fade-out');
    setTimeout(() => toast.remove(), 220);
  }, 3800);
}

// ── Profile Switcher & Query Scoping ─────────────────────────────────────────

async function setActiveProfile(profileId) {
  const nextId = String(profileId || 'default').trim() || 'default';
  selectedProfileId = nextId;
  const switcher = document.getElementById('profileSwitcher');
  if (switcher && switcher.value !== nextId) {
    switcher.value = nextId;
  }
  try {
    await apiRequest('/api/profiles/active', { method: 'POST', body: { id: selectedProfileId } });
  } catch {
    /* ignore */
  }
  void refreshActiveModelFromProvider();
  if (currentPage && currentPage !== 'chat') {
    await showPage(currentPage);
  }
}

function bindProfileSwitcherListener() {
  if (typeof document === 'undefined') return;
  const switcher = document.getElementById('profileSwitcher');
  if (!switcher || switcher.__mochiBound) return;
  switcher.__mochiBound = true;

  switcher.addEventListener('change', () => {
    void setActiveProfile(switcher.value || 'default');
  });
}

export async function initProfileSwitcher() {
  if (typeof document === 'undefined') return;
  const switcher = document.getElementById('profileSwitcher');
  if (!switcher) return;

  bindProfileSwitcherListener();

  try {
    const res = await apiRequest('/api/profiles');
    if (res.ok && res.data && Array.isArray(res.data.profiles)) {
      const active =
        selectedProfileId && selectedProfileId !== 'default'
          ? selectedProfileId
          : res.data.active || 'default';
      const hasExplicitChange =
        switcher.value && switcher.value !== 'default' && switcher.value !== res.data.active;
      const targetActive = hasExplicitChange ? switcher.value : active;
      selectedProfileId = targetActive;

      switcher.replaceChildren();
      for (const p of res.data.profiles) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.displayName || p.id;
        if (p.id === targetActive) opt.selected = true;
        switcher.appendChild(opt);
      }
      if (!res.data.profiles.some((p) => p.id === targetActive)) {
        const fallbackOpt = document.createElement('option');
        fallbackOpt.value = targetActive;
        fallbackOpt.textContent = targetActive;
        fallbackOpt.selected = true;
        switcher.appendChild(fallbackOpt);
      }

      const activeProf = res.data.profiles.find((p) => p.id === targetActive);
      if (activeProf && activeProf.model) {
        setActiveModelPill(activeProf.model);
      }
    }
  } catch {
    /* ignore */
  }
}

// ── Dashboard Router & Context ───────────────────────────────────────────────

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
  'plugins',
  'webhooks',
  'pairing',
  'channels',
  'system',
  'setup',
];
export const DEFAULT_PAGE = 'chat';

const PAGE_TITLES = {
  chat: 'Chat',
  memories: 'Memories',
  profiles: 'Profiles',
  sessions: 'Sessions',
  skills: 'Skills',
  mcp: 'MCP Servers',
  plugins: 'Plugins & Store',
  cron: 'Cron',
  webhooks: 'Webhooks',
  status: 'Status',
  sandbox: 'Sandbox',
  logs: 'Logs',
  analytics: 'Analytics',
  config: 'Config',
  keys: 'API Keys',
  channels: 'Channels',
  pairing: 'Pairing',
  system: 'System',
  setup: 'First-Run Setup',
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
  plugins: () => import('./pages/plugins.js'),
  webhooks: () => import('./pages/webhooks.js'),
  pairing: () => import('./pages/pairing.js'),
  channels: () => import('./pages/channels.js'),
  system: () => import('./pages/system.js'),
  setup: () => import('./pages/setup.js'),
};

let currentPage = '';
let navSeq = 0;
let pageCleanup = null;

export function parseRoute(hash) {
  const raw = String(hash || '')
    .replace(/^#\/?/, '')
    .split(/[?/]/)[0]
    .toLowerCase();
  return DASHBOARD_PAGES.includes(raw) ? raw : DEFAULT_PAGE;
}

const PROFILE_SCOPED_PREFIXES = [
  '/api/config',
  '/api/config/raw',
  '/api/config/reset',
  '/api/env',
  '/api/providers/models',
  '/api/providers/model',
];

function withProfileQuery(path) {
  const switcher = typeof document !== 'undefined' ? document.getElementById('profileSwitcher') : null;
  const prof =
    switcher && switcher.value && switcher.value !== 'default'
      ? switcher.value
      : selectedProfileId || (switcher && switcher.value) || 'default';
  if (!prof || prof === 'default') return path;

  const basePath = String(path || '').split('?')[0];
  if (PROFILE_SCOPED_PREFIXES.includes(basePath)) {
    if (path.includes('profile=')) return path;
    return path + (path.includes('?') ? '&' : '?') + `profile=${encodeURIComponent(prof)}`;
  }
  return path;
}

export async function apiRequest(path, options = {}) {
  const scopedPath = withProfileQuery(path);
  const init = { method: options.method || 'GET', headers: { ...(options.headers || {}) } };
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

function downloadText(filename, text, mimeType = 'application/json') {
  try {
    if (typeof Blob === 'undefined' || !URL.createObjectURL) throw new Error('unsupported');
    const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body?.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function exportChatToFile() {
  const md = exportActiveChatMarkdown();
  if (!md) {
    showToast('No messages in active chat to export', 'info');
    return;
  }
  if (downloadText(`mochi-chat-${Date.now()}.md`, md, 'text/markdown;charset=utf-8')) {
    showToast('Exported conversation to Markdown', 'success');
    return;
  }
  navigator.clipboard
    ?.writeText(md)
    .then(() => showToast('Copied Markdown conversation to clipboard', 'success'))
    .catch(() => showToast('Export unavailable in this environment', 'error'));
}

function navigateToPage(pageId) {
  const clean = parseRoute(pageId);
  if (typeof window !== 'undefined') {
    window.location.hash = `#${clean}`;
    if (parseRoute(window.location.hash) !== clean) {
      void showPage(clean);
    }
  }
}

async function openChatSession(sessionId) {
  try {
    await switchSession(sessionId);
    syncSessionCountBadge();
  } catch {
    /* surfaced by sessions.js */
  }
  navigateToPage('chat');
}

const pageContext = {
  api: apiRequest,
  toast: (message, kind = 'info') => showToast(message, kind),
  navigate: (pageId) => navigateToPage(pageId),
  getActiveProfile: () => selectedProfileId,
  activeProfile: () => selectedProfileId,
  setActiveProfile: (id) => setActiveProfile(id),
  refreshProfiles: () => initProfileSwitcher(),
  openChatSession: (sessionId) => openChatSession(sessionId),
  openSession: (sessionId) => openChatSession(sessionId),
  getAppStatus: () => latestAppStatus,
  openModal: (config) => modalController?.openCustomModal(config),
  closeModal: () => modalController?.closeModal(),
  openDrawer: (config) => openDrawer(config),
  signOut: () => signOut(),
  download: downloadText,
  theme: () =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  icon,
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

function syncSessionCountBadge() {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('sessionCountBadge');
  if (!el) return;
  const list = getSessions();
  el.textContent = String(Array.isArray(list) ? list.length : 0);
}

async function showPage(page) {
  if (typeof document === 'undefined') return;
  const seq = ++navSeq;
  const layout = document.getElementById('appLayout');
  const mainPanel = document.getElementById('mainPanel');
  const rightPanel = document.getElementById('rightPanel');
  const dashPage = document.getElementById('dashPage');
  const pageHost = document.getElementById('dashPageHost') || dashPage;
  const mobileTitle = document.getElementById('mobileDashTitle');
  currentPage = page;
  const reopen = document.getElementById('btnDesktopMenuToggle');
  const slot = document.getElementById(page === 'chat' ? 'chatSidebarReopenSlot' : 'dashSidebarReopenSlot');
  if (reopen && slot) slot.appendChild(reopen);
  if (dashPage) dashPage.scrollTop = 0;

  document.querySelectorAll('.dash-nav-link').forEach((link) => {
    const active = link.getAttribute('data-page') === page;
    link.classList.toggle('active', active);
    if (active) {
      link.setAttribute('aria-current', 'page');
      const group = link.closest?.('details');
      if (group) group.open = true;
    }
    else link.removeAttribute('aria-current');
  });

  if (layout) {
    layout.hidden = false;
    layout.setAttribute('data-active-route', page);
  }
  closeMobileDrawers();

  document.title = page === 'chat' ? 'Mochi' : `Mochi — ${PAGE_TITLES[page] || page}`;
  closeAllOverlays();
  runPageCleanup();

  if (page === 'chat' || !dashPage || !pageHost) {
    if (mainPanel) mainPanel.hidden = false;
    if (rightPanel) rightPanel.hidden = false;
    if (dashPage) dashPage.hidden = true;
    if (pageHost && pageHost !== dashPage) clear(pageHost);
    return;
  }

  if (mainPanel) mainPanel.hidden = true;
  if (rightPanel) rightPanel.hidden = true;
  dashPage.hidden = false;
  dashPage.setAttribute('data-active-page', page);
  if (mobileTitle) mobileTitle.textContent = PAGE_TITLES[page] || page;

  const root = document.createElement('div');
  root.className = `dash-page-inner dash-page-${page}`;
  pageHost.replaceChildren(root);

  try {
    const loader = PAGE_LOADERS[page];
    if (!loader) return;
    const mod = await loader();
    if (seq !== navSeq || typeof document === 'undefined') return;
    const mountFn = mod.mount || mod.render;
    if (typeof mountFn !== 'function') {
      throw new Error(`Page module "${page}" does not export mount()`);
    }
    const cleanup = await mountFn(root, pageContext);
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
    box.textContent = `Failed to load ${PAGE_TITLES[page] || page}: ${err && err.message ? err.message : 'unknown error'}`;
    root.replaceChildren(box);
  }
}

export function getCurrentPage() {
  return currentPage;
}

function initRouterListeners() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.dash-nav-link').forEach((link) => {
    if (link.__mochiRouteBound) return;
    link.__mochiRouteBound = true;
    link.addEventListener('click', (event) => {
      const page = link.getAttribute('data-page');
      if (!page) return;
      if (event && event.preventDefault) event.preventDefault();
      if (parseRoute(window.location.hash) === page && window.location.hash) {
        void showPage(page);
      } else {
        window.location.hash = `#${page}`;
        if (parseRoute(window.location.hash) !== page) void showPage(page);
      }
    });
  });

  if (typeof window !== 'undefined' && !window.__mochiHashBound) {
    window.__mochiHashBound = true;
    window.addEventListener('hashchange', () => {
      if (isShellReady()) {
        void showPage(parseRoute(window.location.hash));
      }
    });
  }
}

export function initRouter() {
  initRouterListeners();
  return showPage(parseRoute(window.location.hash));
}

// ── Global Command Palette (⌘K), Modals & Real Keyboard Shortcuts ────────────

export function initModalsAndShortcuts() {
  if (typeof document === 'undefined') return;
  const backdrop = document.getElementById('modalBackdrop');
  const dialog = document.getElementById('modalDialog');
  const btnCmd = document.getElementById('btnCommandPalette');
  const btnShortcuts = document.getElementById('btnShortcuts');
  const btnSignOut = document.getElementById('btnSignOut');
  const btnExport = document.getElementById('btnExportChat');
  let unregisterModal = null;

  function presentModal(label, initialFocus) {
    dialog.setAttribute('aria-label', label);
    backdrop.hidden = false;
    unregisterModal ??= registerOverlay({ trapEl: dialog, dismiss: closeModal });
    animateModalOpen(backdrop, dialog);
    initialFocus.focus?.();
  }

  function closeModal() {
    if (backdrop) backdrop.hidden = true;
    if (dialog) {
      dialog.classList.remove('cmd-palette');
      clear(dialog);
    }
    unregisterModal?.();
    unregisterModal = null;
  }

  function openCustomModal(opts = {}) {
    if (!backdrop || !dialog) return;
    dialog.classList.remove('cmd-palette');
    clear(dialog);
    const closeBtn = h(
      'button',
      { type: 'button', class: 'panel-icon-btn', 'aria-label': 'Close', onclick: closeModal },
      icon('close', 16),
    );
    dialog.append(
      h('div', { class: 'modal-header' }, h('h3', { class: 'modal-title', text: opts.title || 'Dialog' }), closeBtn),
      h('div', { class: 'modal-body' }, opts.body || null),
    );
    if (opts.footer) dialog.append(h('div', { class: 'modal-footer' }, opts.footer));
    presentModal(opts.title || 'Dialog', closeBtn);
  }

  function openShortcutsModal() {
    if (!isShellReady()) return;
    const rows = [
      ['⌘K / Ctrl+K', 'Open or close Command Palette'],
      ['⌘B / Ctrl+B', 'Collapse or expand left sidebar'],
      ['⌘\\ / Ctrl+\\', 'Toggle Workspace Files inspector'],
      ['⌘/ / ?', 'Open Keyboard Shortcuts'],
      ['Esc', 'Close active modal, drawer, popover, or menu'],
      ['Enter / Shift+Enter', 'Send message / insert newline in composer'],
    ];
    openCustomModal({
      title: 'Keyboard Shortcuts',
      body: h(
        'div',
        { class: 'shortcuts-grid' },
        rows.map(([k, desc]) =>
          h('div', { class: 'shortcut-row' }, h('span', { text: desc }), h('kbd', { class: 'cmd-kbd', text: k })),
        ),
      ),
    });
  }

  function openCommandPalette() {
    if (!isShellReady() || !backdrop || !dialog) return;
    clear(dialog);
    dialog.classList.add('cmd-palette');

    const input = h('input', {
      id: 'cmdPaletteInput',
      role: 'combobox',
      'aria-controls': 'cmdResults',
      'aria-expanded': 'true',
      type: 'search',
      class: 'cmd-search-input',
      placeholder: 'Jump to page, session, or action…',
      autocomplete: 'off',
      'aria-label': 'Command palette search',
    });

    const escBtn = h('button', {
      type: 'button',
      class: 'cmd-kbd',
      text: 'Esc',
      onclick: closeModal,
    });

    const searchBar = h('div', { class: 'cmd-search-bar' }, icon('search', 16, 'cmd-search-icon'), input, escBtn);
    const list = h('div', { id: 'cmdResults', class: 'cmd-list', role: 'listbox', 'aria-label': 'Command results' });

    const actions = [
      {
        group: 'Actions',
        icon: 'plus',
        title: 'New Chat',
        run: () => {
          closeModal();
          navigateToPage('chat');
          void createSession('New Chat');
        },
      },
      {
        group: 'Actions',
        icon: 'sun',
        title: 'Toggle Light / Dark Theme',
        run: () => {
          closeModal();
          document.getElementById('btnThemeToggle')?.click();
        },
      },
      {
        group: 'Actions',
        icon: 'sandbox',
        title: 'Probe Docker Sandbox',
        run: async () => {
          closeModal();
          const res = await apiRequest('/api/sandbox/actions', { method: 'POST', body: { action: 'probe' } });
          if (res.ok) {
            const avail = res.data?.dockerAvailable ? 'Docker available' : 'Docker unavailable';
            showToast(`Sandbox probe: ${avail}`, res.data?.dockerAvailable ? 'success' : 'warning');
          } else {
            showToast(res.data?.error || 'Sandbox probe failed', 'error');
          }
          navigateToPage('sandbox');
        },
      },
      {
        group: 'Actions',
        icon: 'system',
        title: 'Run Storage Health Check',
        run: async () => {
          closeModal();
          const res = await apiRequest('/api/system/actions', {
            method: 'POST',
            body: { action: 'storage-check' },
          });
          if (res.ok) {
            const ok = res.data?.healthy !== false && res.data?.ok !== false;
            showToast(ok ? 'Storage health check passed' : 'Storage health check reported issues', ok ? 'success' : 'warning');
          } else {
            showToast(res.data?.error || 'Storage health check failed', 'error');
          }
        },
      },
      {
        group: 'Actions',
        icon: 'download',
        title: 'Export Active Chat Markdown',
        run: () => {
          closeModal();
          exportChatToFile();
        },
      },
      {
        group: 'Actions',
        icon: 'sliders',
        title: 'First-Run Setup Wizard',
        run: () => {
          closeModal();
          openSetupWizard();
        },
      },
      {
        group: 'Actions',
        icon: 'keyboard',
        title: 'Keyboard Shortcuts',
        kbd: '⌘/',
        run: () => openShortcutsModal(),
      },
      {
        group: 'Actions',
        icon: 'logout',
        title: 'Sign Out',
        run: () => {
          closeModal();
          void signOut();
        },
      },
    ];

    const pageItems = [
      ['chat', 'chat', 'Chat'],
      ['memories', 'memories', 'Memories'],
      ['profiles', 'profiles', 'Profiles'],
      ['sessions', 'sessions', 'Sessions'],
      ['skills', 'skills', 'Skills'],
      ['mcp', 'mcp', 'MCP Servers'],
      ['cron', 'cron', 'Cron'],
      ['webhooks', 'webhooks', 'Webhooks'],
      ['status', 'status', 'Status'],
      ['sandbox', 'sandbox', 'Sandbox'],
      ['logs', 'logs', 'Logs'],
      ['analytics', 'analytics', 'Analytics'],
      ['config', 'config', 'Config'],
      ['keys', 'keys', 'API Keys'],
      ['channels', 'channels', 'Channels'],
      ['pairing', 'pairing', 'Pairing'],
      ['system', 'system', 'System'],
      ['setup', 'sliders', 'First-Run Setup'],
    ].map(([page, ic, title]) => ({
      group: 'Pages',
      icon: ic,
      title,
      kbd: `#${page}`,
      run: () => {
        closeModal();
        navigateToPage(page);
      },
    }));

    const sessionItems = (getSessions() || []).slice(0, 8).map((s) => ({
      group: 'Recent Sessions',
      icon: 'chat',
      title: s.title || 'New Chat',
      kbd: formatRelativeTime(s.lastAt || s.createdAt),
      run: () => {
        closeModal();
        void openChatSession(s.id);
      },
    }));

    const allItems = [...actions, ...pageItems, ...sessionItems];
    let selectedIndex = 0;
    let currentEntries = [];

    function updateHighlight() {
      currentEntries.forEach((entry, idx) => {
        const sel = idx === selectedIndex;
        entry.el.classList.toggle('is-selected', sel);
        entry.el.setAttribute('aria-selected', sel ? 'true' : 'false');
        if (sel) {
          input.setAttribute('aria-activedescendant', entry.el.id);
          entry.el.scrollIntoView?.({ block: 'nearest' });
        }
      });
    }

    function renderItems(q = '') {
      clear(list);
      input.removeAttribute('aria-activedescendant');
      list.scrollTop = 0;
      currentEntries = [];
      const needle = q.trim().toLowerCase();
      const matched = allItems.filter(
        (it) => !needle || `${it.title} ${it.kbd || ''} ${it.group}`.toLowerCase().includes(needle),
      );

      if (matched.length === 0) {
        list.append(h('div', { class: 'cmd-empty', text: 'No matching pages, sessions, or actions.' }));
        return;
      }

      selectedIndex = 0;
      for (const groupName of ['Actions', 'Pages', 'Recent Sessions']) {
        const subset = matched.filter((it) => it.group === groupName);
        if (subset.length === 0) continue;
        const shown = needle ? subset : groupName === 'Pages' ? subset.slice(0, 6) : subset.slice(0, 5);
        const groupEl = h('div', { class: 'cmd-group' }, h('span', { class: 'cmd-group-label', text: groupName }));

        for (const it of shown) {
          const idx = currentEntries.length;
          const btn = h(
            'button',
            {
              type: 'button',
              role: 'option',
              id: `cmdOption-${idx}`,
              class: `cmd-item${idx === selectedIndex ? ' is-selected' : ''}`,
              'aria-selected': idx === selectedIndex ? 'true' : 'false',
              onclick: () => it.run(),
            },
            h('span', { class: 'cmd-item-left' }, icon(it.icon, 15), h('span', { class: 'cmd-item-title', text: it.title })),
            it.kbd ? h('kbd', { class: 'cmd-kbd', text: it.kbd }) : null,
          );
          currentEntries.push({ el: btn, item: it });
          groupEl.append(btn);
        }
        list.append(groupEl);
      }
      updateHighlight();
    }

    input.addEventListener('input', () => renderItems(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault?.();
        if (currentEntries.length > 0) {
          selectedIndex = (selectedIndex + 1) % currentEntries.length;
          updateHighlight();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault?.();
        if (currentEntries.length > 0) {
          selectedIndex = (selectedIndex - 1 + currentEntries.length) % currentEntries.length;
          updateHighlight();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault?.();
        const active = currentEntries[selectedIndex] || currentEntries[0];
        if (active) active.item.run();
      }
    });

    const verLabel = latestAppStatus?.version ? `Mochi v${String(latestAppStatus.version).replace(/^v/, '')}` : 'Mochi';
    const footer = h(
      'div',
      { class: 'cmd-footer' },
      h('div', { class: 'cmd-footer-hints' }, h('span', { text: '↑↓ Navigate' }), h('span', { text: '↵ Select' })),
      h('span', { class: 'dp-mono', text: verLabel }),
    );

    dialog.append(searchBar, list, footer);
    renderItems();
    presentModal('Command palette', input);
  }

  modalController = { closeModal, openCustomModal, openCommandPalette, openShortcutsModal };

  if (btnCmd && !btnCmd.__mochiBound) {
    btnCmd.__mochiBound = true;
    btnCmd.addEventListener('click', openCommandPalette);
  }
  if (btnShortcuts && !btnShortcuts.__mochiBound) {
    btnShortcuts.__mochiBound = true;
    btnShortcuts.addEventListener('click', openShortcutsModal);
  }
  if (btnSignOut && !btnSignOut.__mochiBound) {
    btnSignOut.__mochiBound = true;
    btnSignOut.addEventListener('click', () => void signOut());
  }
  if (btnExport && !btnExport.__mochiBound) {
    btnExport.__mochiBound = true;
    btnExport.addEventListener('click', exportChatToFile);
  }
  if (backdrop && !backdrop.__mochiBound) {
    backdrop.__mochiBound = true;
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
  }

  if (typeof window !== 'undefined' && !window.__mochiShortcutsBound) {
    window.__mochiShortcutsBound = true;
    window.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = String(e.key || '').toLowerCase();
      const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
      const inField = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;

      if (mod && key === 'k') {
        if (!isShellReady()) return;
        e.preventDefault?.();
        if (backdrop && !backdrop.hidden && dialog?.classList.contains('cmd-palette')) {
          closeModal();
        } else {
          openCommandPalette();
        }
      } else if (mod && key === 'b') {
        if (!isShellReady()) return;
        e.preventDefault?.();
        toggleDesktopSidebarCollapsed();
      } else if (mod && e.key === '\\') {
        if (!isShellReady()) return;
        e.preventDefault?.();
        document.getElementById('btnWorkspacePanelEdgeToggle')?.click();
      } else if ((mod && key === '/') || (!inField && !mod && e.key === '?')) {
        if (!isShellReady()) return;
        e.preventDefault?.();
        openShortcutsModal();
      } else if (e.key === 'Escape' && !hasOpenOverlay() && !e.defaultPrevented) {
        closeMobileDrawers();
      }
    });
  }
}

// ── Application Bootstrapper ─────────────────────────────────────────────────

async function fetchStatusAndVerify() {
  try {
    const token = getToken();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const res = await fetch('/api/status', { method: 'GET', headers });
    if (res.status === 401) {
      return { ok: false, reason: 'Your session expired or token was rejected. Please sign in again.' };
    }
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data) updateAppVersionBadge(data);
    }
    return { ok: true };
  } catch {
    return { ok: true };
  }
}

async function bootAuthenticatedApp({ skipVerify = false, cookieSession = false } = {}) {
  const token = getToken();
  if (!token && !cookieSession) {
    showLoginScreen();
    return;
  }

  if (!skipVerify) {
    const check = await fetchStatusAndVerify();
    if (!check.ok) {
      handleUnauthorized(check.reason || 'Your session expired. Please sign in again.');
      return;
    }
  } else {
    void fetchStatusAndVerify();
  }

  hideLoginScreen();
  isExplicitDisconnect = false;

  await initProfileSwitcher();
  await refreshDashboardConfig();
  void refreshActiveModelFromProvider();
  initModelSwitcher();
  initRouter();

  if (!workspaceInitialized) {
    workspaceInitialized = true;
    initWorkspace({
      fetchWithAuth,
      onAskAboutFile: (filePath) => {
        if (!filePath) return;
        const prefix = `Inspect \`${filePath}\`: `;
        closeMobileDrawers();
        if (currentPage !== 'chat') navigateToPage('chat');
        if (typeof chatMod.insertPromptPrefix === 'function') {
          chatMod.insertPromptPrefix(prefix);
        } else {
          const input = document.getElementById('messageInput');
          if (input) {
            input.value = input.value ? `${prefix}${input.value}` : prefix;
            input.focus?.();
          }
        }
      },
    });
  } else {
    document.getElementById('btnRefreshFiles')?.click();
  }

  connectWebSocket();
  await loadSessions();
  syncSessionCountBadge();
  initMotion();
  void maybeAutoOpenSetup({ apiRequest, showToast, getToken });
}

async function bootstrap() {
  const hint = document.getElementById('cmdTriggerKbd');
  if (hint && !/Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '')) hint.textContent = 'Ctrl K';
  initAuth();
  initWorkspacePanelToggle();
  initMobileDrawers();
  initThemeToggle();
  initModalsAndShortcuts();
  initLoginUI();
  bindProfileSwitcherListener();
  initRouterListeners();

  initSessions({
    fetchWithAuth,
    sendWsMessage,
    onSessionSelected: (sessionId, sessionTitle, userInitiated) => {
      sessionsMod.updateActiveSessionTitle?.(sessionTitle);
      chatMod.setActiveSession?.(sessionId);
      syncSessionCountBadge();
      loadSessionMessages(sessionId);
      if (userInitiated && currentPage !== 'chat') {
        navigateToPage('chat');
      }
    },
    onSessionCreated: (sessionId, sessionTitle) => {
      sessionsMod.updateActiveSessionTitle?.(sessionTitle);
      chatMod.setActiveSession?.(sessionId);
      syncSessionCountBadge();
      clearMessages();
      if (currentPage !== 'chat') {
        navigateToPage('chat');
      }
      document.getElementById('messageInput')?.focus?.();
    },
  });

  initChat({
    fetchWithAuth,
    sendWsMessage,
    getActiveSessionId,
  });

  const bootStatus = document.getElementById('bootStatus');
  const delay = setTimeout(() => {
    if (bootStatus) bootStatus.hidden = false;
  }, 180);
  // Always check /api/auth/status first (public endpoint, reads cookies)
  try {
    const authRes = await fetch('/api/auth/status', { signal: AbortSignal.timeout(10000) });
    if (authRes.ok) {
      const st = await authRes.json().catch(() => null);
      if (st && typeof st === 'object') {
        authStatusCache = st;
        hasCookieSession = Boolean(st.sessionAuthenticated);
      }
    }
  } catch {
    /* ignore */
  }

  clearTimeout(delay);
  if (bootStatus) bootStatus.hidden = true;
  syncLoginFormLabels();

  if (hasCookieSession || getToken()) {
    const appShell = document.getElementById('appShell');
    if (appShell && !hasCookieSession) appShell.hidden = true;
    await bootAuthenticatedApp({
      skipVerify: Boolean(hasCookieSession && !getToken()),
      cookieSession: hasCookieSession,
    });
  } else {
    showLoginScreen();
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
}

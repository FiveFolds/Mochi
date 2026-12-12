/**
 * static/app.js - Mochi Web UI Application Coordinator, Obsidian Shell & Dashboard Router
 *
 * Responsibilities:
 * 1. Token discovery (?token= extraction), ?profile= preservation, and Login screen auth gate.
 * 2. Authorized REST API helper (fetchWithAuth) with active profile scoping (?profile=<id>).
 * 3. WebSocket lifecycle management with exponential backoff and status indicators.
 * 4. WebSocket event routing to Chat, Sessions, and UI error handlers.
 * 5. Right-panel edge toggle, left-sidebar collapse, and layout preference persistence.
 * 6. Responsive mobile drawer navigation, 5-tab bar sync, and theme switcher.
 * 7. Mochi Obsidian Command Palette (⌘K) & Settings Modal.
 * 8. 17-page Dashboard router with paired-module sub-navigation.
 */

import {
  initSessions,
  loadSessions,
  getActiveSessionId,
  getSessions,
  updateActiveSessionTitle,
  switchSession,
  createSession,
  formatRelativeTime,
} from './sessions.js';
import {
  initChat,
  handleStreamToken,
  handleToolCall,
  handleToolResult,
  handleMessage,
  loadSessionMessages,
  clearMessages,
  exportActiveChatMarkdown,
} from './chat.js';
import { initWorkspace } from './workspace.js';
import { h, clear, badge, button, icon, subNav, getPairedSubNav } from './pages/_ui.js';
import { initMotion, animateModalOpen, animatePopoverOpen, animatePulse, refreshSmoothScroll } from './motion.js';
import { maybeAutoOpenSetup, openSetupWizard } from './setup.js';

// ── Token Management & Auth Gate ─────────────────────────────────────────────

const TOKEN_STORAGE_KEY = 'mochi_token';
const THEME_STORAGE_KEY = 'mochi-theme';
const APP_VERSION = 'v0.1.0';

let selectedProfileId = 'default';
let workspaceInitialized = false;
let modalController = null;
let cookieSessionActive = false;

function hasAuthCredentials() {
  return Boolean(getToken() || cookieSessionActive);
}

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

export function initAuth() {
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
    window.history.replaceState(null, '', cleanUrl);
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

export function showLoginScreen(message = '', isInfo = false) {
  if (typeof document === 'undefined') return;
  const loginScreen = document.getElementById('loginScreen');
  const appShell = document.getElementById('appShell');
  const footerInfo = document.getElementById('loginFooterInfo');
  const passkeyMsg = document.getElementById('loginPasskeyMsg');

  if (footerInfo) {
    const host = typeof window !== 'undefined' && window.location && window.location.host ? ` · ${window.location.host}` : '';
    footerInfo.textContent = `Mochi ${APP_VERSION}${host}`;
  }
  if (passkeyMsg) {
    passkeyMsg.hidden = true;
    passkeyMsg.textContent = '';
  }
  showLoginError(message, isInfo);

  if (appShell) appShell.hidden = true;
  if (loginScreen) loginScreen.hidden = false;

  const tokenInput = document.getElementById('loginTokenInput');
  if (tokenInput && typeof tokenInput.focus === 'function') {
    tokenInput.focus();
  }
}

function isShellReady() {
  if (typeof document === 'undefined') return Boolean(getToken());
  const loginScreen = document.getElementById('loginScreen');
  if (loginScreen && !loginScreen.hidden) return false;
  const appShell = document.getElementById('appShell');
  if (appShell && appShell.hidden) return false;
  return Boolean(getToken()) || Boolean(loginScreen);
}

function hideLoginScreen() {
  if (typeof document === 'undefined') return;
  const loginScreen = document.getElementById('loginScreen');
  const appShell = document.getElementById('appShell');
  showLoginError('');
  if (loginScreen) loginScreen.hidden = true;
  if (appShell) appShell.hidden = false;
}

function initLoginUI() {
  if (typeof document === 'undefined') return;
  const form = document.getElementById('loginForm');
  const tokenInput = document.getElementById('loginTokenInput');
  const toggleBtn = document.getElementById('btnToggleLoginToken');
  const pairingBox = document.getElementById('loginPairingCheckbox');
  const submitBtn = document.getElementById('btnLoginSubmit');
  const forgotLink = document.getElementById('loginForgotLink');
  const passkeyBtn = document.getElementById('btnLoginPasskey');
  const passkeyMsg = document.getElementById('loginPasskeyMsg');

  if (toggleBtn && tokenInput) {
    toggleBtn.addEventListener('click', () => {
      const revealing = tokenInput.type === 'password';
      tokenInput.type = revealing ? 'text' : 'password';
      toggleBtn.setAttribute('aria-pressed', revealing ? 'true' : 'false');
      toggleBtn.setAttribute('aria-label', revealing ? 'Hide password' : 'Reveal password');
      const ic = icon(revealing ? 'visibility_off' : 'visibility', 18);
      if (ic) toggleBtn.replaceChildren(ic);
    });
  }

  if (forgotLink) {
    forgotLink.addEventListener('click', (e) => {
      if (e && e.preventDefault) e.preventDefault();
      showLoginError(
        'Retrieve your access token from DEBUG_WEBCHAT_TOKEN in .env or pair this browser once signed in under Pairing & System.',
        true,
      );
    });
  }

  if (passkeyBtn && passkeyMsg) {
    passkeyBtn.addEventListener('click', () => {
      passkeyMsg.textContent = 'Passkey sign-in is not configured on this instance. Enter your Access Token above to authenticate.';
      passkeyMsg.hidden = false;
    });
  }

  if (form && tokenInput) {
    form.addEventListener('submit', async (e) => {
      if (e && e.preventDefault) e.preventDefault();
      const candidate = (tokenInput.value || '').trim();
      if (!candidate) {
        showLoginError('Enter your Access Token to sign in.');
        if (typeof tokenInput.focus === 'function') tokenInput.focus();
        return;
      }

      showLoginError('');
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Signing in...';
      }

      try {
        const opInput = document.getElementById('loginOperatorInput');
        const operatorId = opInput ? (opInput.value || '').trim() : '';
        const keepPaired = pairingBox ? Boolean(pairingBox.checked) : true;
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operatorId, passwordOrToken: candidate, keepPaired }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => null);
          showLoginError(
            errData?.error ||
              (res.status === 401
                ? 'Invalid access token or password. Try again.'
                : `Authentication failed (HTTP ${res.status}).`),
          );
          return;
        }
        // FIND-073/074: Rely on the HttpOnly session cookie issued by /api/auth/login;
        // never persist plaintext operator passwords/tokens in localStorage/sessionStorage.
        setToken('');
        cookieSessionActive = true;
        tokenInput.value = '';
        hideLoginScreen();
        await bootAuthenticatedApp({ skipVerify: true, cookieSession: true });
      } catch {
        showLoginError('Unable to reach the Mochi server. Check that the service is running.');
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Sign In';
        }
      }
    });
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
    handleUnauthorized('Your session expired or token was rejected. Please sign in again.');
  }

  return response;
}

function handleUnauthorized(reason) {
  setToken('');
  cookieSessionActive = false;
  if (typeof fetch === 'function') {
    fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  }
  disconnectWebSocket();
  showLoginScreen(reason);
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
  if (!hasAuthCredentials()) return;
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
      handleUnauthorized('Authentication rejected by server. Please sign in again.');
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
  if (reconnectTimer || isExplicitDisconnect || typeof document === 'undefined' || !hasAuthCredentials()) return;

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
  const isCompact = () => typeof window !== 'undefined' && window.innerWidth <= 900;

  const savedState = typeof localStorage !== 'undefined' ? readStorage(localStorage, WORKSPACE_PANEL_STORAGE_KEY) : '';
  if (savedState === 'closed') {
    document.documentElement.setAttribute('data-workspace-panel', 'closed');
  } else if (savedState === 'open') {
    document.documentElement.setAttribute('data-workspace-panel', 'open');
  }

  const btnToggle = document.getElementById('btnWorkspacePanelEdgeToggle');
  if (btnToggle) {
    btnToggle.classList.toggle('active', savedState !== 'closed');
    btnToggle.setAttribute('aria-pressed', savedState !== 'closed' ? 'true' : 'false');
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
      const collapsed = document.documentElement.getAttribute('data-sidebar-collapsed') === 'true';
      const next = collapsed ? 'false' : 'true';
      document.documentElement.setAttribute('data-sidebar-collapsed', next);
      if (typeof localStorage !== 'undefined') writeStorage(localStorage, SIDEBAR_COLLAPSED_STORAGE_KEY, next);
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
  if (typeof localStorage !== 'undefined') writeStorage(localStorage, WORKSPACE_PANEL_STORAGE_KEY, next);

  const btn = document.getElementById('btnWorkspacePanelEdgeToggle');
  if (btn) {
    btn.classList.toggle('active', next === 'open');
    btn.setAttribute('aria-pressed', next === 'open' ? 'true' : 'false');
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

function closeMobileDrawers() {
  if (typeof document === 'undefined') return;
  const sidebar = document.getElementById('sidebar');
  const rightPanel = document.getElementById('rightPanel');
  const overlay = document.getElementById('mobileOverlay');
  if (sidebar) sidebar.classList.remove('open');
  if (rightPanel) rightPanel.classList.remove('open');
  if (overlay) overlay.classList.remove('visible');
}

export function initMobileDrawers() {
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
  };

  if (btnMenu) btnMenu.addEventListener('click', toggleSidebarDrawer);
  if (btnDashMenu) btnDashMenu.addEventListener('click', toggleSidebarDrawer);

  if (btnMobileNewChat) {
    btnMobileNewChat.addEventListener('click', () => {
      document.getElementById('btnNewChat')?.click();
    });
  }

  if (btnSidebarClose) btnSidebarClose.addEventListener('click', closeMobileDrawers);
  if (btnWorkspaceClose) btnWorkspaceClose.addEventListener('click', closeMobileDrawers);
  if (overlay) overlay.addEventListener('click', closeMobileDrawers);
}

export function triggerYotsubaMode() {
  if (typeof document === 'undefined') return;
  const active = document.documentElement.classList.toggle('yotsuba-mode');
  showToast(
    active
      ? '🍀 Yotsuba Mode! Everything is gonna be fine, Uesugi-san! (428)'
      : '🎀 Yotsuba Mode off — back to Mochi palette.',
    active ? 'success' : 'info',
  );
  const prefersReduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    (() => {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch {
        return false;
      }
    })();
  if (active && !prefersReduced && typeof document.body?.appendChild === 'function') {
    const layer = document.createElement('div');
    if (typeof layer.animate === 'function') {
      layer.className = 'yotsuba-confetti-layer';
      document.body.appendChild(layer);
      const animations = [];
      const easeOutQuad = 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      for (let i = 0; i < 18; i++) {
        const el = document.createElement('span');
        el.className = 'yotsuba-confetti';
        el.textContent = i % 3 === 0 ? '🎀' : '🍀';
        el.style.left = `${Math.random() * 96 + 2}%`;
        layer.appendChild(el);
        if (typeof el.animate === 'function') {
          const targetY = vh * (0.45 + Math.random() * 0.4);
          const targetX = (Math.random() - 0.5) * 140;
          const targetRot = (Math.random() - 0.5) * 360;
          const anim = el.animate(
            [
              { opacity: 0, transform: 'translate3d(0, -30px, 0) scale(0.6) rotate(-30deg)' },
              { opacity: 1, transform: `translate3d(${targetX}px, ${targetY}px, 0) scale(1.15) rotate(${targetRot}deg)` },
            ],
            { duration: 1800, delay: i * 40, easing: easeOutQuad, fill: 'forwards' },
          );
          if (anim?.finished) animations.push(anim.finished.catch(() => {}));
        }
      }
      Promise.all(animations).then(() => {
        const fade = layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' });
        if (fade?.finished) {
          fade.finished.then(() => layer.remove(), () => layer.remove());
        } else {
          layer.remove();
        }
      });
    }
  }
}

function initYotsubaEasterEgg() {
  if (typeof document === 'undefined') return;
  if (typeof window !== 'undefined') window.triggerYotsubaMode = triggerYotsubaMode;
  const ver = document.getElementById('appVersionBadge') || document.querySelector('.sidebar-version-badge');
  if (!ver || ver.__yotsubaBound) return;
  ver.__yotsubaBound = true;
  let clicks = 0;
  let timer = null;
  ver.style.cursor = 'pointer';
  ver.addEventListener('click', () => {
    clicks += 1;
    clearTimeout(timer);
    timer = setTimeout(() => { clicks = 0; }, 1400);
    if (clicks >= 4) {
      clicks = 0;
      triggerYotsubaMode();
    }
  });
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
  if (typeof window !== 'undefined') {
    window.__mochiDashboardPrefs = { ...(window.__mochiDashboardPrefs || {}), sidebarCollapsed: next };
  }
  const btn = document.getElementById('btnSidebarToggle');
  if (btn) btn.setAttribute('aria-expanded', String(!next));
  writeStorage(localStorage, 'mochi-sidebar-collapsed', String(next));
}

function initDesktopSidebarToggle() {
  if (typeof document === 'undefined') return;
  const btns = [
    document.getElementById('btnSidebarToggle'),
    document.getElementById('btnDesktopMenuToggle'),
  ].filter(Boolean);
  const collapsed = document.documentElement.getAttribute('data-sidebar-collapsed') === 'true';
  for (const btn of btns) {
    if (btn.__mochiBound) continue;
    btn.__mochiBound = true;
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.addEventListener('click', toggleDesktopSidebarCollapsed);
  }
}

// ── Theme Switcher & Dashboard Preferences ───────────────────────────────────

const DARK_DASHBOARD_THEMES = new Set([
  'default',
  'default-large',
  'nous-blue',
  'midnight',
  'ember',
  'mono',
  'cyberpunk',
  'rose',
  'yotsuba',
  'dark',
]);

let updateThemeUIHelper = () => {};

export function setActiveModelPill(modelId) {
  if (typeof document === 'undefined' || !modelId) return;
  const pill = document.getElementById('activeModelPill');
  if (pill) {
    pill.textContent = String(modelId);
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
    const isDark = theme === 'light' ? false : DARK_DASHBOARD_THEMES.has(theme) ? true : root.classList.contains('dark');
    root.classList.toggle('dark', isDark);
    if (theme === 'default' || theme === 'dark' || theme === 'light') {
      root.removeAttribute('data-dashboard-theme');
    } else {
      root.setAttribute('data-dashboard-theme', theme);
    }
    if (persistLocal && typeof localStorage !== 'undefined') {
      writeStorage(localStorage, THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    }
    updateThemeUIHelper(isDark);
  }

  if (typeof next.font === 'string') {
    if (!next.font || next.font === 'system') root.removeAttribute('data-dashboard-font');
    else root.setAttribute('data-dashboard-font', next.font);
  }

  if (typeof next.layout === 'string') {
    if (!next.layout || next.layout === 'standard') root.removeAttribute('data-dashboard-layout');
    else root.setAttribute('data-dashboard-layout', next.layout);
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
    if (persistLocal && typeof localStorage !== 'undefined') {
      writeStorage(localStorage, 'mochi-sidebar-collapsed', String(next.sidebarCollapsed));
    }
  }

  if (typeof next.showTokenAnalytics === 'boolean') {
    const logsNav = document.querySelector('#sidebar a[data-page="logs"] span');
    if (logsNav) {
      logsNav.textContent = next.showTokenAnalytics ? 'Logs & Analytics' : 'Logs';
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

  refreshSmoothScroll();
}

export async function refreshDashboardConfig() {
  try {
    const res = await apiRequest('/api/config');
    if (res.ok && res.data && res.data.config) {
      const cfg = res.data.config;
      if (cfg.dashboard) {
        const dash = { ...cfg.dashboard };
        // Respect explicit localStorage light/dark choice if config.dashboard.theme is still 'default'
        const savedLocal = typeof localStorage !== 'undefined' ? readStorage(localStorage, THEME_STORAGE_KEY) : '';
        if (dash.theme === 'default' && (savedLocal === 'light' || savedLocal === 'dark')) {
          dash.theme = savedLocal;
        }
        const savedSidebar = typeof localStorage !== 'undefined' ? readStorage(localStorage, 'mochi-sidebar-collapsed') : '';
        if (dash.sidebarCollapsed === false && (savedSidebar === 'true' || savedSidebar === 'false')) {
          dash.sidebarCollapsed = savedSidebar === 'true';
        }
        applyDashboardPrefs(dash, { persistLocal: false });
      }
      if (cfg.models && typeof cfg.models.chatModel === 'string') {
        const active = cfg.models.chatModel.trim();
        if (active) {
          setActiveModelPill(active);
        } else if (typeof document !== 'undefined') {
          const pill = document.getElementById('activeModelPill');
          if (pill) pill.textContent = 'not set';
        }
      }
    }
  } catch {
    /* ignore */
  }
}

if (typeof window !== 'undefined') {
  window.applyDashboardPrefs = applyDashboardPrefs;
  window.refreshDashboardConfig = refreshDashboardConfig;
  window.setActiveModelPill = setActiveModelPill;
}

export function initThemeToggle() {
  const btnTheme = document.getElementById('btnThemeToggle');
  const themeLabel = document.getElementById('themeLabel');

  function updateThemeUI(isDark) {
    if (themeLabel) {
      themeLabel.textContent = isDark ? 'Dark Theme' : 'Light Theme';
    }
    if (btnTheme) {
      btnTheme.setAttribute('aria-pressed', isDark ? 'true' : 'false');
      btnTheme.setAttribute('title', isDark ? 'Switch to light theme' : 'Switch to Mochi Obsidian dark theme');
    }
  }
  updateThemeUIHelper = updateThemeUI;

  const savedTheme = typeof localStorage !== 'undefined' ? readStorage(localStorage, THEME_STORAGE_KEY) : '';
  const isInitiallyDark = savedTheme !== 'light';
  document.documentElement.classList.toggle('dark', isInitiallyDark);
  updateThemeUI(isInitiallyDark);

  if (btnTheme) {
    btnTheme.addEventListener('click', () => {
      const isDark = document.documentElement.classList.toggle('dark');
      document.documentElement.removeAttribute('data-dashboard-theme');
      const nextTheme = isDark ? 'dark' : 'light';
      if (typeof localStorage !== 'undefined') writeStorage(localStorage, THEME_STORAGE_KEY, nextTheme);
      updateThemeUI(isDark);
    });
  }
}

// ── Top-Left Model Hot-Swapper ───────────────────────────────────────────────

function initModelSwitcher() {
  if (typeof document === 'undefined') return;
  const wrap = document.getElementById('modelSwitcherWrap');
  const trigger = document.getElementById('btnModelSwitcher');
  const menu = document.getElementById('modelSwitcherMenu');
  if (!wrap || !trigger || !menu || trigger.__mochiBound) return;
  trigger.__mochiBound = true;

  let isOpen = false;
  let cachedModels = [];
  let activeModel = document.getElementById('activeModelPill')?.textContent?.trim() || '';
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
      placeholder: 'Filter or type model ID...',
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
        h('span', { class: 'model-switcher-provider-name', text: `Provider: ${providerMeta.provider || 'openai'}` }),
        h('span', {
          class: `model-switcher-status ${providerMeta.fetchedLive ? 'live' : 'cached'}`,
          text: providerMeta.fetchedLive ? 'Live' : 'Configured',
        }),
      ),
      refreshBtn,
    );

    const listEl = h('div', { class: 'model-switcher-list' });
    const drawList = (q) => {
      clear(listEl);
      const needle = q.trim().toLowerCase();
      const filtered = cachedModels.filter((m) => !needle || m.id.toLowerCase().includes(needle));

      if (filtered.length === 0 && !needle) {
        listEl.append(h('div', { class: 'model-switcher-empty', text: 'No models reported by provider.' }));
      } else {
        for (const m of filtered) {
          const isCurrent = m.id === activeModel;
          const item = h(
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
            isCurrent ? h('span', { class: 'model-switcher-check', text: '✓' }) : null,
          );
          listEl.append(item);
        }
        if (needle && !cachedModels.some((m) => m.id.toLowerCase() === needle)) {
          listEl.append(
            h(
              'button',
              {
                type: 'button',
                role: 'option',
                class: 'model-switcher-item custom',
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
    setTimeout(() => searchInput.focus(), 10);
  }

  async function fetchModels(force = false) {
    if (!force && cachedModels.length === 0) {
      clear(menu);
      menu.append(h('div', { class: 'model-switcher-empty', text: 'Loading models from provider...' }));
    }
    const res = await apiRequest('/api/providers/models');
    if (res.ok && res.data) {
      cachedModels = Array.isArray(res.data.models) ? res.data.models : [];
      if (res.data.activeModel) {
        activeModel = res.data.activeModel;
        const pill = document.getElementById('activeModelPill');
        if (pill && pill.textContent !== activeModel) pill.textContent = activeModel;
      } else {
        activeModel = '';
        const pill = document.getElementById('activeModelPill');
        if (pill) pill.textContent = 'not set';
      }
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
    if (isOpen && !wrap.contains(e.target)) {
      closeMenu();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (isOpen && e.key === 'Escape') closeMenu();
  });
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

function bindProfileSwitcherListener() {
  if (typeof document === 'undefined') return;
  const switcher = document.getElementById('profileSwitcher');
  if (!switcher || switcher.__mochiBound) return;
  switcher.__mochiBound = true;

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
}

export async function initProfileSwitcher() {
  if (typeof document === 'undefined') return;
  const switcher = document.getElementById('profileSwitcher');
  if (!switcher) return;

  bindProfileSwitcherListener();

  try {
    const res = await apiRequest('/api/profiles');
    if (res.ok && res.data && Array.isArray(res.data.profiles)) {
      const active = selectedProfileId && selectedProfileId !== 'default'
        ? selectedProfileId
        : (res.data.active || 'default');
      const hasExplicitChange = switcher.value && switcher.value !== 'default' && switcher.value !== res.data.active;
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
      const pill = document.getElementById('activeModelPill');
      if (pill && activeProf && activeProf.model) {
        pill.textContent = activeProf.model;
      }
    }
  } catch {
    /* ignore */
  }
}

// ── Dashboard Router ─────────────────────────────────────────────────────────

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
  'setup',
];
export const DEFAULT_PAGE = 'chat';

const PAIRED_PRIMARY = {
  mcp: 'skills',
  analytics: 'logs',
  cron: 'sessions',
  keys: 'config',
  webhooks: 'channels',
  pairing: 'system',
};

const PAGE_TITLES = {
  status: 'Status',
  chat: 'Chat',
  memories: 'Memories',
  sandbox: 'Sandbox Control',
  plugins: 'Plugins & Store',
  config: 'Config',
  keys: 'API Keys',
  sessions: 'Sessions',
  logs: 'Logs',
  analytics: 'Analytics',
  cron: 'Cron',
  profiles: 'Profiles',
  skills: 'Skills & MCP',
  mcp: 'MCP Servers',
  webhooks: 'Webhooks',
  pairing: 'Pairing',
  channels: 'Channels',
  system: 'System',
  setup: 'First-Time Setup',
};

const PAGE_LOADERS = {
  status: () => import('./pages/status.js'),
  memories: () => import('./pages/memories.js'),
  sandbox: () => import('./pages/sandbox.js'),
  plugins: () => import('./pages/plugins.js'),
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
  setup: () => import('./pages/setup.js'),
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
  const prof = (switcher && switcher.value && switcher.value !== 'default')
    ? switcher.value
    : (selectedProfileId || (switcher && switcher.value) || 'default');
  if (!prof || prof === 'default') return path;
  const basePath = path.split('?')[0];
  const profileScoped =
    basePath === '/api/config' ||
    basePath === '/api/config/raw' ||
    basePath === '/api/config/reset' ||
    basePath === '/api/env' ||
    basePath === '/api/providers/models' ||
    basePath === '/api/providers/model';
  if (profileScoped) {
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
  activeProfile: () => selectedProfileId,
  toast: (message, type) => showToast(message, type),
  confirm: (message) => window.confirm(message),
  download: downloadText,
  navigate: (page) => {
    window.location.hash = `#${page}`;
  },
  setStatus: (text) => setConnectionStatus('connected', text),
  openModal: (opts) => modalController && modalController.openCustomModal(opts),
  closeModal: () => modalController && modalController.closeModal(),
  theme: () => (typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light'),
  icon,
  openSession: async (sessionId) => {
    try {
      await switchSession(sessionId);
      syncSessionCountBadge();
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
  const subNavHost = document.getElementById('dashSubNavHost');
  const pageHost = document.getElementById('dashPageHost') || dashPage;
  const mobileTitle = document.getElementById('mobileDashTitle');
  const mobileActions = document.getElementById('mobileDashActions');
  currentPage = page;

  const primaryPage = PAIRED_PRIMARY[page] || page;
  document.querySelectorAll('.dash-nav-link').forEach((link) => {
    const linkPage = link.getAttribute('data-page');
    const active = linkPage === page || linkPage === primaryPage;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });

  if (layout) {
    layout.hidden = false;
    layout.setAttribute('data-active-route', page);
  }
  closeMobileDrawers();

  document.title = page === 'chat' ? 'Mochi' : `Mochi — ${PAGE_TITLES[page] || page}`;
  runPageCleanup();

  if (page === 'chat' || !dashPage || !pageHost) {
    if (mainPanel) mainPanel.hidden = false;
    if (rightPanel) rightPanel.hidden = false;
    if (dashPage) dashPage.hidden = true;
    if (subNavHost) {
      clear(subNavHost);
      subNavHost.hidden = true;
    }
    if (pageHost && pageHost !== dashPage) {
      clear(pageHost);
    }
    return;
  }

  if (mainPanel) mainPanel.hidden = true;
  if (rightPanel) rightPanel.hidden = true;
  dashPage.hidden = false;
  dashPage.setAttribute('data-active-page', page);

  if (mobileTitle) mobileTitle.textContent = PAGE_TITLES[page] || page;
  if (mobileActions) clear(mobileActions);

  if (subNavHost) {
    const pair = getPairedSubNav(page);
    clear(subNavHost);
    if (pair) {
      const navEl = subNav(pair, page, (nextPage) => {
        window.location.hash = `#${nextPage}`;
      });
      if (navEl) subNavHost.append(navEl);
      subNavHost.hidden = false;
    } else {
      subNavHost.hidden = true;
    }
  }

  const root = document.createElement('div');
  root.className = `dash-page-inner dash-page-${page}`;
  pageHost.replaceChildren(root);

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
        showPage(page);
      } else {
        window.location.hash = `#${page}`;
        if (parseRoute(window.location.hash) !== page) showPage(page);
      }
    });
  });

  if (typeof window !== 'undefined' && !window.__mochiHashBound) {
    window.__mochiHashBound = true;
    window.addEventListener('hashchange', () => {
      if (isShellReady()) {
        showPage(parseRoute(window.location.hash));
      }
    });
  }
}

export function initRouter() {
  initRouterListeners();
  return showPage(parseRoute(window.location.hash));
}

// ── Command Palette (⌘K) & Settings Modal ────────────────────────────────────

export function initModalsAndShortcuts() {
  const backdrop = document.getElementById('owuiModalBackdrop');
  const dialog = document.getElementById('owuiModalDialog');
  const btnCmd = document.getElementById('btnCommandPalette');
  const btnSettings = document.getElementById('btnOpenSettingsModal');

  function closeModal() {
    if (backdrop) backdrop.hidden = true;
    if (dialog) {
      dialog.classList.remove('cmd-palette');
      clear(dialog);
    }
  }

  function openCustomModal(opts = {}) {
    if (!backdrop || !dialog) return;
    dialog.classList.remove('cmd-palette');
    clear(dialog);
    const closeBtn = button('Close', closeModal);
    dialog.append(
      h('div', { class: 'owui-modal-header' }, h('h3', { text: opts.title || 'Dialog' }), closeBtn),
      h('div', { class: 'owui-modal-body' }, opts.body || null),
    );
    backdrop.hidden = false;
    animateModalOpen(backdrop, dialog);
  }

  function openCommandPalette() {
    if (!isShellReady() || !backdrop || !dialog) return;
    clear(dialog);
    dialog.classList.add('cmd-palette');

    const input = h('input', {
      id: 'cmdPaletteInput',
      type: 'search',
      class: 'cmd-search-input',
      placeholder: 'Jump to chat, module, or command...',
      autocomplete: 'off',
      'aria-label': 'Command palette search',
    });

    const escBtn = h('button', {
      type: 'button',
      class: 'cmd-kbd cmd-esc-btn',
      text: 'ESC',
      onclick: closeModal,
    });

    const searchBar = h(
      'div',
      { class: 'cmd-search-bar' },
      icon('search', 20, 'cmd-search-icon'),
      input,
      escBtn,
    );

    const list = h('div', { class: 'owui-cmd-list', role: 'listbox', 'aria-label': 'Command results' });

    const quickActions = [
      {
        group: 'Quick Actions',
        icon: 'add_comment',
        title: 'New Chat Session',
        kbd: '⌘N',
        run: () => {
          closeModal();
          window.location.hash = '#chat';
          createSession('New Chat');
        },
      },
      {
        group: 'Quick Actions',
        icon: 'terminal',
        title: 'Probe Docker Sandbox',
        kbd: '⌘⇧P',
        run: () => {
          closeModal();
          window.location.hash = '#sandbox';
        },
      },
      {
        group: 'Quick Actions',
        icon: 'refresh',
        title: 'Reload Runtime Config',
        kbd: '⌘R',
        run: () => {
          closeModal();
          window.location.hash = '#config';
        },
      },
      {
        group: 'Quick Actions',
        icon: 'sun',
        title: 'Toggle Dark / Light Theme',
        kbd: 'Theme',
        run: () => {
          closeModal();
          document.getElementById('btnThemeToggle')?.click();
        },
      },
      {
        group: 'Quick Actions',
        icon: 'folder_open',
        title: 'Toggle Workspace Files Panel',
        kbd: '⌘\\',
        run: () => {
          closeModal();
          document.getElementById('btnWorkspacePanelEdgeToggle')?.click();
        },
      },
      {
        group: 'Quick Actions',
        icon: 'tune',
        title: 'Run First-Time Setup Wizard',
        kbd: 'Setup',
        run: () => {
          closeModal();
          openSetupWizard({ apiRequest, showToast, getToken });
        },
      },
      {
        group: 'Quick Actions',
        icon: 'receipt_long',
        title: 'Export Active Chat as Markdown',
        kbd: 'Export',
        run: () => {
          closeModal();
          const md = exportActiveChatMarkdown();
          if (!md) {
            showToast('No messages in active chat to export', 'info');
            return;
          }
          try {
            const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `mochi-chat-${Date.now()}.md`;
            a.click();
            URL.revokeObjectURL(url);
            showToast('Exported conversation to Markdown', 'success');
          } catch {
            navigator.clipboard?.writeText(md).then(() => showToast('Copied Markdown chat to clipboard', 'success')).catch(() => {});
          }
        },
      },
      {
        group: 'Quick Actions',
        icon: 'neurology',
        title: 'Keyboard Shortcuts Cheatsheet',
        kbd: '⌘/',
        run: () => {
          openShortcutsModal();
        },
      },
    ];

    const moduleLinks = [
      { page: 'status', icon: 'monitoring', title: 'Status & Telemetry', kbd: '⌘1' },
      { page: 'memories', icon: 'memory', title: 'Memories Browser', kbd: '⌘2' },
      { page: 'config', icon: 'tune', title: 'Config & API Keys', kbd: '⌘,' },
      { page: 'logs', icon: 'receipt_long', title: 'Live Logs', kbd: '⌘L' },
      { page: 'chat', icon: 'chat_bubble', title: 'Chat Workspace', kbd: '#chat' },
      { page: 'profiles', icon: 'group', title: 'Personas & Profiles', kbd: '#profiles' },
      { page: 'skills', icon: 'bolt', title: 'Skills & MCP', kbd: '#skills' },
      { page: 'mcp', icon: 'hub', title: 'MCP Servers', kbd: '#mcp' },
      { page: 'sandbox', icon: 'terminal', title: 'Sandbox Control', kbd: '#sandbox' },
      { page: 'analytics', icon: 'monitoring', title: 'Analytics', kbd: '#analytics' },
      { page: 'sessions', icon: 'schedule', title: 'Sessions', kbd: '#sessions' },
      { page: 'cron', icon: 'schedule', title: 'Cron Routines', kbd: '#cron' },
      { page: 'keys', icon: 'passkey', title: 'API Keys', kbd: '#keys' },
      { page: 'channels', icon: 'hub', title: 'Channels', kbd: '#channels' },
      { page: 'webhooks', icon: 'sensors', title: 'Webhooks', kbd: '#webhooks' },
      { page: 'pairing', icon: 'passkey', title: 'Pairing', kbd: '#pairing' },
      { page: 'system', icon: 'shield', title: 'System', kbd: '#system' },
    ].map((m) => ({
      group: 'Go To Module',
      icon: m.icon,
      title: m.title,
      kbd: m.kbd,
      run: () => {
        closeModal();
        window.location.hash = `#${m.page}`;
      },
    }));

    const activeModelText = document.getElementById('activeModelPill')?.textContent || '';
    const threadItems = getSessions().slice(0, 6).map((s) => ({
      group: 'Recent Threads',
      icon: 'chat_bubble',
      title: s.title || 'New Chat',
      meta: activeModelText,
      kbd: formatRelativeTime(s.lastAt || s.createdAt),
      run: async () => {
        closeModal();
        await switchSession(s.id);
        syncSessionCountBadge();
        window.location.hash = '#chat';
      },
    }));

    const allItems = [...quickActions, ...moduleLinks, ...threadItems];
    const yotsubaAction = {
      group: 'Easter Egg',
      icon: 'neurology',
      title: '428 — Yotsuba Mode (Ribbon & Clover)',
      kbd: 'TQQ',
      run: () => {
        closeModal();
        triggerYotsubaMode();
      },
    };
    let selectedIndex = 0;
    let currentEntries = [];

    function updateSelectionHighlight() {
      currentEntries.forEach((entry, idx) => {
        const isSel = idx === selectedIndex;
        entry.el.classList.toggle('is-selected', isSel);
        entry.el.setAttribute('aria-selected', isSel ? 'true' : 'false');
      });
    }

    function renderItems(q = '') {
      clear(list);
      currentEntries = [];
      const needle = q.trim().toLowerCase();
      const pool = needle === '428' || needle.includes('yotsuba') || needle.includes('tqq')
        ? [yotsubaAction, ...allItems]
        : allItems;
      const matched = pool.filter(
        (it) => !needle || `${it.title} ${it.kbd || ''} ${it.meta || ''} ${it.group}`.toLowerCase().includes(needle),
      );

      if (matched.length === 0) {
        list.append(h('div', { class: 'cmd-empty', text: 'No matching commands, modules, or threads' }));
        return;
      }

      selectedIndex = 0;
      const groupOrder = ['Easter Egg', 'Quick Actions', 'Go To Module', 'Recent Threads'];
      for (const groupName of groupOrder) {
        const subset = matched.filter((it) => it.group === groupName);
        if (subset.length === 0) continue;

        const visibleSubset = needle
          ? subset
          : groupName === 'Quick Actions'
            ? subset.slice(0, 3)
            : groupName === 'Go To Module'
              ? subset.slice(0, 4)
              : subset;
        const groupEl = h('div', { class: 'cmd-group' }, h('span', { class: 'cmd-group-label', text: groupName }));

        for (const it of visibleSubset) {
          const itemIdx = currentEntries.length;
          const btn = h(
            'button',
            {
              type: 'button',
              role: 'option',
              class: `owui-cmd-item${itemIdx === selectedIndex ? ' is-selected' : ''}`,
              'aria-selected': itemIdx === selectedIndex ? 'true' : 'false',
              onclick: it.run,
            },
            h(
              'span',
              { class: 'cmd-item-left' },
              icon(it.icon, 18, 'cmd-item-icon'),
              h('span', { class: 'owui-cmd-title', text: it.title }),
              it.meta ? h('span', { class: 'owui-cmd-sub', text: it.meta }) : null,
            ),
            it.kbd ? h('kbd', { class: 'cmd-kbd', text: it.kbd }) : null,
          );
          currentEntries.push({ el: btn, item: it });
          groupEl.append(btn);
        }
        list.append(groupEl);
      }
    }

    input.addEventListener('input', () => renderItems(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (e.preventDefault) e.preventDefault();
        closeModal();
      } else if (e.key === 'ArrowDown') {
        if (e.preventDefault) e.preventDefault();
        if (currentEntries.length > 0) {
          selectedIndex = (selectedIndex + 1) % currentEntries.length;
          updateSelectionHighlight();
        }
      } else if (e.key === 'ArrowUp') {
        if (e.preventDefault) e.preventDefault();
        if (currentEntries.length > 0) {
          selectedIndex = (selectedIndex - 1 + currentEntries.length) % currentEntries.length;
          updateSelectionHighlight();
        }
      } else if (e.key === 'Enter') {
        if (e.preventDefault) e.preventDefault();
        const activeEntry = currentEntries[selectedIndex] || currentEntries[0];
        if (activeEntry) activeEntry.item.run();
      }
    });

    const footer = h(
      'div',
      { class: 'cmd-footer' },
      h(
        'div',
        { class: 'cmd-footer-hints' },
        h('span', { text: '↑↓ Navigate' }),
        h('span', { text: '↵ Open' }),
      ),
      h('span', { class: 'dp-mono', text: `Mochi ${APP_VERSION}` }),
    );

    dialog.append(searchBar, list, footer);
    renderItems();
    backdrop.hidden = false;
    input.focus();
  }

  function openShortcutsModal() {
    if (!isShellReady() || !backdrop || !dialog) return;
    const shortcuts = [
      ['⌘K / Ctrl+K', 'Open Command Palette'],
      ['⌘B / Ctrl+B', 'Toggle Left Navigation Sidebar'],
      ['⌘\\ / Ctrl+\\', 'Toggle Right Workspace Files Panel'],
      ['⌘/ / ?', 'Open Keyboard Shortcuts'],
      ['Esc', 'Close Active Modal / Popover'],
      ['/', 'Slash Commands in Chat Composer'],
    ];
    openCustomModal({
      title: 'Keyboard Shortcuts',
      body: h(
        'div',
        { class: 'shortcuts-grid' },
        shortcuts.map(([k, d]) =>
          h('div', { class: 'shortcut-row' }, h('span', { text: d }), h('kbd', { class: 'cmd-kbd', text: k })),
        ),
      ),
    });
  }

  function openSettingsModal() {
    if (!isShellReady() || !backdrop || !dialog) return;
    dialog.classList.remove('cmd-palette', 'setup-wizard-dialog');
    clear(dialog);
    const isDark = document.documentElement.classList.contains('dark');
    // FIND-073: Never embed access tokens or passwords in copied URLs
    const accessUrl = window.location.origin;
    dialog.append(
      h(
        'div',
        { class: 'owui-modal-header' },
        h('h3', { text: 'Mochi Workspace Settings' }),
        button('Close', closeModal, { icon: 'close', size: 'sm' }),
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
            h('h4', { class: 'dp-card-title', text: 'Appearance & Setup' }),
            h('p', { class: 'dp-muted', text: `Current theme: ${isDark ? 'Mochi Obsidian (Dark)' : 'Apple Light'}` }),
            h(
              'div',
              { class: 'dp-row', style: 'margin-top:12px;' },
              button('Toggle Theme', () => {
                document.getElementById('btnThemeToggle')?.click();
                openSettingsModal();
              }, { icon: isDark ? 'sun' : 'moon' }),
              button('Setup Wizard', () => {
                closeModal();
                openSetupWizard({ apiRequest, showToast, getToken });
              }, { primary: true }),
              button('Full Dashboard Config', () => {
                closeModal();
                window.location.hash = '#config';
              }),
            ),
          ),
          h(
            'div',
            { class: 'dp-card' },
            h('h4', { class: 'dp-card-title', text: 'Productivity & Shortcuts' }),
            h('p', { class: 'dp-muted', text: 'Quickly copy your authenticated Web UI URL, view shortcuts, or open Memories.' }),
            h(
              'div',
              { class: 'dp-row', style: 'margin-top:12px;' },
              button('Copy Web UI URL', async () => {
                try {
                  await navigator.clipboard.writeText(accessUrl);
                  showToast('Web UI URL copied', 'success');
                } catch {
                  showToast('Clipboard unavailable', 'error');
                }
              }),
              button('Keyboard Shortcuts', () => openShortcutsModal()),
              button('Open Memories', () => {
                closeModal();
                window.location.hash = '#memories';
              }, { primary: true }),
            ),
          ),
          h(
            'div',
            { class: 'dp-card' },
            h('h4', { class: 'dp-card-title', text: 'Sandbox & Security' }),
            h('p', { class: 'dp-muted', text: 'Configure container limits, API keys, and browser session access.' }),
            h(
              'div',
              { class: 'dp-row', style: 'margin-top:12px;' },
              button('Open Sandbox Control', () => {
                closeModal();
                window.location.hash = '#sandbox';
              }, { primary: true }),
              button('API Keys & Secrets', () => {
                closeModal();
                window.location.hash = '#keys';
              }),
              button('Sign Out', () => {
                closeModal();
                handleUnauthorized('Signed out. Enter your access token to reconnect.');
              }, { danger: true }),
            ),
          ),
        ),
      ),
    );
    backdrop.hidden = false;
    animateModalOpen(backdrop, dialog);
  }

  modalController = { closeModal, openCustomModal, openCommandPalette, openSettingsModal, openShortcutsModal };

  if (btnCmd) btnCmd.addEventListener('click', openCommandPalette);
  if (btnSettings) btnSettings.addEventListener('click', openSettingsModal);
  if (backdrop) {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });
  }

  window.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    const key = String(e.key || '').toLowerCase();
    const tag = (e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '');
    const inField = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;

    if (mod && key === 'k') {
      if (!isShellReady()) return;
      if (e.preventDefault) e.preventDefault();
      openCommandPalette();
    } else if (mod && key === 'b') {
      if (!isShellReady()) return;
      if (e.preventDefault) e.preventDefault();
      toggleDesktopSidebarCollapsed();
    } else if (mod && e.key === '\\') {
      if (!isShellReady()) return;
      if (e.preventDefault) e.preventDefault();
      document.getElementById('btnWorkspacePanelEdgeToggle')?.click();
    } else if ((mod && key === '/') || (!inField && !mod && e.key === '?')) {
      if (!isShellReady()) return;
      if (e.preventDefault) e.preventDefault();
      openShortcutsModal();
    } else if (e.key === 'Escape' && backdrop && !backdrop.hidden) {
      closeModal();
    }
  });
}

// ── Application Bootstrapper ─────────────────────────────────────────────────

async function verifySessionToken(token) {
  try {
    const res = await fetch('/api/status', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) {
      return { ok: false, reason: 'Your session expired or token was rejected. Please sign in again.' };
    }
    if (!res.ok) {
      return { ok: false, reason: `Authentication failed (HTTP ${res.status}).` };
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

  if (!skipVerify && token) {
    const check = await verifySessionToken(token);
    if (!check.ok) {
      handleUnauthorized(check.reason || 'Your session expired or token was rejected. Please sign in again.');
      return;
    }
  }

  hideLoginScreen();
  isExplicitDisconnect = false;

  await initProfileSwitcher();
  await refreshDashboardConfig();
  initModelSwitcher();
  initRouter();

  if (!workspaceInitialized) {
    workspaceInitialized = true;
    initWorkspace({ fetchWithAuth });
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
  initAuth();
  initWorkspacePanelToggle();
  initDesktopSidebarToggle();
  initMobileDrawers();
  initThemeToggle();
  initYotsubaEasterEgg();
  initModalsAndShortcuts();
  initLoginUI();
  bindProfileSwitcherListener();
  initRouterListeners();

  initSessions({
    fetchWithAuth,
    sendWsMessage,
    onSessionSelected: (sessionId, sessionTitle, userInitiated) => {
      updateActiveSessionTitle(sessionTitle);
      syncSessionCountBadge();
      loadSessionMessages(sessionId);
      if (userInitiated && currentPage !== 'chat') {
        window.location.hash = '#chat';
      }
    },
    onSessionCreated: (sessionId, sessionTitle) => {
      updateActiveSessionTitle(sessionTitle);
      syncSessionCountBadge();
      clearMessages();
      if (currentPage !== 'chat') {
        window.location.hash = '#chat';
      }
      const input = document.getElementById('messageInput');
      if (input) input.focus();
    },
  });

  initChat({
    fetchWithAuth,
    sendWsMessage,
    getActiveSessionId,
  });

  if (getToken()) {
    const appShell = document.getElementById('appShell');
    if (appShell) appShell.hidden = true;
    await bootAuthenticatedApp({ skipVerify: false });
  } else {
    let hasCookieSession = false;
    try {
      const authRes = await fetch('/api/auth/status');
      if (authRes.ok) {
        const st = await authRes.json().catch(() => null);
        hasCookieSession = Boolean(st?.sessionAuthenticated);
      }
    } catch {
      /* ignore */
    }
    if (hasCookieSession) {
      cookieSessionActive = true;
      await bootAuthenticatedApp({ skipVerify: true, cookieSession: true });
    } else {
      showLoginScreen();
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}

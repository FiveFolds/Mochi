/**
 * static/app.js - Mochi Web UI Application Coordinator & WebSocket Client
 * 
 * Responsibilities:
 * 1. Token discovery, localStorage persistence, and address bar cleanup.
 * 2. Authorized REST API helper (fetchWithAuth).
 * 3. WebSocket lifecycle management with exponential backoff and status indicators.
 * 4. WebSocket event routing to Chat, Sessions, and UI error handlers.
 * 5. Right-panel edge toggle and layout preference persistence.
 * 6. Responsive mobile drawer navigation and theme switcher.
 * 7. Application bootstrapping and module coordination.
 */

import { initSessions, loadSessions, getActiveSessionId, updateActiveSessionTitle } from './sessions.js';
import { initChat, handleStreamToken, handleToolCall, handleToolResult, handleMessage, loadSessionMessages, clearMessages } from './chat.js';
import { initWorkspace } from './workspace.js';

// ── Token Management ─────────────────────────────────────────────────────────

const TOKEN_STORAGE_KEY = 'mochi_token';

/**
 * Extracts authentication token from URL search params (?token=...) or localStorage.
 * If found in URL, persists to localStorage and immediately strips the parameter
 * from the address bar to prevent leaking credentials in history and referrers.
 */
export function initAuth() {
  const urlParams = new URLSearchParams(window.location.search);
  const tokenFromUrl = urlParams.get('token');

  if (tokenFromUrl) {
    localStorage.setItem(TOKEN_STORAGE_KEY, tokenFromUrl);
    // Remove token from browser address bar without reloading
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

/**
 * Fetch wrapper injecting Authorization: Bearer <token> headers into requests.
 * Automatically handles 401 Unauthorized responses.
 */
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

/**
 * Initializes and connects the WebSocket client with exponential backoff.
 */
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
    // Send in-band authentication handshake
    const authToken = getToken();
    if (authToken) {
      ws.send(JSON.stringify({ type: 'auth', token: authToken }));
    }
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch (err) {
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
    // onclose will handle state change and reconnect
  };
}

function scheduleReconnect() {
  if (reconnectTimer || isExplicitDisconnect) return;

  const delay = Math.min(
    MAX_RECONNECT_DELAY_MS,
    INITIAL_RECONNECT_DELAY_MS * Math.pow(BACKOFF_FACTOR, reconnectAttempts)
  ) + Math.floor(Math.random() * 500);

  reconnectAttempts++;
  const seconds = Math.round(delay / 1000);
  setConnectionStatus('disconnected', `Reconnecting (${seconds}s)...`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, delay);
}

/**
 * Sends a JSON message over the active WebSocket connection.
 */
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
      // Streaming delta from assistant
      handleStreamToken(msg.sessionId, msg.delta);
      break;

    case 'tool_call':
      // Tool invocation initiated
      handleToolCall(msg);
      break;

    case 'tool_result':
      // Tool execution completed or failed
      handleToolResult(msg);
      break;

    case 'message':
      // Complete user or assistant message
      handleMessage(msg);
      break;

    case 'switch_ok':
      // Server acknowledged session switch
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
  const badge = document.getElementById('sessionStatus') || document.getElementById('connectionStatus');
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

  if (badge) {
    badge.title = label || state;
  }
}

// ── Right-Panel Edge Toggle & Workspace State ────────────────────────────────

const WORKSPACE_PANEL_STORAGE_KEY = 'mochi-workspace-panel';

export function initWorkspacePanelToggle() {
  const isCompact = () => window.innerWidth <= 900;

  // Stored preference: open for desktop, closed for compact by default
  const savedState = localStorage.getItem(WORKSPACE_PANEL_STORAGE_KEY);
  if (savedState === 'closed') {
    document.documentElement.setAttribute('data-workspace-panel', 'closed');
  } else if (savedState === 'open') {
    document.documentElement.setAttribute('data-workspace-panel', 'open');
  }

  // Toggle button on topbar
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
}

function toggleDesktopWorkspace() {
  const current = document.documentElement.getAttribute('data-workspace-panel');
  const next = (current === 'closed') ? 'open' : 'closed';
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

  // Close sidebar if open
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

// ── Application Bootstrapper ─────────────────────────────────────────────────

async function bootstrap() {
  initAuth();
  initWorkspacePanelToggle();
  initMobileDrawers();
  initThemeToggle();

  // Initialize sub-modules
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

  // Connect WebSocket
  connectWebSocket();

  // Load initial session list
  await loadSessions();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}

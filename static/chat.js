/**
 * static/chat.js - Mochi Editorial Chat Stream, Streaming Markdown & Tool Disclosures
 *
 * Responsibilities:
 * 1. Unboxed editorial assistant prose (.assistant-body) and soft owner bubbles (.msg-user .msg-bubble).
 * 2. Live WebSocket token streaming with foreign-session filtering, IME safety, and 8000-char enforcement.
 * 3. Distinct loading (deferred 180ms), failed (with per-session Retry), and empty (#emptyState) states
 *    using GET /api/sessions/:id/messages (falling back to /messages only when sessionId is empty).
 * 4. Accessible native-button collapsible tool disclosures (.tool-card) with explicit status text
 *    (Running / Done / Failed / Interrupted), local elapsed timer, redacted summaries, and copyable details.
 * 5. Self-contained, XSS-safe Markdown renderer (headings, tables, blockquotes, lists, inline code,
 *    fenced code blocks with language badge & Copy button, safe links).
 * 6. Real slash command & navigation popover (#slashMenu) + insertPromptPrefix() API.
 */

import { icon } from './icons.js';
import { animateMessage, scrollContainerToBottom } from './motion.js';

// ── Constants & State ────────────────────────────────────────────────────────

const SCROLL_THRESHOLD_PX = 44;
const MAX_MESSAGE_CHARS = 8000;
const LOADING_DELAY_MS = 180;
const DEFAULT_PLACEHOLDER = 'Message Mochi…';

const SAFE_SUMMARY_KEYS = ['path', 'file', 'command', 'cmd', 'query', 'url', 'target', 'name'];
const SENSITIVE_KEY_RE = /(token|secret|password|passwd|apikey|api_key|authorization|cookie|private[_-]?key|credential|bearer)/i;
const SENSITIVE_VALUE_RE = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|(?:token|secret|password|api[_-]?key)\s*[:=]\s*[^\s,'";&]+)/gi;

let activeSessionId = '';
let isResponding = false;
let isUserScrolledUp = false;
let streamingTurn = null; // { rowEl, colEl, bodyEl, rawText, promptText }
let lastTurnPrompt = '';
let loadRequestSeq = 0;
let loadingRevealTimer = null;
let toolDetailSeq = 0;
let turnErrorRendered = false;

/** @type {Map<string, { cardEl: HTMLElement, name: string, args: any, status: string, startedAt: number | null, timerId: any }>} */
const activeToolCards = new Map();

let wsSendCallback = null;
let getActiveSessionIdCallback = null;
let fetchAuthCallback = null;
let toastCallback = null;
let onNewSessionCallback = null;
let onNavigateCallback = null;

let slashMenuItems = [];
let slashSelectedIndex = 0;
let slashOpenedWithDraft = false;
let outsideClickBound = false;

const SLASH_ITEMS = [
  { group: 'Actions', trigger: '/new', label: '/new', desc: 'Start a fresh chat session', kind: 'action', action: 'new' },
  { group: 'Actions', trigger: '/export', label: '/export', desc: 'Export active chat as Markdown', kind: 'action', action: 'export' },
  { group: 'Actions', trigger: '/clear', label: '/clear', desc: 'Clear the current transcript view', kind: 'action', action: 'clear' },
  { group: 'Actions', trigger: '/memories', label: '/memories', desc: 'Summarize stored facts & lessons inline', kind: 'action', action: 'memories' },
  { group: 'Navigate', trigger: '/memories-view', label: '#memories', desc: 'Open Memories & Hindsight view', kind: 'nav', hash: '#memories' },
  { group: 'Navigate', trigger: '/sandbox', label: '#sandbox', desc: 'Open Docker Sandbox console', kind: 'nav', hash: '#sandbox' },
  { group: 'Navigate', trigger: '/skills', label: '#skills', desc: 'Open Skills & Toolsets view', kind: 'nav', hash: '#skills' },
  { group: 'Navigate', trigger: '/status', label: '#status', desc: 'Open Runtime Status overview', kind: 'nav', hash: '#status' },
  { group: 'Navigate', trigger: '/config', label: '#config', desc: 'Open Configuration editor', kind: 'nav', hash: '#config' },
];

const DIRECT_HASH_ROUTES = new Set([
  '#memories', '#sandbox', '#skills', '#status', '#config', '#logs',
  '#sessions', '#mcp', '#profiles', '#keys', '#channels', '#webhooks',
  '#pairing', '#cron', '#analytics', '#system',
]);

const ERROR_TEXT_RE = /something broke on my end|could you try again\?/i;

// ── Initialization ───────────────────────────────────────────────────────────

export function initChat(options = {}) {
  getActiveSessionIdCallback = options.getActiveSessionId || (() => activeSessionId);
  wsSendCallback = options.sendWsMessage || null;
  fetchAuthCallback =
    options.fetchWithAuth ||
    (typeof window !== 'undefined' && typeof window.fetch === 'function' ? window.fetch.bind(window) : null);
  toastCallback = typeof options.onToast === 'function'
    ? options.onToast
    : (typeof options.showToast === 'function' ? options.showToast : null);
  onNewSessionCallback = typeof options.onNewSession === 'function'
    ? options.onNewSession
    : (typeof options.createSession === 'function' ? options.createSession : null);
  onNavigateCallback = typeof options.onNavigate === 'function' ? options.onNavigate : null;

  if (typeof document === 'undefined') return;

  const chatForm = document.getElementById('chatForm');
  const messageInput = document.getElementById('messageInput');
  const messagesContainer = getMessagesContainer();
  const scrollToBottomBtn = getScrollToBottomBtn();
  const slashMenu = document.getElementById('slashMenu');
  const btnSlashTrigger = document.getElementById('btnSlashTrigger');
  const suggestions = document.getElementById('emptySuggestions');

  if (messageInput) {
    messageInput.placeholder = DEFAULT_PLACEHOLDER;
    if (!messageInput.getAttribute('aria-label')) {
      messageInput.setAttribute('aria-label', 'Message Mochi');
    }
  }

  if (scrollToBottomBtn && !scrollToBottomBtn.getAttribute('aria-label')) {
    scrollToBottomBtn.setAttribute('aria-label', 'Scroll to latest messages');
  }

  if (chatForm && !chatForm.__mochiChatBound) {
    chatForm.__mochiChatBound = true;
    chatForm.addEventListener('submit', handleFormSubmit);
  }

  if (suggestions && !suggestions.__mochiChatBound) {
    suggestions.__mochiChatBound = true;
    suggestions.querySelectorAll('button.suggestion-chip[data-prompt]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const prompt = chip.getAttribute('data-prompt');
        if (!prompt || !messageInput) return;
        const currentDraft = String(messageInput.value || '');
        const hasDraft = Boolean(currentDraft.trim());

        // /memories only prefills an empty draft; other suggestions preserve existing draft
        if (prompt.trim() === '/memories') {
          if (hasDraft) {
            focusInputEnd(messageInput);
            return;
          }
          messageInput.value = '/memories';
        } else if (!hasDraft) {
          messageInput.value = prompt;
        } else if (!currentDraft.startsWith(prompt)) {
          const sep = prompt.endsWith(' ') || currentDraft.startsWith(' ') ? '' : ' ';
          messageInput.value = `${prompt}${sep}${currentDraft}`;
        }

        autoResizeInput(messageInput);
        focusInputEnd(messageInput);
        syncEmptySuggestionsVisibility();
        updateComposerLimitUI(messageInput.value);
        updateSendButtonState();
      });
    });
  }

  if (btnSlashTrigger && messageInput && !btnSlashTrigger.__mochiChatBound) {
    btnSlashTrigger.__mochiChatBound = true;
    btnSlashTrigger.addEventListener('click', (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      if (slashMenu && !slashMenu.hidden) {
        closeSlashMenu();
        return;
      }
      const hasDraft = Boolean(String(messageInput.value || '').trim());
      if (!hasDraft) {
        slashOpenedWithDraft = false;
        messageInput.value = '/';
        autoResizeInput(messageInput);
        updateSlashMenu('/');
      } else {
        // Preserve existing non-empty draft instead of overwriting it with "/"
        slashOpenedWithDraft = true;
        updateSlashMenu('/', true);
      }
      focusInputEnd(messageInput);
      syncEmptySuggestionsVisibility();
      updateSendButtonState();
    });
  }

  if (messageInput && !messageInput.__mochiChatBound) {
    messageInput.__mochiChatBound = true;
    messageInput.addEventListener('keydown', (e) => {
      // Ignore IME composition Enter before handling slash menu or sending
      if (e.isComposing || e.keyCode === 229) {
        return;
      }

      const menuOpen = Boolean(slashMenu && !slashMenu.hidden && slashMenuItems.length > 0);
      if (menuOpen) {
        if (e.key === 'Escape') {
          if (e.preventDefault) e.preventDefault();
          closeSlashMenu();
          return;
        }
        if (e.key === 'ArrowDown') {
          if (e.preventDefault) e.preventDefault();
          slashSelectedIndex = (slashSelectedIndex + 1) % slashMenuItems.length;
          highlightSlashSelection();
          return;
        }
        if (e.key === 'ArrowUp') {
          if (e.preventDefault) e.preventDefault();
          slashSelectedIndex = (slashSelectedIndex - 1 + slashMenuItems.length) % slashMenuItems.length;
          highlightSlashSelection();
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          const picked = slashMenuItems[slashSelectedIndex];
          if (picked) {
            if (e.preventDefault) e.preventDefault();
            executeSlashItem(picked);
            return;
          }
        }
      } else if (e.key === 'Escape') {
        closeSlashMenu();
        return;
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        if (e.preventDefault) e.preventDefault();
        closeSlashMenu();
        handleFormSubmit(e);
      }
    });

    messageInput.addEventListener('input', () => {
      slashOpenedWithDraft = false;
      autoResizeInput(messageInput);
      syncEmptySuggestionsVisibility();
      updateComposerLimitUI(messageInput.value);
      updateSendButtonState();
      updateSlashMenu(messageInput.value);
      updateComposerHint(messageInput.value);
    });
  }

  if (messagesContainer && !messagesContainer.__mochiChatBound) {
    messagesContainer.__mochiChatBound = true;
    messagesContainer.addEventListener('scroll', handleMessagesScroll, { passive: true });
  }

  if (scrollToBottomBtn && !scrollToBottomBtn.__mochiChatBound) {
    scrollToBottomBtn.__mochiChatBound = true;
    scrollToBottomBtn.addEventListener('click', () => {
      isUserScrolledUp = false;
      scrollToBottom(true);
      scrollToBottomBtn.classList.remove('visible');
    });
  }

  if (!outsideClickBound && typeof document.addEventListener === 'function') {
    outsideClickBound = true;
    document.addEventListener('click', (e) => {
      const menu = document.getElementById('slashMenu');
      const wrap = document.getElementById('composerWrap');
      if (!menu || menu.hidden) return;
      if (wrap && typeof wrap.contains === 'function' && e?.target && wrap.contains(e.target)) {
        return;
      }
      closeSlashMenu();
    });
  }

  syncEmptySuggestionsVisibility();
  updateSendButtonState();
}

export function setActiveSession(sessionId) {
  const next = typeof sessionId === 'string' ? sessionId : '';
  if (next !== activeSessionId) {
    lastTurnPrompt = '';
  }
  activeSessionId = next;
}

/**
 * Inserts a prompt prefix into #messageInput (e.g. from Workspace "Ask Mochi"),
 * preserving any existing draft, without auto-submitting.
 */
export function insertPromptPrefix(prefix) {
  if (typeof document === 'undefined') return;
  const input = document.getElementById('messageInput');
  if (!input) return;

  const text = typeof prefix === 'string' ? prefix : '';
  if (!text) return;

  const existing = String(input.value || '');
  if (!existing.trim()) {
    input.value = text;
  } else if (!existing.startsWith(text)) {
    const sep = text.endsWith(' ') || existing.startsWith(' ') ? '' : ' ';
    input.value = `${text}${sep}${existing}`;
  }

  closeSlashMenu();
  autoResizeInput(input);
  focusInputEnd(input);
  syncEmptySuggestionsVisibility();
  updateComposerLimitUI(input.value);
  updateSendButtonState();
  updateComposerHint(input.value);
}

// ── Slash Command Popover ────────────────────────────────────────────────────

function closeSlashMenu() {
  if (typeof document === 'undefined') return;
  const slashMenu = document.getElementById('slashMenu');
  if (slashMenu) slashMenu.hidden = true;
  slashMenuItems = [];
  slashSelectedIndex = 0;
  slashOpenedWithDraft = false;
}

function updateSlashMenu(val, forceShowAll = false) {
  if (typeof document === 'undefined') return;
  const slashMenu = document.getElementById('slashMenu');
  if (!slashMenu) return;

  const trimmed = String(val || '').trimStart();
  if (!forceShowAll && ((!trimmed.startsWith('/') && !trimmed.startsWith('#')) || trimmed.includes('\n'))) {
    closeSlashMenu();
    return;
  }

  const term = forceShowAll ? '' : trimmed.toLowerCase().slice(1);
  const matches = SLASH_ITEMS.filter((item) => {
    if (!term) return true;
    return (
      item.label.toLowerCase().includes(term) ||
      item.trigger.toLowerCase().includes(term) ||
      item.desc.toLowerCase().includes(term)
    );
  });

  if (matches.length === 0) {
    closeSlashMenu();
    return;
  }

  slashMenuItems = matches;
  slashSelectedIndex = Math.min(slashSelectedIndex, matches.length - 1);
  slashMenu.replaceChildren();

  let currentGroup = '';
  matches.forEach((item, idx) => {
    if (item.group !== currentGroup) {
      currentGroup = item.group;
      const heading = document.createElement('div');
      heading.className = 'slash-menu-group';
      heading.textContent = currentGroup;
      slashMenu.appendChild(heading);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'slash-menu-item' + (idx === slashSelectedIndex ? ' is-selected' : '');
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', idx === slashSelectedIndex ? 'true' : 'false');
    btn.setAttribute('data-slash-idx', String(idx));

    const cmdSpan = document.createElement('code');
    cmdSpan.className = 'slash-cmd-name';
    cmdSpan.textContent = item.label;

    const descSpan = document.createElement('span');
    descSpan.className = 'slash-cmd-desc';
    descSpan.textContent = item.desc;

    btn.appendChild(cmdSpan);
    btn.appendChild(descSpan);
    btn.addEventListener('click', (e) => {
      if (e && e.preventDefault) e.preventDefault();
      executeSlashItem(item);
    });
    slashMenu.appendChild(btn);
  });

  slashMenu.hidden = false;
}

function highlightSlashSelection() {
  if (typeof document === 'undefined') return;
  const slashMenu = document.getElementById('slashMenu');
  if (!slashMenu) return;
  const buttons = slashMenu.querySelectorAll('.slash-menu-item');
  buttons.forEach((btn, idx) => {
    const active = idx === slashSelectedIndex;
    btn.classList.toggle('is-selected', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

function executeSlashItem(item) {
  const input = typeof document !== 'undefined' ? document.getElementById('messageInput') : null;
  const preserveDraft = slashOpenedWithDraft;
  closeSlashMenu();

  if (input && !preserveDraft) {
    input.value = '';
    autoResizeInput(input);
    updateComposerLimitUI('');
    updateComposerHint('');
  }
  syncEmptySuggestionsVisibility();
  updateSendButtonState();

  if (item.kind === 'nav' && item.hash) {
    navigateToHash(item.hash);
    return;
  }

  if (item.action === 'new') {
    triggerNewSession();
    return;
  }
  if (item.action === 'export') {
    triggerExportChat();
    return;
  }
  if (item.action === 'clear') {
    clearMessages();
    notifyToast('Transcript cleared', 'info');
    return;
  }
  if (item.action === 'memories') {
    submitPromptText('/memories');
  }
}

function navigateToHash(hash) {
  const pageId = String(hash || '').replace(/^#/, '');
  if (!pageId) return;
  if (onNavigateCallback) {
    onNavigateCallback(pageId);
    return;
  }
  if (typeof window !== 'undefined' && window.location) {
    window.location.hash = `#${pageId}`;
  }
}

function triggerNewSession() {
  if (onNewSessionCallback) {
    onNewSessionCallback();
    return;
  }
  if (typeof document !== 'undefined') {
    const btn = document.getElementById('btnNewChat');
    if (btn && typeof btn.click === 'function') {
      btn.click();
    }
  }
}

function triggerExportChat() {
  const md = exportActiveChatMarkdown();
  if (!md || !md.trim()) {
    notifyToast('Nothing to export yet', 'info');
    return;
  }
  if (
    typeof document !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    try {
      const title = (document.getElementById('activeSessionTitle')?.textContent || 'mochi-chat')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'mochi-chat';
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.setAttribute('download', `${title}.md`);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notifyToast('Exported chat as Markdown', 'success');
      return;
    } catch {
      /* fallback to clipboard */
    }
  }
  copyToClipboard(md, null);
  notifyToast('Copied Markdown transcript to clipboard', 'success');
}

// ── Message Submission & Length Guard ────────────────────────────────────────

function getComposerLimitEl() {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById('composerLimitError');
  if (!el) {
    const wrap = document.getElementById('composerWrap');
    const form = document.getElementById('chatForm');
    if (wrap) {
      el = document.createElement('div');
      el.id = 'composerLimitError';
      el.className = 'composer-limit-error';
      el.setAttribute('role', 'alert');
      el.hidden = true;
      if (form && form.parentNode === wrap) {
        wrap.insertBefore(el, form);
      } else {
        wrap.appendChild(el);
      }
    }
  }
  return el;
}

function updateComposerLimitUI(rawVal) {
  const len = String(rawVal || '').length;
  const el = getComposerLimitEl();
  const input = typeof document !== 'undefined' ? document.getElementById('messageInput') : null;
  const over = len > MAX_MESSAGE_CHARS;

  if (el) {
    if (over) {
      const excess = len - MAX_MESSAGE_CHARS;
      el.textContent = `Message exceeds the ${MAX_MESSAGE_CHARS.toLocaleString()} character limit by ${excess.toLocaleString()} ${excess === 1 ? 'character' : 'characters'}. Shorten your draft before sending.`;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }
  if (input) {
    if (over) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
  return !over;
}

function handleFormSubmit(e) {
  if (e && e.preventDefault) e.preventDefault();
  if (typeof document === 'undefined') return;
  const input = document.getElementById('messageInput');
  if (!input) return;

  const rawValue = String(input.value || '');
  const text = rawValue.trim();
  if (!text || isResponding) return;

  closeSlashMenu();

  // Enforce transport 8000-character limit before clearing input
  if (text.length > MAX_MESSAGE_CHARS) {
    updateComposerLimitUI(rawValue);
    updateSendButtonState();
    focusInputEnd(input);
    return;
  }

  const lower = text.toLowerCase();
  if (lower === '/clear') {
    input.value = '';
    autoResizeInput(input);
    clearMessages();
    updateComposerLimitUI('');
    syncEmptySuggestionsVisibility();
    updateSendButtonState();
    return;
  }
  if (lower === '/new') {
    input.value = '';
    autoResizeInput(input);
    updateComposerLimitUI('');
    syncEmptySuggestionsVisibility();
    updateSendButtonState();
    triggerNewSession();
    return;
  }
  if (lower === '/export') {
    input.value = '';
    autoResizeInput(input);
    updateComposerLimitUI('');
    syncEmptySuggestionsVisibility();
    updateSendButtonState();
    triggerExportChat();
    return;
  }
  if (DIRECT_HASH_ROUTES.has(lower)) {
    input.value = '';
    autoResizeInput(input);
    updateComposerLimitUI('');
    syncEmptySuggestionsVisibility();
    updateSendButtonState();
    navigateToHash(lower);
    return;
  }
  if (['/sandbox', '/skills', '/status', '/config'].includes(lower)) {
    input.value = '';
    autoResizeInput(input);
    updateComposerLimitUI('');
    syncEmptySuggestionsVisibility();
    updateSendButtonState();
    navigateToHash(`#${lower.slice(1)}`);
    return;
  }

  const ok = submitPromptText(text);
  if (ok !== false) {
    input.value = '';
    autoResizeInput(input);
    updateComposerLimitUI('');
    updateComposerHint('');
    syncEmptySuggestionsVisibility();
    updateSendButtonState();
  }
}

export function submitPromptText(text) {
  const cleaned = typeof text === 'string' ? text.trim() : '';
  if (!cleaned || isResponding) return false;

  if (cleaned.length > MAX_MESSAGE_CHARS) {
    updateComposerLimitUI(cleaned);
    return false;
  }

  const sessionId = getActiveSessionIdCallback ? getActiveSessionIdCallback() : activeSessionId;
  activeSessionId = sessionId || '';
  lastTurnPrompt = cleaned;
  turnErrorRendered = false;

  // 1. Real inline /memories summary powered by GET /api/memories
  if (cleaned === '/memories' && fetchAuthCallback) {
    appendUserMessage(cleaned, Date.now(), true);
    setResponding(true);
    fetchAuthCallback('/api/memories')
      .then((r) => (r && r.ok ? r.json() : null))
      .then((data) => {
        if (!data || typeof document === 'undefined') {
          handleChatError('Could not load memories right now.');
          return;
        }
        const c = data.counts || {};
        const lines = [
          `### Memory Store Summary (\`${data.owner || 'owner'}\`)`,
          `- **Facts:** ${c.facts ?? 0} · **Lessons:** ${c.lessons ?? 0} · **Self-Lessons:** ${c.selfLessons ?? 0} · **Procedures:** ${c.procedures ?? 0}`,
        ];
        if (Array.isArray(data.facts) && data.facts.length > 0) {
          lines.push('', '**Recent Facts**');
          for (const f of data.facts.slice(0, 8)) {
            lines.push(`- ${f.text}`);
          }
        }
        if (Array.isArray(data.lessons) && data.lessons.length > 0) {
          lines.push('', '**Learned Lessons**');
          for (const l of data.lessons.slice(0, 8)) {
            lines.push(`- \`${l.kind || 'lesson'}\` ${l.text}`);
          }
        }
        if (Array.isArray(data.selfLessons) && data.selfLessons.length > 0) {
          lines.push('', '**Self-Corrections**');
          for (const s of data.selfLessons.slice(0, 6)) {
            lines.push(`- \`${s.kind || 'rule'}\` ${s.text}`);
          }
        }
        lines.push('', 'Manage all entries in [Memories](#memories).');
        appendAssistantMessage(lines.join('\n'), Date.now(), { animate: true, promptText: cleaned });
      })
      .catch(() => {
        handleChatError('Could not load memories right now.');
      })
      .finally(() => setResponding(false));
    scrollToBottom(true);
    return true;
  }

  // 2. Dispatch over WebSocket first; if socket is closed, keep draft recoverable & render inline error
  if (wsSendCallback) {
    const sent = wsSendCallback({
      type: 'chat',
      sessionId: activeSessionId,
      text: cleaned,
    });
    if (sent === false) {
      handleChatError('Connection is not open yet. Wait for reconnect and try again.');
      return false;
    }
  }

  // 3. Render user message and lock sending while turn runs
  appendUserMessage(cleaned, Date.now(), true);
  setResponding(true);
  scrollToBottom(true);
  return true;
}

function updateSendButtonState() {
  if (typeof document === 'undefined') return;
  const input = document.getElementById('messageInput');
  const btnSend = document.getElementById('btnSend');
  if (!btnSend) return;
  const val = input ? String(input.value || '') : '';
  const trimmed = val.trim();
  const overLimit = trimmed.length > MAX_MESSAGE_CHARS;
  btnSend.disabled = isResponding || !trimmed || overLimit;
}

function updateComposerHint(value) {
  if (typeof document === 'undefined') return;
  const hint = document.querySelector('.composer-hint') || document.querySelector('.hint-text');
  if (!hint) return;
  const len = String(value || '').length;
  if (len > 200) {
    hint.textContent = `${len.toLocaleString()} / ${MAX_MESSAGE_CHARS.toLocaleString()} · Shift+Enter for new line`;
  } else {
    hint.textContent = 'Enter to send · Shift+Enter for new line';
  }
}

export function setResponding(responding) {
  isResponding = Boolean(responding);
  if (typeof document === 'undefined') {
    if (!isResponding) streamingTurn = null;
    return;
  }

  const composerWrap = document.getElementById('composerWrap');
  if (composerWrap) {
    composerWrap.classList.toggle('is-responding', isResponding);
    composerWrap.setAttribute('aria-busy', isResponding ? 'true' : 'false');
  }

  updateSendButtonState();

  if (!isResponding) {
    finalizeStreamingTurn();
  }
}

/**
 * Stops running tool timers and marks unfinished tool disclosures as "Interrupted".
 * Call on WebSocket disconnect or abrupt turn interruption.
 */
export function markToolsInterrupted() {
  for (const entry of activeToolCards.values()) {
    if (entry.timerId) {
      clearInterval(entry.timerId);
      entry.timerId = null;
    }
    if (entry.status === 'running') {
      entry.status = 'interrupted';
      const elapsedMs = typeof entry.startedAt === 'number' ? Math.max(0, Date.now() - entry.startedAt) : null;
      updateToolCardState(entry.cardEl, 'interrupted', elapsedMs);
    }
  }
}

/**
 * Unlocks the composer and renders a clear inline error card ONCE for a turn failure
 * (without duplicating it as a toast).
 */
export function handleChatError(errorMessage, sessionId = '') {
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;

  const msg = typeof errorMessage === 'string' && errorMessage.trim()
    ? errorMessage.trim()
    : 'Something went wrong while communicating with Mochi.';

  markToolsInterrupted();
  setResponding(false);

  if (turnErrorRendered) return;
  turnErrorRendered = true;

  if (typeof document === 'undefined') return;
  hideTransientHistoryStates();
  hideEmptyState();
  const inner = getMessagesInner();
  if (!inner) return;

  const { row, col, body } = buildAssistantRow(false);
  row.classList.add('msg-error');
  renderErrorBox(body, msg);

  const footer = document.createElement('div');
  footer.className = 'msg-footer-row';
  const meta = document.createElement('span');
  meta.className = 'msg-meta tabular-nums';
  meta.textContent = formatTimestamp(Date.now());
  footer.appendChild(meta);
  col.appendChild(footer);

  inner.appendChild(row);
  animateMessage(row);
  if (!isUserScrolledUp) scrollToBottom(false);
}

// ── WebSocket Event Handlers ─────────────────────────────────────────────────

export function handleStreamToken(sessionId, delta) {
  if (!delta) return;
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;
  if (typeof document === 'undefined') return;

  turnErrorRendered = false;
  hideTransientHistoryStates();
  hideEmptyState();

  if (!streamingTurn) {
    streamingTurn = createAssistantTurn(lastTurnPrompt);
  }

  streamingTurn.rawText += String(delta);
  renderAssistantContent(streamingTurn);

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

export function handleToolCall(event) {
  if (!event || typeof event !== 'object') return;
  const { id, name, args, sessionId } = event;
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;
  if (typeof document === 'undefined') return;

  turnErrorRendered = false;
  hideTransientHistoryStates();
  hideEmptyState();

  const toolId = String(id || `tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  const toolName = String(name || 'tool');
  const toolArgs = args && typeof args === 'object' ? args : {};
  const startedAt = Date.now();

  const card = createToolCardElement(toolId, toolName, toolArgs, 'running', true);
  const elapsedEl = card.querySelector('.tool-card-elapsed');

  let timerId = null;
  if (typeof window !== 'undefined' && typeof setInterval === 'function' && elapsedEl) {
    timerId = setInterval(() => {
      elapsedEl.textContent = formatElapsed(Date.now() - startedAt);
    }, 250);
  }

  activeToolCards.set(toolId, {
    cardEl: card,
    name: toolName,
    args: toolArgs,
    status: 'running',
    startedAt,
    timerId,
  });

  const inner = getMessagesInner();
  if (inner) {
    inner.appendChild(card);
  }

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

export function handleToolResult(event) {
  if (!event || typeof event !== 'object') return;
  const { id, output, status, sessionId } = event;
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;
  if (typeof document === 'undefined') return;

  const toolId = String(id || '');
  const entry = activeToolCards.get(toolId);
  const finalStatus = status === 'error' ? 'error' : 'completed';
  const rawOutput = typeof output === 'string' ? output : (output != null ? JSON.stringify(output, null, 2) : '');
  const safeOutput = redactSensitiveText(rawOutput);

  if (entry) {
    if (entry.timerId) {
      clearInterval(entry.timerId);
      entry.timerId = null;
    }
    const elapsedMs = typeof entry.startedAt === 'number'
      ? Math.max(0, Date.now() - entry.startedAt)
      : null;
    updateToolCardResult(entry.cardEl, safeOutput, finalStatus, elapsedMs);
    entry.status = finalStatus;
  } else {
    // Missing start event: suppress elapsed duration completely
    const card = createToolCardElement(toolId || `tool-${Date.now()}`, event.name || 'tool', {}, finalStatus, false);
    updateToolCardResult(card, safeOutput, finalStatus, null);
    activeToolCards.set(toolId || card.id, {
      cardEl: card,
      name: event.name || 'tool',
      args: {},
      status: finalStatus,
      startedAt: null,
      timerId: null,
    });
    const inner = getMessagesInner();
    if (inner) inner.appendChild(card);
  }

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

export function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { role, text, sessionId, error } = msg;
  // Filter foreign-session events BEFORE modifying status or unlocking composer
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;

  if (msg.type === 'error' || role === 'error') {
    handleChatError(error || text || 'Server error', sessionId);
    return;
  }

  if (typeof document === 'undefined') {
    if (role === 'assistant') setResponding(false);
    return;
  }

  hideTransientHistoryStates();
  hideEmptyState();

  const bodyText = typeof text === 'string' ? text : '';

  if (role === 'user') {
    lastTurnPrompt = bodyText;
    if (!hasRecentUserMessage(bodyText)) {
      appendUserMessage(bodyText, Date.now(), true);
    }
  } else if (role === 'assistant') {
    turnErrorRendered = false;
    if (streamingTurn) {
      streamingTurn.rawText = bodyText;
      renderAssistantContent(streamingTurn);
      finalizeStreamingTurn();
    } else {
      appendAssistantMessage(bodyText, Date.now(), { animate: true, promptText: lastTurnPrompt });
    }
    setResponding(false);
  }

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

// ── Transcript Loading & Switching ───────────────────────────────────────────

export async function loadSessionMessages(sessionId) {
  const targetId = typeof sessionId === 'string' ? sessionId.trim() : '';
  activeSessionId = targetId;
  lastTurnPrompt = '';
  turnErrorRendered = false;
  const reqSeq = ++loadRequestSeq;

  clearMessages({ showEmpty: false });

  if (!fetchAuthCallback) {
    showEmptyState();
    return;
  }

  // Defer quiet loading label by 180ms so fast reads do not flash
  scheduleHistoryLoadingIndicator(reqSeq);

  try {
    const url = targetId
      ? `/api/sessions/${encodeURIComponent(targetId)}/messages`
      : '/messages';
    const res = await fetchAuthCallback(url);

    // Guard against stale response overwriting a newer session switch
    if (reqSeq !== loadRequestSeq || targetId !== activeSessionId) return;
    cancelHistoryLoadingIndicator();

    if (!res || !res.ok) {
      showHistoryErrorState(targetId);
      return;
    }

    const payload = await res.json();
    if (reqSeq !== loadRequestSeq || targetId !== activeSessionId) return;

    const entries = Array.isArray(payload)
      ? payload
      : (Array.isArray(payload?.messages) ? payload.messages : []);

    hideTransientHistoryStates();

    if (entries.length === 0) {
      showEmptyState();
      return;
    }

    hideEmptyState();

    let pairedUserPrompt = '';
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const entryText = typeof entry.text === 'string' ? entry.text : '';
      if (entry.role === 'user') {
        pairedUserPrompt = entryText;
        lastTurnPrompt = entryText;
        appendUserMessage(entryText, entry.timestamp || entry.ts || null, false);
      } else if (entry.role === 'assistant') {
        appendAssistantMessage(entryText, entry.timestamp || entry.ts || null, {
          animate: false,
          promptText: pairedUserPrompt,
        });
      }
    }
    scrollToBottom(true);
  } catch {
    if (reqSeq !== loadRequestSeq || targetId !== activeSessionId) return;
    cancelHistoryLoadingIndicator();
    showHistoryErrorState(targetId);
  }
}

export function clearMessages(opts = {}) {
  const showEmpty = opts.showEmpty !== false;
  cancelHistoryLoadingIndicator();

  for (const entry of activeToolCards.values()) {
    if (entry.timerId) {
      clearInterval(entry.timerId);
      entry.timerId = null;
    }
  }
  activeToolCards.clear();
  streamingTurn = null;
  lastTurnPrompt = '';
  turnErrorRendered = false;
  isUserScrolledUp = false;

  if (typeof document === 'undefined') {
    setResponding(false);
    return;
  }

  const inner = getMessagesInner();
  if (inner) {
    const emptyState = document.getElementById('emptyState');
    inner.replaceChildren();
    if (emptyState) {
      inner.appendChild(emptyState);
      if (emptyState.style && emptyState.style.display) {
        emptyState.style.display = '';
      }
      emptyState.hidden = !showEmpty;
    }
  }

  const scrollBtn = getScrollToBottomBtn();
  if (scrollBtn) scrollBtn.classList.remove('visible');

  syncEmptySuggestionsVisibility();
  setResponding(false);
  updateSendButtonState();
}

// ── History State Helpers (Empty / Loading / Failed) ─────────────────────────

function scheduleHistoryLoadingIndicator(reqSeq) {
  cancelHistoryLoadingIndicator();
  if (typeof document === 'undefined') return;
  const messagesEl = getMessagesContainer();
  if (messagesEl) messagesEl.setAttribute('aria-busy', 'true');

  loadingRevealTimer = setTimeout(() => {
    loadingRevealTimer = null;
    if (reqSeq !== loadRequestSeq || typeof document === 'undefined') return;
    const inner = getMessagesInner();
    if (!inner) return;
    hideEmptyState();
    removeHistoryStatusBanner();
    const loadingEl = document.createElement('div');
    loadingEl.className = 'chat-history-state chat-history-loading';
    loadingEl.setAttribute('data-history-state', 'loading');
    loadingEl.textContent = 'Loading conversation…';
    inner.appendChild(loadingEl);
  }, LOADING_DELAY_MS);
}

function cancelHistoryLoadingIndicator() {
  if (loadingRevealTimer) {
    clearTimeout(loadingRevealTimer);
    loadingRevealTimer = null;
  }
  if (typeof document !== 'undefined') {
    const messagesEl = getMessagesContainer();
    if (messagesEl) messagesEl.removeAttribute('aria-busy');
  }
}

function removeHistoryStatusBanner() {
  if (typeof document === 'undefined') return;
  const inner = getMessagesInner();
  if (!inner) return;
  inner.querySelectorAll('[data-history-state]').forEach((el) => el.remove());
}

function hideTransientHistoryStates() {
  cancelHistoryLoadingIndicator();
  removeHistoryStatusBanner();
}

function showHistoryErrorState(targetSessionId) {
  if (typeof document === 'undefined') return;
  hideEmptyState();
  removeHistoryStatusBanner();

  const inner = getMessagesInner();
  if (!inner) return;

  const box = document.createElement('div');
  box.className = 'chat-history-state chat-history-error';
  box.setAttribute('data-history-state', 'error');
  box.setAttribute('role', 'alert');

  const ic = icon('alert', 16);
  if (ic) box.appendChild(ic);

  const msg = document.createElement('span');
  msg.textContent = 'Couldn’t load this conversation.';
  box.appendChild(msg);

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'dp-btn dp-btn-sm';
  retryBtn.textContent = 'Retry';
  retryBtn.addEventListener('click', () => {
    loadSessionMessages(targetSessionId);
  });
  box.appendChild(retryBtn);

  inner.appendChild(box);
}

function hideEmptyState() {
  if (typeof document === 'undefined') return;
  const emptyState = document.getElementById('emptyState');
  if (emptyState) {
    if (emptyState.style && emptyState.style.display) emptyState.style.display = '';
    emptyState.hidden = true;
  }
}

function showEmptyState() {
  if (typeof document === 'undefined') return;
  removeHistoryStatusBanner();
  const emptyState = document.getElementById('emptyState');
  if (emptyState) {
    if (emptyState.style && emptyState.style.display) emptyState.style.display = '';
    emptyState.hidden = false;
  }
  syncEmptySuggestionsVisibility();
}

function syncEmptySuggestionsVisibility() {
  if (typeof document === 'undefined') return;
  const suggestions = document.getElementById('emptySuggestions');
  if (!suggestions) return;
  const input = document.getElementById('messageInput');
  const hasDraft = Boolean(input && String(input.value || '').trim());
  suggestions.hidden = hasDraft;
}

// ── Editorial Message DOM Builders ───────────────────────────────────────────

function createMessageActionBar(role, rawText, promptText = '') {
  const bar = document.createElement('div');
  bar.className = 'msg-actions-bar';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'msg-action-btn';
  copyBtn.title = 'Copy message';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', () => copyToClipboard(rawText, copyBtn));
  bar.appendChild(copyBtn);

  if (role === 'user') {
    const draftBtn = document.createElement('button');
    draftBtn.type = 'button';
    draftBtn.className = 'msg-action-btn';
    draftBtn.title = 'Copy this message into the composer draft';
    draftBtn.textContent = 'Use as draft';
    draftBtn.addEventListener('click', () => {
      const input = document.getElementById('messageInput');
      if (!input) return;
      const existing = String(input.value || '');
      if (!existing.trim()) {
        input.value = rawText;
      } else if (existing.trim() !== rawText.trim()) {
        input.value = `${existing.replace(/\s+$/, '')}\n\n${rawText}`;
      }
      autoResizeInput(input);
      focusInputEnd(input);
      syncEmptySuggestionsVisibility();
      updateComposerLimitUI(input.value);
      updateSendButtonState();
    });
    bar.appendChild(draftBtn);
  } else if (promptText && promptText.trim()) {
    const replayBtn = document.createElement('button');
    replayBtn.type = 'button';
    replayBtn.className = 'msg-action-btn msg-replay-btn';
    replayBtn.title = 'Send the original prompt again';
    replayBtn.textContent = 'Send again';
    const boundPrompt = promptText.trim();
    replayBtn.addEventListener('click', () => {
      if (boundPrompt && !isResponding) {
        submitPromptText(boundPrompt);
      }
    });
    bar.appendChild(replayBtn);
  }

  return bar;
}

/**
 * Keeps "Send again" only on the last eligible assistant response in the active thread.
 */
function pruneOlderReplayButtons() {
  if (typeof document === 'undefined') return;
  const inner = getMessagesInner();
  if (!inner) return;
  inner.querySelectorAll('.msg-replay-btn').forEach((btn) => btn.remove());
}

function appendUserMessage(text, timestamp = Date.now(), animate = true) {
  if (typeof document === 'undefined') return;
  hideEmptyState();
  const inner = getMessagesInner();
  if (!inner) return;

  const row = document.createElement('div');
  row.className = 'msg-row msg-user';
  row.setAttribute('data-role', 'user');
  row.__rawText = text;

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble msg-body user-bubble';
  bubble.innerHTML = formatUserText(text);

  const footer = document.createElement('div');
  footer.className = 'msg-footer-row';

  if (timestamp) {
    const meta = document.createElement('span');
    meta.className = 'msg-meta tabular-nums';
    meta.textContent = formatTimestamp(timestamp);
    footer.appendChild(meta);
  }
  footer.appendChild(createMessageActionBar('user', text));

  row.appendChild(bubble);
  row.appendChild(footer);
  inner.appendChild(row);
  if (animate) animateMessage(row);

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

function buildAssistantRow(streaming) {
  const row = document.createElement('div');
  row.className = 'msg-row msg-assistant' + (streaming ? ' streaming' : '');
  row.setAttribute('data-role', 'assistant');

  const turn = document.createElement('div');
  turn.className = 'msg-assistant-turn';

  const avatar = document.createElement('div');
  avatar.className = 'msg-assistant-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  const seal = icon('mochi', 16) || icon('chat', 15);
  if (seal) avatar.appendChild(seal);

  const col = document.createElement('div');
  col.className = 'msg-assistant-col';

  // Assistant prose is intentionally unboxed (no .msg-bubble class)
  const body = document.createElement('div');
  body.className = 'msg-body assistant-body';

  col.appendChild(body);
  turn.appendChild(avatar);
  turn.appendChild(col);
  row.appendChild(turn);

  return { row, col, body };
}

function renderErrorBox(body, text) {
  const box = document.createElement('div');
  box.className = 'msg-error-box';
  box.setAttribute('role', 'alert');

  const errIcon = icon('alert', 16, 'msg-error-icon');
  if (errIcon) box.appendChild(errIcon);

  const content = document.createElement('div');
  content.className = 'msg-error-content';

  const prose = document.createElement('div');
  prose.innerHTML = renderMarkdown(text);

  const actions = document.createElement('div');
  actions.className = 'msg-error-actions';

  const makeAction = (label, iconName, fn, subtle) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = subtle ? 'msg-error-btn msg-error-btn-subtle' : 'msg-error-btn';
    const ic = icon(iconName, 14);
    if (ic) btn.appendChild(ic);
    const sp = document.createElement('span');
    sp.textContent = label;
    btn.appendChild(sp);
    btn.addEventListener('click', fn);
    return btn;
  };

  if (lastTurnPrompt) {
    const retryPrompt = lastTurnPrompt;
    actions.appendChild(makeAction('Send again', 'refresh', () => {
      if (retryPrompt && !isResponding) submitPromptText(retryPrompt);
    }, false));
  }
  actions.appendChild(makeAction('View Logs', 'logs', () => navigateToHash('#logs'), true));

  content.appendChild(prose);
  content.appendChild(actions);
  box.appendChild(content);
  body.replaceChildren(box);
}

function fillAssistantBody(body, text) {
  if (ERROR_TEXT_RE.test(text)) {
    renderErrorBox(body, text);
  } else {
    body.innerHTML = renderMarkdown(text);
  }
}

function appendAssistantMessage(text, timestamp = Date.now(), opts = {}) {
  if (typeof document === 'undefined') return;
  hideEmptyState();
  const inner = getMessagesInner();
  if (!inner) return;

  const animate = opts.animate !== false;
  const promptText = typeof opts.promptText === 'string' ? opts.promptText : '';

  pruneOlderReplayButtons();

  const { row, col, body } = buildAssistantRow(false);
  row.__rawText = text;
  fillAssistantBody(body, text);

  const footer = document.createElement('div');
  footer.className = 'msg-footer-row';
  if (timestamp) {
    const meta = document.createElement('span');
    meta.className = 'msg-meta tabular-nums';
    meta.textContent = formatTimestamp(timestamp);
    footer.appendChild(meta);
  }
  footer.appendChild(createMessageActionBar('assistant', text, promptText));
  col.appendChild(footer);

  inner.appendChild(row);
  if (animate) animateMessage(row);
  attachCopyButtons(body);

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

function createAssistantTurn(promptText = '') {
  const inner = getMessagesInner();
  const { row, col, body } = buildAssistantRow(true);
  if (inner) {
    inner.appendChild(row);
    animateMessage(row);
  }
  return { rowEl: row, colEl: col, bodyEl: body, rawText: '', promptText };
}

function renderAssistantContent(turn) {
  turn.rowEl.__rawText = turn.rawText;
  turn.bodyEl.innerHTML = renderMarkdown(turn.rawText);
  attachCopyButtons(turn.bodyEl);
}

function finalizeStreamingTurn() {
  if (!streamingTurn) return;
  const turn = streamingTurn;
  streamingTurn = null;

  if (turn.rowEl) {
    turn.rowEl.classList.remove('streaming');
    turn.rowEl.__rawText = turn.rawText;
    if (turn.rawText && ERROR_TEXT_RE.test(turn.rawText)) {
      renderErrorBox(turn.bodyEl, turn.rawText);
    }
    pruneOlderReplayButtons();
    const footer = document.createElement('div');
    footer.className = 'msg-footer-row';
    const meta = document.createElement('span');
    meta.className = 'msg-meta tabular-nums';
    meta.textContent = formatTimestamp(Date.now());
    footer.appendChild(meta);
    footer.appendChild(createMessageActionBar('assistant', turn.rawText, turn.promptText || ''));
    (turn.colEl || turn.rowEl).appendChild(footer);
  }
}

// ── Collapsible "Visible Mechanism" Tool-Call Cards ──────────────────────────

function statusLabelFor(status) {
  if (status === 'running') return 'Running';
  if (status === 'error') return 'Failed';
  if (status === 'interrupted') return 'Interrupted';
  return 'Done';
}

function createToolCardElement(id, name, args, status = 'running', hasStartTime = true) {
  const card = document.createElement('div');
  const statusClasses = status === 'completed' ? 'completed ok' : status;
  card.className = `tool-card ${statusClasses}`;
  const safeId = String(id).replace(/[^A-Za-z0-9_-]/g, '_');
  const detailId = `tool-detail-${++toolDetailSeq}-${safeId}`;
  card.id = `tool-${safeId}`;
  card.setAttribute('data-tool-id', String(id));

  const summary = extractToolSummary(args);
  const redactedArgs = redactArgsObject(args);
  const argsJson = formatToolArgsPlain(redactedArgs);

  // Native <button type="button"> header — handles click/Enter/Space cleanly without manual keydown
  const header = document.createElement('button');
  header.type = 'button';
  header.className = 'tool-card-header';
  header.setAttribute('aria-expanded', 'false');
  header.setAttribute('aria-controls', detailId);

  const dot = document.createElement('span');
  dot.className = `tool-status-dot ${statusClasses}`;
  dot.setAttribute('aria-hidden', 'true');

  const verb = document.createElement('span');
  verb.className = 'tool-card-verb';
  verb.textContent = name;

  const title = document.createElement('span');
  title.className = 'tool-card-title';
  title.textContent = summary;
  if (summary) title.title = summary;

  const stateEl = document.createElement('span');
  stateEl.className = 'tool-card-state';
  stateEl.textContent = statusLabelFor(status);

  const elapsed = document.createElement('span');
  elapsed.className = 'tool-card-elapsed tabular-nums';
  elapsed.textContent = hasStartTime && status === 'running' ? '0.0s' : '';

  const chevron = document.createElement('span');
  chevron.className = 'tool-card-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  const chevIcon = icon('chevron_right', 14);
  if (chevIcon) chevron.appendChild(chevIcon);
  else chevron.textContent = '▸';

  header.appendChild(dot);
  header.appendChild(verb);
  header.appendChild(title);
  header.appendChild(stateEl);
  header.appendChild(elapsed);
  header.appendChild(chevron);

  // Collapsible Detail Panel (revealed via .tool-card.open .tool-card-detail)
  const detail = document.createElement('div');
  detail.className = 'tool-card-detail';
  detail.id = detailId;

  const argsLabelRow = document.createElement('div');
  argsLabelRow.className = 'tool-section-label-row';

  const argsLabel = document.createElement('span');
  argsLabel.className = 'tool-section-label';
  argsLabel.textContent = 'Input';
  argsLabelRow.appendChild(argsLabel);

  if (argsJson) {
    const copyArgsBtn = document.createElement('button');
    copyArgsBtn.type = 'button';
    copyArgsBtn.className = 'btn-copy-tool-result';
    copyArgsBtn.title = 'Copy input';
    copyArgsBtn.textContent = 'Copy';
    copyArgsBtn.addEventListener('click', (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      copyToClipboard(argsJson, copyArgsBtn);
    });
    argsLabelRow.appendChild(copyArgsBtn);
  }

  const argsBody = document.createElement('div');
  argsBody.className = 'tool-card-args';
  populateToolArgs(argsBody, redactedArgs);

  const resultSection = document.createElement('div');
  resultSection.className = 'tool-card-result-section';
  resultSection.hidden = true;

  const resLabelRow = document.createElement('div');
  resLabelRow.className = 'tool-section-label-row';

  const resLabel = document.createElement('span');
  resLabel.className = 'tool-section-label tool-result-heading';
  resLabel.textContent = 'Output';

  const copyResBtn = document.createElement('button');
  copyResBtn.type = 'button';
  copyResBtn.className = 'btn-copy-tool-result';
  copyResBtn.title = 'Copy output';
  copyResBtn.textContent = 'Copy';
  copyResBtn.hidden = true;

  resLabelRow.appendChild(resLabel);
  resLabelRow.appendChild(copyResBtn);

  const errLine = document.createElement('div');
  errLine.className = 'tool-card-error-line';
  errLine.hidden = true;

  const pre = document.createElement('pre');
  pre.className = 'tool-card-result';
  const code = document.createElement('code');
  code.className = 'tool-card-result-code';
  pre.appendChild(code);

  resultSection.appendChild(resLabelRow);
  resultSection.appendChild(errLine);
  resultSection.appendChild(pre);

  detail.appendChild(argsLabelRow);
  detail.appendChild(argsBody);
  detail.appendChild(resultSection);

  card.appendChild(header);
  card.appendChild(detail);

  header.addEventListener('click', () => {
    const isOpen = card.classList.toggle('open');
    header.setAttribute('aria-expanded', String(isOpen));
  });

  return card;
}

function updateToolCardState(card, status, elapsedMs = null) {
  card.classList.remove('running', 'completed', 'ok', 'error', 'interrupted');
  const isError = status === 'error';
  const isInterrupted = status === 'interrupted';

  if (isError) {
    card.classList.add('error');
  } else if (isInterrupted) {
    card.classList.add('interrupted', 'error');
  } else if (status === 'running') {
    card.classList.add('running');
  } else {
    card.classList.add('completed', 'ok');
  }

  const dot = card.querySelector('.tool-status-dot');
  if (dot) {
    dot.className = isError || isInterrupted
      ? 'tool-status-dot error'
      : (status === 'running' ? 'tool-status-dot running' : 'tool-status-dot completed ok');
  }

  const stateEl = card.querySelector('.tool-card-state');
  if (stateEl) {
    stateEl.textContent = statusLabelFor(status);
  }

  const elapsedEl = card.querySelector('.tool-card-elapsed');
  if (elapsedEl) {
    elapsedEl.textContent = typeof elapsedMs === 'number' && Number.isFinite(elapsedMs)
      ? formatElapsed(elapsedMs)
      : '';
  }
}

function updateToolCardResult(card, output, status = 'completed', elapsedMs = null) {
  // Preserve owner's current .open state across completion
  updateToolCardState(card, status, elapsedMs);

  const isError = status === 'error';
  const headingEl = card.querySelector('.tool-result-heading');
  if (headingEl) {
    headingEl.textContent = isError ? 'Error Output' : 'Output';
  }

  const resultSec = card.querySelector('.tool-card-result-section');
  const errLine = card.querySelector('.tool-card-error-line');
  const codeEl = card.querySelector('.tool-card-result-code');
  const copyBtn = resultSec ? resultSec.querySelector('.btn-copy-tool-result') : null;

  const hasOutput = typeof output === 'string' && output.length > 0;

  if (resultSec) resultSec.hidden = false;
  if (errLine) {
    if (isError) {
      errLine.textContent = 'Tool execution failed.';
      errLine.hidden = false;
    } else {
      errLine.textContent = '';
      errLine.hidden = true;
    }
  }
  if (codeEl) codeEl.textContent = hasOutput ? output : '(no output)';

  if (copyBtn) {
    copyBtn.hidden = !hasOutput;
    copyBtn.onclick = hasOutput
      ? (e) => {
          if (e && e.stopPropagation) e.stopPropagation();
          copyToClipboard(output, copyBtn);
        }
      : null;
  }
}

function redactSensitiveText(str) {
  if (typeof str !== 'string' || !str) return '';
  return str.replace(SENSITIVE_VALUE_RE, '[redacted]');
}

function redactArgsObject(args) {
  if (!args || typeof args !== 'object') return {};
  const clean = {};
  for (const [k, v] of Object.entries(args)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      clean[k] = '[redacted]';
    } else if (typeof v === 'string') {
      clean[k] = redactSensitiveText(v);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      clean[k] = redactArgsObject(v);
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

/**
 * Extracts a safe, concise summary strictly from allowlisted keys (no arbitrary first-arg fallback).
 */
function extractToolSummary(args) {
  if (!args || typeof args !== 'object') return '';
  for (const key of SAFE_SUMMARY_KEYS) {
    if (SENSITIVE_KEY_RE.test(key)) continue;
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      const safe = redactSensitiveText(val.trim()).replace(/\s+/g, ' ');
      return safe.slice(0, 72);
    }
  }
  return '';
}

function formatToolArgsPlain(args) {
  if (!args || typeof args !== 'object' || Object.keys(args).length === 0) return '';
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return '';
  }
}

function populateToolArgs(container, args) {
  container.replaceChildren();
  if (!args || typeof args !== 'object' || Object.keys(args).length === 0) {
    const empty = document.createElement('span');
    empty.className = 'tool-args-empty';
    empty.textContent = 'No arguments';
    container.appendChild(empty);
    return;
  }

  for (const [k, v] of Object.entries(args)) {
    const row = document.createElement('div');
    row.className = 'tool-arg-row';

    const keyEl = document.createElement('span');
    keyEl.className = 'tool-arg-key';
    keyEl.textContent = `${k}:`;

    const valEl = document.createElement('span');
    valEl.className = 'tool-arg-val';
    valEl.textContent = typeof v === 'object' && v !== null ? JSON.stringify(v, null, 2) : String(v);

    row.appendChild(keyEl);
    row.appendChild(valEl);
    container.appendChild(row);
  }
}

function formatElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60000);
  const secs = Math.floor((ms % 60000) / 1000);
  return `${mins}m ${secs}s`;
}

// ── Self-Contained XSS-Safe Markdown Renderer ────────────────────────────────

export function renderMarkdown(markdownText) {
  if (markdownText == null || markdownText === '') return '';

  let text = String(markdownText).replace(/\r\n/g, '\n');

  // 1. Extract closed fenced code blocks first (placeholders use \x00 so _/* cannot corrupt them)
  const codeBlocks = [];
  text = text.replace(/```([a-zA-Z0-9_+#.-]*)[ \t]*\n([\s\S]*?)```/g, (_, lang, code) => {
    const token = `\x00CODEBLOCK${codeBlocks.length}\x00`;
    codeBlocks.push({ lang: (lang || 'text').trim() || 'text', code: code.replace(/\n$/, '') });
    return `\n\n${token}\n\n`;
  });

  // 1b. Handle trailing unclosed fenced code block safely (streaming or truncated input)
  text = text.replace(/```([a-zA-Z0-9_+#.-]*)[ \t]*\n([\s\S]*)$/, (_, lang, code) => {
    const token = `\x00CODEBLOCK${codeBlocks.length}\x00`;
    codeBlocks.push({ lang: (lang || 'text').trim() || 'text', code: code.replace(/\n$/, '') });
    return `\n\n${token}\n\n`;
  });

  // 2. Escape all HTML meta-characters globally to neutralize XSS (<script>, <iframe>, event attrs)
  text = escapeHtml(text);

  // 3. Extract inline code spans before inline emphasis (preserves underscores verbatim)
  const inlineCodes = [];
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const token = `\x00INLINECODE${inlineCodes.length}\x00`;
    inlineCodes.push(code);
    return token;
  });

  // 4. Extract link URLs before inline emphasis (preserves underscores in URLs verbatim)
  const linkUrls = [];
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const token = `\x00LINKURL${linkUrls.length}\x00`;
    linkUrls.push(url);
    return `[${label}](${token})`;
  });

  // 5. Extract GFM pipe tables into block placeholders
  const tables = [];
  text = text.replace(
    /(^\|.+\|\n\|[ \t:|-]+\|(?:\n\|.+\|)*)/gm,
    (block) => {
      const html = renderMarkdownTable(block);
      if (!html) return block;
      const token = `\x00MDTABLE${tables.length}\x00`;
      tables.push(html);
      return `\n\n${token}\n\n`;
    },
  );

  // 6. Headings (h1 - h4) & Horizontal Rules
  text = text.replace(/^####\s+(.*?)$/gm, '<h4>$1</h4>');
  text = text.replace(/^###\s+(.*?)$/gm, '<h3>$1</h3>');
  text = text.replace(/^##\s+(.*?)$/gm, '<h2>$1</h2>');
  text = text.replace(/^#\s+(.*?)$/gm, '<h1>$1</h1>');
  text = text.replace(/^(?:---|___|\*\*\*)[ \t]*$/gm, '<hr>');

  // 7. Blockquotes (note: '>' was escaped to '&gt;' in step 2)
  text = text.replace(/^&gt;\s?(.*?)$/gm, '<blockquote>$1</blockquote>');
  text = text.replace(/<\/blockquote>\n<blockquote>/g, '<br>');

  // 8. Inline emphasis (boundary-aware for underscores so snake_case prose isn't mangled)
  text = applyInlineFormatting(text);

  // 9. Lists (unordered & ordered)
  text = text.replace(/^[ \t]*[-*]\s+(.*)$/gm, '<ul><li>$1</li></ul>');
  text = text.replace(/<\/ul>\s*<ul>/g, '');
  text = text.replace(/^[ \t]*\d+\.\s+(.*)$/gm, '<ol><li>$1</li></ol>');
  text = text.replace(/<\/ol>\s*<ol>/g, '');

  // 10. Restore Markdown links with safe URL validation
  const restoreLinks = (str) =>
    str.replace(/\[([^\]]+)\]\(\x00LINKURL(\d+)\x00\)/g, (_, label, idx) => {
      const rawUrl = linkUrls[Number(idx)];
      const safeUrl = sanitizeUrl(rawUrl);
      if (!safeUrl) return label;
      const isHash = safeUrl.startsWith('#');
      const attrs = isHash ? '' : ' target="_blank" rel="noopener noreferrer"';
      return `<a href="${escapeHtml(safeUrl)}"${attrs}>${label}</a>`;
    });

  text = restoreLinks(text);

  // 11. Paragraph splitting
  const paragraphs = text.split(/\n{2,}/).map((para) => {
    const trimmed = para.trim();
    if (!trimmed) return '';
    if (/^<(h[1-4]|ul|ol|blockquote|hr)/.test(trimmed)) return trimmed;
    if (trimmed.startsWith('\x00CODEBLOCK') || trimmed.startsWith('\x00MDTABLE')) return trimmed;
    return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
  });
  text = paragraphs.filter(Boolean).join('\n');

  // 12. Restore tables (applying inline formatting & links to table cells)
  text = text.replace(/\x00MDTABLE(\d+)\x00/g, (_, idx) => {
    const tbl = tables[Number(idx)] || '';
    return restoreLinks(tbl);
  });

  // 13. Restore inline code spans
  text = text.replace(/\x00INLINECODE(\d+)\x00/g, (_, idx) => {
    const code = inlineCodes[Number(idx)] ?? '';
    return `<code class="inline-code">${code}</code>`;
  });

  // 14. Restore fenced code blocks with language badge & Copy button
  text = text.replace(/\x00CODEBLOCK(\d+)\x00/g, (_, idx) => {
    const item = codeBlocks[Number(idx)];
    if (!item) return '';
    const safeLang = escapeHtml(item.lang);
    return (
      `<div class="code-block-wrap">` +
      `<div class="code-block-header">` +
      `<span class="code-lang-badge">${safeLang}</span>` +
      `<button class="btn-copy-code" type="button" title="Copy code">Copy</button>` +
      `</div>` +
      `<pre class="code-block-pre"><code class="language-${safeLang}">${escapeHtml(item.code)}</code></pre>` +
      `</div>`
    );
  });

  return text.trim();
}

function applyInlineFormatting(str) {
  let out = str;
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^\w])__([^_\n]+)__(?=[^\w]|$)/g, '$1<strong>$2</strong>');
  out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  out = out.replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return out;
}

function renderMarkdownTable(block) {
  const lines = block.trim().split('\n');
  if (lines.length < 2) return '';
  const parseCells = (line) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());

  const headers = parseCells(lines[0]);
  const sep = parseCells(lines[1]);
  if (headers.length === 0 || sep.length === 0 || !sep.every((c) => /^:?-{2,}:?$/.test(c))) {
    return '';
  }

  const headHtml = headers.map((h) => `<th scope="col">${applyInlineFormatting(h)}</th>`).join('');
  const bodyRows = lines.slice(2).map((line) => {
    const cells = parseCells(line);
    const tds = headers
      .map((_, i) => `<td>${applyInlineFormatting(cells[i] || '')}</td>`)
      .join('');
    return `<tr>${tds}</tr>`;
  }).join('');

  return `<div class="md-table-wrap"><table class="md-table"><thead><tr>${headHtml}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
}

function attachCopyButtons(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return;
  const buttons = container.querySelectorAll('.btn-copy-code');
  buttons.forEach((btn) => {
    if (btn.hasAttribute('data-wired')) return;
    btn.setAttribute('data-wired', 'true');
    btn.onclick = (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      const wrap = typeof btn.closest === 'function' ? btn.closest('.code-block-wrap') : btn.parentElement?.parentElement;
      const code = wrap ? wrap.querySelector('code') : null;
      if (code) {
        copyToClipboard(code.textContent || '', btn);
      }
    };
  });
}

function formatUserText(text) {
  const t = String(text || '').trim();
  if (t.startsWith('/') && !t.includes('\n')) {
    return `<code class="inline-code">${escapeHtml(t)}</code>`;
  }
  let safe = escapeHtml(text);
  safe = safe.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  return safe.replace(/\n/g, '<br>');
}

function sanitizeUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const cleanUrl = url.trim().replace(/&amp;/g, '&');
  if (!cleanUrl) return null;
  if (cleanUrl.startsWith('#')) {
    return /^#[A-Za-z0-9_/-]+$/.test(cleanUrl) ? cleanUrl : null;
  }
  try {
    const base =
      typeof window !== 'undefined' && window && window.location && window.location.origin
        ? window.location.origin
        : 'http://localhost';
    const parsed = new URL(cleanUrl, base);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      if (cleanUrl.startsWith('/') || cleanUrl.startsWith('./')) {
        return cleanUrl;
      }
      return parsed.href;
    }
  } catch {
    if (cleanUrl.startsWith('/') || cleanUrl.startsWith('./')) return cleanUrl;
  }
  return null;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── Utilities & Export ───────────────────────────────────────────────────────

function formatTimestamp(ts) {
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

async function copyToClipboard(text, btnEl) {
  if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
    return;
  }
  try {
    await navigator.clipboard.writeText(String(text ?? ''));
    if (btnEl) {
      const original = btnEl.textContent;
      btnEl.textContent = 'Copied';
      btnEl.classList.add('copied');
      setTimeout(() => {
        btnEl.textContent = original;
        btnEl.classList.remove('copied');
      }, 1800);
    }
  } catch {
    /* clipboard denied */
  }
}

function notifyToast(message, kind = 'info') {
  if (toastCallback) {
    try {
      toastCallback(message, kind);
    } catch {
      /* ignore */
    }
  }
}

function autoResizeInput(input) {
  if (!input || !input.style) return;
  input.style.height = 'auto';
  const h = Number(input.scrollHeight) || 0;
  if (h > 0) {
    const vhCap =
      typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0
        ? Math.floor(window.innerHeight * 0.32)
        : 208;
    const cap = Math.max(80, Math.min(208, vhCap));
    input.style.height = `${Math.min(h, cap)}px`;
  }
}

function focusInputEnd(input) {
  if (!input) return;
  if (typeof input.focus === 'function') input.focus();
  if (typeof input.setSelectionRange === 'function') {
    const len = String(input.value || '').length;
    try {
      input.setSelectionRange(len, len);
    } catch {
      /* ignore */
    }
  }
}

// ── Autoscroll Logic ─────────────────────────────────────────────────────────

function handleMessagesScroll() {
  const container = getMessagesContainer();
  if (!container) return;

  const dist = container.scrollHeight - container.scrollTop - container.clientHeight;
  isUserScrolledUp = dist > SCROLL_THRESHOLD_PX;

  const btn = getScrollToBottomBtn();
  if (btn) {
    btn.classList.toggle('visible', isUserScrolledUp);
  }
}

export function scrollToBottom(force = false) {
  if (typeof document === 'undefined') return;
  const container = getMessagesContainer();
  if (!container) return;

  if (force) {
    scrollContainerToBottom(container);
  } else if (!isUserScrolledUp) {
    container.scrollTop = container.scrollHeight;
  }
}

function getMessagesContainer() {
  if (typeof document === 'undefined') return null;
  return document.getElementById('messages') || document.querySelector('.messages-container');
}

function getMessagesInner() {
  if (typeof document === 'undefined') return null;
  return document.getElementById('msgInner') || document.getElementById('messages') || document.querySelector('.messages-inner');
}

function getScrollToBottomBtn() {
  if (typeof document === 'undefined') return null;
  return document.getElementById('scrollToBottomBtn') || document.getElementById('btnScrollToBottom');
}

function hasRecentUserMessage(text) {
  const inner = getMessagesInner();
  if (!inner) return false;
  const rows = inner.querySelectorAll('.msg-row[data-role="user"]');
  if (rows.length === 0) return false;
  const last = rows[rows.length - 1];
  const raw = typeof last.__rawText === 'string' ? last.__rawText : (last.textContent || '');
  return raw.trim() === String(text || '').trim();
}

export function exportActiveChatMarkdown() {
  if (typeof document === 'undefined') return '';
  const inner = getMessagesInner();
  if (!inner) return '';
  const title = document.getElementById('activeSessionTitle')?.textContent?.trim() || 'Mochi Conversation';
  const rows = Array.from(inner.querySelectorAll('.msg-row'));
  const lines = [`# ${title}`, ''];
  for (const row of rows) {
    if (row.classList.contains('msg-error')) continue;
    const role = row.getAttribute('data-role') === 'user' ? 'You' : 'Mochi';
    const raw = typeof row.__rawText === 'string' && row.__rawText.trim()
      ? row.__rawText.trim()
      : (() => {
          const body = row.querySelector('.msg-body');
          return body ? String(body.innerText || body.textContent || '').trim() : '';
        })();
    if (!raw) continue;
    lines.push(`## ${role}`, '', raw, '');
  }
  return lines.join('\n');
}

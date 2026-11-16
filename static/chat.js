/**
 * static/chat.js - Mochi Web UI Chat, Live Streaming & Tool Cards Controller
 * 
 * Responsibilities:
 * 1. User message bubble rendering with HTML escaping and timestamps.
 * 2. Assistant prose rendering with live token streaming delta accumulation.
 * 3. Self-contained zero-dependency Markdown & Fenced Code renderer.
 * 4. Quiet metadata tool-call cards (.tool-card) with running/completed/error states.
 * 5. Collapsible tool card chevrons, argument formatting, and output copying.
 * 6. Autoscroll latching with user scroll-up lock detection (distance > 40px).
 * 7. Message form submission and send button state management.
 */

// ── State Variables ──────────────────────────────────────────────────────────

let activeSessionId = '';
let isResponding = false;
let isUserScrolledUp = false;
let streamingTurn = null; // { rowEl, bodyEl, contentEl, cursorEl, rawText }
const activeToolCards = new Map(); // id -> { cardEl, name, args, status }

let wsSendCallback = null;
let getActiveSessionIdCallback = null;
let fetchAuthCallback = null;

const SCROLL_THRESHOLD_PX = 40;

// ── Initialization ───────────────────────────────────────────────────────────

export function initChat(options = {}) {
  getActiveSessionIdCallback = options.getActiveSessionId || (() => activeSessionId);
  wsSendCallback = options.sendWsMessage || null;
  fetchAuthCallback = options.fetchWithAuth || window.fetch;

  const chatForm = document.getElementById('chatForm');
  const messageInput = document.getElementById('messageInput');
  const messagesContainer = getMessagesContainer();
  const scrollToBottomBtn = getScrollToBottomBtn();

  // Chat Form submission
  if (chatForm) {
    chatForm.addEventListener('submit', handleFormSubmit);
  }

  // Textarea Enter key handling & auto-resize
  if (messageInput) {
    messageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleFormSubmit(e);
      }
    });

    messageInput.addEventListener('input', () => {
      messageInput.style.height = 'auto';
      messageInput.style.height = Math.min(messageInput.scrollHeight, 200) + 'px';
      updateSendButtonState();
    });
  }

  // Autoscroll tracking on container
  if (messagesContainer) {
    messagesContainer.addEventListener('scroll', handleMessagesScroll, { passive: true });
  }

  // Floating scroll-to-bottom button
  if (scrollToBottomBtn) {
    scrollToBottomBtn.addEventListener('click', () => {
      isUserScrolledUp = false;
      scrollToBottom(true);
      scrollToBottomBtn.classList.remove('visible');
    });
  }
}

export function setActiveSession(sessionId) {
  activeSessionId = sessionId;
}

// ── Message Submission ───────────────────────────────────────────────────────

function handleFormSubmit(e) {
  if (e) e.preventDefault();
  const input = document.getElementById('messageInput');
  if (!input) return;

  const text = input.value.trim();
  if (!text || isResponding) return;

  const sessionId = getActiveSessionIdCallback ? getActiveSessionIdCallback() : activeSessionId;
  activeSessionId = sessionId;

  // 1. Immediately render user message
  appendUserMessage(text, Date.now());

  // 2. Clear input and reset height
  input.value = '';
  input.style.height = 'auto';
  updateSendButtonState();

  // 3. Set responding state
  setResponding(true);

  // 4. Send WebSocket payload
  if (wsSendCallback) {
    wsSendCallback({
      type: 'chat',
      sessionId: sessionId,
      text: text,
    });
  }

  // 5. Scroll to bottom
  scrollToBottom(true);
}

function updateSendButtonState() {
  const input = document.getElementById('messageInput');
  const btnSend = document.getElementById('btnSend');
  if (!btnSend) return;
  if (isResponding) {
    btnSend.disabled = true;
  } else {
    btnSend.disabled = !input || !input.value.trim();
  }
}

export function setResponding(responding) {
  isResponding = responding;
  const btnSend = document.getElementById('btnSend');
  const messageInput = document.getElementById('messageInput');

  if (btnSend) {
    btnSend.disabled = responding || (messageInput ? !messageInput.value.trim() : true);
  }
  if (messageInput) {
    messageInput.placeholder = responding
      ? 'Assistant is responding...'
      : 'Message Mochi... (Shift+Enter for newline)';
  }

  if (!responding) {
    finalizeStreamingTurn();
  }
}

// ── WebSocket Event Handlers ─────────────────────────────────────────────────

/**
 * Handles incoming streamed token deltas.
 */
export function handleStreamToken(sessionId, delta) {
  if (!delta) return;
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;

  hideEmptyState();

  if (!streamingTurn) {
    streamingTurn = createAssistantTurn();
  }

  streamingTurn.rawText += delta;
  renderAssistantContent(streamingTurn);

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

/**
 * Handles tool call start event from server.
 */
export function handleToolCall(event) {
  const { id, name, args, sessionId } = event;
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;

  hideEmptyState();

  const card = createToolCardElement(id, name, args || {}, 'running');
  activeToolCards.set(id, { cardEl: card, name, args, status: 'running' });

  const inner = getMessagesInner();
  if (inner) {
    inner.appendChild(card);
  }

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

/**
 * Handles tool result event from server.
 */
export function handleToolResult(event) {
  const { id, output, status, sessionId } = event;
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;

  const entry = activeToolCards.get(id);
  const finalStatus = status === 'error' ? 'error' : 'completed';

  if (entry) {
    updateToolCardResult(entry.cardEl, output || '', finalStatus);
    entry.status = finalStatus;
  } else {
    // If tool_call was missed or arrived late, create completed card
    const card = createToolCardElement(id, event.name || 'tool', {}, finalStatus);
    updateToolCardResult(card, output || '', finalStatus);
    activeToolCards.set(id, { cardEl: card, name: event.name, args: {}, status: finalStatus });
    const inner = getMessagesInner();
    if (inner) inner.appendChild(card);
  }

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

/**
 * Handles complete message arrival.
 */
export function handleMessage(msg) {
  const { role, text, sessionId } = msg;
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;

  hideEmptyState();

  if (role === 'user') {
    if (!hasRecentUserMessage(text)) {
      appendUserMessage(text, Date.now());
    }
  } else if (role === 'assistant') {
    if (streamingTurn) {
      streamingTurn.rawText = text;
      renderAssistantContent(streamingTurn);
      finalizeStreamingTurn();
    } else {
      appendAssistantMessage(text, Date.now());
    }
    setResponding(false);
  }

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

// ── Transcript Loading & Switching ───────────────────────────────────────────

/**
 * Clears current transcript and loads messages from history for a session.
 */
export async function loadSessionMessages(sessionId) {
  activeSessionId = sessionId;
  clearMessages();

  if (!fetchAuthCallback) return;

  try {
    const res = await fetchAuthCallback('/messages');
    if (!res.ok) return;
    const entries = await res.json();
    if (!Array.isArray(entries) || entries.length === 0) {
      showEmptyState();
      return;
    }

    hideEmptyState();

    for (const entry of entries) {
      if (entry.role === 'user') {
        appendUserMessage(entry.text);
      } else if (entry.role === 'assistant') {
        appendAssistantMessage(entry.text);
      }
    }
    scrollToBottom(true);
  } catch (err) {
    console.error('[chat] Failed to load messages:', err);
  }
}

export function clearMessages() {
  const inner = getMessagesInner();
  if (inner) {
    // Preserve emptyState element if present
    const emptyState = document.getElementById('emptyState');
    inner.replaceChildren();
    if (emptyState) {
      inner.appendChild(emptyState);
      emptyState.style.display = 'flex';
    }
  }
  activeToolCards.clear();
  streamingTurn = null;
  setResponding(false);
  updateSendButtonState();
}

// ── Empty State Helpers ──────────────────────────────────────────────────────

function hideEmptyState() {
  const emptyState = document.getElementById('emptyState');
  if (emptyState) emptyState.style.display = 'none';
}

function showEmptyState() {
  const emptyState = document.getElementById('emptyState');
  if (emptyState) emptyState.style.display = 'flex';
}

// ── DOM Message Builders ─────────────────────────────────────────────────────

function appendUserMessage(text, timestamp = Date.now()) {
  hideEmptyState();
  const inner = getMessagesInner();
  if (!inner) return;

  const row = document.createElement('div');
  row.className = 'msg-row';
  row.setAttribute('data-role', 'user');

  const body = document.createElement('div');
  body.className = 'msg-body user-bubble';
  body.innerHTML = formatUserText(text);

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = formatTimestamp(timestamp);

  row.appendChild(body);
  row.appendChild(meta);
  inner.appendChild(row);

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

function appendAssistantMessage(text, timestamp = Date.now()) {
  hideEmptyState();
  const inner = getMessagesInner();
  if (!inner) return;

  const row = document.createElement('div');
  row.className = 'msg-row';
  row.setAttribute('data-role', 'assistant');

  const body = document.createElement('div');
  body.className = 'msg-body assistant-body';
  body.innerHTML = renderMarkdown(text);

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = formatTimestamp(timestamp);

  row.appendChild(body);
  row.appendChild(meta);
  inner.appendChild(row);

  attachCopyButtons(body);

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

function createAssistantTurn() {
  const inner = getMessagesInner();
  const row = document.createElement('div');
  row.className = 'msg-row streaming';
  row.setAttribute('data-role', 'assistant');

  const body = document.createElement('div');
  body.className = 'msg-body assistant-body';

  row.appendChild(body);
  if (inner) inner.appendChild(row);

  return {
    rowEl: row,
    bodyEl: body,
    rawText: '',
  };
}

function renderAssistantContent(turn) {
  turn.bodyEl.innerHTML = renderMarkdown(turn.rawText);
  attachCopyButtons(turn.bodyEl);
}

function finalizeStreamingTurn() {
  if (!streamingTurn) return;
  if (streamingTurn.rowEl) {
    streamingTurn.rowEl.classList.remove('streaming');
    // Add meta timestamp
    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = formatTimestamp(Date.now());
    streamingTurn.rowEl.appendChild(meta);
  }
  streamingTurn = null;
}

// ── Tool-Call Cards Component ────────────────────────────────────────────────

function createToolCardElement(id, name, args, status = 'running') {
  const card = document.createElement('div');
  card.className = `tool-card ${status}`;
  card.id = `tool-${id}`;
  card.setAttribute('data-tool-id', id);

  const summary = extractToolSummary(name, args);

  card.innerHTML = `
    <div class="tool-card-header" role="button" tabindex="0" aria-expanded="false" title="Click to toggle details">
      <span class="tool-status-dot ${status}"></span>
      <span class="tool-card-verb">${escapeHtml(name)}</span>
      <span class="tool-card-title">${escapeHtml(summary)}</span>
      <span class="tool-card-chevron">&#9656;</span>
    </div>
    <div class="tool-card-detail">
      <div class="tool-section-label">Arguments</div>
      <div class="tool-card-args">${formatToolArgs(args)}</div>
      <div class="tool-card-result-section" style="display: none; margin-top: 8px;">
        <div class="tool-section-label-row">
          <span class="tool-section-label">Output</span>
          <button class="btn-copy-tool-result" type="button" title="Copy output">Copy</button>
        </div>
        <pre class="tool-card-result"><code class="tool-card-result-code"></code></pre>
      </div>
    </div>
  `;

  const header = card.querySelector('.tool-card-header');
  if (header) {
    const toggle = () => {
      const isOpen = card.classList.toggle('open');
      header.setAttribute('aria-expanded', String(isOpen));
    };
    header.addEventListener('click', toggle);
    header.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
  }

  return card;
}

function updateToolCardResult(card, output, status = 'completed') {
  card.classList.remove('running', 'completed', 'error');
  card.classList.add(status);

  const dot = card.querySelector('.tool-status-dot');
  if (dot) {
    dot.className = `tool-status-dot ${status}`;
  }

  const resultSec = card.querySelector('.tool-card-result-section');
  const codeEl = card.querySelector('.tool-card-result-code');
  const copyBtn = card.querySelector('.btn-copy-tool-result');

  if (resultSec) resultSec.style.display = 'block';
  if (codeEl) codeEl.textContent = output;

  if (copyBtn) {
    copyBtn.onclick = (e) => {
      e.stopPropagation();
      copyToClipboard(output, copyBtn);
    };
  }
}

function extractToolSummary(name, args) {
  if (!args || typeof args !== 'object') return '';
  if (typeof args.path === 'string') return args.path;
  if (typeof args.command === 'string') return args.command;
  if (typeof args.cmd === 'string') return args.cmd;
  if (typeof args.query === 'string') return args.query;
  if (typeof args.url === 'string') return args.url;
  if (typeof args.text === 'string') return args.text.slice(0, 60);

  const keys = Object.keys(args);
  if (keys.length > 0) {
    const val = args[keys[0]];
    const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
    return `${keys[0]}: ${str}`.slice(0, 60);
  }
  return '';
}

function formatToolArgs(args) {
  if (!args || typeof args !== 'object' || Object.keys(args).length === 0) {
    return '<span class="tool-args-empty">None</span>';
  }

  return Object.entries(args).map(([k, v]) => {
    const displayVal = typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v);
    return `
      <div class="tool-arg-row">
        <span class="tool-arg-key">${escapeHtml(k)}:</span>
        <span class="tool-arg-val">${escapeHtml(displayVal)}</span>
      </div>
    `;
  }).join('');
}

// ── Self-Contained Markdown Renderer ─────────────────────────────────────────

export function renderMarkdown(markdownText) {
  if (!markdownText) return '';

  let text = String(markdownText).replace(/\r\n/g, '\n');

  // 1. Extract fenced code blocks first to protect against HTML and markdown parsing.
  // Uses safe delimiters without underscores or asterisks to prevent regex collision.
  const codeBlocks = [];
  const fenceRegex = /```([a-zA-Z0-9_+#.-]*)\n([\s\S]*?)```/g;
  text = text.replace(fenceRegex, (_, lang, code) => {
    const token = `\x00CODEBLOCK${codeBlocks.length}\x00`;
    codeBlocks.push({ lang: lang || 'text', code: code.replace(/\n$/, '') });
    return `\n\n${token}\n\n`;
  });

  // 2. Escape raw HTML entities to strictly prevent XSS
  text = escapeHtml(text);

  // 3. Extract inline code using safe non-colliding placeholder tokens before bold/italic replacements
  const inlineCodes = [];
  text = text.replace(/`([^`]+)`/g, (_, code) => {
    const token = `\x00INLINECODE${inlineCodes.length}\x00`;
    inlineCodes.push(code);
    return token;
  });

  // 4. Protect markdown link URLs before bold/italic to prevent underscore corruption
  const linkUrls = [];
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
    const token = `\x00LINKURL${linkUrls.length}\x00`;
    linkUrls.push(url);
    return `[${label}](${token})`;
  });

  // 5. Headers (# h1 .. #### h4)
  text = text.replace(/^#### (.*?)$/gm, '<h4>$1</h4>');
  text = text.replace(/^### (.*?)$/gm, '<h3>$1</h3>');
  text = text.replace(/^## (.*?)$/gm, '<h2>$1</h2>');
  text = text.replace(/^# (.*?)$/gm, '<h1>$1</h1>');

  // 6. Blockquotes
  text = text.replace(/^> (.*?)$/gm, '<blockquote>$1</blockquote>');

  // 7. Bold & Italic
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  text = text.replace(/_([^_]+)_/g, '<em>$1</em>');

  // 8. Unordered lists
  text = text.replace(/^\s*[-*]\s+(.*)$/gm, '<ul><li>$1</li></ul>');
  text = text.replace(/<\/ul>\s*<ul>/g, ''); // merge adjacent lists

  // 9. Ordered lists
  text = text.replace(/^\s*\d+\.\s+(.*)$/gm, '<ol><li>$1</li></ol>');
  text = text.replace(/<\/ol>\s*<ol>/g, '');

  // 10. Restore links [text](url) with safe URL validation
  text = text.replace(/\[([^\]]+)\]\(\x00LINKURL(\d+)\x00\)/g, (_, label, idx) => {
    const rawUrl = linkUrls[Number(idx)];
    const safeUrl = sanitizeUrl(rawUrl);
    if (!safeUrl) return label;
    return `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  // 11. Paragraphs & line breaks
  const paragraphs = text.split(/\n{2,}/).map(para => {
    const trimmed = para.trim();
    if (!trimmed) return '';
    if (/^<(h[1-4]|ul|ol|blockquote)/.test(trimmed)) return trimmed;
    if (trimmed.startsWith('\x00CODEBLOCK')) return trimmed;
    return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
  });
  text = paragraphs.filter(Boolean).join('\n');

  // 12. Restore inline code
  text = text.replace(/\x00INLINECODE(\d+)\x00/g, (_, idx) => {
    const code = inlineCodes[Number(idx)];
    return `<code class="inline-code">${code}</code>`;
  });

  // 13. Restore code blocks with headers & copy buttons
  text = text.replace(/\x00CODEBLOCK(\d+)\x00/g, (_, idx) => {
    const item = codeBlocks[Number(idx)];
    if (!item) return '';
    return `
      <div class="code-block-wrap">
        <div class="code-block-header">
          <span class="code-lang-badge">${escapeHtml(item.lang)}</span>
          <button class="btn-copy-code" type="button" title="Copy code">Copy</button>
        </div>
        <pre class="code-block-pre"><code class="language-${escapeHtml(item.lang)}">${escapeHtml(item.code)}</code></pre>
      </div>
    `;
  });

  return text.trim();
}

function attachCopyButtons(container) {
  if (!container) return;
  const buttons = container.querySelectorAll('.btn-copy-code');
  buttons.forEach(btn => {
    if (btn.hasAttribute('data-wired')) return;
    btn.setAttribute('data-wired', 'true');
    btn.onclick = (e) => {
      e.stopPropagation();
      const code = btn.closest('.code-block-wrap')?.querySelector('code');
      if (code) {
        copyToClipboard(code.textContent, btn);
      }
    };
  });
}

function formatUserText(text) {
  let safe = escapeHtml(text);
  // Auto-link URLs
  safe = safe.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  return safe.replace(/\n/g, '<br>');
}

function sanitizeUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const cleanUrl = url.trim().replace(/&amp;/g, '&');
  try {
    const base = typeof window !== 'undefined' && window && window.location && window.location.origin
      ? window.location.origin
      : 'http://localhost';
    const parsed = new URL(cleanUrl, base);
    if (['http:', 'https:'].includes(parsed.protocol)) {
      if (cleanUrl.startsWith('/') || cleanUrl.startsWith('./') || cleanUrl.startsWith('#')) {
        return cleanUrl;
      }
      return parsed.href;
    }
  } catch {
    if (cleanUrl.startsWith('/') || cleanUrl.startsWith('./') || cleanUrl.startsWith('#')) return cleanUrl;
  }
  return null;
}

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTimestamp(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

async function copyToClipboard(text, btnEl) {
  try {
    await navigator.clipboard.writeText(text);
    if (btnEl) {
      const original = btnEl.textContent;
      btnEl.textContent = 'Copied!';
      btnEl.classList.add('copied');
      setTimeout(() => {
        btnEl.textContent = original;
        btnEl.classList.remove('copied');
      }, 2000);
    }
  } catch (err) {
    console.warn('[chat] Clipboard write failed:', err);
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
    if (isUserScrolledUp) {
      btn.classList.add('visible');
    } else {
      btn.classList.remove('visible');
    }
  }
}

export function scrollToBottom(force = false) {
  const container = getMessagesContainer();
  if (!container) return;

  if (force || !isUserScrolledUp) {
    container.scrollTop = container.scrollHeight;
  }
}

function getMessagesContainer() {
  return document.getElementById('messages') || document.querySelector('.messages-container');
}

function getMessagesInner() {
  return document.getElementById('msgInner') || document.getElementById('messages') || document.querySelector('.messages-inner');
}

function getScrollToBottomBtn() {
  return document.getElementById('scrollToBottomBtn') || document.getElementById('btnScrollToBottom');
}

function hasRecentUserMessage(text) {
  const inner = getMessagesInner();
  if (!inner) return false;
  const rows = inner.querySelectorAll('.msg-row[data-role="user"]');
  if (rows.length === 0) return false;
  const last = rows[rows.length - 1];
  return last.textContent.trim().includes(text.trim());
}

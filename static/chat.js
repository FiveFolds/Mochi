/**
 * static/chat.js - Mochi Web UI Chat, Live Streaming, Slash Commands & Tool Cards Controller
 *
 * Responsibilities:
 * 1. User message bubble rendering with HTML escaping, timestamps, and edit/copy actions.
 * 2. Assistant prose rendering with live token streaming delta accumulation & copy/regenerate actions.
 * 3. Self-contained zero-dependency Markdown & Fenced Code renderer.
 * 4. Quiet metadata tool-call cards (.tool-card) with running/completed/error states.
 * 5. Collapsible tool card chevrons, argument formatting, and output copying.
 * 6. Autoscroll latching with user scroll-up lock detection (distance > 40px).
 * 7. Open WebUI style `/` slash commands menu, `#` workspace file insertion, and welcome prompt chips.
 */

import { icon } from './icons.js';
import { animateMessage } from './motion.js';

// ── State Variables ──────────────────────────────────────────────────────────

let activeSessionId = '';
let isResponding = false;
let isUserScrolledUp = false;
let streamingTurn = null; // { rowEl, bodyEl, contentEl, cursorEl, rawText }
const activeToolCards = new Map(); // id -> { cardEl, name, args, status }
let lastUserPrompt = '';

let wsSendCallback = null;
let getActiveSessionIdCallback = null;
let fetchAuthCallback = null;

const SCROLL_THRESHOLD_PX = 40;

const SLASH_COMMANDS = [
  { cmd: '/memories', desc: 'List stored owner facts and learned lessons' },
  { cmd: '/memories edit F1 ', desc: 'Rewrite a stored fact or lesson by reference ID' },
  { cmd: '/memories forget F1', desc: 'Remove a stored fact or lesson by reference ID' },
  { cmd: '/new', desc: 'Start a fresh conversation session' },
  { cmd: '/resume', desc: 'Resume a previous conversation session' },
  { cmd: '/confirm', desc: 'Confirm a pending action approval' },
  { cmd: '/sessions', desc: 'List available chat sessions' },
  { cmd: '/sandbox', desc: 'Open Sandbox Control dashboard' },
  { cmd: '/plugins', desc: 'Open Plugins & Store dashboard' },
  { cmd: '/setup', desc: 'Open Setup Wizard' },
  { cmd: '/clear', desc: 'Clear current conversation view' },
];

// ── Initialization ───────────────────────────────────────────────────────────

export function initChat(options = {}) {
  getActiveSessionIdCallback = options.getActiveSessionId || (() => activeSessionId);
  wsSendCallback = options.sendWsMessage || null;
  fetchAuthCallback = options.fetchWithAuth || window.fetch;

  const chatForm = document.getElementById('chatForm');
  const messageInput = document.getElementById('messageInput');
  const messagesContainer = getMessagesContainer();
  const scrollToBottomBtn = getScrollToBottomBtn();
  const slashMenu = document.getElementById('slashMenu');
  const btnSlashTrigger = document.getElementById('btnSlashTrigger');
  const btnAttachFile = document.getElementById('btnAttachWorkspaceFile');
  const suggestions = document.getElementById('emptySuggestions');

  // Chat Form submission
  if (chatForm) {
    chatForm.addEventListener('submit', handleFormSubmit);
  }

  // Welcome suggestion chips
  if (suggestions) {
    suggestions.querySelectorAll('.suggestion-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const prompt = chip.getAttribute('data-prompt');
        if (!prompt || !messageInput) return;
        messageInput.value = prompt;
        messageInput.focus();
        updateSendButtonState();
        handleFormSubmit();
      });
    });
  }

  // Slash command trigger button
  if (btnSlashTrigger && messageInput) {
    btnSlashTrigger.addEventListener('click', () => {
      if (!messageInput.value.startsWith('/')) {
        messageInput.value = '/';
      }
      messageInput.focus();
      updateSlashMenu(messageInput.value);
      updateSendButtonState();
    });
  }

  // Workspace file reference button (#)
  if (btnAttachFile && messageInput) {
    btnAttachFile.addEventListener('click', () => {
      const previewPath = document.getElementById('previewFilePath');
      const pathTitle = previewPath && previewPath.getAttribute('title') ? previewPath.getAttribute('title') : 'README.md';
      const insertion = `#${pathTitle} `;
      messageInput.value = (messageInput.value ? messageInput.value + ' ' : '') + insertion;
      messageInput.focus();
      updateSendButtonState();
    });
  }

  // Textarea Enter key handling & auto-resize
  if (messageInput) {
    messageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && slashMenu && !slashMenu.hidden) {
        slashMenu.hidden = true;
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (slashMenu && !slashMenu.hidden) {
          slashMenu.hidden = true;
        }
        handleFormSubmit(e);
      }
    });

    messageInput.addEventListener('input', () => {
      messageInput.style.height = 'auto';
      messageInput.style.height = Math.min(messageInput.scrollHeight, 200) + 'px';
      updateSendButtonState();
      updateSlashMenu(messageInput.value);
      const hint = document.querySelector('.composer-hint');
      if (hint) {
        const len = messageInput.value.length;
        hint.textContent = len > 200 ? `${len} chars · Shift + Enter for new line` : 'Shift + Enter for new line';
      }
    });
  }

  // Inline quick slash-command hint bar inside composer
  const composerWrap = document.getElementById('composerWrap');
  if (composerWrap && messageInput && !document.getElementById('chatSlashHints')) {
    const hintsBar = document.createElement('div');
    hintsBar.id = 'chatSlashHints';
    hintsBar.className = 'chat-slash-hints';
    hintsBar.setAttribute('aria-label', 'Quick slash commands');
    const quickCmds = [
      { cmd: '/new', title: 'Start a fresh session' },
      { cmd: '/resume', title: 'Resume a previous session' },
      { cmd: '/memories', title: 'List stored memories' },
      { cmd: '/confirm', title: 'Approve a pending action' },
    ];
    for (const q of quickCmds) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chat-slash-chip';
      chip.title = q.title;
      chip.textContent = q.cmd;
      chip.addEventListener('click', () => {
        messageInput.value = q.cmd;
        messageInput.focus();
        updateSendButtonState();
        updateSlashMenu(q.cmd);
      });
      hintsBar.appendChild(chip);
    }
    composerWrap.insertBefore(hintsBar, chatForm || composerWrap.firstChild);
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

function updateSlashMenu(val) {
  const slashMenu = document.getElementById('slashMenu');
  const messageInput = document.getElementById('messageInput');
  if (!slashMenu || !messageInput) return;

  const trimmed = String(val || '').trimStart();
  if (!trimmed.startsWith('/') || trimmed.includes('\n')) {
    slashMenu.hidden = true;
    return;
  }

  const query = trimmed.toLowerCase();
  const matches = SLASH_COMMANDS.filter((c) => c.cmd.toLowerCase().startsWith(query) || c.desc.toLowerCase().includes(query.slice(1)));
  if (!matches.length) {
    slashMenu.hidden = true;
    return;
  }

  slashMenu.replaceChildren();
  for (const item of matches) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'slash-menu-item';
    btn.setAttribute('role', 'option');

    const cmdSpan = document.createElement('code');
    cmdSpan.className = 'slash-cmd-name';
    cmdSpan.textContent = item.cmd;

    const descSpan = document.createElement('span');
    descSpan.className = 'slash-cmd-desc';
    descSpan.textContent = item.desc;

    btn.appendChild(cmdSpan);
    btn.appendChild(descSpan);
    btn.addEventListener('click', () => {
      messageInput.value = item.cmd;
      slashMenu.hidden = true;
      messageInput.focus();
      updateSendButtonState();
    });
    slashMenu.appendChild(btn);
  }
  slashMenu.hidden = false;
}

export function setActiveSession(sessionId) {
  activeSessionId = sessionId;
}

// ── Message Submission ───────────────────────────────────────────────────────

function handleFormSubmit(e) {
  if (e && e.preventDefault) e.preventDefault();
  const input = document.getElementById('messageInput');
  if (!input) return;

  const text = input.value.trim();
  if (!text || isResponding) return;

  if (text === '/clear') {
    input.value = '';
    clearMessages();
    return;
  }
  if (text === '/sandbox') {
    input.value = '';
    window.location.hash = '#sandbox';
    return;
  }
  if (text === '/plugins') {
    input.value = '';
    window.location.hash = '#plugins';
    return;
  }
  if (text === '/setup') {
    input.value = '';
    window.location.hash = '#setup';
    return;
  }

  submitPromptText(text);
  input.value = '';
  input.style.height = 'auto';
  const slashMenu = document.getElementById('slashMenu');
  if (slashMenu) slashMenu.hidden = true;
  updateSendButtonState();
}

export function submitPromptText(text) {
  if (!text || isResponding) return;
  lastUserPrompt = text;
  const sessionId = getActiveSessionIdCallback ? getActiveSessionIdCallback() : activeSessionId;
  activeSessionId = sessionId;

  // 1. Immediately render user message
  appendUserMessage(text, Date.now());

  if (text.trim() === '/memories' && fetchAuthCallback) {
    setResponding(true);
    fetchAuthCallback('/api/memories')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data || typeof document === 'undefined') return;
        const c = data.counts || {};
        const lines = [
          `### Mochi Memory Store Summary (\`${data.owner || 'owner'}\`)`,
          `- **Owner Facts**: ${c.facts ?? 0}  |  **Learned Lessons**: ${c.lessons ?? 0}  |  **Self-Corrections**: ${c.selfLessons ?? 0}  |  **Procedures**: ${c.procedures ?? 0}  |  **Habits**: ${c.habits ?? 0}`,
        ];
        if (Array.isArray(data.facts) && data.facts.length > 0) {
          lines.push('', '**Recent Facts:**');
          for (const f of data.facts.slice(0, 8)) {
            lines.push(`- ${f.text}`);
          }
        }
        if (Array.isArray(data.lessons) && data.lessons.length > 0) {
          lines.push('', '**Learned Lessons:**');
          for (const l of data.lessons.slice(0, 8)) {
            lines.push(`- \`[${l.kind}]\` ${l.text}`);
          }
        }
        if (Array.isArray(data.selfLessons) && data.selfLessons.length > 0) {
          lines.push('', '**Self-Correction Rules:**');
          for (const s of data.selfLessons.slice(0, 6)) {
            lines.push(`- \`[${s.kind}]\` ${s.text}`);
          }
        }
        if ((c.total ?? 0) === 0 && data.diagnostics?.webTransportNote) {
          lines.push('', `> **Why are memories empty?** ${data.diagnostics.webTransportNote}`);
        }
        lines.push('', 'Open the **[Memories](#memories)** dashboard tab in the sidebar to add, edit, import, export, or browse Hindsight knowledge pages.');
        appendAssistantMessage(lines.join('\n'), Date.now());
      })
      .catch(() => {})
      .finally(() => setResponding(false));
    scrollToBottom(true);
    return;
  }

  // 2. Set responding state
  setResponding(true);

  // 3. Send WebSocket payload (FIND-074: never freeze composer if WS isn't open)
  if (wsSendCallback) {
    const sent = wsSendCallback({
      type: 'chat',
      sessionId: sessionId,
      text: text,
    });
    if (sent === false) {
      setResponding(false);
    }
  } else {
    setResponding(false);
  }

  // 4. Scroll to bottom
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
      : 'Message Mochi… (Type / for commands, Shift+Enter for new line)';
  }

  if (!responding) {
    finalizeStreamingTurn();
  }
}

// ── WebSocket Event Handlers ─────────────────────────────────────────────────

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

export function handleToolResult(event) {
  const { id, output, status, sessionId } = event;
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;

  const entry = activeToolCards.get(id);
  const finalStatus = status === 'error' ? 'error' : 'completed';

  if (entry) {
    updateToolCardResult(entry.cardEl, output || '', finalStatus);
    entry.status = finalStatus;
  } else {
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

export function handleMessage(msg) {
  const { role, text, sessionId } = msg;
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;

  hideEmptyState();

  if (role === 'user') {
    lastUserPrompt = text;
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
        lastUserPrompt = entry.text;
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
  if (typeof document === 'undefined') return;
  const inner = getMessagesInner();
  if (inner) {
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

// ── DOM Message Builders (with Open WebUI Action Bar) ────────────────────────

function createMessageActionBar(role, rawText) {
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
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'msg-action-btn';
    editBtn.title = 'Edit message in composer';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => {
      const input = document.getElementById('messageInput');
      if (input) {
        input.value = rawText;
        input.focus();
        updateSendButtonState();
      }
    });
    bar.appendChild(editBtn);
  } else {
    const regenBtn = document.createElement('button');
    regenBtn.type = 'button';
    regenBtn.className = 'msg-action-btn';
    regenBtn.title = 'Regenerate response';
    regenBtn.textContent = 'Regenerate';
    regenBtn.addEventListener('click', () => {
      if (lastUserPrompt && !isResponding) {
        submitPromptText(lastUserPrompt);
      }
    });
    bar.appendChild(regenBtn);
  }

  return bar;
}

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

  const footer = document.createElement('div');
  footer.className = 'msg-footer-row';

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = formatTimestamp(timestamp);

  footer.appendChild(meta);
  footer.appendChild(createMessageActionBar('user', text));

  row.appendChild(body);
  row.appendChild(footer);
  inner.appendChild(row);
  animateMessage(row);

  if (!isUserScrolledUp) {
    scrollToBottom(false);
  }
}

function buildAssistantRow(streaming) {
  const row = document.createElement('div');
  row.className = 'msg-row' + (streaming ? ' streaming' : '');
  row.setAttribute('data-role', 'assistant');
  const turn = document.createElement('div');
  turn.className = 'msg-assistant-turn';
  const avatar = document.createElement('div');
  avatar.className = 'msg-assistant-avatar';
  const ic = icon('neurology', 15);
  if (ic) avatar.appendChild(ic);
  const col = document.createElement('div');
  col.className = 'msg-assistant-col';
  const body = document.createElement('div');
  body.className = 'msg-body assistant-body msg-assistant-card';
  col.appendChild(body);
  turn.appendChild(avatar);
  turn.appendChild(col);
  row.appendChild(turn);
  return { row, col, body };
}

const ERROR_RE = /something broke on my end|could you try again\?/i;

function fillAssistantBody(body, text) {
  if (ERROR_RE.test(text)) {
    const box = document.createElement('div');
    box.className = 'msg-error-box';
    const ei = icon('error_outline', 18, 'msg-error-icon');
    if (ei) box.appendChild(ei);
    const content = document.createElement('div');
    const prose = document.createElement('div');
    prose.innerHTML = renderMarkdown(text);
    const actions = document.createElement('div');
    actions.className = 'msg-error-actions';
    const mk = (label, ic2, fn, muted) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'dp-action-link';
      if (muted) b.style.color = 'var(--on-surface-variant)';
      const i2 = icon(ic2, 14);
      if (i2) b.appendChild(i2);
      const sp = document.createElement('span');
      sp.textContent = label;
      b.appendChild(sp);
      b.addEventListener('click', fn);
      return b;
    };
    actions.appendChild(mk('Retry', 'refresh', () => { if (lastUserPrompt && !isResponding) submitPromptText(lastUserPrompt); }, false));
    actions.appendChild(mk('View Logs', 'receipt_long', () => { window.location.hash = '#logs'; }, true));
    content.appendChild(prose);
    content.appendChild(actions);
    box.appendChild(content);
    body.replaceChildren(box);
  } else {
    body.innerHTML = renderMarkdown(text);
  }
}

function appendAssistantMessage(text, timestamp = Date.now()) {
  hideEmptyState();
  const inner = getMessagesInner();
  if (!inner) return;

  const { row, col, body } = buildAssistantRow(false);
  fillAssistantBody(body, text);

  const footer = document.createElement('div');
  footer.className = 'msg-footer-row';
  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = formatTimestamp(timestamp);
  footer.appendChild(meta);
  footer.appendChild(createMessageActionBar('assistant', text));
  col.appendChild(footer);
  inner.appendChild(row);
  animateMessage(row);

  attachCopyButtons(body);
  if (!isUserScrolledUp) scrollToBottom(false);
}

function createAssistantTurn() {
  const inner = getMessagesInner();
  const { row, col, body } = buildAssistantRow(true);
  if (inner) {
    inner.appendChild(row);
    animateMessage(row);
  }
  return { rowEl: row, colEl: col, bodyEl: body, rawText: '' };
}

function renderAssistantContent(turn) {
  turn.bodyEl.innerHTML = renderMarkdown(turn.rawText);
  attachCopyButtons(turn.bodyEl);
}

function finalizeStreamingTurn() {
  if (!streamingTurn) return;
  if (streamingTurn.rowEl) {
    streamingTurn.rowEl.classList.remove('streaming');
    const footer = document.createElement('div');
    footer.className = 'msg-footer-row';
    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = formatTimestamp(Date.now());
    footer.appendChild(meta);
    footer.appendChild(createMessageActionBar('assistant', streamingTurn.rawText));
    (streamingTurn.colEl || streamingTurn.rowEl).appendChild(footer);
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

  return Object.entries(args)
    .map(([k, v]) => {
      const displayVal = typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v);
      return `
      <div class="tool-arg-row">
        <span class="tool-arg-key">${escapeHtml(k)}:</span>
        <span class="tool-arg-val">${escapeHtml(displayVal)}</span>
      </div>
    `;
    })
    .join('');
}

// ── Self-Contained Markdown Renderer ─────────────────────────────────────────

export function renderMarkdown(markdownText) {
  if (!markdownText) return '';

  let text = String(markdownText).replace(/\r\n/g, '\n');

  const codeBlocks = [];
  const fenceRegex = /```([a-zA-Z0-9_+#.-]*)\n([\s\S]*?)```/g;
  text = text.replace(fenceRegex, (_, lang, code) => {
    const token = `\x00CODEBLOCK${codeBlocks.length}\x00`;
    codeBlocks.push({ lang: lang || 'text', code: code.replace(/\n$/, '') });
    return `\n\n${token}\n\n`;
  });

  text = escapeHtml(text);

  const inlineCodes = [];
  text = text.replace(/`([^`]+)`/g, (_, code) => {
    const token = `\x00INLINECODE${inlineCodes.length}\x00`;
    inlineCodes.push(code);
    return token;
  });

  const linkUrls = [];
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
    const token = `\x00LINKURL${linkUrls.length}\x00`;
    linkUrls.push(url);
    return `[${label}](${token})`;
  });

  text = text.replace(/^#### (.*?)$/gm, '<h4>$1</h4>');
  text = text.replace(/^### (.*?)$/gm, '<h3>$1</h3>');
  text = text.replace(/^## (.*?)$/gm, '<h2>$1</h2>');
  text = text.replace(/^# (.*?)$/gm, '<h1>$1</h1>');

  text = text.replace(/^> (.*?)$/gm, '<blockquote>$1</blockquote>');

  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  text = text.replace(/_([^_]+)_/g, '<em>$1</em>');

  text = text.replace(/^\s*[-*]\s+(.*)$/gm, '<ul><li>$1</li></ul>');
  text = text.replace(/<\/ul>\s*<ul>/g, '');

  text = text.replace(/^\s*\d+\.\s+(.*)$/gm, '<ol><li>$1</li></ol>');
  text = text.replace(/<\/ol>\s*<ol>/g, '');

  text = text.replace(/\[([^\]]+)\]\(\x00LINKURL(\d+)\x00\)/g, (_, label, idx) => {
    const rawUrl = linkUrls[Number(idx)];
    const safeUrl = sanitizeUrl(rawUrl);
    if (!safeUrl) return label;
    return `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  const paragraphs = text.split(/\n{2,}/).map((para) => {
    const trimmed = para.trim();
    if (!trimmed) return '';
    if (/^<(h[1-4]|ul|ol|blockquote)/.test(trimmed)) return trimmed;
    if (trimmed.startsWith('\x00CODEBLOCK')) return trimmed;
    return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
  });
  text = paragraphs.filter(Boolean).join('\n');

  text = text.replace(/\x00INLINECODE(\d+)\x00/g, (_, idx) => {
    const code = inlineCodes[Number(idx)];
    return `<code class="inline-code">${code}</code>`;
  });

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
  buttons.forEach((btn) => {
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
  const t = String(text || '').trim();
  if (t.startsWith('/') && !t.includes('\n')) return `<code class="dp-mono">${escapeHtml(t)}</code>`;
  let safe = escapeHtml(text);
  safe = safe.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  return safe.replace(/\n/g, '<br>');
}

function sanitizeUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const cleanUrl = url.trim().replace(/&amp;/g, '&');
  try {
    const base =
      typeof window !== 'undefined' && window && window.location && window.location.origin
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

export function exportActiveChatMarkdown() {
  const inner = getMessagesInner();
  if (!inner) return '';
  const title = document.getElementById('activeSessionTitle')?.textContent?.trim() || 'Mochi Conversation';
  const rows = Array.from(inner.querySelectorAll('.msg-row'));
  const lines = [`# ${title}`, ''];
  for (const row of rows) {
    const role = row.getAttribute('data-role') === 'user' ? 'You' : 'Mochi';
    const body = row.querySelector('.msg-body');
    const text = body ? body.innerText.trim() : '';
    if (!text) continue;
    lines.push(`## ${role}`, '', text, '');
  }
  return lines.join('\n');
}

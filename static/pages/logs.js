/**
 * static/pages/logs.js — Live Runtime & Security Audit Logs (#logs)
 *
 * Persistent filter toolbar and retained scroll viewport across live-tail refreshes.
 * Pins to bottom on live-tail ONLY if the user was already scrolled to bottom.
 * Explicit UTC timestamps, block outer / inner structured log rows, and zero inline styles.
 */

import {
  h,
  clear,
  pageHeader,
  toolbar,
  button,
  badge,
  segmentedTabs,
  toggleSwitch,
  codeBlock,
  loadingState,
  emptyState,
  errorState,
  errMsg,
  num,
  fmtNum,
  fmtTime,
  debounce,
} from './_ui.js';

const LIVE_POLL_MS = 4000;
const BOTTOM_PIN_THRESHOLD_PX = 24;

function levelMeta(rawLevel) {
  if (typeof rawLevel === 'number') {
    if (rawLevel >= 60) return { key: 'fatal', label: 'FATAL', kind: 'bad' };
    if (rawLevel >= 50) return { key: 'error', label: 'ERROR', kind: 'bad' };
    if (rawLevel >= 40) return { key: 'warn', label: 'WARN', kind: 'warn' };
    if (rawLevel >= 30) return { key: 'info', label: 'INFO', kind: 'info' };
    if (rawLevel >= 20) return { key: 'debug', label: 'DEBUG', kind: 'mono' };
    return { key: 'trace', label: 'TRACE', kind: 'mono' };
  }
  const s = String(rawLevel || 'info').toLowerCase();
  if (s === 'fatal') return { key: 'fatal', label: 'FATAL', kind: 'bad' };
  if (s === 'error') return { key: 'error', label: 'ERROR', kind: 'bad' };
  if (s === 'warn' || s === 'warning') return { key: 'warn', label: 'WARN', kind: 'warn' };
  if (s === 'debug') return { key: 'debug', label: 'DEBUG', kind: 'mono' };
  if (s === 'trace') return { key: 'trace', label: 'TRACE', kind: 'mono' };
  return { key: 'info', label: 'INFO', kind: 'info' };
}

function formatUtcClock(ts) {
  if (ts === undefined || ts === null || ts === '') return '—';
  const d = new Date(typeof ts === 'number' || /^\d+$/.test(String(ts)) ? Number(ts) : ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return `${d.toISOString().slice(11, 23)} UTC`;
}

function formatFullUtc(ts) {
  if (ts === undefined || ts === null || ts === '') return '';
  const d = new Date(typeof ts === 'number' || /^\d+$/.test(String(ts)) ? Number(ts) : ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return `${d.toISOString()} (Local: ${fmtTime(ts)})`;
}

function extractStructuredMeta(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const extra = {};
  for (const [k, v] of Object.entries(entry)) {
    if (k === 'level' || k === 'time' || k === 'msg' || k === 'message' || k === 'source' || k === 'timestamp') continue;
    if (v !== undefined) extra[k] = v;
  }
  if (Object.keys(extra).length > 0) return extra;
  const msg = typeof entry.msg === 'string' ? entry.msg.trim() : '';
  if (msg.startsWith('{') && msg.endsWith('}')) {
    try {
      const parsed = JSON.parse(msg);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      /* ignore non-JSON */
    }
  }
  return null;
}

function formatLinesAsText(lines) {
  return lines
    .map((l) => {
      if (typeof l === 'string') return l;
      const t = l.time ? new Date(l.time).toISOString() : '';
      const lv = levelMeta(l.level).label;
      const src = l.source || 'events';
      const msg = l.msg || l.message || '';
      return [t, `[${src}]`, `[${lv}]`, msg].filter(Boolean).join(' ');
    })
    .join('\n');
}

async function copyText(ctx, text) {
  if (!text) {
    ctx.toast('No log lines to copy', 'info');
    return;
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      ctx.toast('Copied visible logs to clipboard', 'success');
      return;
    }
  } catch {
    /* fallback below */
  }
  ctx.toast('Clipboard unavailable — select text in the log viewport to copy', 'warning');
}

function downloadText(ctx, filename, text) {
  if (!text) {
    ctx.toast('No log lines to download', 'info');
    return;
  }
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
    ctx.toast('Download unavailable in this environment', 'warning');
    return;
  }
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.setAttribute('download', filename);
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(href);
}

function isPinnedToBottom(el) {
  if (!el) return true;
  const scrollHeight = num(el.scrollHeight, 0);
  const clientHeight = num(el.clientHeight, 0);
  const scrollTop = num(el.scrollTop, 0);
  if (scrollHeight <= clientHeight) return true;
  return scrollHeight - scrollTop - clientHeight <= BOTTOM_PIN_THRESHOLD_PX;
}

export async function mount(container, ctx) {
  let disposed = false;
  let polling = false;
  let reqSeq = 0;
  let liveTimer = null;
  let currentSource = 'all';
  let currentLines = [];
  let lastRenderKey = '';

  const statusSlot = h('div', { class: 'dp-section' });
  // Persistent log scroll viewport retained across all live-tail refreshes
  const viewport = h('section', {
    class: 'dp-console dp-log',
    role: 'log',
    'aria-label': 'Log stream (UTC timestamps)',
    hidden: true,
  });

  const countBadge = h('span', { class: 'dp-mono dp-muted tabular-nums', text: '0 lines · UTC' });

  const renderLinesIntoViewport = (lines, total, silent) => {
    currentLines = lines;
    countBadge.textContent = `${fmtNum(lines.length)} / ${fmtNum(total)} lines · UTC`;

    if (!lines.length) {
      lastRenderKey = '';
      viewport.hidden = true;
      clear(viewport);
      clear(statusSlot).append(
        emptyState(
          'No log entries match your current filter',
          'Widen the level filter, switch source to All, or clear your search term.',
        ),
      );
      return;
    }

    const nextKey = JSON.stringify(lines);
    clear(statusSlot);
    viewport.hidden = false;

    // Skip DOM rebuild on identical silent poll so text selection & open <details> survive untouched
    if (silent && nextKey === lastRenderKey) {
      return;
    }
    lastRenderKey = nextKey;

    const wasAtBottom = isPinnedToBottom(viewport);
    const rows = [];

    for (const entry of lines) {
      if (typeof entry === 'string') {
        const inferred = /\berror\b|\bfatal\b/i.test(entry)
          ? levelMeta('error')
          : /\bwarn\b/i.test(entry)
            ? levelMeta('warn')
            : levelMeta('info');
        rows.push(
          h(
            'div',
            { class: `dp-log-line dp-log-${inferred.key}` },
            h(
              'div',
              { class: 'dp-log-row-fields' },
              h('span', { class: 'dp-log-ts tabular-nums', text: '—' }),
              h('span', { class: 'dp-row' }, badge(inferred.label, inferred.kind)),
              h('span', { class: 'dp-log-msg dp-wrap-text', text: entry }),
            ),
          ),
        );
        continue;
      }

      const lv = levelMeta(entry.level);
      const src = entry.source || 'events';
      const msgText = entry.msg || entry.message || '';
      const meta = extractStructuredMeta(entry);

      const fieldsEl = h(
        'div',
        { class: 'dp-log-row-fields' },
        h('span', {
          class: 'dp-log-ts tabular-nums',
          title: formatFullUtc(entry.time || entry.timestamp),
          text: formatUtcClock(entry.time || entry.timestamp),
        }),
        h(
          'span',
          { class: 'dp-row' },
          badge(lv.label, lv.kind),
          badge(src, src === 'audit' ? 'accent' : 'mono'),
        ),
        h('span', { class: 'dp-log-msg dp-wrap-text', text: msgText }),
      );

      const lineChildren = [fieldsEl];
      if (meta) {
        lineChildren.push(
          h(
            'details',
            { class: 'dp-log-meta' },
            h('summary', { class: 'dp-muted', text: 'Structured metadata' }),
            codeBlock(JSON.stringify(meta, null, 2), { title: 'Metadata', lang: 'json', copy: true }),
          ),
        );
      }

      rows.push(h('div', { class: `dp-log-line dp-log-${lv.key}` }, lineChildren));
    }

    viewport.replaceChildren(...rows);

    if (wasAtBottom) {
      try {
        viewport.scrollTop = viewport.scrollHeight;
      } catch {
        /* MockElement safe */
      }
    }
  };

  const fetchLogs = async (silent = false) => {
    if (disposed || typeof document === 'undefined' || container.isConnected === false) return;
    if (silent && polling) return;
    const seq = ++reqSeq;
    polling = true;

    if (!silent && !currentLines.length) {
      viewport.hidden = true;
      clear(statusSlot).append(loadingState('Loading logs…'));
    }

    try {
      const q = new URLSearchParams();
      q.set('source', currentSource || 'all');
      q.set('limit', limitSelect.value || '100');
      if (levelSelect.value) q.set('level', levelSelect.value);
      const term = (searchInput.value || '').trim();
      if (term) q.set('q', term);

      const res = await ctx.api(`/api/logs?${q.toString()}`);
      if (disposed || seq !== reqSeq || container.isConnected === false) return;

      if (!res || !res.ok) {
        const msg = errMsg(res, 'Failed to load logs');
        if (!silent || !currentLines.length) {
          viewport.hidden = true;
          clear(statusSlot).append(errorState(msg, () => fetchLogs(false)));
        } else {
          clear(statusSlot).append(errorState(`Live refresh failed: ${msg}`, () => fetchLogs(false)));
        }
        return;
      }

      const data = res.data;
      const lines = Array.isArray(data)
        ? data
        : data && Array.isArray(data.lines)
          ? data.lines
          : [];
      const total = data && Number.isFinite(Number(data.total)) ? Number(data.total) : lines.length;
      renderLinesIntoViewport(lines, total, silent);
    } catch (err) {
      if (disposed || seq !== reqSeq || container.isConnected === false) return;
      const msg = (err && err.message) || 'Failed to load logs';
      if (!silent || !currentLines.length) {
        viewport.hidden = true;
      }
      clear(statusSlot).append(errorState(msg, () => fetchLogs(false)));
    } finally {
      if (seq === reqSeq) polling = false;
    }
  };

  const debouncedRefresh = debounce(() => {
    if (!disposed) fetchLogs(false);
  }, 220);

  const sourceTabs = segmentedTabs(
    [
      { id: 'all', label: 'All' },
      { id: 'events', label: 'Events' },
      { id: 'audit', label: 'Audit' },
    ],
    currentSource,
    (next) => {
      currentSource = next;
      fetchLogs(false);
    },
  );

  const levelSelect = h(
    'select',
    {
      class: 'dp-select',
      'aria-label': 'Minimum log level',
      onchange: () => fetchLogs(false),
    },
    [
      { v: '', t: 'All levels' },
      { v: 'trace', t: 'Trace+' },
      { v: 'debug', t: 'Debug+' },
      { v: 'info', t: 'Info+' },
      { v: 'warn', t: 'Warn+' },
      { v: 'error', t: 'Error+' },
      { v: 'fatal', t: 'Fatal' },
    ].map((o) => h('option', { value: o.v, text: o.t })),
  );

  const limitSelect = h(
    'select',
    {
      class: 'dp-select dp-mono',
      'aria-label': 'Line limit',
      onchange: () => fetchLogs(false),
    },
    ['100', '250', '500', '1000'].map((n) => h('option', { value: n, text: `${n} lines` })),
  );

  const searchInput = h('input', {
    type: 'search',
    class: 'dp-input dp-search-input',
    placeholder: 'Filter log messages…',
    'aria-label': 'Search logs',
    autocomplete: 'off',
    oninput: () => debouncedRefresh(),
  });

  const setLiveTail = (enabled) => {
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
    if (enabled && !disposed) {
      const configuredMs =
        typeof window !== 'undefined' && window.__mochiDashboardPrefs
          ? num(window.__mochiDashboardPrefs.autoRefreshIntervalMs, LIVE_POLL_MS)
          : LIVE_POLL_MS;
      const intervalMs = Math.max(1500, Math.min(60000, configuredMs || LIVE_POLL_MS));
      liveTimer = setInterval(() => {
        if (disposed || typeof document === 'undefined' || container.isConnected === false) return;
        fetchLogs(true);
      }, intervalMs);
    }
  };

  const liveSwitch = toggleSwitch(false, setLiveTail, 'Live tail');

  const filterBar = toolbar(
    h('div', { class: 'dp-toolbar-tabs' }, sourceTabs),
    h('div', { class: 'dp-search-box' }, searchInput),
    h('div', { class: 'dp-row' }, levelSelect, limitSelect, liveSwitch, countBadge),
  );

  const wrap = h('div', { class: 'dp-body' }, filterBar, statusSlot, viewport);

  container.append(
    pageHeader(
      'Logs',
      'Runtime events and security audit stream (UTC timestamps)',
      button('Copy', () => copyText(ctx, formatLinesAsText(currentLines)), { icon: 'copy', size: 'sm' }),
      button(
        'Download',
        () => downloadText(ctx, `mochi-logs-${currentSource}.log`, formatLinesAsText(currentLines)),
        { icon: 'download', size: 'sm' },
      ),
      button('Refresh', () => fetchLogs(false), { ghost: true, icon: 'refresh', size: 'sm' }),
    ),
    wrap,
  );

  await fetchLogs(false);

  return () => {
    disposed = true;
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
  };
}

export { mount as render };

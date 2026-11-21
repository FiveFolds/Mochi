/**
 * static/pages/_ui.js - Shared DOM/format helpers for dashboard pages.
 * All rendering uses DOM APIs + textContent (never innerHTML with data).
 */

/** Hyperscript-style element builder. */
export function h(tag, props, ...children) {
  if (typeof document === 'undefined') {
    return { append: () => {}, replaceChildren: () => {}, addEventListener: () => {}, setAttribute: () => {}, classList: { add: () => {}, remove: () => {}, toggle: () => {} }, style: {} };
  }
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'value') el.value = String(v);
      else if (k === 'checked') el.checked = Boolean(v);
      else if (k === 'disabled') el.disabled = Boolean(v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Object ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

export function pageHeader(title, subtitle, ...actions) {
  return h('div', { class: 'dp-header' },
    h('div', { class: 'dp-header-text' },
      h('h2', { class: 'dp-title', text: title }),
      subtitle ? h('p', { class: 'dp-subtitle', text: subtitle }) : null),
    h('div', { class: 'dp-actions' }, actions));
}

export function loadingState(label = 'Loading…') {
  return h('div', { class: 'dp-state dp-loading', role: 'status' }, label);
}

export function emptyState(label) {
  return h('div', { class: 'dp-state dp-empty' }, label);
}

export function errorState(message, onRetry) {
  return h('div', { class: 'dp-state dp-error', role: 'alert' },
    h('span', { text: message || 'Something went wrong' }),
    onRetry ? h('button', { type: 'button', class: 'dp-btn', onclick: onRetry, text: 'Retry' }) : null);
}

export function button(label, onclick, opts = {}) {
  return h('button', {
    type: 'button',
    class: `dp-btn${opts.primary ? ' dp-btn-primary' : ''}${opts.danger ? ' dp-btn-danger' : ''}`,
    title: opts.title,
    disabled: opts.disabled,
    onclick,
    text: label,
  });
}

export function badge(label, kind = '') {
  return h('span', { class: `dp-badge ${kind ? 'dp-badge-' + kind : ''}`, text: label });
}

export function card(title, ...body) {
  return h('section', { class: 'dp-card' }, title ? h('h3', { class: 'dp-card-title', text: title }) : null, body);
}

/** key/value definition grid. rows: [label, value][] */
export function kvGrid(rows) {
  const g = h('dl', { class: 'dp-kv' });
  for (const [k, v] of rows) {
    g.append(h('dt', { text: k }), h('dd', null, v === undefined || v === null || v === '' ? '—' : v));
  }
  return g;
}

export function table(columns, rows, opts = {}) {
  const thead = h('thead', null, h('tr', null, columns.map((c) => h('th', { text: c.label }))));
  const tbody = h('tbody');
  for (const row of rows) {
    tbody.append(h('tr', null, columns.map((c) => {
      const v = c.render ? c.render(row) : row[c.key];
      return h('td', { class: c.class }, v === undefined || v === null || v === '' ? '—' : v);
    })));
  }
  return h('div', { class: 'dp-table-wrap' }, h('table', { class: `dp-table ${opts.class || ''}` }, thead, tbody));
}

export function field(label, input, hint) {
  return h('label', { class: 'dp-field' },
    h('span', { class: 'dp-field-label', text: label }),
    input,
    hint ? h('span', { class: 'dp-field-hint', text: hint }) : null);
}

// ── Formatting (NaN-safe) ────────────────────────────────────────────────────

export function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function fmtNum(v) {
  return num(v).toLocaleString('en-US');
}

export function fmtBytes(v) {
  let n = num(v);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`;
}

export function fmtPct(v) {
  return `${(num(v) * 100).toFixed(1)}%`;
}

export function fmtUsd(v) {
  return `$${num(v).toFixed(4)}`;
}

export function fmtDuration(seconds) {
  let s = Math.max(0, Math.floor(num(seconds)));
  const d = Math.floor(s / 86400); s %= 86400;
  const hh = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  return `${d ? d + 'd ' : ''}${hh || d ? hh + 'h ' : ''}${m || hh || d ? m + 'm ' : ''}${s}s`;
}

export function fmtTime(v) {
  if (v === undefined || v === null || v === '') return '—';
  const d = new Date(typeof v === 'number' || /^\d+$/.test(String(v)) ? Number(v) : v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString();
}

/** Accept `[...]` or `{ key: [...] }` list envelopes. */
export function listOf(data, ...keys) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    for (const k of keys) if (Array.isArray(data[k])) return data[k];
  }
  return [];
}

export function errMsg(res, fallback = 'Request failed') {
  if (res && res.data && typeof res.data === 'object') {
    const m = res.data.error || res.data.message;
    if (typeof m === 'string' && m) return m;
    if (m && typeof m.message === 'string') return m.message;
  }
  return res && res.status ? `${fallback} (HTTP ${res.status})` : fallback;
}

/**
 * Standard page loader: shows loading, runs `load`, renders result or error.
 * `draw(container, data)` fills the container.
 */
export async function loadInto(container, load, draw) {
  if (typeof document === 'undefined') return;
  clear(container).append(loadingState());
  const run = async () => {
    if (typeof document === 'undefined') return;
    clear(container).append(loadingState());
    try {
      const data = await load();
      if (typeof document === 'undefined' || (!container.isConnected && container.isConnected !== undefined)) return;
      clear(container);
      draw(container, data, run);
    } catch (err) {
      if (typeof document === 'undefined' || (!container.isConnected && container.isConnected !== undefined)) return;
      clear(container).append(errorState(err && err.message ? err.message : 'Failed to load', run));
    }
  };
  await run();
}

/** Throwing JSON GET helper built on ctx.api. */
export async function getOrThrow(ctx, path) {
  const res = await ctx.api(path);
  if (!res.ok) throw new Error(errMsg(res, 'Failed to load'));
  return res.data;
}

/** Run an action: toast result, never throw. */
export async function act(ctx, promise, okMsg) {
  const res = await promise;
  if (res.ok) {
    if (okMsg) ctx.toast(okMsg, 'success');
  } else {
    ctx.toast(errMsg(res), 'error');
  }
  return res;
}

/**
 * static/pages/_ui.js - Shared DOM/format helpers & Mochi Obsidian primitives for dashboard pages.
 * All rendering uses DOM APIs + textContent (never innerHTML with untrusted data).
 */

import { icon as renderIcon } from '../icons.js';
import { animatePageEnter } from '../motion.js';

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

export function icon(name, size = 16, cls = '') {
  return renderIcon(name, size, cls);
}

export function pageHeader(title, subtitle, ...actions) {
  const flatActions = actions.flat().filter(Boolean);
  let headerSubNav = null;
  if (typeof document !== 'undefined') {
    const dashEl = document.getElementById('dashPage');
    const activePage = dashEl ? dashEl.getAttribute('data-active-page') : '';
    const pair = activePage ? getPairedSubNav(activePage) : null;
    if (pair) {
      headerSubNav = subNav(pair, activePage, (nextPage) => {
        if (typeof window !== 'undefined') window.location.hash = `#${nextPage}`;
      });
      if (headerSubNav) headerSubNav.classList.add('dp-header-subnav');
    }

    const mobileTitle = document.getElementById('mobileDashTitle');
    if (mobileTitle && title) mobileTitle.textContent = title.replace(/^Sandbox Control$/i, 'Sandbox').replace(/^Personas & Profiles$/i, 'Profiles');
    const mobileActions = document.getElementById('mobileDashActions');
    if (mobileActions) {
      mobileActions.replaceChildren();
      const buttons = flatActions.filter((el) => el && el.tagName === 'BUTTON');
      let chosenBtn = buttons.find((b) => b.className && b.className.includes('dp-btn-primary')) || buttons[buttons.length - 1];
      if (activePage === 'config') {
        chosenBtn = buttons.find((b) => /reload/i.test(b.textContent || '')) || chosenBtn;
      } else if (activePage === 'sandbox') {
        chosenBtn = buttons.find((b) => /probe/i.test(b.textContent || '')) || chosenBtn;
      }
      if (chosenBtn) {
        const labelText = (chosenBtn.textContent || '').trim();
        const shortLabel = labelText
          .replace(/^Create Profile$/i, 'New')
          .replace(/^Probe Docker$/i, 'Probe')
          .replace(/^Add Memory$/i, 'Add')
          .replace(/^Connect MCP Server$/i, 'Connect')
          .replace(/^New Routine$/i, 'New')
          .replace(/^New Webhook$/i, 'New')
          .replace(/^Generate code$/i, 'Code');
        const isPrimary = activePage === 'sandbox'
          ? true
          : activePage === 'config'
            ? false
            : Boolean(chosenBtn.className && chosenBtn.className.includes('dp-btn-primary'));
        const clone = h(
          'button',
          {
            type: 'button',
            class: `dp-btn dp-btn-sm${isPrimary ? ' dp-btn-primary' : ''}`,
            onclick: () => chosenBtn.click(),
          },
          shortLabel === 'Refresh' || shortLabel === 'Probe'
            ? [icon('refresh', 14), h('span', { text: shortLabel })]
            : shortLabel === 'New' || shortLabel === 'Add' || shortLabel === 'Connect'
              ? [icon('add', 14), h('span', { text: shortLabel })]
              : shortLabel,
        );
        mobileActions.append(clone);
      }
    }
  }
  return h('header', { class: 'dp-header' },
    h('div', { class: 'dp-header-text' },
      h('div', { class: 'dp-header-title-row' },
        h('h1', { class: 'dp-title', text: title }),
        headerSubNav),
      subtitle ? h('p', { class: 'dp-subtitle', text: subtitle }) : null),
    h('div', { class: 'dp-actions' }, flatActions));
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
  const cls = [
    'dp-btn',
    opts.primary ? 'dp-btn-primary' : '',
    opts.danger ? 'dp-btn-danger' : '',
    opts.size === 'sm' ? 'dp-btn-sm' : '',
  ].filter(Boolean).join(' ');
  const children = [];
  if (opts.icon) {
    const ic = icon(opts.icon, opts.size === 'sm' ? 14 : 16);
    if (ic) children.push(ic);
  }
  children.push(opts.icon ? h('span', { text: label }) : label);
  return h('button', {
    type: opts.type || 'button',
    class: cls,
    title: opts.title,
    disabled: opts.disabled,
    onclick,
  }, children);
}

export function badge(label, kind = '') {
  return h('span', { class: `dp-badge${kind ? ' dp-badge-' + kind : ''}`, role: 'status', text: label });
}

export function pillBadge(text, variant = 'neutral', opts = {}) {
  const map = { success: 'ok', warning: 'warn', error: 'bad' };
  const norm = map[variant] || variant || 'neutral';
  const showDot = opts.dot !== false;
  return h(
    'span',
    { class: `dp-pill dp-pill-${norm}`, role: 'status' },
    showDot ? h('span', { class: 'dp-pill-dot', 'aria-hidden': 'true' }) : null,
    h('span', { text }),
  );
}

export function card(title, ...body) {
  return h('section', { class: 'dp-card' }, title ? h('h3', { class: 'dp-card-title', text: title }) : null, body);
}

export function metricTile(label, value, sub = '') {
  return h(
    'article',
    { class: 'dp-metric' },
    h('span', { class: 'dp-metric-label', text: label }),
    h('span', { class: 'dp-metric-value', text: value === undefined || value === null || value === '' ? '—' : String(value) }),
    sub ? h('span', { class: 'dp-metric-sub', text: sub }) : null,
  );
}

export function segmentedTabs(items, activeId, onChange) {
  const buttons = [];
  const root = h('div', { class: 'dp-segmented', role: 'tablist' });
  for (const it of items) {
    const isActive = it.id === activeId;
    const btn = h(
      'button',
      {
        type: 'button',
        role: 'tab',
        class: `dp-seg-btn${isActive ? ' active' : ''}`,
        'aria-selected': isActive ? 'true' : 'false',
        onclick: () => {
          for (const b of buttons) {
            const match = b === btn;
            b.classList.toggle('active', match);
            b.setAttribute('aria-selected', match ? 'true' : 'false');
          }
          if (typeof onChange === 'function') onChange(it.id);
        },
      },
      h('span', { text: it.label }),
      it.count !== undefined && it.count !== null ? h('span', { class: 'dp-seg-count', text: String(it.count) }) : null,
    );
    buttons.push(btn);
    root.append(btn);
  }
  return root;
}

export const PAIRED_MODULES = Object.freeze([
  [
    { id: 'skills', label: 'Agent Skills' },
    { id: 'mcp', label: 'MCP Servers' },
  ],
  [
    { id: 'logs', label: 'Logs' },
    { id: 'analytics', label: 'Analytics' },
  ],
  [
    { id: 'sessions', label: 'Sessions' },
    { id: 'cron', label: 'Cron Routines' },
  ],
  [
    { id: 'config', label: 'Config' },
    { id: 'keys', label: 'API Keys' },
  ],
  [
    { id: 'channels', label: 'Channels' },
    { id: 'webhooks', label: 'Webhooks' },
  ],
  [
    { id: 'system', label: 'System' },
    { id: 'pairing', label: 'Pairing' },
  ],
]);

export function getPairedSubNav(page) {
  const group = PAIRED_MODULES.find((g) => g.some((item) => item.id === page)) || null;
  if (!group) return null;
  if (typeof window !== 'undefined' && window.__mochiDashboardPrefs?.showTokenAnalytics === false) {
    const filtered = group.filter((item) => item.id !== 'analytics');
    return filtered.length > 1 ? filtered : null;
  }
  return group;
}

export function subNav(items, activePage, onSelect) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const bar = h('div', { class: 'dp-segmented' });
  for (const it of items) {
    const isActive = it.id === activePage;
    bar.append(
      h('a', {
        href: `#${it.id}`,
        class: `dp-seg-btn${isActive ? ' active' : ''}`,
        'aria-current': isActive ? 'page' : undefined,
        text: it.label,
        onclick: (e) => {
          if (e && e.preventDefault) e.preventDefault();
          if (typeof onSelect === 'function') {
            onSelect(it.id);
          } else if (typeof window !== 'undefined') {
            window.location.hash = `#${it.id}`;
          }
        },
      }),
    );
  }
  return h('nav', { class: 'dp-subnav', 'aria-label': 'Module section' }, bar);
}

export function emptyBox(text, actionEl = null) {
  return h(
    'div',
    { class: 'dp-empty-box' },
    h('p', { class: 'dp-empty-box-text', text }),
    actionEl || null,
  );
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
  rows.forEach((row, rowIdx) => {
    tbody.append(h('tr', null, columns.map((c) => {
      const v = c.render ? c.render(row, rowIdx) : row[c.key];
      return h('td', { class: c.class }, v === undefined || v === null || v === '' ? '—' : v);
    })));
  });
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
      animatePageEnter(container.closest?.('#dashPage') || container);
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

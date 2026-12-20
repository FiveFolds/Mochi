/**
 * static/pages/_ui.js - Shared Component Library, LIFO Overlay Stack & Formatters
 *
 * All DOM creation uses document.createElement + textContent (zero innerHTML
 * with untrusted data, zero setAttribute('style', ...)).
 * 100% safe under Node MockDocument.
 */

import { icon as renderIcon } from '../icons.js';
import { animatePageEnter, animateModalOpen } from '../motion.js';

// ── Shared LIFO Overlay Stack & Focus Trap ───────────────────────────────────

const overlayStack = [];
let overlayKeydownBound = false;
let overlayUidSeq = 0;

function nextUid(prefix) {
  overlayUidSeq += 1;
  return `${prefix}-${overlayUidSeq}`;
}

function getFocusableElements(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  const candidates = root.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  );
  return Array.from(candidates).filter((el) =>
    !el.hidden && !el.closest?.('[hidden], [inert]') && el.getClientRects?.().length !== 0
  );
}

export function hasOpenOverlay() {
  return overlayStack.length > 0;
}

function ensureOverlayKeydownListener() {
  if (overlayKeydownBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  overlayKeydownBound = true;
  window.addEventListener('keydown', (e) => {
    if (overlayStack.length === 0) return;
    const top = overlayStack[overlayStack.length - 1];
    if (!top) return;

    if (e.key === 'Escape') {
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      top.dismiss();
      return;
    }

    if (e.key === 'Tab' && top.trapEl && typeof document !== 'undefined') {
      const focusables = getFocusableElements(top.trapEl);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (!active || active === first || !top.trapEl.contains(active)) {
          if (e.preventDefault) e.preventDefault();
          last.focus?.();
        }
      } else if (!active || active === last || !top.trapEl.contains(active)) {
        if (e.preventDefault) e.preventDefault();
        first.focus?.();
      }
    }
  });
}

/**
 * Registers an overlay in the centralized LIFO stack.
 * Returns an unregister function that restores prior focus when called.
 */
export function registerOverlay({ trapEl = null, dismiss = () => {}, restoreFocusTo = null } = {}) {
  ensureOverlayKeydownListener();
  const opener =
    restoreFocusTo ||
    (typeof document !== 'undefined' && document.activeElement ? document.activeElement : null);
  const entry = { trapEl, dismiss, opener };
  overlayStack.push(entry);

  return function unregister(shouldRestoreFocus = true) {
    const idx = overlayStack.indexOf(entry);
    if (idx >= 0) overlayStack.splice(idx, 1);
    if (shouldRestoreFocus && opener && typeof opener.focus === 'function') {
      const stillInDoc = opener.isConnected !== false;
      if (stillInDoc && !opener.hidden && !opener.disabled) {
        try {
          opener.focus();
        } catch {
          /* ignore */
        }
      }
    }
  };
}

/** Dismisses only the topmost active overlay. Returns true if one was dismissed. */
export function dismissTopOverlay() {
  if (overlayStack.length === 0) return false;
  const top = overlayStack[overlayStack.length - 1];
  if (top && typeof top.dismiss === 'function') {
    top.dismiss();
    return true;
  }
  return false;
}

/** Closes all active overlays in LIFO order (e.g. on route change or sign-out). */
export function closeAllOverlays() {
  let guard = overlayStack.length + 2;
  while (overlayStack.length > 0 && guard-- > 0) {
    const top = overlayStack[overlayStack.length - 1];
    if (!top) break;
    top.dismiss();
  }
}

// ── DOM Core ─────────────────────────────────────────────────────────────────

function createNoopEl() {
  const noop = () => {};
  return {
    append: noop,
    appendChild: noop,
    replaceChildren: noop,
    addEventListener: noop,
    removeEventListener: noop,
    setAttribute: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    classList: { add: noop, remove: noop, toggle: () => false, contains: () => false },
    style: {},
    dataset: {},
  };
}

/**
 * CSP-safe CSSOM style applicator — NEVER writes inline `style` attributes.
 * Accepts an object map or semicolon string and assigns safe CSSOM properties.
 */
function applyStyle(el, styleVal) {
  if (!styleVal || !el || !el.style) return;
  if (typeof styleVal === 'string') {
    for (const part of styleVal.split(';')) {
      const idx = part.indexOf(':');
      if (idx <= 0) continue;
      const rawKey = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (!rawKey || !val) continue;
      const camel = rawKey.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      try {
        el.style[camel] = val;
      } catch {
        /* ignore */
      }
    }
    return;
  }
  if (typeof styleVal === 'object') {
    for (const [k, v] of Object.entries(styleVal)) {
      if (v === undefined || v === null) continue;
      try {
        el.style[k] = String(v);
      } catch {
        /* ignore */
      }
    }
  }
}

/** Hyperscript-style element builder. Never sets innerHTML or style attributes. */
export function h(tag, props, ...children) {
  if (typeof document === 'undefined') {
    return createNoopEl();
  }
  const el = document.createElement(tag);
  if (props && typeof props === 'object') {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class' || k === 'className') {
        el.className = String(v);
      } else if (k === 'text') {
        el.textContent = String(v);
      } else if (k === 'value') {
        el.value = String(v);
      } else if (k === 'checked') {
        el.checked = Boolean(v);
      } else if (k === 'disabled') {
        el.disabled = Boolean(v);
      } else if (k === 'hidden') {
        el.hidden = Boolean(v);
      } else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv === undefined || dv === null) continue;
          el.dataset[dk] = String(dv);
        }
      } else if (k === 'style') {
        applyStyle(el, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        el.setAttribute(k, v === true ? '' : String(v));
      }
    }
  }
  const flatChildren = children.flat(Infinity);
  for (const c of flatChildren) {
    if (c === undefined || c === null || c === false) continue;
    if (typeof c === 'object') {
      el.append(c);
    } else {
      el.append(document.createTextNode(String(c)));
    }
  }
  return el;
}

export function clear(el) {
  if (el && typeof el.replaceChildren === 'function') {
    el.replaceChildren();
  }
  return el;
}

export function icon(name, size = 16, cls = '') {
  return renderIcon(name, size, cls);
}

// ── Page & Section Layout ────────────────────────────────────────────────────

/**
 * Renders <header class="dp-header"> with one accessible <h1> and syncs
 * the visual-only #mobileDashTitle bar. Zero button cloning or duplicate sub-navs.
 */
export function pageHeader(title, subtitle, ...actions) {
  const flatActions = actions.flat(Infinity).filter(Boolean);
  if (typeof document !== 'undefined' && title) {
    const mobileTitle = document.getElementById('mobileDashTitle');
    if (mobileTitle) mobileTitle.textContent = String(title);
  }
  return h(
    'header',
    { class: 'dp-header' },
    h(
      'div',
      { class: 'dp-header-text' },
      h('h1', { class: 'dp-title', tabindex: '-1', text: title || '' }),
      subtitle ? h('p', { class: 'dp-subtitle', text: subtitle }) : null,
    ),
    flatActions.length > 0 ? h('div', { class: 'dp-actions' }, flatActions) : null,
  );
}

/** Persistent filter/search bar (always placed OUTSIDE loadInto containers). */
export function toolbar(...children) {
  return h('div', { class: 'dp-toolbar' }, children.flat(Infinity).filter(Boolean));
}

/**
 * Surface card. Uses <h2> section headings by default (<h3> when opts.level === 3).
 * Supports:
 *   card('Title', ...body)
 *   card({ title, subtitle?, action?, actions?, level?, class? }, ...body)
 *   card(null, ...body)
 */
export function card(titleOrOpts, ...body) {
  let title = '';
  let subtitle = '';
  let headerActions = [];
  let extraClass = '';
  let headingTag = 'h2';

  if (titleOrOpts && typeof titleOrOpts === 'object' && !('nodeType' in titleOrOpts)) {
    title = titleOrOpts.title || '';
    subtitle = titleOrOpts.subtitle || '';
    extraClass = titleOrOpts.class || titleOrOpts.className || '';
    if (titleOrOpts.level === 3) headingTag = 'h3';
    if (titleOrOpts.action) headerActions.push(titleOrOpts.action);
    if (Array.isArray(titleOrOpts.actions)) headerActions.push(...titleOrOpts.actions);
  } else if (typeof titleOrOpts === 'string') {
    title = titleOrOpts;
  } else if (titleOrOpts) {
    body = [titleOrOpts, ...body];
  }

  headerActions = headerActions.filter(Boolean);

  let headerEl = null;
  if (title || subtitle || headerActions.length > 0) {
    headerEl = h(
      'div',
      { class: 'dp-card-head' },
      h(
        'div',
        { class: 'dp-card-head-text' },
        title ? h(headingTag, { class: 'dp-card-title', text: title }) : null,
        subtitle ? h('p', { class: 'dp-card-subtitle', text: subtitle }) : null,
      ),
      headerActions.length > 0 ? h('div', { class: 'dp-card-actions' }, headerActions) : null,
    );
  }

  return h(
    'section',
    { class: extraClass ? `dp-card ${extraClass}` : 'dp-card' },
    headerEl,
    body.flat(Infinity).filter((n) => n !== undefined && n !== null && n !== false),
  );
}

/** Joined-rule metric strip. Adapts column tracks to actual tile count (2, 3, or 4). */
export function metricGrid(...tiles) {
  const flat = tiles.flat(Infinity).filter(Boolean);
  const cols = flat.length >= 2 && flat.length <= 4 ? String(flat.length) : undefined;
  return h('div', { class: 'dp-metric-grid', 'data-cols': cols }, flat);
}

export function metricTile(label, value, sub = '', opts = {}) {
  const tone = opts && opts.tone ? String(opts.tone) : '';
  const displayVal = value === undefined || value === null || value === '' ? '—' : value;
  const isLongText = typeof displayVal === 'string' && displayVal.length > 14;
  const cls = [
    'dp-metric',
    tone ? `dp-metric-${tone}` : '',
    isLongText ? 'dp-metric-text' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return h(
    'article',
    { class: cls },
    h('span', { class: 'dp-metric-label', text: label }),
    typeof displayVal === 'object'
      ? h('div', { class: 'dp-metric-value tabular-nums' }, displayVal)
      : h('span', { class: 'dp-metric-value tabular-nums', text: String(displayVal) }),
    sub ? h('span', { class: 'dp-metric-sub', text: sub }) : null,
  );
}

/** 2-column key/value metadata grid. rows: [label, value][] or { label, value }[]. */
export function kvGrid(rows) {
  const dl = h('dl', { class: 'dp-kv' });
  for (const row of rows || []) {
    if (!row) continue;
    const k = Array.isArray(row) ? row[0] : (row.label ?? row.key ?? '');
    const v = Array.isArray(row) ? row[1] : row.value;
    const empty = v === undefined || v === null || v === '';
    dl.append(
      h('dt', { class: 'dp-kv-key', text: String(k) }),
      h('dd', { class: 'dp-kv-val tabular-nums' }, empty ? '—' : v),
    );
  }
  return dl;
}

/** Horizontal progress bar (0..1 clamped, NaN-safe). */
export function progressBar(ratio, opts = {}) {
  const raw = num(ratio, 0);
  const clamped = Math.max(0, Math.min(1, raw));
  const pct = (clamped * 100).toFixed(1);
  const tone = opts && opts.tone ? String(opts.tone) : 'accent';
  const fill = h('div', { class: `dp-progress-fill dp-progress-${tone}` });
  fill.style.width = `${pct}%`;
  const track = h(
    'div',
    {
      class: 'dp-progress-track',
      role: 'progressbar',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': String(Math.round(clamped * 100)),
      'aria-label': opts?.ariaLabel || opts?.label || undefined,
    },
    fill,
  );
  if (opts && (opts.label || opts.valueText)) {
    return h(
      'div',
      { class: 'dp-progress' },
      h(
        'div',
        { class: 'dp-progress-meta' },
        opts.label ? h('span', { class: 'dp-progress-label', text: opts.label }) : h('span'),
        opts.valueText ? h('span', { class: 'dp-progress-val tabular-nums', text: opts.valueText }) : null,
      ),
      track,
    );
  }
  return h('div', { class: 'dp-progress' }, track);
}

// ── Interactive Controls & Data Display ──────────────────────────────────────

export function button(label, onclick, opts = {}) {
  const cls = [
    'dp-btn',
    opts.primary ? 'dp-btn-primary' : '',
    opts.danger ? 'dp-btn-danger' : '',
    opts.ghost ? 'dp-btn-ghost' : '',
    opts.size === 'sm' ? 'dp-btn-sm' : '',
    opts.class || '',
  ]
    .filter(Boolean)
    .join(' ');
  const children = [];
  if (opts.icon) {
    const ic = icon(opts.icon, opts.size === 'sm' ? 14 : 16);
    if (ic) children.push(ic);
  }
  if (label !== undefined && label !== null && label !== '') {
    children.push(opts.icon ? h('span', { text: String(label) }) : String(label));
  }
  return h(
    'button',
    {
      type: opts.type || 'button',
      class: cls,
      title: opts.title,
      'aria-label': opts.ariaLabel,
      disabled: Boolean(opts.disabled),
      onclick,
    },
    children,
  );
}

export function badge(label, kind = '') {
  const map = { success: 'ok', warning: 'warn', error: 'bad', danger: 'bad' };
  const norm = kind ? map[kind] || kind : '';
  return h('span', {
    class: `dp-badge${norm ? ` dp-badge-${norm}` : ''}`,
    text: String(label ?? ''),
  });
}

export function pillBadge(text, variant = 'neutral', opts = {}) {
  const map = { success: 'ok', warning: 'warn', error: 'bad', danger: 'bad' };
  const norm = map[variant] || variant || 'neutral';
  const showDot = opts.dot !== false;
  return h(
    'span',
    { class: `dp-pill dp-pill-${norm}` },
    showDot ? h('span', { class: 'dp-pill-dot', 'aria-hidden': 'true' }) : null,
    h('span', { text: String(text ?? '') }),
  );
}

/**
 * Accessible horizontal segmented tabs with roving tabindex, Left/Right/Home/End
 * navigation, and selected-item reveal.
 */
export function segmentedTabs(items, activeId, onChange, opts = {}) {
  const safeItems = Array.isArray(items) ? items : [];
  const buttons = [];
  const root = h('div', {
    class: 'dp-segmented',
    role: 'tablist',
    'aria-label': opts.ariaLabel || undefined,
  });

  function activateIndex(idx, shouldFocus = false) {
    const targetBtn = buttons[idx];
    const targetItem = safeItems[idx];
    if (!targetBtn || !targetItem) return;
    buttons.forEach((b, i) => {
      const match = i === idx;
      b.classList.toggle('active', match);
      b.setAttribute('aria-selected', match ? 'true' : 'false');
      b.setAttribute('tabindex', match ? '0' : '-1');
    });
    if (shouldFocus) targetBtn.focus?.();
    targetBtn.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    if (typeof onChange === 'function') onChange(targetItem.id);
  }

  safeItems.forEach((it, idx) => {
    const isActive = it.id === activeId || (activeId === undefined && idx === 0);
    const btn = h(
      'button',
      {
        type: 'button',
        role: 'tab',
        id: it.tabId || undefined,
        'aria-controls': it.panelId || undefined,
        class: `dp-seg-btn${isActive ? ' active' : ''}`,
        'aria-selected': isActive ? 'true' : 'false',
        tabindex: isActive ? '0' : '-1',
        onclick: () => activateIndex(idx, false),
        onkeydown: (e) => {
          if (e.key === 'ArrowRight') {
            e.preventDefault?.();
            activateIndex((idx + 1) % buttons.length, true);
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault?.();
            activateIndex((idx - 1 + buttons.length) % buttons.length, true);
          } else if (e.key === 'Home') {
            e.preventDefault?.();
            activateIndex(0, true);
          } else if (e.key === 'End') {
            e.preventDefault?.();
            activateIndex(buttons.length - 1, true);
          }
        },
      },
      h('span', { text: it.label }),
      it.count !== undefined && it.count !== null
        ? h('span', { class: 'dp-seg-count tabular-nums', text: String(it.count) })
        : null,
    );
    buttons.push(btn);
    root.append(btn);
  });

  return root;
}

export function table(columns, rows, opts = {}) {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (safeRows.length === 0 && opts.emptyText) {
    return emptyBox(opts.emptyText);
  }
  const thead = h(
    'thead',
    null,
    h(
      'tr',
      null,
      (columns || []).map((c) =>
        h('th', {
          scope: 'col',
          class: [c.class || '', c.align ? `dp-align-${c.align}` : ''].filter(Boolean).join(' '),
          text: c.label ?? '',
        }),
      ),
    ),
  );
  const tbody = h('tbody');
  safeRows.forEach((row, rowIdx) => {
    const trProps =
      typeof opts.onRowClick === 'function'
        ? { class: 'dp-row-clickable', onclick: (e) => opts.onRowClick(row, rowIdx, e) }
        : null;
    tbody.append(
      h(
        'tr',
        trProps,
        (columns || []).map((c) => {
          const v = typeof c.render === 'function' ? c.render(row, rowIdx) : row?.[c.key];
          const cls = [c.class || '', c.align ? `dp-align-${c.align}` : ''].filter(Boolean).join(' ');
          return h('td', { class: cls }, v === undefined || v === null || v === '' ? '—' : v);
        }),
      ),
    );
  });
  return h(
    'div',
    {
      class: 'dp-table-wrap',
      tabindex: '0',
      role: 'region',
      'aria-label': opts.ariaLabel || opts.caption || 'Data table',
    },
    h(
      'table',
      { class: `dp-table${opts.class ? ` ${opts.class}` : ''}` },
      opts.caption ? h('caption', { class: 'sr-only', text: opts.caption }) : null,
      thead,
      tbody,
    ),
  );
}

export function field(label, input, hint = '') {
  let hintEl = null;
  if (hint) {
    const hintId = nextUid('field-hint');
    hintEl = h('span', { id: hintId, class: 'dp-field-hint', text: hint });
    if (input && typeof input.setAttribute === 'function') {
      const existing = input.getAttribute('aria-describedby');
      input.setAttribute('aria-describedby', existing ? `${existing} ${hintId}` : hintId);
    }
  }
  return h(
    'label',
    { class: 'dp-field' },
    label ? h('span', { class: 'dp-field-label', text: label }) : null,
    input,
    hintEl,
  );
}

export function toggleSwitch(checked, onChange, label = '', opts = {}) {
  let labelText = '';
  let switchOpts = opts || {};
  if (label && typeof label === 'object') {
    switchOpts = label;
    labelText = label.label || '';
  } else {
    labelText = String(label || '');
  }
  const input = h('input', {
    type: 'checkbox',
    class: 'dp-switch-input',
    checked: Boolean(checked),
    disabled: Boolean(switchOpts.disabled),
    'aria-label': switchOpts.ariaLabel || labelText || 'Toggle',
    onchange: (e) => {
      if (typeof onChange === 'function') {
        onChange(Boolean(input.checked), e);
      }
    },
  });
  return h(
    'label',
    { class: `dp-switch${switchOpts.disabled ? ' is-disabled' : ''}` },
    input,
    h('span', { class: 'dp-switch-track', 'aria-hidden': 'true' }, h('span', { class: 'dp-switch-thumb' })),
    labelText ? h('span', { class: 'dp-switch-label', text: labelText }) : null,
  );
}

/**
 * Monospace code well. Normalizes `lang`/`language` and `copy`/`copyable`.
 * Reports "Copied" ONLY after clipboard write resolves cleanly.
 */
export function codeBlock(text, opts = {}) {
  const str = text === undefined || text === null ? '' : String(text);
  const langLabel = opts.lang || opts.language || '';
  const showCopy = opts.copy !== undefined ? Boolean(opts.copy) : opts.copyable !== false;
  const hasHeader = Boolean(opts.title || langLabel || showCopy);

  const codeEl = h('code', { text: str });
  let copyBtn = null;
  let copyNote = null;

  if (showCopy && str.length > 0) {
    copyBtn = button(
      'Copy',
      async () => {
        const span = copyBtn.querySelector('span:last-child');
        try {
          if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
            throw new Error('Clipboard unavailable');
          }
          await navigator.clipboard.writeText(str);
          if (copyNote) copyNote.hidden = true;
          if (span) span.textContent = 'Copied';
          setTimeout(() => {
            if (span) span.textContent = 'Copy';
          }, 1600);
        } catch {
          if (span) span.textContent = 'Copy';
          if (copyNote) {
            copyNote.textContent = 'Clipboard denied — select text below to copy.';
            copyNote.hidden = false;
          }
        }
      },
      { size: 'sm', ghost: true, icon: 'copy' },
    );
    copyNote = h('div', { class: 'dp-code-note', role: 'status', hidden: true });
  }

  return h(
    'div',
    { class: `dp-code-wrap${opts.class ? ` ${opts.class}` : ''}` },
    hasHeader
      ? h(
          'div',
          { class: 'dp-code-head' },
          h('span', { class: 'dp-code-title', text: opts.title || langLabel || 'Output' }),
          copyBtn,
        )
      : null,
    copyNote,
    h('pre', { class: 'dp-code', tabindex: '0' }, codeEl),
  );
}

export function banner(message, tone = 'info', actionEl = null) {
  const map = { success: 'ok', warning: 'warn', error: 'danger', bad: 'danger' };
  const norm = map[tone] || tone || 'info';
  const icName = norm === 'ok' ? 'check' : norm === 'warn' || norm === 'danger' ? 'alert' : 'info';
  return h(
    'div',
    { class: `dp-banner dp-banner-${norm}`, role: norm === 'danger' || norm === 'warn' ? 'alert' : 'status' },
    h(
      'div',
      { class: 'dp-banner-main' },
      icon(icName, 16, 'dp-banner-icon'),
      h('span', { class: 'dp-banner-text', text: String(message ?? '') }),
    ),
    actionEl ? h('div', { class: 'dp-banner-action' }, actionEl) : null,
  );
}

// ── Overlays: Slide-Over Drawer & Confirm Dialog ─────────────────────────────

let activeDrawerClose = null;

/**
 * Opens a right-side slide-over drawer sheet (480px detail / 560px editor).
 * Managed by the centralized LIFO Escape & focus-trap stack.
 */
export function openDrawer({ title = '', subtitle = '', body = null, footer = null, wide = false, onClose = null } = {}) {
  if (typeof document === 'undefined') {
    return { close: () => {} };
  }
  if (typeof activeDrawerClose === 'function') {
    activeDrawerClose(false);
  }

  let backdrop = document.getElementById('drawerBackdrop');
  let panel = document.getElementById('drawerPanel');
  if (!backdrop) {
    backdrop = h('div', { id: 'drawerBackdrop', class: 'drawer-backdrop', hidden: true });
    panel = h('aside', { id: 'drawerPanel', class: 'drawer-panel', role: 'dialog', 'aria-modal': 'true' });
    backdrop.append(panel);
    document.body?.append(backdrop);
  } else if (!panel) {
    panel = h('aside', { id: 'drawerPanel', class: 'drawer-panel', role: 'dialog', 'aria-modal': 'true' });
    backdrop.append(panel);
  }

  let closed = false;
  let unregisterOverlay = null;

  const close = (notify = true) => {
    if (closed) return;
    closed = true;
    backdrop.removeEventListener('click', onBackdropClick);
    backdrop.hidden = true;
    panel.classList.remove('drawer-panel-wide');
    clear(panel);
    if (activeDrawerClose === close) activeDrawerClose = null;
    if (typeof unregisterOverlay === 'function') unregisterOverlay(notify);
    if (notify && typeof onClose === 'function') onClose();
  };

  const onBackdropClick = (e) => {
    if (e.target === backdrop) close(true);
  };

  activeDrawerClose = close;
  unregisterOverlay = registerOverlay({ trapEl: panel, dismiss: () => close(true) });

  clear(panel);
  panel.classList.toggle('drawer-panel-wide', Boolean(wide));
  const titleId = nextUid('drawer-title');
  panel.setAttribute('aria-labelledby', titleId);
  panel.removeAttribute('aria-label');

  const closeBtn = h(
    'button',
    {
      type: 'button',
      class: 'panel-icon-btn drawer-close-btn',
      'aria-label': 'Close drawer',
      onclick: () => close(true),
    },
    icon('close', 16),
  );

  const head = h(
    'header',
    { class: 'drawer-header' },
    h(
      'div',
      { class: 'drawer-header-text' },
      h('h2', { id: titleId, class: 'drawer-title', text: title || 'Details' }),
      subtitle ? h('p', { class: 'drawer-subtitle', text: subtitle }) : null,
    ),
    closeBtn,
  );

  const bodyWrap = h('div', { class: 'drawer-body' });
  if (Array.isArray(body)) bodyWrap.append(...body.filter(Boolean));
  else if (body) bodyWrap.append(typeof body === 'object' ? body : document.createTextNode(String(body)));

  panel.append(head, bodyWrap);

  if (footer) {
    const footWrap = h('footer', { class: 'drawer-footer' });
    if (Array.isArray(footer)) footWrap.append(...footer.filter(Boolean));
    else footWrap.append(footer);
    panel.append(footWrap);
  }

  backdrop.hidden = false;
  backdrop.addEventListener('click', onBackdropClick);
  animateModalOpen(backdrop, panel);

  const focusables = getFocusableElements(panel);
  const firstInput = focusables.find((el) => el !== closeBtn);
  (firstInput || closeBtn).focus?.();

  return { close: () => close(true) };
}

/**
 * Accessible confirmation modal (above drawer layer). Cancel first in focus order,
 * destructive verb last. Preserves underlying dirty drawer when closed.
 */
export function confirmDialog({
  title = 'Confirm action',
  message = '',
  body = null,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
} = {}) {
  if (typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let backdrop = document.getElementById('confirmBackdrop');
    if (!backdrop) {
      backdrop = h('div', { id: 'confirmBackdrop', class: 'modal-backdrop confirm-backdrop', hidden: true });
      document.body?.append(backdrop);
    }

    let settled = false;
    let unregisterOverlay = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      backdrop.removeEventListener('click', onBackdropClick);
      backdrop.hidden = true;
      clear(backdrop);
      if (typeof unregisterOverlay === 'function') unregisterOverlay(true);
      resolve(Boolean(result));
    };

    const onBackdropClick = (e) => {
      if (e.target === backdrop) finish(false);
    };

    const titleId = nextUid('confirm-title');
    const cancelBtn = button(cancelLabel, () => finish(false));
    const confirmBtn = button(confirmLabel, () => finish(true), {
      primary: !danger,
      danger: Boolean(danger),
    });

    const dialog = h(
      'div',
      {
        class: 'modal-dialog confirm-dialog',
        role: 'alertdialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
      },
      h(
        'div',
        { class: 'modal-header' },
        h('h2', { id: titleId, class: 'modal-title', text: title }),
        h(
          'button',
          {
            type: 'button',
            class: 'panel-icon-btn',
            'aria-label': 'Close',
            onclick: () => finish(false),
          },
          icon('close', 16),
        ),
      ),
      h(
        'div',
        { class: 'modal-body' },
        message ? h('p', { class: 'confirm-message', text: message }) : null,
        body || null,
      ),
      h('div', { class: 'modal-footer' }, cancelBtn, confirmBtn),
    );

    clear(backdrop);
    backdrop.append(dialog);
    backdrop.hidden = false;
    backdrop.addEventListener('click', onBackdropClick);
    unregisterOverlay = registerOverlay({ trapEl: dialog, dismiss: () => finish(false) });
    animateModalOpen(backdrop, dialog);
    cancelBtn.focus?.();
  });
}

// ── Async & State Primitives ─────────────────────────────────────────────────

export function loadingState(label = 'Loading…') {
  return h(
    'div',
    { class: 'dp-state dp-loading', role: 'status' },
    h('span', { class: 'dp-spinner', 'aria-hidden': 'true' }),
    h('span', { text: label }),
  );
}

export function emptyState(label, sub = '', actionEl = null) {
  return h(
    'div',
    { class: 'dp-state dp-empty' },
    h('p', { class: 'dp-empty-title', text: label || 'Nothing here yet' }),
    sub ? h('p', { class: 'dp-empty-sub', text: sub }) : null,
    actionEl ? h('div', { class: 'dp-empty-action' }, actionEl) : null,
  );
}

export function emptyBox(text, actionEl = null) {
  return h(
    'div',
    { class: 'dp-empty-box' },
    h('p', { class: 'dp-empty-box-text', text: text || 'No items found.' }),
    actionEl || null,
  );
}

export function errorState(message, onRetry) {
  return h(
    'div',
    { class: 'dp-state dp-error', role: 'alert' },
    h('div', { class: 'dp-error-row' }, icon('alert', 16), h('span', { text: message || 'Something went wrong' })),
    onRetry ? button('Retry', onRetry, { size: 'sm' }) : null,
  );
}

function safeSnapshot(data) {
  try {
    return JSON.stringify(data);
  } catch {
    return null;
  }
}

/**
 * Standard async container loader with quiet delayed initial spinner (180ms),
 * change-checked silent refresh (skips repaint when payload is unchanged),
 * and stale-data retry banner on silent failure without wiping existing DOM.
 */
export function loadInto(container, load, draw, opts = {}) {
  let reqSeq = 0;
  let hasDrawnOnce = false;
  let lastSnapshot = null;
  let lastLoadedAt = 0;
  let loadingTimer = null;
  let cancelled = false;

  const isDetached = () =>
    cancelled ||
    typeof document === 'undefined' ||
    !container ||
    (container.isConnected !== undefined && container.isConnected === false);

  const clearLoadingTimer = () => {
    if (loadingTimer) {
      clearTimeout(loadingTimer);
      loadingTimer = null;
    }
  };

  const removeStaleBanner = () => {
    const existing = container?.querySelector?.('.dp-stale-banner');
    if (existing) existing.remove();
  };

  const showStaleBanner = (msg) => {
    if (!container) return;
    removeStaleBanner();
    const when = lastLoadedAt ? ` Last updated ${fmtRelative(lastLoadedAt)}.` : '';
    const stale = banner(
      `Refresh failed: ${msg || 'unable to reach server'}.${when}`,
      'warn',
      button('Retry', () => refresh(false), { size: 'sm' }),
    );
    stale.classList.add('dp-stale-banner');
    if (typeof container.prepend === 'function') container.prepend(stale);
    else container.append(stale);
  };

  const refresh = async (silent = false) => {
    if (isDetached()) return;
    const seq = ++reqSeq;
    const isInitial = !hasDrawnOnce;
    clearLoadingTimer();

    if (!silent || isInitial) {
      container.setAttribute?.('aria-busy', 'true');
      loadingTimer = setTimeout(() => {
        loadingTimer = null;
        if (seq !== reqSeq || isDetached()) return;
        if (!hasDrawnOnce || !silent) {
          clear(container).append(loadingState(opts.loadingText || 'Loading…'));
        }
      }, 180);
    }

    try {
      const data = await load();
      clearLoadingTimer();
      if (seq !== reqSeq || isDetached()) return;
      container.removeAttribute?.('aria-busy');

      const snap = safeSnapshot(data);
      if (silent && hasDrawnOnce && snap !== null && snap === lastSnapshot) {
        lastLoadedAt = Date.now();
        removeStaleBanner();
        return;
      }

      lastSnapshot = snap;
      lastLoadedAt = Date.now();
      clear(container);
      await draw(container, data, refresh);
      if (!hasDrawnOnce && !silent) {
        animatePageEnter(container);
      }
      hasDrawnOnce = true;
    } catch (err) {
      clearLoadingTimer();
      if (seq !== reqSeq || isDetached()) return;
      container.removeAttribute?.('aria-busy');
      const message = err && err.message ? err.message : 'Failed to load';
      if (silent && hasDrawnOnce) {
        showStaleBanner(message);
      } else {
        clear(container).append(errorState(message, () => refresh(false)));
      }
    }
  };

  const cancel = () => {
    cancelled = true;
    reqSeq += 1;
    clearLoadingTimer();
  };

  const promise = refresh(false).then(() => ({ refresh, cancel }));
  promise.refresh = refresh;
  promise.cancel = cancel;
  return promise;
}

/** Throwing JSON GET helper built on ctx.api. */
export async function getOrThrow(ctx, path) {
  const res = await ctx.api(path);
  if (!res.ok) throw new Error(errMsg(res, 'Failed to load'));
  return res.data;
}

/**
 * Run an action call, distinguishing transport success from explicit
 * `data.ok === false` outcomes. Never toasts success on a failed operation.
 */
export async function act(ctx, promise, okMsg) {
  const res = await promise;
  const payloadFailed = Boolean(res && res.data && typeof res.data === 'object' && res.data.ok === false);
  const succeeded = Boolean(res && res.ok && !payloadFailed);
  const normalized = payloadFailed ? { ...res, ok: false } : res;

  if (succeeded) {
    if (okMsg && ctx && typeof ctx.toast === 'function') ctx.toast(okMsg, 'success');
  } else if (ctx && typeof ctx.toast === 'function') {
    ctx.toast(errMsg(normalized), 'error');
  }
  return normalized;
}

export function errMsg(res, fallback = 'Request failed') {
  if (res && res.data && typeof res.data === 'object') {
    const m = res.data.error || res.data.message;
    if (typeof m === 'string' && m) return m;
    if (m && typeof m.message === 'string') return m.message;
  }
  return res && res.status ? `${fallback} (HTTP ${res.status})` : fallback;
}

/** Accept `[...]` or `{ key: [...] }` list envelopes. */
export function listOf(data, ...keys) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    for (const k of keys) {
      if (Array.isArray(data[k])) return data[k];
    }
  }
  return [];
}

// ── NaN-Safe Formatters & Utilities ──────────────────────────────────────────

export function num(v, fallback = 0) {
  if (v === '' || v === null || v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function fmtNum(v) {
  return num(v).toLocaleString('en-US');
}

export function fmtBytes(v) {
  let n = Math.max(0, num(v));
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export function fmtPct(v) {
  return `${(num(v) * 100).toFixed(1)}%`;
}

export function fmtUsd(v) {
  return `$${num(v).toFixed(4)}`;
}

export function fmtDuration(seconds) {
  let s = Math.max(0, Math.floor(num(seconds)));
  const d = Math.floor(s / 86400);
  s %= 86400;
  const hh = Math.floor(s / 3600);
  s %= 3600;
  const m = Math.floor(s / 60);
  s %= 60;
  return `${d ? `${d}d ` : ''}${hh || d ? `${hh}h ` : ''}${m || hh || d ? `${m}m ` : ''}${s}s`;
}

export function fmtTime(v) {
  if (v === undefined || v === null || v === '' || (typeof v === 'number' && !Number.isFinite(v))) return '—';
  const d = new Date(typeof v === 'number' || /^\d+$/.test(String(v)) ? Number(v) : v);
  if (Number.isNaN(d.getTime())) return typeof v === 'string' && v.trim() && v.trim() !== 'NaN' ? v : '—';
  return d.toLocaleString();
}

export function fmtRelative(v) {
  if (v === undefined || v === null || v === '' || (typeof v === 'number' && !Number.isFinite(v))) return '—';
  const d = new Date(typeof v === 'number' || /^\d+$/.test(String(v)) ? Number(v) : v);
  const ts = d.getTime();
  if (Number.isNaN(ts)) return typeof v === 'string' && v.trim() && v.trim() !== 'NaN' ? v : '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function debounce(fn, ms = 220) {
  let timer = null;
  const debounced = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, ms);
  };
  debounced.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return debounced;
}

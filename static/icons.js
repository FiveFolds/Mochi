/**
 * static/icons.js - Offline CSP-safe Inline SVG Icon Registry
 *
 * Crisp 24x24 geometric stroke icons (stroke-width="1.75") including the
 * Kamakura Shrine-Cat Seal (`mochi`, plus unframed `mochi_mark` for the
 * solid bookplate lockup), all canonical navigation & UI icons, and
 * backward-compatible legacy aliases.
 *
 * 100% safe under Node MockDocument (never calls document.createElementNS).
 */

const CANONICAL = {
  // Brand — Single outlined shrine-cat seal (26px rail / 28px welcome)
  mochi:
    '<rect x="3" y="3" width="18" height="18" rx="4.5"/>' +
    '<path d="M7.5 14.2V9.2L10.1 11.3c.6-.22 1.25-.34 1.9-.34s1.3.12 1.9.34l2.6-2.1v5a4.5 4.5 0 0 1-9 0Z"/>' +
    '<path d="M10.2 14h.01"/><path d="M13.8 14h.01"/>',

  // Brand — Unframed cat geometry for solid 42px pine bookplate lockup
  mochi_mark:
    '<path d="M6.2 15.2V8.2L9.6 11c.75-.28 1.55-.42 2.4-.42s1.65.14 2.4.42l3.4-2.8v7a5.8 5.8 0 0 1-11.6 0Z"/>' +
    '<path d="M9.8 14.6h.01"/><path d="M14.2 14.6h.01"/>',

  // Navigation (17 routes)
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  memories:
    '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.5"/>' +
    '<path d="M9 2v4"/><path d="M15 2v4"/><path d="M9 18v4"/><path d="M15 18v4"/>' +
    '<path d="M2 9h4"/><path d="M2 15h4"/><path d="M18 9h4"/><path d="M18 15h4"/>',
  profiles:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>' +
    '<path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  sessions:
    '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/><path d="M12 7v5l3 2"/>',
  skills: '<path d="M13 2 4 14h7l-1 8 10-12h-7l0-8z"/>',
  mcp:
    '<circle cx="12" cy="12" r="2.5"/><circle cx="5" cy="6" r="2"/><circle cx="19" cy="6" r="2"/>' +
    '<circle cx="5" cy="18" r="2"/><circle cx="19" cy="18" r="2"/>' +
    '<path d="m9.8 10.2-3.2-2.7"/><path d="m14.2 10.2 3.2-2.7"/><path d="m9.8 13.8-3.2 2.7"/><path d="m14.2 13.8 3.2 2.7"/>',
  cron: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  webhooks:
    '<circle cx="12" cy="12" r="2"/><path d="M8.5 15.5a5 5 0 0 1 0-7"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>' +
    '<path d="M5.6 18.4a9 9 0 0 1 0-12.8"/><path d="M18.4 5.6a9 9 0 0 1 0 12.8"/>',
  status: '<path d="M3 12h4l2.5-6 4 12 2.5-6h5"/>',
  sandbox: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m8 10 3 2.5L8 15"/><path d="M13 15h4"/>',
  logs:
    '<path d="M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/>' +
    '<path d="M8 9h8"/><path d="M8 13h8"/><path d="M8 17h5"/>',
  analytics: '<path d="M4 20h16"/><path d="M7 16v-5"/><path d="M12 16V8"/><path d="M17 16v-8"/>',
  config:
    '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/>' +
    '<circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',
  keys: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8"/><path d="m17 6 2 2"/><path d="m14 9 2 2"/>',
  channels:
    '<path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1.5"/>',
  pairing:
    '<rect x="5" y="2" width="14" height="20" rx="2.5"/><path d="M12 18h.01"/><path d="M9 6h6"/>',
  system: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',

  // UI & Actions
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7.5"/><path d="m20.5 20.5-4.2-4.2"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  refresh: '<path d="M21 3v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 9"/><path d="M3 21v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 15"/>',
  play: '<polygon points="6 4 20 12 6 20 6 4"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5"/><path d="M12 3v12"/>',
  export: '<path d="M12 3v12"/><path d="m17 8-5-5-5 5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  eye_off:
    '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/>' +
    '<path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/>' +
    '<path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.4-2"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8"/><path d="m17 6 2 2"/><path d="m14 9 2 2"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  folder_open:
    '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
  file_code:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>' +
    '<path d="m10 13-2 2 2 2"/><path d="m14 13 2 2-2 2"/>',
  chevron_down: '<path d="m6 9 6 6 6-6"/>',
  chevron_right: '<path d="m9 6 6 6-6 6"/>',
  arrow_up: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
  arrow_down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  arrow_left: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
  arrow_right: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  sidebar: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
  menu: '<path d="M3 12h18"/><path d="M3 6h18"/><path d="M3 18h18"/>',
  sun:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/>' +
    '<path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/>' +
    '<path d="M2 12h2"/><path d="M20 12h2"/>' +
    '<path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  sliders:
    '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/>' +
    '<circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="m10 14 11-11"/>',
  command:
    '<path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/>',
  keyboard:
    '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01"/><path d="M10 9h.01"/>' +
    '<path d="M14 9h.01"/><path d="M18 9h.01"/><path d="M7 13h.01"/><path d="M11 13h.01"/>' +
    '<path d="M15 13h.01"/><path d="M8 16h8"/>',
  database:
    '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5"/>' +
    '<path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3"/>',
  code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  person: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
};

const ALIASES = {
  add: CANONICAL.plus,
  add_comment:
    '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/>',
  delete: CANONICAL.trash,
  content_copy: CANONICAL.copy,
  visibility: CANONICAL.eye,
  visibility_off: CANONICAL.eye_off,
  expand_more: CANONICAL.chevron_down,
  arrow_back: CANONICAL.arrow_left,
  arrow_forward: CANONICAL.arrow_right,
  arrow_upward: CANONICAL.arrow_up,
  arrow_downward: CANONICAL.arrow_down,
  chat_bubble: CANONICAL.chat,
  monitoring: CANONICAL.status,
  settings: CANONICAL.config,
  tune: CANONICAL.sliders,
  hub: CANONICAL.mcp,
  bolt: CANONICAL.skills,
  schedule: CANONICAL.cron,
  group: CANONICAL.profiles,
  memory: CANONICAL.memories,
  article: CANONICAL.logs,
  description: CANONICAL.file,
  deployed_code:
    '<path d="m12 2 9 5v10l-9 5-9-5V7l9-5z"/><path d="M12 22V12"/><path d="m21 7-9 5-9-5"/>',
  error_outline: CANONICAL.alert,
  neurology: CANONICAL.mochi,
  note_add:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M12 18v-6"/><path d="M9 15h6"/>',
  passkey: CANONICAL.key,
  play_arrow: CANONICAL.play,
  receipt_long: CANONICAL.logs,
  sensors: CANONICAL.webhooks,
  speed: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
};

const PATHS = Object.freeze(Object.assign(Object.create(null), CANONICAL, ALIASES));

export const ICONS = PATHS;

function escapeAttr(val) {
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Returns raw <svg> HTML string for an allowlisted icon name. */
export function iconSvg(name, size = 16, cls = '') {
  if (typeof name !== 'string' || !Object.hasOwn(PATHS, name)) return '';
  const body = PATHS[name];
  const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Math.min(96, Math.round(Number(size))) : 16;
  const safeCls = cls ? escapeAttr(String(cls).trim()) : '';
  const classAttr = safeCls ? ` class="mochi-svg ${safeCls}"` : ' class="mochi-svg"';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${classAttr}>${body}</svg>`;
}

/** Creates a DOM element wrapping the inline SVG icon (MockDocument-safe). */
export function icon(name, size = 16, cls = '') {
  if (typeof document === 'undefined') return null;
  const wrap = document.createElement('span');
  wrap.className = cls ? `mochi-icon ${cls}` : 'mochi-icon';
  wrap.setAttribute('aria-hidden', 'true');
  const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Math.min(96, Math.round(Number(size))) : 16;
  wrap.style.width = `${px}px`;
  wrap.style.height = `${px}px`;
  wrap.innerHTML = iconSvg(name, px);
  return wrap;
}

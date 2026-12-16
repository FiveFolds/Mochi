/**
 * static/workspace.js - Kamakura / Mochi Workspace File Explorer & File Inspector
 *
 * Responsibilities:
 * 1. Real REST interactions with GET /api/workspace/files and GET /api/workspace/file.
 * 2. Clickable breadcrumb navigation bar (#breadcrumbBar) with root (~) and item count.
 * 3. Accessible keyboard-navigable file tree (#fileTree) with tabular-nums file sizes.
 * 4. File Inspector (#previewArea) with line-numbered code table (#previewCodeTable),
 *    Markdown rich/raw toggle (#btnToggleMarkdownView), Copy Path, Copy Content, and
 *    "Ask Mochi" button wired to options.onAskAboutFile(filePath).
 * 5. Clear, calm states for binary files, 403 restricted files, 413 oversized files,
 *    404 missing files, and empty directories.
 */

import { renderMarkdown } from './chat.js';
import { icon as svgIcon } from './icons.js';

// ── State ────────────────────────────────────────────────────────────────────

let currentDirectory = '.';
let previewedFilePath = null;
let cachedFileContent = '';
let cachedFileIsBinary = false;
let isMarkdownRichView = true;
let dirRequestSeq = 0;
let fileRequestSeq = 0;

let authFetch =
  typeof window !== 'undefined' && typeof window.fetch === 'function'
    ? window.fetch.bind(window)
    : (typeof fetch === 'function' ? fetch : null);
let onAskAboutFileCallback = null;
let toastCallback = null;

// ── Initialization ───────────────────────────────────────────────────────────

export function initWorkspace(options = {}) {
  authFetch =
    options.fetchWithAuth ||
    (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : (typeof fetch === 'function' ? fetch : null));
  onAskAboutFileCallback = typeof options.onAskAboutFile === 'function' ? options.onAskAboutFile : null;
  toastCallback = typeof options.onToast === 'function'
    ? options.onToast
    : (typeof options.showToast === 'function' ? options.showToast : null);

  if (typeof document === 'undefined') return;

  const btnRefresh = document.getElementById('btnRefreshFiles');
  const btnUpDir = document.getElementById('btnUpDir');
  const btnBack = document.getElementById('btnBackToTree') || document.getElementById('btnBackToFileTree');
  const btnCopyPath = document.getElementById('btnCopyPreviewPath');
  const btnCopyContent = document.getElementById('btnCopyPreviewContent');
  const btnToggleMd = document.getElementById('btnToggleMarkdownView');
  const btnMobileClose = document.getElementById('btnMobileWorkspaceClose');

  if (btnRefresh && !btnRefresh.__mochiWsBound) {
    btnRefresh.__mochiWsBound = true;
    btnRefresh.addEventListener('click', () => refreshWorkspace());
  }

  if (btnUpDir && !btnUpDir.__mochiWsBound) {
    btnUpDir.__mochiWsBound = true;
    btnUpDir.addEventListener('click', () => navigateUpDirectory());
  }

  if (btnBack && !btnBack.__mochiWsBound) {
    btnBack.__mochiWsBound = true;
    btnBack.addEventListener('click', () => closeFilePreview());
  }

  if (btnCopyPath && !btnCopyPath.__mochiWsBound) {
    btnCopyPath.__mochiWsBound = true;
    btnCopyPath.addEventListener('click', () => copyPreviewPath(btnCopyPath));
  }

  if (btnCopyContent && !btnCopyContent.__mochiWsBound) {
    btnCopyContent.__mochiWsBound = true;
    btnCopyContent.addEventListener('click', () => copyPreviewContent(btnCopyContent));
  }

  if (btnToggleMd && !btnToggleMd.__mochiWsBound) {
    btnToggleMd.__mochiWsBound = true;
    btnToggleMd.addEventListener('click', () => toggleMarkdownPreview());
  }

  if (btnMobileClose && !btnMobileClose.__mochiWsBound) {
    btnMobileClose.__mochiWsBound = true;
    btnMobileClose.addEventListener('click', () => closeMobileWorkspace());
  }

  ensureAskMochiButton();
  loadDirectory('.');
}

function ensureAskMochiButton() {
  if (typeof document === 'undefined') return null;

  let btnAsk =
    document.getElementById('btnAskAboutFile') ||
    document.getElementById('btnAskMochi') ||
    document.querySelector('#previewArea [data-ask-mochi]');

  if (!btnAsk) {
    const host =
      document.querySelector('#previewArea .preview-actions') ||
      document.querySelector('#previewArea .preview-path-bar') ||
      document.querySelector('#previewArea .preview-header');
    if (host) {
      btnAsk = document.createElement('button');
      btnAsk.type = 'button';
      btnAsk.id = 'btnAskAboutFile';
      btnAsk.className = 'preview-action-btn preview-ask-btn';
      btnAsk.title = 'Ask Mochi about this file';
      const ic = svgIcon('chat', 13);
      if (ic) btnAsk.appendChild(ic);
      const label = document.createElement('span');
      label.textContent = 'Ask Mochi';
      btnAsk.appendChild(label);
      host.appendChild(btnAsk);
    }
  }

  if (btnAsk && !btnAsk.__mochiWsBound) {
    btnAsk.__mochiWsBound = true;
    btnAsk.addEventListener('click', () => {
      if (!previewedFilePath) return;
      if (onAskAboutFileCallback) {
        onAskAboutFileCallback(previewedFilePath);
      } else {
        fallbackInsertAskPrompt(previewedFilePath);
      }
      closeMobileWorkspace();
    });
  }

  return btnAsk;
}

function fallbackInsertAskPrompt(filePath) {
  if (typeof document === 'undefined') return;
  const input = document.getElementById('messageInput');
  if (!input) return;
  const prefix = `Inspect \`${filePath}\`: `;
  const current = String(input.value || '');
  input.value = current.trim() ? `${prefix}${current}` : prefix;
  if (typeof input.focus === 'function') input.focus();
  const btnSend = document.getElementById('btnSend');
  if (btnSend) btnSend.disabled = false;
}

// ── Directory Navigation & Tree Rendering ────────────────────────────────────

export async function loadDirectory(dirPath = '.') {
  if (typeof document === 'undefined') return;
  currentDirectory = dirPath || '.';
  const reqSeq = ++dirRequestSeq;
  closeFilePreviewUI();

  const fileTree = document.getElementById('fileTree');
  if (fileTree) {
    fileTree.replaceChildren();
    const loading = document.createElement('div');
    loading.className = 'ws-loading';
    loading.textContent = 'Loading files…';
    fileTree.appendChild(loading);
  }

  renderBreadcrumbs(currentDirectory, null);
  updateUpButtonState();

  if (!authFetch) return;

  try {
    const relPath = currentDirectory === '.' ? '' : cleanPath(currentDirectory).join('/');
    const url = `/api/workspace/files?path=${encodeURIComponent(relPath)}`;
    const res = await authFetch(url);
    if (reqSeq !== dirRequestSeq) return;

    if (!res || !res.ok) {
      const errData = res ? await res.json().catch(() => null) : null;
      const msg = res && res.status === 403
        ? 'Access to this directory is restricted by workspace policy.'
        : (errData?.error || `Failed to list files (HTTP ${res ? res.status : 'error'})`);
      renderTreeError(msg);
      return;
    }

    const data = await res.json();
    if (reqSeq !== dirRequestSeq) return;

    const entries = Array.isArray(data?.entries) ? data.entries : [];
    renderFileTree(entries);
    appendBreadcrumbCount(entries.length);
  } catch (err) {
    if (reqSeq !== dirRequestSeq) return;
    renderTreeError(err?.message || 'Unable to reach workspace API.');
  }
}

function appendBreadcrumbCount(count) {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('breadcrumbBar');
  if (!bar) return;
  const existing = bar.querySelector('.breadcrumb-count');
  if (existing) existing.remove();
  const c = document.createElement('span');
  c.className = 'breadcrumb-count tabular-nums';
  c.textContent = `${count} ${count === 1 ? 'item' : 'items'}`;
  bar.appendChild(c);
}

function renderTreeError(message) {
  if (typeof document === 'undefined') return;
  const fileTree = document.getElementById('fileTree');
  if (!fileTree) return;

  fileTree.replaceChildren();
  const box = document.createElement('div');
  box.className = 'ws-error';

  const ic = svgIcon('alert', 16);
  if (ic) box.appendChild(ic);

  const text = document.createElement('span');
  text.textContent = message;
  box.appendChild(text);

  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'preview-action-btn';
  retry.textContent = 'Retry';
  retry.addEventListener('click', () => loadDirectory(currentDirectory));
  box.appendChild(retry);

  fileTree.appendChild(box);
}

function renderFileTree(entries) {
  if (typeof document === 'undefined') return;
  const fileTree = document.getElementById('fileTree');
  if (!fileTree) return;

  fileTree.replaceChildren();

  if (entries.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'ws-empty';
    const ic = svgIcon('folder_open', 20) || svgIcon('folder', 20);
    if (ic) emptyEl.appendChild(ic);
    const label = document.createElement('span');
    label.textContent = 'This folder is empty';
    emptyEl.appendChild(label);
    fileTree.appendChild(emptyEl);
    return;
  }

  const list = document.createElement('ul');
  list.className = 'file-tree-list';
  list.setAttribute('role', 'group');

  for (const entry of entries) {
    const item = document.createElement('li');
    item.className = `file-tree-item ${entry.isDirectory ? 'item-dir' : 'item-file'}`;
    item.setAttribute('role', 'treeitem');
    item.setAttribute('tabindex', '0');

    const iconWrap = document.createElement('span');
    iconWrap.className = 'file-item-icon';
    const [iconName, iconSize, iconColor] = entry.isDirectory
      ? ['folder', 15, 'var(--warn)']
      : getFileIconSpec(entry.name);
    const svg = svgIcon(iconName, iconSize);
    if (svg) {
      iconWrap.appendChild(svg);
      iconWrap.style.color = iconColor;
    }

    const name = document.createElement('span');
    name.className = 'file-item-name';
    name.textContent = entry.name;
    name.title = entry.path || entry.name;

    item.appendChild(iconWrap);
    item.appendChild(name);

    if (!entry.isDirectory && typeof entry.size === 'number') {
      const size = document.createElement('span');
      size.className = 'file-item-size tabular-nums';
      size.textContent = formatBytes(entry.size);
      item.appendChild(size);
    }

    const activate = () => {
      if (entry.isDirectory) {
        loadDirectory(entry.path);
      } else {
        inspectFile(entry.path);
      }
    };

    item.addEventListener('click', activate);
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.preventDefault) e.preventDefault();
        activate();
      }
    });

    list.appendChild(item);
  }

  fileTree.appendChild(list);
}

// ── File Content Inspection & Preview ────────────────────────────────────────

export async function inspectFile(filePath) {
  if (typeof document === 'undefined' || !filePath) return;

  previewedFilePath = String(filePath);
  cachedFileContent = '';
  cachedFileIsBinary = false;
  const reqSeq = ++fileRequestSeq;

  const fileTree = document.getElementById('fileTree');
  const previewArea = document.getElementById('previewArea');

  if (fileTree) fileTree.hidden = true;
  if (previewArea) previewArea.hidden = false;

  renderBreadcrumbs(currentDirectory, previewedFilePath);
  updateUpButtonState();
  ensureAskMochiButton();

  const pathText = document.getElementById('previewFilePath') || document.getElementById('previewPathText');
  const sizeBadge = document.getElementById('previewFileSize') || document.getElementById('previewSizeBadge');
  const btnToggleMd = document.getElementById('btnToggleMarkdownView');
  const btnCopyContent = document.getElementById('btnCopyPreviewContent');
  const codeWrap = document.getElementById('previewCodeWrap');
  const mdWrap = document.getElementById('previewMd');
  const binaryWrap = document.getElementById('previewBinary');
  const table = document.getElementById('previewCodeTable');

  if (pathText) {
    const fileName = previewedFilePath.split('/').pop() || previewedFilePath;
    pathText.textContent = fileName;
    pathText.title = previewedFilePath;
  }
  if (sizeBadge) sizeBadge.textContent = '';
  if (btnToggleMd) btnToggleMd.hidden = true;
  if (btnCopyContent) btnCopyContent.disabled = true;

  if (codeWrap) codeWrap.hidden = false;
  if (mdWrap) mdWrap.hidden = true;
  if (binaryWrap) binaryWrap.hidden = true;

  if (table) {
    table.replaceChildren();
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.className = 'line-code ws-loading';
    td.textContent = 'Loading file…';
    tr.appendChild(td);
    table.appendChild(tr);
  }

  if (!authFetch) return;

  try {
    const relPath = cleanPath(previewedFilePath).join('/');
    const url = `/api/workspace/file?path=${encodeURIComponent(relPath)}`;
    const res = await authFetch(url);
    if (reqSeq !== fileRequestSeq) return;

    if (!res || !res.ok) {
      if (res && res.status === 413) {
        renderNoticeCard({
          iconName: 'alert',
          tone: 'warn',
          title: 'File Too Large',
          subtitle: previewedFilePath,
          description: 'This file exceeds the 2 MB inline inspection limit.',
        });
        return;
      }
      if (res && res.status === 403) {
        renderNoticeCard({
          iconName: 'lock',
          tone: 'danger',
          title: 'Restricted File',
          subtitle: previewedFilePath,
          description: 'Access to sensitive files (such as .env, keys, or .git) is blocked by workspace security policy.',
        });
        return;
      }
      if (res && res.status === 404) {
        renderNoticeCard({
          iconName: 'file',
          tone: 'muted',
          title: 'File Not Found',
          subtitle: previewedFilePath,
          description: 'This file no longer exists in the workspace.',
        });
        return;
      }
      const errData = res ? await res.json().catch(() => null) : null;
      renderNoticeCard({
        iconName: 'alert',
        tone: 'danger',
        title: 'Could Not Open File',
        subtitle: previewedFilePath,
        description: errData?.error || `Server returned HTTP ${res ? res.status : 'error'}.`,
      });
      return;
    }

    const data = await res.json();
    if (reqSeq !== fileRequestSeq) return;

    cachedFileContent = typeof data?.content === 'string' ? data.content : '';
    cachedFileIsBinary = Boolean(data?.isBinary);

    if (sizeBadge && typeof data?.size === 'number') {
      sizeBadge.textContent = formatBytes(data.size);
    }

    if (cachedFileIsBinary) {
      renderNoticeCard({
        iconName: 'file',
        tone: 'muted',
        title: 'Binary File',
        subtitle: `${previewedFilePath}${typeof data?.size === 'number' ? ` (${formatBytes(data.size)})` : ''}`,
        description: 'Binary assets cannot be displayed in the text inspector.',
      });
      return;
    }

    if (btnCopyContent) btnCopyContent.disabled = false;

    const isMd = isMarkdownFile(previewedFilePath);
    if (btnToggleMd) {
      btnToggleMd.hidden = !isMd;
      btnToggleMd.textContent = isMarkdownRichView ? 'Raw' : 'Preview';
    }

    if (isMd && isMarkdownRichView) {
      renderMarkdownPreviewPane(cachedFileContent);
    } else {
      renderCodePreviewPane(cachedFileContent);
    }
  } catch (err) {
    if (reqSeq !== fileRequestSeq) return;
    renderNoticeCard({
      iconName: 'alert',
      tone: 'danger',
      title: 'Inspection Failed',
      subtitle: previewedFilePath,
      description: err?.message || 'Unable to load file content.',
    });
  }
}

function renderCodePreviewPane(content) {
  const codeWrap = document.getElementById('previewCodeWrap');
  const mdWrap = document.getElementById('previewMd');
  const binaryWrap = document.getElementById('previewBinary');

  if (codeWrap) codeWrap.hidden = false;
  if (mdWrap) mdWrap.hidden = true;
  if (binaryWrap) binaryWrap.hidden = true;

  const table = document.getElementById('previewCodeTable');
  if (!table) return;

  table.replaceChildren();
  const lines = String(content ?? '').split('\n');
  const useFrag = typeof document.createDocumentFragment === 'function';
  const target = useFrag ? document.createDocumentFragment() : table;

  for (let i = 0; i < lines.length; i++) {
    const tr = document.createElement('tr');

    const tdNum = document.createElement('td');
    tdNum.className = 'line-num tabular-nums';
    tdNum.textContent = String(i + 1);

    const tdCode = document.createElement('td');
    tdCode.className = 'line-code';
    tdCode.textContent = lines[i] === '' ? ' ' : lines[i];

    tr.appendChild(tdNum);
    tr.appendChild(tdCode);
    target.appendChild(tr);
  }

  if (useFrag) {
    table.appendChild(target);
  }
}

function renderMarkdownPreviewPane(content) {
  const codeWrap = document.getElementById('previewCodeWrap');
  const mdWrap = document.getElementById('previewMd');
  const binaryWrap = document.getElementById('previewBinary');

  if (codeWrap) codeWrap.hidden = true;
  if (mdWrap) mdWrap.hidden = false;
  if (binaryWrap) binaryWrap.hidden = true;

  if (mdWrap) {
    mdWrap.innerHTML = renderMarkdown(content);
    wirePreviewCodeCopyButtons(mdWrap);
  }
}

function wirePreviewCodeCopyButtons(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return;
  container.querySelectorAll('.btn-copy-code').forEach((btn) => {
    btn.onclick = (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      const wrap = typeof btn.closest === 'function' ? btn.closest('.code-block-wrap') : btn.parentElement?.parentElement;
      const code = wrap ? wrap.querySelector('code') : null;
      if (code) {
        copyTextWithFeedback(code.textContent || '', btn, 'Copy');
      }
    };
  });
}

function renderNoticeCard({ iconName, tone = 'muted', title, subtitle, description }) {
  const codeWrap = document.getElementById('previewCodeWrap');
  const mdWrap = document.getElementById('previewMd');
  const binaryWrap = document.getElementById('previewBinary');

  if (codeWrap) codeWrap.hidden = true;
  if (mdWrap) mdWrap.hidden = true;
  if (!binaryWrap) return;

  binaryWrap.hidden = false;
  binaryWrap.replaceChildren();

  const card = document.createElement('div');
  card.className = `binary-card binary-card-${tone}`;

  const iconBox = document.createElement('div');
  iconBox.className = 'binary-icon';
  const ic = svgIcon(iconName, 22);
  if (ic) iconBox.appendChild(ic);

  const titleEl = document.createElement('div');
  titleEl.className = 'binary-title';
  titleEl.textContent = title;

  const subEl = document.createElement('div');
  subEl.className = 'binary-subtitle tabular-nums';
  subEl.textContent = subtitle || '';

  const descEl = document.createElement('div');
  descEl.className = 'binary-desc';
  descEl.textContent = description || '';

  card.appendChild(iconBox);
  card.appendChild(titleEl);
  if (subtitle) card.appendChild(subEl);
  card.appendChild(descEl);
  binaryWrap.appendChild(card);
}

export function closeFilePreview() {
  closeFilePreviewUI();
  loadDirectory(currentDirectory);
}

function closeFilePreviewUI() {
  previewedFilePath = null;
  cachedFileContent = '';
  cachedFileIsBinary = false;
  if (typeof document === 'undefined') return;

  const fileTree = document.getElementById('fileTree');
  const previewArea = document.getElementById('previewArea');

  if (fileTree) fileTree.hidden = false;
  if (previewArea) previewArea.hidden = true;

  renderBreadcrumbs(currentDirectory, null);
  updateUpButtonState();
}

function toggleMarkdownPreview() {
  isMarkdownRichView = !isMarkdownRichView;
  const btn = document.getElementById('btnToggleMarkdownView');
  if (btn) {
    btn.textContent = isMarkdownRichView ? 'Raw' : 'Preview';
  }
  if (cachedFileIsBinary) return;

  if (isMarkdownRichView) {
    renderMarkdownPreviewPane(cachedFileContent);
  } else {
    renderCodePreviewPane(cachedFileContent);
  }
}

// ── Breadcrumb Navigation ────────────────────────────────────────────────────

/**
 * Splits and sanitizes a workspace path into segments, omitting empty segments and '.' entries.
 */
export function cleanPath(p) {
  if (!p || typeof p !== 'string') return [];
  return p.replace(/^\/+|\/+$/g, '').split('/').filter((x) => x && x !== '.');
}

/**
 * Resolves a path into breadcrumb segments starting with '~'.
 */
export function parseBreadcrumbs(p) {
  if (!p || p === '.') return ['~'];
  const segments = cleanPath(p);
  return ['~', ...segments];
}

function renderBreadcrumbs(dirPath, filePath) {
  if (typeof document === 'undefined') return;
  const bar = document.getElementById('breadcrumbBar');
  if (!bar) return;

  bar.replaceChildren();

  const rootSeg = document.createElement('button');
  rootSeg.type = 'button';
  rootSeg.className = 'breadcrumb-seg breadcrumb-link';
  rootSeg.textContent = '~';
  rootSeg.title = 'Workspace root';
  rootSeg.addEventListener('click', () => loadDirectory('.'));
  bar.appendChild(rootSeg);

  const targetPath = filePath || (dirPath === '.' ? '' : dirPath);
  if (!targetPath) return;

  const parts = cleanPath(targetPath);
  let accumulated = '';

  for (let i = 0; i < parts.length; i++) {
    const sep = document.createElement('span');
    sep.className = 'breadcrumb-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '/';
    bar.appendChild(sep);

    accumulated += (accumulated ? '/' : '') + parts[i];
    const isLast = i === parts.length - 1;

    if (!isLast) {
      const seg = document.createElement('button');
      seg.type = 'button';
      seg.className = 'breadcrumb-seg breadcrumb-link';
      seg.textContent = parts[i];
      const targetDir = accumulated;
      seg.addEventListener('click', () => loadDirectory(targetDir));
      bar.appendChild(seg);
    } else {
      const seg = document.createElement('span');
      seg.className = 'breadcrumb-seg breadcrumb-current';
      seg.textContent = parts[i];
      bar.appendChild(seg);
    }
  }
}

// ── Navigation Buttons ───────────────────────────────────────────────────────

export function refreshWorkspace() {
  if (previewedFilePath) {
    inspectFile(previewedFilePath);
  } else {
    loadDirectory(currentDirectory);
  }
}

export function navigateUpDirectory() {
  if (previewedFilePath) {
    closeFilePreview();
    return;
  }
  if (!currentDirectory || currentDirectory === '.') return;

  const parts = cleanPath(currentDirectory);
  parts.pop();
  const parent = parts.length > 0 ? parts.join('/') : '.';
  loadDirectory(parent);
}

function updateUpButtonState() {
  if (typeof document === 'undefined') return;
  const btnUp = document.getElementById('btnUpDir');
  if (!btnUp) return;

  const isAtRoot = (!currentDirectory || currentDirectory === '.') && !previewedFilePath;
  btnUp.disabled = isAtRoot;
}

function closeMobileWorkspace() {
  if (typeof document === 'undefined') return;
  const rightPanel = document.getElementById('rightPanel');
  const overlay = document.getElementById('mobileOverlay');
  if (rightPanel) rightPanel.classList.remove('open');
  if (overlay) {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar || !sidebar.classList.contains('open')) {
      overlay.classList.remove('visible');
    }
  }
}

// ── Copy Affordances ─────────────────────────────────────────────────────────

async function copyPreviewPath(btn) {
  if (!previewedFilePath) return;
  await copyTextWithFeedback(previewedFilePath, btn, 'Path');
}

async function copyPreviewContent(btn) {
  if (!cachedFileContent || cachedFileIsBinary) return;
  await copyTextWithFeedback(cachedFileContent, btn, 'Copy');
}

async function copyTextWithFeedback(text, btn, defaultLabel) {
  if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
    return;
  }
  try {
    await navigator.clipboard.writeText(String(text ?? ''));
    if (btn) {
      btn.textContent = 'Copied';
      btn.classList.add('copied');
      setTimeout(() => {
        btn.textContent = defaultLabel;
        btn.classList.remove('copied');
      }, 1800);
    }
    if (toastCallback) toastCallback('Copied to clipboard', 'success');
  } catch {
    if (toastCallback) toastCallback('Clipboard unavailable', 'warning');
  }
}

// ── Exported Pure Helpers (Unit & E2E Tested) ────────────────────────────────

export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getFileExtension(path) {
  if (typeof path !== 'string') return '';
  const base = path.split(/[\\/]/).pop() || '';
  const idx = base.lastIndexOf('.');
  return idx > 0 ? base.slice(idx + 1).toLowerCase() : '';
}

function isMarkdownFile(path) {
  return /\.(md|markdown|mdown)$/i.test(String(path || ''));
}

function getFileIconSpec(name) {
  const ext = getFileExtension(name);
  if (ext === 'json' || ext === 'yaml' || ext === 'yml' || ext === 'toml') {
    return ['sliders', 15, 'var(--info)'];
  }
  if (ext === 'md' || ext === 'markdown' || ext === 'txt') {
    return ['article', 15, 'var(--warn)'];
  }
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'html', 'css', 'sql'].includes(ext)) {
    return ['file_code', 15, 'var(--accent-text)'];
  }
  if (ext === 'sh' || ext === 'bash' || ext === 'zsh' || ext === 'ps1') {
    return ['terminal', 15, 'var(--ok)'];
  }
  return ['file', 15, 'var(--text-muted)'];
}

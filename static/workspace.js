/**
 * static/workspace.js - Mochi Web UI Workspace File Explorer & File Inspector
 * 
 * Responsibilities:
 * 1. REST interactions with GET /api/workspace/files and GET /api/workspace/file.
 * 2. Breadcrumb navigation bar with clickable parent segments and root (~).
 * 3. File Tree directory browser with folder navigation and formatted file sizes.
 * 4. File Inspector / Preview pane with line numbers, copy buttons, and header.
 * 5. Markdown rendering toggle (Rich preview vs raw text) for .md files.
 * 6. Clean binary file indicator for non-text assets.
 * 7. Refresh and "Up one level" directory navigation.
 */

import { renderMarkdown } from './chat.js';
import { icon as svgIcon } from './icons.js';

// ── State Variables ──────────────────────────────────────────────────────────

let currentDirectory = '.';
let previewedFilePath = null;
let cachedFileContent = '';
let isMarkdownRichView = true;

let authFetch = typeof window !== 'undefined' ? window.fetch : (typeof fetch !== 'undefined' ? fetch : null);

// ── Initialization ───────────────────────────────────────────────────────────

export function initWorkspace(options = {}) {
  authFetch = options.fetchWithAuth || (typeof window !== 'undefined' ? window.fetch : (typeof fetch !== 'undefined' ? fetch : null));

  const btnRefresh = document.getElementById('btnRefreshFiles');
  const btnUpDir = document.getElementById('btnUpDir');
  const btnBack = document.getElementById('btnBackToTree') || document.getElementById('btnBackToFileTree');
  const btnCopyPath = document.getElementById('btnCopyPreviewPath');
  const btnCopyContent = document.getElementById('btnCopyPreviewContent');
  const btnToggleMd = document.getElementById('btnToggleMarkdownView');
  const btnMobileClose = document.getElementById('btnMobileWorkspaceClose');

  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => refreshWorkspace());
  }

  if (btnUpDir) {
    btnUpDir.addEventListener('click', () => navigateUpDirectory());
  }

  if (btnBack) {
    btnBack.addEventListener('click', () => closeFilePreview());
  }

  if (btnCopyPath) {
    btnCopyPath.addEventListener('click', () => copyPreviewPath(btnCopyPath));
  }

  if (btnCopyContent) {
    btnCopyContent.addEventListener('click', () => copyPreviewContent(btnCopyContent));
  }

  if (btnToggleMd) {
    btnToggleMd.addEventListener('click', () => toggleMarkdownPreview());
  }

  if (btnMobileClose) {
    btnMobileClose.addEventListener('click', () => closeMobileWorkspace());
  }

  // Load root workspace on startup
  loadDirectory('.');
}

// ── Directory Navigation & Tree Rendering ────────────────────────────────────

/**
 * Loads and renders the file tree for a given workspace-relative directory path.
 */
export async function loadDirectory(dirPath = '.') {
  if (typeof document === 'undefined') return;
  currentDirectory = dirPath || '.';
  closeFilePreviewUI();

  const fileTree = document.getElementById('fileTree');
  if (fileTree) {
    fileTree.innerHTML = '<div class="ws-loading">Loading files...</div>';
  }

  renderBreadcrumbs(currentDirectory, null);
  updateUpButtonState();

  try {
    const cleanPath = currentDirectory === '.' ? '' : currentDirectory.replace(/^\/+/, '');
    const url = `/api/workspace/files?path=${encodeURIComponent(cleanPath)}`;
    const res = await authFetch(url);

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || `Failed to list files (${res.status})`);
    }

    const data = await res.json();
    renderFileTree(data.entries || []);
    const bar = document.getElementById('breadcrumbBar');
    if (bar) {
      const n = (data.entries || []).length;
      const c = document.createElement('span');
      c.className = 'breadcrumb-count';
      c.textContent = `${n} ${n === 1 ? 'item' : 'items'}`;
      bar.appendChild(c);
    }
  } catch (err) {
    console.error('[workspace] loadDirectory error:', err);
    if (fileTree) {
      fileTree.innerHTML = `<div class="ws-error">${escapeHtml(err.message)}</div>`;
    }
  }
}

function renderFileTree(entries) {
  if (typeof document === 'undefined') return;
  const fileTree = document.getElementById('fileTree');
  if (!fileTree) return;

  fileTree.replaceChildren();

  if (entries.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'ws-empty';
    emptyEl.textContent = 'Folder is empty';
    fileTree.appendChild(emptyEl);
    return;
  }

  const list = document.createElement('ul');
  list.className = 'file-tree-list';

  for (const entry of entries) {
    const item = document.createElement('li');
    item.className = `file-tree-item ${entry.isDirectory ? 'item-dir' : 'item-file'}`;

    const icon = document.createElement('span');
    icon.className = 'file-item-icon';
    const spec = entry.isDirectory ? ['folder', 16, 'var(--on-warning-container)'] : getFileIconSpec(entry.name);
    const svg = svgIcon(spec[0], spec[1]);
    if (svg) { icon.appendChild(svg); icon.style.color = spec[2]; } else { icon.textContent = entry.isDirectory ? '📁' : getFileIcon(entry.name); }

    const name = document.createElement('span');
    name.className = 'file-item-name';
    name.textContent = entry.name;
    name.title = entry.name;

    item.appendChild(icon);
    item.appendChild(name);

    if (!entry.isDirectory && typeof entry.size === 'number') {
      const size = document.createElement('span');
      size.className = 'file-item-size';
      size.textContent = formatBytes(entry.size);
      item.appendChild(size);
    }

    item.addEventListener('click', () => {
      if (entry.isDirectory) {
        loadDirectory(entry.path);
      } else {
        inspectFile(entry.path);
      }
    });

    list.appendChild(item);
  }

  fileTree.appendChild(list);
}

// ── File Content Inspection & Preview ────────────────────────────────────────

/**
 * Fetches and displays a file in the file inspector pane.
 */
export async function inspectFile(filePath) {
  previewedFilePath = filePath;
  const fileTree = document.getElementById('fileTree');
  const previewArea = document.getElementById('previewArea');

  if (fileTree) fileTree.style.display = 'none';
  if (previewArea) previewArea.style.display = 'flex';

  renderBreadcrumbs(currentDirectory, filePath);
  updateUpButtonState();

  const pathText = document.getElementById('previewFilePath') || document.getElementById('previewPathText');
  const sizeBadge = document.getElementById('previewFileSize') || document.getElementById('previewSizeBadge');
  const btnToggleMd = document.getElementById('btnToggleMarkdownView');
  const table = document.getElementById('previewCodeTable');

  if (pathText) {
    const fileName = filePath.split('/').pop() || filePath;
    pathText.textContent = fileName;
    pathText.title = filePath;
  }
  if (sizeBadge) sizeBadge.textContent = '';
  if (btnToggleMd) btnToggleMd.style.display = 'none';

  if (table) {
    table.replaceChildren();
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.className = 'line-code';
    td.style.padding = '12px';
    td.textContent = 'Loading file...';
    tr.appendChild(td);
    table.appendChild(tr);
  }

  try {
    const cleanPath = filePath.replace(/^\/+/, '');
    const url = `/api/workspace/file?path=${encodeURIComponent(cleanPath)}`;
    const res = await authFetch(url);

    if (!res.ok) {
      if (res.status === 413) {
        renderOversizedFileNotice(filePath);
        return;
      }
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || `Failed to read file (${res.status})`);
    }

    const data = await res.json();
    cachedFileContent = data.content || '';

    if (sizeBadge) sizeBadge.textContent = formatBytes(data.size);

    if (data.isBinary) {
      renderBinaryFileNotice(filePath, data.size);
      return;
    }

    const isMd = isMarkdownFile(filePath);
    if (btnToggleMd) {
      btnToggleMd.style.display = isMd ? 'inline-flex' : 'none';
      btnToggleMd.textContent = isMarkdownRichView ? 'Raw' : 'Preview';
    }

    if (isMd && isMarkdownRichView) {
      renderMarkdownPreviewPane(cachedFileContent);
    } else {
      renderCodePreviewPane(cachedFileContent);
    }
  } catch (err) {
    console.error('[workspace] inspectFile error:', err);
    renderErrorNotice(err.message);
  }
}

function renderCodePreviewPane(content) {
  const codeWrap = document.getElementById('previewCodeWrap');
  const mdWrap = document.getElementById('previewMd');
  const binaryWrap = document.getElementById('previewBinary');

  if (codeWrap) codeWrap.style.display = 'block';
  if (mdWrap) mdWrap.style.display = 'none';
  if (binaryWrap) binaryWrap.style.display = 'none';

  const table = document.getElementById('previewCodeTable');
  if (!table) return;

  table.replaceChildren();
  const lines = content.split('\n');

  const fragment = document.createDocumentFragment();
  for (let i = 0; i < lines.length; i++) {
    const tr = document.createElement('tr');

    const tdNum = document.createElement('td');
    tdNum.className = 'line-num';
    tdNum.textContent = String(i + 1);

    const tdCode = document.createElement('td');
    tdCode.className = 'line-code';
    tdCode.textContent = lines[i] || ' ';

    tr.appendChild(tdNum);
    tr.appendChild(tdCode);
    fragment.appendChild(tr);
  }

  table.appendChild(fragment);
}

function renderMarkdownPreviewPane(content) {
  const codeWrap = document.getElementById('previewCodeWrap');
  const mdWrap = document.getElementById('previewMd');
  const binaryWrap = document.getElementById('previewBinary');

  if (codeWrap) codeWrap.style.display = 'none';
  if (mdWrap) mdWrap.style.display = 'block';
  if (binaryWrap) binaryWrap.style.display = 'none';

  if (mdWrap) {
    mdWrap.innerHTML = renderMarkdown(content);
  }
}

function renderBinaryFileNotice(filePath, size) {
  const codeWrap = document.getElementById('previewCodeWrap');
  const mdWrap = document.getElementById('previewMd');
  const binaryWrap = document.getElementById('previewBinary');

  if (codeWrap) codeWrap.style.display = 'none';
  if (mdWrap) mdWrap.style.display = 'none';
  if (binaryWrap) {
    binaryWrap.style.display = 'flex';
    binaryWrap.innerHTML = `
      <div class="binary-card">
        <span class="binary-icon">📦</span>
        <div class="binary-title">Binary File</div>
        <div class="binary-subtitle">${escapeHtml(filePath)} (${formatBytes(size)})</div>
        <div class="binary-desc">Binary files cannot be inspected in the text viewer.</div>
      </div>
    `;
  }
}

function renderOversizedFileNotice(filePath) {
  const codeWrap = document.getElementById('previewCodeWrap');
  const mdWrap = document.getElementById('previewMd');
  const binaryWrap = document.getElementById('previewBinary');

  if (codeWrap) codeWrap.style.display = 'none';
  if (mdWrap) mdWrap.style.display = 'none';
  if (binaryWrap) {
    binaryWrap.style.display = 'flex';
    binaryWrap.innerHTML = `
      <div class="binary-card">
        <span class="binary-icon">⚠️</span>
        <div class="binary-title">File Too Large</div>
        <div class="binary-subtitle">${escapeHtml(filePath)}</div>
        <div class="binary-desc">This file exceeds the 2MB inspection limit.</div>
      </div>
    `;
  }
}

function renderErrorNotice(msg) {
  const codeWrap = document.getElementById('previewCodeWrap');
  const mdWrap = document.getElementById('previewMd');
  const binaryWrap = document.getElementById('previewBinary');

  if (codeWrap) codeWrap.style.display = 'block';
  if (mdWrap) mdWrap.style.display = 'none';
  if (binaryWrap) binaryWrap.style.display = 'none';

  const table = document.getElementById('previewCodeTable');
  if (table) {
    table.replaceChildren();
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.className = 'line-code';
    td.style.color = 'var(--error)';
    td.style.padding = '12px';
    td.textContent = `Error: ${msg}`;
    tr.appendChild(td);
    table.appendChild(tr);
  }
}

export function closeFilePreview() {
  closeFilePreviewUI();
  loadDirectory(currentDirectory);
}

function closeFilePreviewUI() {
  previewedFilePath = null;
  const fileTree = document.getElementById('fileTree');
  const previewArea = document.getElementById('previewArea');

  if (fileTree) fileTree.style.display = 'flex';
  if (previewArea) previewArea.style.display = 'none';

  renderBreadcrumbs(currentDirectory, null);
  updateUpButtonState();
}

function toggleMarkdownPreview() {
  isMarkdownRichView = !isMarkdownRichView;
  const btn = document.getElementById('btnToggleMarkdownView');
  if (btn) {
    btn.textContent = isMarkdownRichView ? 'Raw' : 'Preview';
  }

  if (isMarkdownRichView) {
    renderMarkdownPreviewPane(cachedFileContent);
  } else {
    renderCodePreviewPane(cachedFileContent);
  }
}

// ── Breadcrumb Navigation ────────────────────────────────────────────────────

/**
 * Splits and sanitizes a workspace path into path segments, omitting empty segments and redundant '.' entries.
 */
export function cleanPath(p) {
  if (!p || typeof p !== 'string') return [];
  return p.replace(/^\/+|\/+$/g, '').split('/').filter(x => x && x !== '.');
}

/**
 * Resolves a path into breadcrumb segments, starting with the root symbol '~'.
 */
export function parseBreadcrumbs(p) {
  if (!p || p === '.') return ['~'];
  const segments = cleanPath(p);
  return ['~', ...segments];
}

function renderBreadcrumbs(dirPath, filePath) {
  const bar = document.getElementById('breadcrumbBar');
  if (!bar) return;

  bar.replaceChildren();

  // Root segment (~)
  const rootSeg = document.createElement('span');
  rootSeg.className = 'breadcrumb-seg breadcrumb-link';
  rootSeg.textContent = '~';
  rootSeg.title = 'Workspace root';
  rootSeg.onclick = () => loadDirectory('.');
  bar.appendChild(rootSeg);

  const targetPath = filePath || (dirPath === '.' ? '' : dirPath);
  if (!targetPath) return;

  const parts = cleanPath(targetPath);
  let accumulated = '';

  for (let i = 0; i < parts.length; i++) {
    const sep = document.createElement('span');
    sep.className = 'breadcrumb-sep';
    sep.textContent = '/';
    bar.appendChild(sep);

    accumulated += (accumulated ? '/' : '') + parts[i];
    const isLast = (i === parts.length - 1);

    const seg = document.createElement('span');
    seg.textContent = parts[i];

    if (!isLast) {
      seg.className = 'breadcrumb-seg breadcrumb-link';
      const targetDir = accumulated;
      seg.onclick = () => loadDirectory(targetDir);
    } else {
      seg.className = 'breadcrumb-seg breadcrumb-current';
    }

    bar.appendChild(seg);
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

  const parts = currentDirectory.split('/').filter(Boolean);
  parts.pop();
  const parent = parts.length > 0 ? parts.join('/') : '.';
  loadDirectory(parent);
}

function updateUpButtonState() {
  const btnUp = document.getElementById('btnUpDir');
  if (!btnUp) return;

  const isAtRoot = (!currentDirectory || currentDirectory === '.') && !previewedFilePath;
  btnUp.disabled = isAtRoot;
}

function closeMobileWorkspace() {
  const rightPanel = document.getElementById('rightPanel');
  const overlay = document.getElementById('mobileOverlay');
  if (rightPanel) rightPanel.classList.remove('open');
  if (overlay) overlay.classList.remove('visible');
}

// ── Copy Affordances ─────────────────────────────────────────────────────────

async function copyPreviewPath(btn) {
  if (!previewedFilePath) return;
  await copyTextWithFeedback(previewedFilePath, btn, 'Path');
}

async function copyPreviewContent(btn) {
  if (!cachedFileContent) return;
  await copyTextWithFeedback(cachedFileContent, btn, 'Copy');
}

async function copyTextWithFeedback(text, btn, defaultLabel) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = defaultLabel; }, 2000);
    }
  } catch (err) {
    console.warn('[workspace] Copy failed:', err);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isMarkdownFile(path) {
  return /\.(md|markdown|mdown)$/i.test(path);
}

export function getFileExtension(path) {
  if (typeof path !== 'string') return '';
  const idx = path.lastIndexOf('.');
  return idx >= 0 ? path.slice(idx + 1).toLowerCase() : '';
}

function getFileIconSpec(name) {
  const ext = getFileExtension(name);
  if (ext === 'json') return ['settings', 15, 'var(--primary-container)'];
  if (ext === 'md' || ext === 'markdown') return ['article', 15, 'var(--on-warning-container)'];
  if (['ts','js','mjs','py','go','html','css'].includes(ext)) return ['code', 15, 'var(--primary-container)'];
  if (ext === 'sh' || ext === 'bash') return ['terminal', 15, 'var(--on-success-container)'];
  return ['description', 15, 'var(--on-surface-variant)'];
}

function getFileIcon(name) {
  const ext = getFileExtension(name);
  switch (ext) {
    case 'ts':
    case 'js':
    case 'mjs':
      return '📜';
    case 'json':
      return '⚙️';
    case 'md':
      return '📝';
    case 'html':
    case 'htm':
      return '🌐';
    case 'css':
      return '🎨';
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'svg':
    case 'ico':
      return '🖼️';
    default:
      return '📄';
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

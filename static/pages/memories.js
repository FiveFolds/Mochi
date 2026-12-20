/**
 * static/pages/memories.js - Memories, Owner Profile & Hindsight Browser
 *
 * Wired 100% to /api/memories* and /api/memories/hindsight/* endpoints.
 * Persistent toolbar (search + segmented tabs) stays outside loadInto()
 * so typing and refreshes never lose focus or active query.
 * Zero inline style attributes (strict CSP safe).
 */

import {
  h,
  clear,
  icon,
  pageHeader,
  toolbar,
  card,
  metricGrid,
  metricTile,
  kvGrid,
  button,
  badge,
  pillBadge,
  segmentedTabs,
  table,
  field,
  codeBlock,
  banner,
  openDrawer,
  confirmDialog,
  loadingState,
  emptyBox,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  listOf,
  fmtNum,
  fmtTime,
  fmtRelative,
  debounce,
} from './_ui.js';

const LESSON_KINDS = ['preference', 'style', 'correction', 'procedure'];
const SELF_KINDS = ['behavior', 'fact'];

function isActionOk(res) {
  return Boolean(res && res.ok && !(res.data && res.data.ok === false));
}

function downloadJson(filename, payload, ctx) {
  const text = JSON.stringify(payload, null, 2);
  if (ctx && typeof ctx.download === 'function') {
    ctx.download(filename, text);
    return true;
  }
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false;
  }
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}

function memoryProse(text) {
  const p = h('p', { class: 'dp-wrap-text', text: text || '' });
  if (p && p.style) p.style.maxInlineSize = '56ch';
  return p;
}

export async function mount(container, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const metricsHost = h('div');
  const tabsHost = h('div', { class: 'dp-toolbar-tabs' });
  const resultsEl = h('div', { class: 'dp-section' });

  let activeTab = 'facts';
  let latestData = null;
  let hindsightAvailable = false;
  let loader = null;
  let searchQuery = '';

  const searchInput = h('input', {
    type: 'search',
    class: 'dp-input dp-search-input',
    placeholder: 'Search facts, lessons, rules…',
    'aria-label': 'Search memories',
    autocomplete: 'off',
  });

  const runSearch = debounce(() => {
    searchQuery = searchInput.value.trim();
    reload(true);
  }, 220);

  searchInput.addEventListener('input', () => {
    runSearch();
  });

  function clearSearchAndFocus() {
    searchInput.value = '';
    searchQuery = '';
    if (typeof runSearch.cancel === 'function') runSearch.cancel();
    reload(true);
    if (typeof searchInput.focus === 'function') searchInput.focus();
  }

  function buildTabItems(data) {
    const counts = (data && data.counts) || {};
    const factsCount = counts.facts ?? listOf(data, 'facts').length;
    const lessonsCount = counts.lessons ?? listOf(data, 'lessons').length;
    const selfCount = counts.selfLessons ?? listOf(data, 'selfLessons').length;
    const items = [
      { id: 'facts', label: 'Facts', count: factsCount },
      { id: 'lessons', label: 'Lessons', count: lessonsCount },
      { id: 'self', label: 'Self-Lessons', count: selfCount },
      { id: 'profile', label: 'Owner Profile' },
    ];
    if (hindsightAvailable) {
      items.push({ id: 'hindsight', label: 'Hindsight' });
    }
    return items;
  }

  function renderTabs(data) {
    clear(tabsHost);
    const items = buildTabItems(data);
    if (!items.some((t) => t.id === activeTab)) {
      activeTab = 'facts';
    }
    tabsHost.append(
      segmentedTabs(items, activeTab, (next) => {
        activeTab = next;
        if (latestData) drawActiveTab(resultsEl, latestData);
      }),
    );
  }

  function renderMetrics(data) {
    clear(metricsHost);
    const counts = (data && data.counts) || {};
    const facts = listOf(data, 'facts');
    const lessons = listOf(data, 'lessons');
    const selfLessons = listOf(data, 'selfLessons');
    const procedures = listOf(data, 'procedures');
    const habits = listOf(data, 'habits');
    const total = counts.total ?? (facts.length + lessons.length + selfLessons.length + procedures.length + habits.length);
    const backendLabel = data?.memoryProvider === 'hindsight' ? 'Hindsight + SQLite' : `${data?.storageBackend || 'sqlite'} store`;
    metricsHost.append(
      metricGrid(
        metricTile('Total stored', fmtNum(total), backendLabel),
        metricTile('Facts', fmtNum(counts.facts ?? facts.length), 'Owner preferences & context'),
        metricTile('Lessons', fmtNum(counts.lessons ?? lessons.length), 'Style & workflow guidance'),
        metricTile('Self-lessons', fmtNum(counts.selfLessons ?? selfLessons.length), 'Operational guardrails'),
      ),
    );
  }

  function openAddDrawer(defaultKind = 'fact') {
    let kind = defaultKind;
    const errHost = h('div');
    const kindSpecificHost = h('div', { class: 'dp-form' });
    const lessonKindSel = h(
      'select',
      { class: 'dp-select' },
      LESSON_KINDS.map((k) => h('option', { value: k, text: k })),
    );
    const selfKindSel = h(
      'select',
      { class: 'dp-select' },
      SELF_KINDS.map((k) => h('option', { value: k, text: k })),
    );
    const evidenceInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Optional reason or source',
      autocomplete: 'off',
    });
    const textInput = h('textarea', {
      class: 'dp-textarea',
      rows: '5',
      maxlength: '600',
      placeholder: 'Write a concise durable fact, learned lesson, or self-correction rule…',
    });

    function syncKindFields() {
      clear(kindSpecificHost);
      if (kind === 'lesson') {
        kindSpecificHost.append(field('Lesson category', lessonKindSel, 'Applies immediately to chat and worker prompts.'));
      } else if (kind === 'self') {
        kindSpecificHost.append(
          field('Rule kind', selfKindSel),
          field('Evidence (optional)', evidenceInput, 'Short context for why this guardrail exists (rule text: 3–240 chars).'),
        );
      }
    }
    syncKindFields();

    const kindTabs = segmentedTabs(
      [
        { id: 'fact', label: 'Fact' },
        { id: 'lesson', label: 'Lesson' },
        { id: 'self', label: 'Self-Lesson' },
      ],
      kind,
      (next) => {
        kind = next;
        clear(errHost);
        syncKindFields();
      },
    );

    let drawerHandle = null;
    const submit = async () => {
      clear(errHost);
      const text = textInput.value.trim();
      if (!text) {
        errHost.append(banner('Memory content is required.', 'danger'));
        return;
      }
      if (kind === 'self' && (text.length < 3 || text.length > 240)) {
        errHost.append(banner('Self-lesson text must be between 3 and 240 characters.', 'danger'));
        return;
      }
      let res;
      if (kind === 'fact') {
        res = await act(ctx, ctx.api('/api/memories/facts', { method: 'POST', body: { text } }), 'Fact saved');
      } else if (kind === 'lesson') {
        res = await act(ctx, ctx.api('/api/memories/lessons', { method: 'POST', body: { kind: lessonKindSel.value, text } }), 'Lesson saved');
      } else {
        res = await act(
          ctx,
          ctx.api('/api/memories/self-lessons', {
            method: 'POST',
            body: {
              kind: selfKindSel.value,
              text,
              ...(evidenceInput.value.trim() ? { evidence: evidenceInput.value.trim() } : {}),
            },
          }),
          'Self-lesson saved',
        );
      }
      if (isActionOk(res)) {
        drawerHandle?.close();
        activeTab = kind === 'fact' ? 'facts' : kind === 'lesson' ? 'lessons' : 'self';
        await reload(true);
      } else {
        errHost.append(banner(errMsg(res, 'Could not save memory'), 'danger'));
      }
    };

    const formBody = h(
      'form',
      {
        class: 'dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      errHost,
      h('div', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Memory type' }), kindTabs),
      kindSpecificHost,
      field('Content', textInput, 'Credentials and prompt-injection patterns are rejected automatically.'),
    );

    drawerHandle = openDrawer({
      title: 'Add memory',
      subtitle: 'Save a single fact, lesson, or self-correction rule',
      body: formBody,
      footer: h(
        'div',
        { class: 'dp-row' },
        button('Cancel', () => drawerHandle?.close(), { ghost: true }),
        button('Save memory', submit, { primary: true }),
      ),
    });
  }

  function openEditFactDrawer(fact) {
    const errHost = h('div');
    const input = h('textarea', {
      class: 'dp-textarea',
      rows: '5',
      maxlength: '500',
    });
    input.value = fact.text || '';

    let drawerHandle = null;
    const save = async () => {
      clear(errHost);
      const next = input.value.trim();
      if (!next) {
        errHost.append(banner('Fact text cannot be empty.', 'danger'));
        return;
      }
      if (next === fact.text) {
        drawerHandle?.close();
        return;
      }
      const res = await act(
        ctx,
        ctx.api('/api/memories/facts', { method: 'PUT', body: { oldText: fact.text, newText: next } }),
        'Fact updated',
      );
      if (isActionOk(res)) {
        drawerHandle?.close();
        await reload(true);
      } else {
        errHost.append(banner(errMsg(res, 'Update failed'), 'danger'));
      }
    };

    drawerHandle = openDrawer({
      title: 'Edit fact',
      subtitle: `Scope: ${fact.scope || 'owner'}`,
      body: h(
        'form',
        {
          class: 'dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            save();
          },
        },
        errHost,
        field('Fact text', input, 'Maximum 500 characters.'),
      ),
      footer: h(
        'div',
        { class: 'dp-row' },
        button('Cancel', () => drawerHandle?.close(), { ghost: true }),
        button('Save changes', save, { primary: true }),
      ),
    });
  }

  function openImportDrawer() {
    const errHost = h('div');
    const jsonArea = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '10',
      placeholder: '{"facts": ["Preferred editor: Neovim"], "lessons": [{"kind": "style", "text": "Keep replies concise"}], "selfLessons": []}',
    });
    const fileInput = h('input', {
      type: 'file',
      accept: '.json,application/json',
      class: 'dp-input',
      onchange: async (e) => {
        const file = e.target && e.target.files && e.target.files[0];
        if (!file) return;
        try {
          jsonArea.value = await file.text();
          clear(errHost);
        } catch {
          clear(errHost);
          errHost.append(banner('Could not read the selected file.', 'danger'));
        }
      },
    });

    let drawerHandle = null;
    const submitImport = async () => {
      clear(errHost);
      const raw = jsonArea.value.trim();
      if (!raw) {
        errHost.append(banner('Paste a JSON payload or select a JSON file to import.', 'danger'));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        errHost.append(banner(`Invalid JSON: ${e?.message || 'parse error'}`, 'danger'));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errHost.append(banner('Expected a JSON object containing facts, lessons, or selfLessons arrays.', 'danger'));
        return;
      }
      const res = await ctx.api('/api/memories/import', { method: 'POST', body: parsed });
      if (!isActionOk(res)) {
        const msg = errMsg(res, 'Import failed');
        errHost.append(banner(msg, 'danger'));
        ctx.toast(msg, 'error');
        return;
      }
      const d = res.data || {};
      const summary = `Imported ${fmtNum(d.importedFacts || 0)} facts, ${fmtNum(d.importedLessons || 0)} lessons, ${fmtNum(d.importedSelf || 0)} self-lessons`;
      ctx.toast(summary, 'success');
      drawerHandle?.close();
      await reload(true);
    };

    drawerHandle = openDrawer({
      title: 'Import memories JSON',
      subtitle: 'Merge exported facts, lessons, and self-lessons into local SQLite storage',
      body: h(
        'div',
        { class: 'dp-form' },
        errHost,
        field('Upload JSON file', fileInput, 'Accepts files exported from this page.'),
        field('Or paste JSON payload', jsonArea, 'Supports { facts, lessons, selfLessons }. Unsafe entries are filtered automatically.'),
      ),
      footer: h(
        'div',
        { class: 'dp-row' },
        button('Cancel', () => drawerHandle?.close(), { ghost: true }),
        button('Import memories', submitImport, { primary: true, icon: 'upload' }),
      ),
    });
  }

  async function openHindsightPageDrawer(page) {
    const contentHost = h('div', { class: 'dp-section' }, loadingState(`Loading ${page.name}…`));
    const drawerHandle = openDrawer({
      title: page.name || 'Hindsight page',
      subtitle: page.folder ? `Folder: ${page.folder}` : `Page ID: ${page.id}`,
      body: contentHost,
      footer: button('Close', () => drawerHandle.close()),
    });
    const res = await ctx.api(`/api/memories/hindsight/pages/${encodeURIComponent(page.id)}`);
    clear(contentHost);
    if (!res.ok) {
      contentHost.append(banner(errMsg(res, 'Failed to load knowledge page'), 'danger'));
      return;
    }
    const d = res.data || {};
    contentHost.append(
      kvGrid([
        ['Page ID', h('code', { class: 'dp-mono', text: d.id || page.id })],
        ['Updated', fmtTime(d.timestamp || page.updatedAt)],
      ]),
      codeBlock(d.body || d.markdown || d.description || 'No synthesized content yet.', { title: 'Knowledge page content', copy: true }),
    );
  }

  function renderMemoryRow({ prose, badges, secondaryText, recordedAt, onEdit, onDelete }) {
    const metaItems = [];
    for (const b of badges || []) {
      if (b) metaItems.push(b);
    }
    if (secondaryText) {
      metaItems.push(h('span', { class: 'dp-muted', text: secondaryText }));
    }
    if (recordedAt) {
      metaItems.push(h('span', { class: 'dp-muted tabular-nums', title: fmtTime(recordedAt), text: fmtRelative(recordedAt) }));
    }

    const actions = [];
    if (onEdit) actions.push(button('Edit', onEdit, { size: 'sm', ghost: true, icon: 'edit' }));
    if (onDelete) actions.push(button('Delete', onDelete, { size: 'sm', danger: true, icon: 'trash' }));

    return h(
      'article',
      { class: 'dp-divided-item' },
      h(
        'div',
        { class: 'dp-between' },
        h(
          'div',
          { class: 'dp-stack' },
          memoryProse(prose),
          metaItems.length ? h('div', { class: 'dp-row' }, metaItems) : null,
        ),
        actions.length ? h('div', { class: 'dp-row-actions' }, actions) : null,
      ),
    );
  }

  function drawFactsPane(target, data) {
    const facts = listOf(data, 'facts');
    if (!facts.length) {
      target.append(
        emptyBox(
          searchQuery ? `No facts match "${searchQuery}".` : 'No owner facts stored yet.',
          searchQuery
            ? button('Clear search', clearSearchAndFocus, { size: 'sm' })
            : button('Add fact', () => openAddDrawer('fact'), { primary: true, size: 'sm', icon: 'plus' }),
        ),
      );
      return;
    }

    const listEl = h(
      'div',
      { class: 'dp-divided-list' },
      facts.map((f) =>
        renderMemoryRow({
          prose: f.text,
          badges: [badge(f.scope || 'owner', 'mono')],
          recordedAt: f.at,
          onEdit: () => openEditFactDrawer(f),
          onDelete: async () => {
            const ok = await confirmDialog({
              title: 'Delete owner fact',
              message: `Forget "${String(f.text || '').slice(0, 100)}"?`,
              confirmLabel: 'Delete',
              danger: true,
            });
            if (!ok) return;
            const res = await act(ctx, ctx.api('/api/memories/facts', { method: 'DELETE', body: { text: f.text } }), 'Fact deleted');
            if (isActionOk(res)) await reload(true);
          },
        }),
      ),
    );

    target.append(
      card(
        {
          title: 'Owner facts',
          subtitle: `${fmtNum(facts.length)} durable facts`,
        },
        listEl,
      ),
    );
  }

  function drawLessonsPane(target, data) {
    const lessons = listOf(data, 'lessons');
    if (!lessons.length) {
      target.append(
        emptyBox(
          searchQuery ? `No lessons match "${searchQuery}".` : 'No learned lessons recorded yet.',
          searchQuery
            ? button('Clear search', clearSearchAndFocus, { size: 'sm' })
            : button('Add lesson', () => openAddDrawer('lesson'), { primary: true, size: 'sm', icon: 'plus' }),
        ),
      );
      return;
    }

    const listEl = h(
      'div',
      { class: 'dp-divided-list' },
      lessons.map((l) =>
        renderMemoryRow({
          prose: l.text,
          badges: [
            badge(l.kind || 'preference', l.kind === 'correction' ? 'warn' : 'info'),
            badge(l.source || 'teaching', 'mono'),
          ],
          recordedAt: l.at,
          onDelete: async () => {
            const ok = await confirmDialog({
              title: 'Delete learned lesson',
              message: `Remove lesson "${String(l.text || '').slice(0, 100)}"?`,
              confirmLabel: 'Delete',
              danger: true,
            });
            if (!ok) return;
            const res = await act(ctx, ctx.api(`/api/memories/lessons/${encodeURIComponent(l.id)}`, { method: 'DELETE' }), 'Lesson removed');
            if (isActionOk(res)) await reload(true);
          },
        }),
      ),
    );

    target.append(
      card(
        {
          title: 'Learned lessons',
          subtitle: `${fmtNum(lessons.length)} style, preference, correction, and procedure lessons`,
        },
        listEl,
      ),
    );
  }

  function drawSelfLessonsPane(target, data) {
    const selfLessons = listOf(data, 'selfLessons');
    if (!selfLessons.length) {
      target.append(
        emptyBox(
          searchQuery ? `No self-lessons match "${searchQuery}".` : 'No self-correction rules recorded yet.',
          searchQuery
            ? button('Clear search', clearSearchAndFocus, { size: 'sm' })
            : button('Add self-lesson', () => openAddDrawer('self'), { primary: true, size: 'sm', icon: 'plus' }),
        ),
      );
      return;
    }

    const listEl = h(
      'div',
      { class: 'dp-divided-list' },
      selfLessons.map((s) =>
        renderMemoryRow({
          prose: s.text,
          badges: [badge(s.kind || 'behavior', s.kind === 'fact' ? 'info' : 'warn')],
          secondaryText: s.evidence || '',
          recordedAt: s.at,
          onDelete: async () => {
            const ok = await confirmDialog({
              title: 'Delete self-lesson',
              message: `Remove rule "${String(s.text || '').slice(0, 100)}"?`,
              confirmLabel: 'Delete',
              danger: true,
            });
            if (!ok) return;
            const res = await act(ctx, ctx.api(`/api/memories/self-lessons/${encodeURIComponent(s.id)}`, { method: 'DELETE' }), 'Rule removed');
            if (isActionOk(res)) await reload(true);
          },
        }),
      ),
    );

    target.append(
      card(
        {
          title: 'Self-correction rules',
          subtitle: `${fmtNum(selfLessons.length)} guardrails applied to future turns`,
        },
        listEl,
      ),
    );
  }

  function drawProfilePane(target, data) {
    const p = data.ownerProfile || {};
    const summaryInput = h('textarea', {
      class: 'dp-textarea',
      rows: '4',
      maxlength: '600',
      placeholder: 'Concise overview of how you work and what you use Mochi for…',
    });
    summaryInput.value = p.summary || '';

    const tzInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'UTC',
      autocomplete: 'off',
    });
    tzInput.value = p.timezone || (p.rhythm && p.rhythm.tz) || 'UTC';

    const projectsInput = h('textarea', { class: 'dp-textarea', rows: '4', placeholder: 'One project per line' });
    projectsInput.value = (p.projects || []).map((i) => (typeof i === 'string' ? i : i.text)).filter(Boolean).join('\n');

    const interestsInput = h('textarea', { class: 'dp-textarea', rows: '4', placeholder: 'One interest per line' });
    interestsInput.value = (p.interests || []).map((i) => (typeof i === 'string' ? i : i.text)).filter(Boolean).join('\n');

    const prefsInput = h('textarea', { class: 'dp-textarea', rows: '4', placeholder: 'One preference per line' });
    prefsInput.value = (p.preferences || []).map((i) => (typeof i === 'string' ? i : i.text)).filter(Boolean).join('\n');

    const splitLines = (v) => String(v || '').split('\n').map((s) => s.trim()).filter(Boolean);

    const saveProfile = async () => {
      const res = await act(
        ctx,
        ctx.api('/api/memories/profile', {
          method: 'PUT',
          body: {
            summary: summaryInput.value.trim(),
            timezone: tzInput.value.trim() || 'UTC',
            projects: splitLines(projectsInput.value),
            interests: splitLines(interestsInput.value),
            preferences: splitLines(prefsInput.value),
          },
        }),
        'Owner profile saved',
      );
      if (isActionOk(res)) await reload(true);
    };

    target.append(
      card(
        {
          title: 'Owner profile',
          subtitle: p.updatedAt ? `Last updated ${fmtTime(p.updatedAt)}` : 'Not saved yet',
          action: button('Save profile', saveProfile, { primary: true, size: 'sm' }),
        },
        h(
          'div',
          { class: 'dp-form' },
          field('Summary', summaryInput, 'Maximum 600 characters.'),
          field('Timezone (IANA)', tzInput),
          h(
            'div',
            { class: 'dp-grid-3' },
            field('Active projects (one per line)', projectsInput),
            field('Interests (one per line)', interestsInput),
            field('Preferences (one per line)', prefsInput),
          ),
        ),
      ),
    );

    const procedures = listOf(data, 'procedures');
    const habits = listOf(data, 'habits');
    if (procedures.length) {
      target.append(
        card(
          { title: 'Typed procedures', subtitle: `${fmtNum(procedures.length)} vector-indexed procedures` },
          table(
            [
              { label: 'ID', render: (pr) => h('code', { class: 'dp-mono', text: pr.id }) },
              { label: 'Type', render: (pr) => badge(pr.type || 'note') },
              { label: 'Title', render: (pr) => pr.title || '—' },
              { label: 'Steps', render: (pr) => (pr.steps || []).map((s) => `${s.tool}: ${s.note}`).join(' -> ') || '—' },
              { label: 'State', render: (pr) => pillBadge(pr.state || 'active', pr.state === 'active' ? 'ok' : 'warn') },
            ],
            procedures,
          ),
        ),
      );
    }
    if (habits.length) {
      target.append(
        card(
          { title: 'Execution habits', subtitle: `${fmtNum(habits.length)} recurring tool sequences` },
          table(
            [
              { label: 'ID', render: (hb) => h('code', { class: 'dp-mono', text: hb.id }) },
              { label: 'Kind', render: (hb) => badge(hb.kind || 'pair') },
              { label: 'Trigger', render: (hb) => (hb.x ? `${hb.x.tool}: ${hb.x.intent}` : '—') },
              { label: 'Follow-up', render: (hb) => (hb.y ? `${hb.y.tool}: ${hb.y.intent}` : `${hb.zone || ''} ${hb.bucket || ''}`.trim() || '—') },
              { label: 'State', render: (hb) => pillBadge(hb.state || 'active', hb.state === 'active' ? 'ok' : 'warn') },
            ],
            habits,
          ),
        ),
      );
    }
  }

  function drawHindsightPane(target, data) {
    const hs = data.hindsight || {};
    const pages = Array.isArray(hs.pages) ? hs.pages : [];

    target.append(
      card(
        { title: 'Hindsight memory bank', subtitle: hs.providerActive ? 'Active long-term memory provider' : 'Configured Hindsight bank' },
        hs.error ? banner(hs.error, 'warn') : null,
        kvGrid([
          ['Connection', pillBadge(hs.connected ? 'Connected' : 'Unreachable', hs.connected ? 'ok' : 'warn')],
          ['Bank ID', h('code', { class: 'dp-mono', text: hs.bankId || '—' })],
          ['API URL', h('code', { class: 'dp-mono', text: hs.apiUrl || '—' })],
          ['Documents', fmtNum(hs.documentCount || 0)],
          ['Knowledge pages', fmtNum(pages.length)],
        ]),
      ),
    );

    if (!hs.connected) {
      target.append(banner('Hindsight actions are hidden while the bank is unreachable.', 'info'));
      return;
    }

    const recallInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Query Hindsight memory bank…',
      autocomplete: 'off',
    });
    const budgetSel = h(
      'select',
      { class: 'dp-select' },
      ['low', 'mid', 'high'].map((b) => h('option', { value: b, text: `Budget: ${b}` })),
    );
    const recallOutput = h('div', { class: 'dp-section' });

    const runRecall = async () => {
      const query = recallInput.value.trim();
      if (!query) {
        ctx.toast('Enter a recall query first', 'warning');
        return;
      }
      clear(recallOutput).append(loadingState('Querying Hindsight…'));
      const res = await ctx.api('/api/memories/hindsight/recall', {
        method: 'POST',
        body: { query, budget: budgetSel.value },
      });
      clear(recallOutput);
      if (!isActionOk(res)) {
        recallOutput.append(banner(errMsg(res, 'Recall failed'), 'danger'));
        return;
      }
      const items = listOf(res.data, 'results');
      if (!items.length) {
        recallOutput.append(emptyBox('No matching memories recalled for that query.'));
        return;
      }
      recallOutput.append(
        table(
          [
            { label: 'Type', render: (r) => badge(r.type || 'memory', 'info') },
            { label: 'Content', render: (r) => memoryProse(r.text || '') },
            { label: 'Context', render: (r) => h('span', { class: 'dp-muted', text: r.context || '—' }) },
          ],
          items,
        ),
      );
    };

    const retainContent = h('textarea', {
      class: 'dp-textarea',
      rows: '4',
      maxlength: '4000',
      placeholder: 'Store a note, architecture decision, or durable fact in Hindsight…',
    });
    const retainContext = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      value: 'web_ui',
      maxlength: '100',
      autocomplete: 'off',
    });
    const retainFeedback = h('div');

    const runRetain = async () => {
      clear(retainFeedback);
      const content = retainContent.value.trim();
      if (!content) {
        retainFeedback.append(banner('Enter content to retain.', 'danger'));
        return;
      }
      const res = await act(
        ctx,
        ctx.api('/api/memories/hindsight/retain', {
          method: 'POST',
          body: { content, context: retainContext.value.trim() || 'web_ui' },
        }),
        'Queued for Hindsight retention',
      );
      if (isActionOk(res)) {
        retainContent.value = '';
        retainFeedback.append(banner('Memory submitted to Hindsight bank.', 'ok'));
      } else {
        retainFeedback.append(banner(errMsg(res, 'Retain failed'), 'danger'));
      }
    };

    target.append(
      h(
        'div',
        { class: 'dp-grid-2' },
        card(
          { title: 'Recall query', subtitle: 'Semantic lookup against Hindsight bank' },
          h(
            'form',
            {
              class: 'dp-form',
              onsubmit: (e) => {
                e.preventDefault();
                runRecall();
              },
            },
            field('Query', recallInput),
            field('Budget', budgetSel),
            h('div', { class: 'dp-row' }, button('Run recall', runRecall, { primary: true, icon: 'search' })),
          ),
          recallOutput,
        ),
        card(
          { title: 'Retain memory', subtitle: 'Submit a new memory asynchronously' },
          h(
            'form',
            {
              class: 'dp-form',
              onsubmit: (e) => {
                e.preventDefault();
                runRetain();
              },
            },
            retainFeedback,
            field('Content', retainContent),
            field('Context tag', retainContext),
            h('div', { class: 'dp-row' }, button('Retain in Hindsight', runRetain, { primary: true, icon: 'plus' })),
          ),
        ),
      ),
      card(
        { title: 'Knowledge pages', subtitle: `${fmtNum(pages.length)} synthesized pages` },
        pages.length
          ? table(
              [
                { label: 'Page', render: (pg) => h('strong', { text: pg.name }) },
                { label: 'Folder', render: (pg) => (pg.folder ? badge(pg.folder, 'mono') : 'root') },
                { label: 'ID', render: (pg) => h('code', { class: 'dp-mono', text: pg.id }) },
                { label: 'Updated', render: (pg) => h('span', { class: 'dp-muted tabular-nums', text: fmtTime(pg.updatedAt) }) },
                {
                  label: 'Action',
                  align: 'right',
                  render: (pg) => button('Read page', () => openHindsightPageDrawer(pg), { size: 'sm' }),
                },
              ],
              pages,
            )
          : emptyBox('No Hindsight knowledge pages returned for this bank.'),
      ),
    );
  }

  function drawActiveTab(target, data) {
    clear(target);
    if (activeTab === 'facts') drawFactsPane(target, data);
    else if (activeTab === 'lessons') drawLessonsPane(target, data);
    else if (activeTab === 'self') drawSelfLessonsPane(target, data);
    else if (activeTab === 'profile') drawProfilePane(target, data);
    else if (activeTab === 'hindsight') drawHindsightPane(target, data);
  }

  const exportBtn = button(
    'Export JSON',
    async () => {
      const res = await ctx.api('/api/memories');
      if (!res.ok) {
        ctx.toast(errMsg(res, 'Export failed'), 'error');
        return;
      }
      if (downloadJson(`mochi-memories-${Date.now()}.json`, res.data, ctx)) {
        ctx.toast('Memories exported', 'success');
      } else {
        ctx.toast('Download unavailable in this environment', 'warning');
      }
    },
    { ghost: true, icon: 'export' },
  );

  const importBtn = button('Import JSON', () => openImportDrawer(), { icon: 'upload' });
  const addBtn = button(
    'Add memory',
    () => openAddDrawer(activeTab === 'lessons' ? 'lesson' : activeTab === 'self' ? 'self' : 'fact'),
    { primary: true, icon: 'plus' },
  );

  const filterBar = toolbar(
    tabsHost,
    h('label', { class: 'dp-search-box' }, icon('search', 16, 'dp-search-icon'), searchInput),
  );

  wrap.append(metricsHost, filterBar, resultsEl);
  container.append(
    pageHeader('Memories', 'Saved facts, learned lessons, and profile context', importBtn, exportBtn, addBtn),
    wrap,
  );

  const fetchMemories = () => {
    const url = searchQuery ? `/api/memories?q=${encodeURIComponent(searchQuery)}` : '/api/memories';
    return getOrThrow(ctx, url);
  };

  const drawMemories = (el, data) => {
    latestData = data || {};
    const hs = latestData.hindsight || {};
    hindsightAvailable = Boolean(hs.configured || hs.connected || latestData.memoryProvider === 'hindsight');
    renderMetrics(latestData);
    renderTabs(latestData);
    drawActiveTab(el, latestData);
  };

  async function reload(silent = false) {
    if (loader && typeof loader.refresh === 'function') {
      await loader.refresh(silent);
    } else {
      loader = await loadInto(resultsEl, fetchMemories, drawMemories);
    }
  }

  await reload(false);

  return () => {
    if (typeof runSearch.cancel === 'function') runSearch.cancel();
  };
}

export const render = mount;

import {
  h,
  clear,
  pageHeader,
  loadInto,
  getOrThrow,
  errMsg,
  emptyState,
  emptyBox,
  button,
  badge,
  pillBadge,
  metricTile,
  segmentedTabs,
  icon,
  act,
  table,
  field,
  card,
  kvGrid,
  listOf,
  fmtNum,
  fmtTime,
} from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const addSlot = h('div');
  const editSlot = h('div');
  const detail = h('div');
  const search = h('input', {
    type: 'search',
    class: 'dp-search-input',
    placeholder: 'Search memories...',
    'aria-label': 'Search memories',
    autocomplete: 'off',
  });
  let activeTab = 'all';
  let addOpen = false;
  let timer = null;

  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 200);
  });

  const exportBtn = button('Export JSON', async () => {
    const r = await ctx.api('/api/memories');
    if (!r.ok) {
      ctx.toast(errMsg(r, 'Export failed'), 'error');
      return;
    }
    ctx.download(`mochi-memories-${Date.now()}.json`, JSON.stringify(r.data, null, 2));
    ctx.toast('Memories exported', 'success');
  });

  function renderAddPanel() {
    clear(addSlot);
    if (!addOpen) return;
    let kind = 'fact';
    const lessonKind = h('select', { class: 'dp-input' }, ['preference', 'style', 'correction', 'procedure'].map((k) => h('option', { value: k, text: k })));
    const selfKind = h('select', { class: 'dp-input' }, ['behavior', 'fact'].map((k) => h('option', { value: k, text: k })));
    const kindSelectWrap = h('div');
    const textInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Enter a durable owner fact, learned lesson, or self-correction rule...',
      maxlength: '600',
      autocomplete: 'off',
    });

    const syncKindWrap = () => {
      clear(kindSelectWrap);
      if (kind === 'lesson') kindSelectWrap.append(field('Lesson kind', lessonKind));
      else if (kind === 'self') kindSelectWrap.append(field('Rule kind', selfKind));
    };
    syncKindWrap();

    const typeTabs = segmentedTabs(
      [
        { id: 'fact', label: 'Owner fact' },
        { id: 'lesson', label: 'Learned lesson' },
        { id: 'self', label: 'Self-correction' },
      ],
      kind,
      (next) => {
        kind = next;
        syncKindWrap();
      },
    );

    const submit = async () => {
      const text = textInput.value.trim();
      if (!text) {
        ctx.toast('Enter memory text first', 'error');
        return;
      }
      let res;
      if (kind === 'fact') {
        res = await act(ctx, ctx.api('/api/memories/facts', { method: 'POST', body: { text } }), 'Fact saved');
      } else if (kind === 'lesson') {
        res = await act(ctx, ctx.api('/api/memories/lessons', { method: 'POST', body: { kind: lessonKind.value, text } }), 'Lesson saved');
      } else {
        res = await act(ctx, ctx.api('/api/memories/self-lessons', { method: 'POST', body: { kind: selfKind.value, text } }), 'Self-correction saved');
      }
      if (res && res.ok) {
        addOpen = false;
        clear(addSlot);
        load();
      }
    };

    addSlot.append(
      h(
        'form',
        {
          class: 'dp-card dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            submit();
          },
        },
        h('div', { class: 'dp-card-header', style: 'margin-bottom:14px' },
          h('h3', { class: 'dp-card-title', style: 'margin:0', text: 'Add Memory' }),
          button('Close', () => { addOpen = false; clear(addSlot); }, { size: 'sm' })),
        h('div', { class: 'dp-row', style: 'margin-bottom:12px' }, typeTabs),
        kindSelectWrap,
        field('Memory content', textInput),
        h('div', { class: 'dp-row' }, button('Save memory', submit, { primary: true })),
      ),
    );
  }

  function openFactEditor(fact) {
    clear(editSlot);
    const input = h('input', { type: 'text', class: 'dp-input', value: fact.text || '', maxlength: '500', autocomplete: 'off' });
    const save = async () => {
      const next = input.value.trim();
      if (!next || next === fact.text) {
        clear(editSlot);
        return;
      }
      const r = await act(ctx, ctx.api('/api/memories/facts', { method: 'PUT', body: { oldText: fact.text, newText: next } }), 'Fact updated');
      if (r.ok) {
        clear(editSlot);
        load();
      }
    };
    editSlot.append(
      h(
        'form',
        {
          class: 'dp-card dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            save();
          },
        },
        h('div', { class: 'dp-card-header', style: 'margin-bottom:12px' },
          h('h3', { class: 'dp-card-title', style: 'margin:0', text: 'Edit Owner Fact' }),
          button('Cancel', () => clear(editSlot), { size: 'sm' })),
        field('Fact text', input),
        h('div', { class: 'dp-row' }, button('Save changes', save, { primary: true })),
      ),
    );
  }

  async function viewHindsightPage(page) {
    clear(detail).append(h('div', { class: 'dp-state dp-loading', text: `Loading ${page.name}…` }));
    const r = await ctx.api(`/api/memories/hindsight/pages/${encodeURIComponent(page.id)}`);
    clear(detail);
    if (!r.ok) {
      detail.append(h('div', { class: 'dp-state dp-error', text: errMsg(r) }));
      return;
    }
    const d = r.data || {};
    detail.append(
      card(
        `Hindsight Knowledge Page: ${d.name || page.name}`,
        h('p', { class: 'dp-muted', style: 'margin-bottom:10px', text: `ID: ${d.id || page.id} · Updated: ${fmtTime(d.timestamp || page.updatedAt)}` }),
        h('pre', { class: 'dp-pre', text: d.body || d.markdown || d.description || 'No synthesized content yet.' }),
        h('div', { class: 'dp-row', style: 'margin-top:12px' }, button('Close', () => clear(detail))),
      ),
    );
  }

  function memoryItemRow(item) {
    const pillClass = item.kind === 'fact' ? 'dp-pill dp-pill-solid-primary' : item.kind === 'lesson' ? 'dp-pill dp-pill-ok' : 'dp-pill dp-pill-warn';
    const labelText = item.kind === 'fact' ? 'Owner fact' : item.kind === 'lesson' ? 'Learned lesson' : 'Self-correction';
    const actions = [];
    if (item.kind === 'fact') {
      actions.push(
        h('button', {
          type: 'button',
          class: 'dp-icon-btn',
          'aria-label': 'Edit memory',
          title: 'Edit fact',
          onclick: () => openFactEditor(item.raw),
        }, icon('edit', 16)),
      );
    }
    actions.push(
      h('button', {
        type: 'button',
        class: 'dp-icon-btn dp-icon-btn-danger',
        'aria-label': 'Delete memory',
        title: 'Delete memory',
        onclick: async () => {
          if (item.kind === 'fact') {
            if (!ctx.confirm(`Forget fact "${item.text.slice(0, 60)}"?`)) return;
            const r = await act(ctx, ctx.api('/api/memories/facts', { method: 'DELETE', body: { text: item.text } }), 'Fact forgotten');
            if (r.ok) load();
          } else if (item.kind === 'lesson') {
            const r = await act(ctx, ctx.api(`/api/memories/lessons/${encodeURIComponent(item.raw.id)}`, { method: 'DELETE' }), 'Lesson removed');
            if (r.ok) load();
          } else {
            const r = await act(ctx, ctx.api(`/api/memories/self-lessons/${encodeURIComponent(item.raw.id)}`, { method: 'DELETE' }), 'Rule removed');
            if (r.ok) load();
          }
        },
      }, icon('delete', 16)),
    );

    return h(
      'article',
      { class: 'dp-divided-item' },
      h(
        'div',
        { class: 'dp-kv-list', style: 'max-width:65ch;gap:6px' },
        h(
          'div',
          { class: 'dp-row', style: 'margin:0;align-items:center;gap:10px' },
          h('span', { class: pillClass, text: labelText }),
          h('span', { class: 'dp-mono dp-muted', text: `source: ${item.source}` }),
          item.at ? h('span', { class: 'dp-muted tabular-nums', style: 'font-size:11px', text: fmtTime(item.at) }) : null,
        ),
        h('p', { style: 'font-size:15px;line-height:22px;color:var(--on-surface)', text: item.text }),
      ),
      h('div', { class: 'dp-row-actions', style: 'flex-shrink:0' }, actions),
    );
  }

  root.append(
    pageHeader(
      'Memories',
      'Semantic facts, learned lessons, and self-corrections indexed in sqlite',
      exportBtn,
      button('Add Memory', () => {
        addOpen = !addOpen;
        renderAddPanel();
      }, { primary: true, icon: 'add' }),
    ),
    body,
  );

  async function load() {
    clear(detail);
    clear(editSlot);
    const q = search.value.trim();
    const url = q ? `/api/memories?q=${encodeURIComponent(q)}` : '/api/memories';

    await loadInto(body, () => getOrThrow(ctx, url), (el, data) => {
      const counts = data.counts || {};
      const hs = data.hindsight || {};
      const facts = listOf(data, 'facts');
      const lessons = listOf(data, 'lessons');
      const selfLessons = listOf(data, 'selfLessons');
      const procedures = listOf(data, 'procedures');
      const habits = listOf(data, 'habits');

      const totalStored = counts.total ?? (facts.length + lessons.length + selfLessons.length + procedures.length + habits.length);
      const coreCount = facts.length + lessons.length + selfLessons.length;

      el.append(
        h('section', { class: 'dp-grid-4', 'aria-label': 'Memory store metrics' },
          metricTile('Total stored', fmtNum(totalStored), `${data.storageBackend || 'sqlite'} indexed`),
          metricTile('Owner facts', fmtNum(counts.facts ?? facts.length), 'Preferences & context'),
          metricTile('Learned lessons', fmtNum(counts.lessons ?? lessons.length), 'Workflow heuristics'),
          metricTile('Self-corrections', fmtNum(counts.selfLessons ?? selfLessons.length), 'Error guardrails')),
      );

      el.append(addSlot, editSlot);

      const pane = h('div', { class: 'dp-section' });
      const searchBox = h('label', { class: 'dp-search-box' }, icon('search', 16, 'dp-search-icon'), search);
      const tabBar = segmentedTabs(
        [
          { id: 'all', label: `All (${fmtNum(coreCount)})` },
          { id: 'facts', label: 'Owner Facts' },
          { id: 'lessons', label: 'Learned Lessons' },
          { id: 'self', label: 'Self-Corrections' },
          { id: 'procedures', label: 'Procedures' },
          { id: 'profile', label: 'Profile' },
          { id: 'hindsight', label: 'Hindsight' },
        ],
        activeTab,
        (next) => {
          activeTab = next;
          drawPane();
        },
      );

      el.append(h('div', { class: 'dp-row dp-between' }, tabBar, searchBox), pane, detail);

      function drawPane() {
        clear(pane);
        if (activeTab === 'all' || activeTab === 'facts' || activeTab === 'lessons' || activeTab === 'self') {
          const items = [];
          if (activeTab === 'all' || activeTab === 'facts') {
            for (const f of facts) items.push({ kind: 'fact', text: f.text, source: f.scope || 'owner', at: f.at || f.createdAt, raw: f });
          }
          if (activeTab === 'all' || activeTab === 'lessons') {
            for (const l of lessons) items.push({ kind: 'lesson', text: l.text, source: l.source || l.kind || 'teaching', at: l.at, raw: l });
          }
          if (activeTab === 'all' || activeTab === 'self') {
            for (const s of selfLessons) items.push({ kind: 'self', text: s.text, source: s.evidence || s.kind || 'audit', at: s.at, raw: s });
          }
          if (!items.length) {
            pane.append(emptyBox(q ? 'No memories match your search filter.' : 'No stored memories in this category yet. Click Add Memory to store one.'));
            return;
          }
          pane.append(h('section', { class: 'dp-divided-list', 'aria-label': 'Stored memories' }, items.map(memoryItemRow)));
        } else if (activeTab === 'procedures') {
          pane.append(
            card(
              'Typed Owner Procedures (Vector-Indexed)',
              procedures.length
                ? table([
                    { label: 'ID', render: (p) => h('code', { class: 'dp-mono', text: p.id }) },
                    { label: 'Type', render: (p) => badge(p.type) },
                    { label: 'Title', render: (p) => p.title },
                    { label: 'Steps', render: (p) => (p.steps || []).map((s) => `${s.tool}: ${s.note}`).join(' → ') },
                    { label: 'State', render: (p) => pillBadge(p.state || 'active', p.state === 'active' ? 'ok' : 'warn') },
                  ], procedures)
                : emptyBox('No vector-indexed procedures extracted yet.'),
            ),
            card(
              'Learned Execution Habits',
              habits.length
                ? table([
                    { label: 'ID', render: (hb) => h('code', { class: 'dp-mono', text: hb.id }) },
                    { label: 'Kind', render: (hb) => badge(hb.kind) },
                    { label: 'Trigger (X)', render: (hb) => `${hb.x?.tool}: ${hb.x?.intent}` },
                    { label: 'Follow-up (Y) / Time', render: (hb) => (hb.y ? `${hb.y.tool}: ${hb.y.intent}` : `${hb.zone || ''} ${hb.bucket || ''}`) },
                    { label: 'State', render: (hb) => pillBadge(hb.state || 'active', hb.state === 'active' ? 'ok' : 'warn') },
                  ], habits)
                : emptyBox('No recurring execution habits recorded yet.'),
            ),
          );
        } else if (activeTab === 'profile') {
          const p = data.ownerProfile || {};
          const summaryInput = h('textarea', { class: 'dp-input', rows: '3', placeholder: 'Summary of how the owner works and what they use Mochi for…' });
          summaryInput.value = p.summary || '';
          const tzInput = h('input', { type: 'text', class: 'dp-input', placeholder: 'UTC' });
          tzInput.value = p.timezone || (p.rhythm && p.rhythm.tz) || 'UTC';
          const interestsInput = h('textarea', { class: 'dp-input', rows: '2', placeholder: 'One interest per line' });
          interestsInput.value = (p.interests || []).map((i) => i.text).join('\n');
          const projectsInput = h('textarea', { class: 'dp-input', rows: '2', placeholder: 'One project per line' });
          projectsInput.value = (p.projects || []).map((i) => i.text).join('\n');
          const prefsInput = h('textarea', { class: 'dp-input', rows: '2', placeholder: 'One preference per line' });
          prefsInput.value = (p.preferences || []).map((i) => i.text).join('\n');
          const saveProfile = async () => {
            const split = (v) => v.split('\n').map((s) => s.trim()).filter(Boolean);
            const r = await act(ctx, ctx.api('/api/memories/profile', {
              method: 'PUT',
              body: {
                summary: summaryInput.value.trim(),
                timezone: tzInput.value.trim() || 'UTC',
                interests: split(interestsInput.value),
                projects: split(projectsInput.value),
                preferences: split(prefsInput.value),
              },
            }), 'Owner profile saved');
            if (r.ok) load();
          };
          pane.append(
            card(
              'Owner Rhythm & Profile Modeling',
              field('Summary', summaryInput),
              field('Timezone', tzInput),
              h('div', { class: 'dp-grid-3' },
                field('Active Projects (one per line)', projectsInput),
                field('Interests (one per line)', interestsInput),
                field('Preferences (one per line)', prefsInput)),
              h('div', { class: 'dp-row', style: 'margin-top:8px' }, button('Save owner profile', saveProfile, { primary: true })),
            ),
          );
        } else if (activeTab === 'hindsight') {
          const pages = Array.isArray(hs.pages) ? hs.pages : [];
          pane.append(
            card(
              'Hindsight Coding-Agent Memory Bank',
              kvGrid([
                ['Configured', pillBadge(hs.configured ? 'Yes' : 'No', hs.configured ? 'ok' : 'neutral')],
                ['Connection', pillBadge(hs.connected ? 'Connected' : 'Offline', hs.connected ? 'ok' : 'warn')],
                ['Bank ID', h('code', { class: 'dp-mono', text: hs.bankId || 'coding-agent::Mochi' })],
                ['API URL', hs.apiUrl || '—'],
                ['Ingested Documents', fmtNum(hs.documentCount || 0)],
              ]),
            ),
            card(
              'Knowledge Base Pages',
              pages.length
                ? table([
                    { label: 'Page', render: (pg) => h('strong', { text: pg.name }) },
                    { label: 'Folder', render: (pg) => (pg.folder ? badge(pg.folder) : 'root') },
                    { label: 'ID', render: (pg) => h('code', { class: 'dp-mono', text: pg.id }) },
                    { label: 'Updated', render: (pg) => fmtTime(pg.updatedAt) },
                    { label: 'Actions', render: (pg) => button('Read page', () => viewHindsightPage(pg), { size: 'sm' }) },
                  ], pages)
                : emptyBox('No Hindsight knowledge pages returned.'),
            ),
          );
        }
      }

      drawPane();
    });
  }

  await load();
  return () => clearTimeout(timer);
}

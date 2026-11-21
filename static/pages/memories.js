import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, table, field, card, kvGrid, listOf, fmtNum, fmtTime } from './_ui.js';

export async function render(root, ctx) {
  const stats = h('div', { class: 'dp-stats' });
  const body = h('div', { class: 'dp-body' });
  const detail = h('div');
  const search = h('input', {
    type: 'search',
    class: 'dp-input',
    placeholder: 'Search facts, lessons, procedures, habits…',
    'aria-label': 'Search memories',
    autocomplete: 'off',
  });
  let activeTab = 'facts';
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

  root.append(
    pageHeader(
      'Memories',
      'Owner facts, learned lessons, self-corrections, procedures, habits, rhythm profile & Hindsight bank',
      search,
      exportBtn,
      button('Refresh', () => load()),
    ),
    stats,
    body,
    detail,
  );

  function addFactForm() {
    const input = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Add a durable fact or preference (e.g. "My primary dev workstation alias is mac-studio")…',
      maxlength: '500',
      autocomplete: 'off',
    });
    const submit = async () => {
      const text = input.value.trim();
      if (!text) {
        ctx.toast('Enter a fact to save', 'error');
        return;
      }
      const r = await act(ctx, ctx.api('/api/memories/facts', { method: 'POST', body: { text } }), 'Fact saved');
      if (r.ok) {
        input.value = '';
        load();
      }
    };
    return h(
      'form',
      {
        class: 'dp-card dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      h('h3', { class: 'dp-card-title', text: 'Remember new fact' }),
      h('div', { class: 'dp-row dp-wrap' }, h('div', { style: 'flex:1;min-width:260px;' }, input), button('Save fact', submit, { primary: true })),
    );
  }

  function addLessonForm() {
    const kind = h(
      'select',
      { class: 'dp-input' },
      ['preference', 'style', 'correction', 'procedure'].map((k) => h('option', { value: k, text: k })),
    );
    const input = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Teach a lesson or behavioral rule (e.g. "Always check search before claiming a release date")…',
      maxlength: '600',
      autocomplete: 'off',
    });
    const submit = async () => {
      const text = input.value.trim();
      if (!text) {
        ctx.toast('Enter lesson text', 'error');
        return;
      }
      const r = await act(
        ctx,
        ctx.api('/api/memories/lessons', { method: 'POST', body: { kind: kind.value, text } }),
        'Lesson learned',
      );
      if (r.ok) {
        input.value = '';
        load();
      }
    };
    return h(
      'form',
      {
        class: 'dp-card dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      h('h3', { class: 'dp-card-title', text: 'Teach new lesson' }),
      h(
        'div',
        { class: 'dp-row dp-wrap' },
        field('Kind', kind),
        h('div', { style: 'flex:1;min-width:260px;' }, field('Lesson rule', input)),
        button('Save lesson', submit, { primary: true }),
      ),
    );
  }

  function addSelfLessonForm() {
    const kind = h('select', { class: 'dp-input' }, ['behavior', 'fact'].map((k) => h('option', { value: k, text: k })));
    const input = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Imperative rule learned from a correction (max 240 chars)…',
      maxlength: '240',
      autocomplete: 'off',
    });
    const submit = async () => {
      const text = input.value.trim();
      if (!text) {
        ctx.toast('Enter self-lesson rule', 'error');
        return;
      }
      const r = await act(
        ctx,
        ctx.api('/api/memories/self-lessons', { method: 'POST', body: { kind: kind.value, text } }),
        'Self-lesson saved',
      );
      if (r.ok) {
        input.value = '';
        load();
      }
    };
    return h(
      'form',
      {
        class: 'dp-card dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      h('h3', { class: 'dp-card-title', text: 'Add self-improvement rule' }),
      h(
        'div',
        { class: 'dp-row dp-wrap' },
        field('Kind', kind),
        h('div', { style: 'flex:1;min-width:260px;' }, field('Imperative rule', input)),
        button('Save rule', submit, { primary: true }),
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
        h('p', { class: 'dp-muted', text: `ID: ${d.id || page.id} · Updated: ${fmtTime(d.timestamp || page.updatedAt)}` }),
        h('pre', { class: 'dp-pre', text: d.body || d.markdown || d.description || 'No synthesized content yet.' }),
        h('div', { class: 'dp-row' }, button('Close', () => clear(detail))),
      ),
    );
  }

  async function load() {
    clear(detail);
    const q = search.value.trim();
    const url = q ? `/api/memories?q=${encodeURIComponent(q)}` : '/api/memories';
    await loadInto(body, () => getOrThrow(ctx, url), (el, data) => {
      const counts = data.counts || {};
      const hs = data.hindsight || {};
      stats.replaceChildren(
        h(
          'div',
          { class: 'dp-grid' },
          card(
            'Memory Store Overview',
            kvGrid([
              ['Owner ID', data.owner || '—'],
              ['Storage backend', badge(data.storageBackend || 'sqlite', 'ok')],
              ['Total local memories', fmtNum(counts.total || 0)],
              ['Facts / Lessons / Rules', `${fmtNum(counts.facts || 0)} / ${fmtNum(counts.lessons || 0)} / ${fmtNum(counts.selfLessons || 0)}`],
            ]),
          ),
          card(
            'Procedural & Rhythm State',
            kvGrid([
              ['Typed procedures', fmtNum(counts.procedures || 0)],
              ['Execution habits', fmtNum(counts.habits || 0)],
              ['Owner profile', data.ownerProfile && data.ownerProfile.summary ? badge('active', 'ok') : badge('awaiting activity', 'warn')],
              ['Hindsight bank', hs.connected ? badge(`${hs.bankId} (${fmtNum((hs.pages || []).length)} pages)`, 'ok') : badge('offline / local only', '')],
            ]),
          ),
        ),
      );

      if ((counts.total || 0) === 0 && !q) {
        el.append(
          card(
            'Why Your Memory Store Starts Empty',
            h('p', {
              class: 'dp-muted',
              text:
                (data.diagnostics && data.diagnostics.webTransportNote) ||
                'Mochi separates conversational chat history from durable owner memories. Facts and lessons are only stored when explicitly taught by an authenticated owner or added below.',
            }),
          ),
        );
      }

      const tabDefs = [
        { id: 'facts', label: `Facts (${fmtNum((data.facts || []).length)})` },
        { id: 'lessons', label: `Learned Lessons (${fmtNum((data.lessons || []).length)})` },
        { id: 'self', label: `Self-Corrections (${fmtNum((data.selfLessons || []).length)})` },
        { id: 'procedures', label: `Procedures & Habits (${fmtNum((data.procedures || []).length + (data.habits || []).length)})` },
        { id: 'profile', label: 'Owner Profile' },
        { id: 'hindsight', label: `Hindsight (${fmtNum((hs.pages || []).length)})` },
      ];

      const tabs = h('div', { class: 'dp-tabs', role: 'tablist' });
      const pane = h('div', { class: 'dp-tab-pane' });

      function drawTab() {
        clear(tabs);
        for (const t of tabDefs) {
          tabs.append(
            h('button', {
              type: 'button',
              role: 'tab',
              class: `dp-tab${t.id === activeTab ? ' active' : ''}`,
              'aria-selected': t.id === activeTab ? 'true' : 'false',
              onclick: () => {
                activeTab = t.id;
                drawTab();
              },
              text: t.label,
            }),
          );
        }
        clear(pane);

        if (activeTab === 'facts') {
          pane.append(addFactForm());
          const facts = listOf(data, 'facts');
          if (!facts.length) {
            pane.append(emptyState(q ? 'No facts match your search. Try a broader filter.' : 'No facts stored yet. Add your first durable fact above.'));
            return;
          }
          pane.append(
            table(
              [
                { label: '#', render: (_f, idx) => h('code', { class: 'dp-mono', text: `F${(idx ?? 0) + 1}` }) },
                { label: 'Fact', render: (f) => f.text },
                { label: 'Scope', render: (f) => badge(f.scope || 'owner') },
                {
                  label: 'Actions',
                  render: (f) =>
                    h(
                      'div',
                      { class: 'dp-row-actions' },
                      button('Edit', async () => {
                        const next = window.prompt('Edit fact:', f.text);
                        if (!next || !next.trim() || next.trim() === f.text) return;
                        const r = await act(
                          ctx,
                          ctx.api('/api/memories/facts', { method: 'PUT', body: { oldText: f.text, newText: next.trim() } }),
                          'Fact updated',
                        );
                        if (r.ok) load();
                      }),
                      button(
                        'Forget',
                        async () => {
                          if (!ctx.confirm(`Forget fact "${f.text.slice(0, 60)}"?`)) return;
                          const r = await act(
                            ctx,
                            ctx.api('/api/memories/facts', { method: 'DELETE', body: { text: f.text } }),
                            'Fact forgotten',
                          );
                          if (r.ok) load();
                        },
                        { danger: true },
                      ),
                    ),
                },
              ],
              facts.map((f, i) => ({ ...f, _idx: i })),
            ),
          );
        } else if (activeTab === 'lessons') {
          pane.append(addLessonForm());
          const lessons = listOf(data, 'lessons');
          if (!lessons.length) {
            pane.append(emptyState('No learned lessons yet. Teach a style, preference, or correction above.'));
            return;
          }
          pane.append(
            table(
              [
                { label: 'Kind', render: (l) => badge(l.kind, 'ok') },
                { label: 'Lesson', render: (l) => l.text },
                { label: 'Source', render: (l) => l.source || 'teaching' },
                { label: 'Learned', render: (l) => fmtTime(l.at) },
                {
                  label: 'Actions',
                  render: (l) =>
                    button(
                      'Remove',
                      async () => {
                        const r = await act(
                          ctx,
                          ctx.api(`/api/memories/lessons/${encodeURIComponent(l.id)}`, { method: 'DELETE' }),
                          'Lesson removed',
                        );
                        if (r.ok) load();
                      },
                      { danger: true },
                    ),
                },
              ],
              lessons,
            ),
          );
        } else if (activeTab === 'self') {
          pane.append(addSelfLessonForm());
          const selfLessons = listOf(data, 'selfLessons');
          if (!selfLessons.length) {
            pane.append(emptyState('No self-correction rules stored yet. Add an imperative behavioral rule above.'));
            return;
          }
          pane.append(
            table(
              [
                { label: 'Kind', render: (l) => badge(l.kind, l.kind === 'behavior' ? 'ok' : '') },
                { label: 'Rule', render: (l) => l.text },
                { label: 'Evidence', render: (l) => h('span', { class: 'dp-muted', text: l.evidence || '—' }) },
                { label: 'At', render: (l) => fmtTime(l.at) },
                {
                  label: 'Actions',
                  render: (l) =>
                    button(
                      'Forget',
                      async () => {
                        const r = await act(
                          ctx,
                          ctx.api(`/api/memories/self-lessons/${encodeURIComponent(l.id)}`, { method: 'DELETE' }),
                          'Rule removed',
                        );
                        if (r.ok) load();
                      },
                      { danger: true },
                    ),
                },
              ],
              selfLessons,
            ),
          );
        } else if (activeTab === 'procedures') {
          const procedures = listOf(data, 'procedures');
          const habits = listOf(data, 'habits');
          pane.append(
            card(
              'Typed Owner Procedures (Vector-Indexed)',
              procedures.length
                ? table(
                    [
                      { label: 'ID', render: (p) => h('code', { class: 'dp-mono', text: p.id }) },
                      { label: 'Type', render: (p) => badge(p.type) },
                      { label: 'Title', render: (p) => p.title },
                      { label: 'Steps', render: (p) => (p.steps || []).map((s) => `${s.tool}: ${s.note}`).join(' → ') },
                      { label: 'State', render: (p) => badge(p.state, p.state === 'active' ? 'ok' : 'warn') },
                    ],
                    procedures,
                  )
                : emptyState('No vector-indexed procedures extracted yet. Procedures crystallize after 3 verified tool executions.'),
            ),
            card(
              'Learned Execution Habits',
              habits.length
                ? table(
                    [
                      { label: 'ID', render: (hb) => h('code', { class: 'dp-mono', text: hb.id }) },
                      { label: 'Kind', render: (hb) => badge(hb.kind) },
                      { label: 'Trigger (X)', render: (hb) => `${hb.x?.tool}: ${hb.x?.intent}` },
                      { label: 'Follow-up (Y) / Time', render: (hb) => (hb.y ? `${hb.y.tool}: ${hb.y.intent}` : `${hb.zone || ''} ${hb.bucket || ''}`) },
                      { label: 'State', render: (hb) => badge(hb.state, hb.state === 'active' ? 'ok' : 'warn') },
                    ],
                    habits,
                  )
                : emptyState('No recurring execution habits recorded yet.'),
            ),
          );
        } else if (activeTab === 'profile') {
          const p = data.ownerProfile || {};
          const summaryInput = h('textarea', {
            class: 'dp-input',
            rows: '3',
            placeholder: 'Summary of how the owner works and what they use Mochi for…',
          });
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
            const split = (v) =>
              v
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean);
            const r = await act(
              ctx,
              ctx.api('/api/memories/profile', {
                method: 'PUT',
                body: {
                  summary: summaryInput.value.trim(),
                  timezone: tzInput.value.trim() || 'UTC',
                  interests: split(interestsInput.value),
                  projects: split(projectsInput.value),
                  preferences: split(prefsInput.value),
                },
              }),
              'Owner profile saved',
            );
            if (r.ok) load();
          };

          pane.append(
            card(
              'Owner Rhythm & Profile Modeling',
              field('Summary', summaryInput),
              field('Timezone', tzInput),
              h(
                'div',
                { class: 'dp-grid' },
                field('Active Projects (one per line)', projectsInput),
                field('Interests (one per line)', interestsInput),
                field('Preferences (one per line)', prefsInput),
              ),
              h('div', { class: 'dp-row' }, button('Save owner profile', saveProfile, { primary: true })),
            ),
          );
        } else if (activeTab === 'hindsight') {
          const pages = Array.isArray(hs.pages) ? hs.pages : [];
          pane.append(
            card(
              'Hindsight Coding-Agent Memory Bank',
              kvGrid([
                ['Configured', badge(hs.configured ? 'yes' : 'no', hs.configured ? 'ok' : '')],
                ['Connection', badge(hs.connected ? 'connected' : 'offline', hs.connected ? 'ok' : 'warn')],
                ['Bank ID', h('code', { class: 'dp-mono', text: hs.bankId || 'coding-agent::Mochi' })],
                ['API URL', hs.apiUrl || '—'],
                ['Ingested Documents', fmtNum(hs.documentCount || 0)],
              ]),
            ),
            card(
              'Knowledge Base Pages',
              pages.length
                ? table(
                    [
                      { label: 'Page', render: (pg) => h('strong', { text: pg.name }) },
                      { label: 'Folder', render: (pg) => (pg.folder ? badge(pg.folder) : 'root') },
                      { label: 'ID', render: (pg) => h('code', { class: 'dp-mono', text: pg.id }) },
                      { label: 'Updated', render: (pg) => fmtTime(pg.updatedAt) },
                      {
                        label: 'Actions',
                        render: (pg) => button('Read page', () => viewHindsightPage(pg)),
                      },
                    ],
                    pages,
                  )
                : emptyState('No Hindsight knowledge pages returned.'),
            ),
          );
        }
      }

      el.append(tabs, pane);
      drawTab();
    });
  }

  await load();
  return () => clearTimeout(timer);
}

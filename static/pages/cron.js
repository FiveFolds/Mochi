import {
  h,
  clear,
  pageHeader,
  loadInto,
  getOrThrow,
  errMsg,
  emptyBox,
  button,
  pillBadge,
  act,
  table,
  field,
  card,
  listOf,
  fmtTime,
} from './_ui.js';

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const formBox = h('div');
  const body = h('div', { class: 'dp-section' });
  const runsBox = h('div');
  let createOpen = false;

  wrap.append(formBox, body, runsBox);
  root.append(
    pageHeader(
      'Cron',
      'Scheduled daily and interval agent routines and execution history',
      button('New Routine', () => {
        createOpen = !createOpen;
        renderCreateForm();
      }, { primary: true, icon: 'add' }),
      button('Refresh', () => load(), { icon: 'refresh' }),
    ),
    wrap,
  );

  function renderCreateForm() {
    clear(formBox);
    if (!createOpen) return;
    const label = h('input', { type: 'text', class: 'dp-input', placeholder: 'Morning brief' });
    const every = h('select', { class: 'dp-input' }, ['daily', 'interval'].map((v) => h('option', { value: v, text: v })));
    every.value = 'daily';
    const at = h('input', { type: 'time', class: 'dp-input dp-mono' });
    at.value = '09:00';
    const minutes = h('input', { type: 'number', class: 'dp-input dp-mono', min: '1', value: '30' });
    const tz = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'UTC' });
    tz.value = 'UTC';
    const text = h('textarea', { class: 'dp-input', rows: '2', placeholder: 'Prompt to run on schedule...' });

    const submit = async () => {
      if (!label.value.trim() || !text.value.trim()) {
        ctx.toast('Label and text are required', 'error');
        return;
      }
      const payload = { label: label.value.trim(), every: every.value, transport: 'web', text: text.value.trim() };
      if (every.value === 'daily') {
        payload.at = at.value || '09:00';
        payload.tz = tz.value.trim() || 'UTC';
      } else {
        payload.minutes = Math.max(1, Number(minutes.value) || 30);
      }
      const res = await act(ctx, ctx.api('/api/cron/jobs', { method: 'POST', body: payload }), 'Routine created');
      if (res.ok) {
        createOpen = false;
        clear(formBox);
        load();
      }
    };

    formBox.append(
      h(
        'form',
        {
          class: 'dp-card dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            submit();
          },
        },
        h('div', { class: 'dp-card-header', style: 'margin-bottom:12px' },
          h('h3', { class: 'dp-card-title', style: 'margin:0', text: 'Create Scheduled Routine' }),
          button('Close', () => { createOpen = false; clear(formBox); }, { size: 'sm' })),
        h('div', { class: 'dp-grid-4' }, field('Label', label), field('Schedule', every), field('At', at), field('Every (minutes)', minutes)),
        field('Timezone', tz),
        field('Prompt text', text),
        h('div', { class: 'dp-row' }, button('Create routine', submit, { primary: true })),
      ),
    );
  }

  async function showRuns(job) {
    clear(runsBox).append(h('div', { class: 'dp-state dp-loading', text: `Loading runs for ${job.label || job.id}…` }));
    const res = await ctx.api(`/api/cron/jobs/${encodeURIComponent(job.id)}/runs`);
    clear(runsBox);
    if (!res.ok) {
      runsBox.append(h('div', { class: 'dp-state dp-error', text: errMsg(res) }));
      return;
    }
    const runs = listOf(res.data, 'runs');
    runsBox.append(
      card(
        `Execution History: ${job.label || job.id}`,
        runs.length
          ? table(
              [
                { label: 'Time', render: (r) => fmtTime(r.at || r.startedAt || r.timestamp) },
                { label: 'Status', render: (r) => pillBadge(String(r.status || (r.ok === false ? 'failed' : 'ok')), r.ok === false ? 'bad' : 'ok') },
                { label: 'Detail', render: (r) => r.error || r.message || r.trigger || '—' },
              ],
              runs,
            )
          : emptyBox('No runs recorded yet'),
        h('div', { class: 'dp-row', style: 'margin-top:12px' }, button('Close', () => clear(runsBox), { size: 'sm' })),
      ),
    );
  }

  async function load() {
    clear(runsBox);
    await loadInto(body, () => getOrThrow(ctx, '/api/cron/jobs'), (el, data) => {
      const jobs = listOf(data, 'jobs');
      if (!jobs.length) {
        el.append(emptyBox('No scheduled routines configured. Click New Routine to create one.'));
        return;
      }
      const call = (job, op, msg) => async () => {
        const r = await act(ctx, ctx.api(`/api/cron/jobs/${encodeURIComponent(job.id)}/${op}`, { method: 'POST', body: {} }), msg);
        if (r.ok) load();
      };
      el.append(
        table(
          [
            { label: 'Label', render: (j) => h('strong', { text: j.label || j.id }) },
            {
              label: 'Schedule',
              render: (j) => h('span', { class: 'dp-chip', text: j.every === 'interval' ? `every ${j.minutes}m` : [j.every, j.at, j.tz].filter(Boolean).join(' · ') }),
            },
            { label: 'State', render: (j) => pillBadge(j.paused || j.enabled === false ? 'Paused' : 'Active', j.paused || j.enabled === false ? 'warn' : 'ok') },
            { label: 'Next run', render: (j) => (j.nextRun || j.nextRunAt ? fmtTime(j.nextRun || j.nextRunAt) : '—') },
            {
              label: 'Actions',
              render: (j) =>
                h(
                  'div',
                  { class: 'dp-row-actions' },
                  j.paused || j.enabled === false
                    ? button('Resume', call(j, 'resume', 'Resumed'), { size: 'sm' })
                    : button('Pause', call(j, 'pause', 'Paused'), { size: 'sm' }),
                  button('Run now', call(j, 'trigger', 'Triggered'), { size: 'sm' }),
                  button('Runs', () => showRuns(j), { size: 'sm' }),
                  button(
                    'Delete',
                    async () => {
                      if (!ctx.confirm(`Delete routine "${j.label || j.id}"?`)) return;
                      const r = await act(ctx, ctx.api(`/api/cron/jobs/${encodeURIComponent(j.id)}`, { method: 'DELETE' }), 'Deleted');
                      if (r.ok) load();
                    },
                    { danger: true, size: 'sm' },
                  ),
                ),
            },
          ],
          jobs,
        ),
      );
    });
  }

  await load();
}

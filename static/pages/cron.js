import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, table, field, listOf, fmtTime } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const formBox = h('div');
  const runsBox = h('div');
  root.append(pageHeader('Cron', 'Scheduled routines', button('Refresh', () => load())), formBox, body, runsBox);

  function createForm() {
    const label = h('input', { type: 'text', class: 'dp-input', placeholder: 'Morning brief' });
    const every = h('select', { class: 'dp-input' }, ['daily', 'interval'].map((v) => h('option', { value: v, text: v })));
    every.value = 'daily';
    const at = h('input', { type: 'time', class: 'dp-input' });
    at.value = '09:00';
    const minutes = h('input', { type: 'number', class: 'dp-input', min: '1', value: '30' });
    const tz = h('input', { type: 'text', class: 'dp-input', placeholder: 'UTC' });
    tz.value = 'UTC';
    const text = h('textarea', { class: 'dp-input', rows: '2', placeholder: 'Prompt to run' });
    const submit = async () => {
      if (!label.value.trim() || !text.value.trim()) { ctx.toast('Label and text are required', 'error'); return; }
      const body = { label: label.value.trim(), every: every.value, transport: 'web', text: text.value.trim() };
      if (every.value === 'daily') { body.at = at.value || '09:00'; body.tz = tz.value.trim() || 'UTC'; }
      else body.minutes = Math.max(1, Number(minutes.value) || 30);
      const res = await act(ctx, ctx.api('/api/cron/jobs', { method: 'POST', body }), 'Routine created');
      if (res.ok) { label.value = ''; text.value = ''; load(); }
    };
    return h('form', { class: 'dp-card dp-form', onsubmit: (e) => { e.preventDefault(); submit(); } },
      h('h3', { class: 'dp-card-title', text: 'New routine' }),
      h('div', { class: 'dp-row dp-wrap' }, field('Label', label), field('Schedule', every), field('At', at), field('Every (minutes)', minutes), field('Timezone', tz)),
      field('Text', text), h('div', { class: 'dp-row' }, button('Create', submit, { primary: true })));
  }

  async function showRuns(job) {
    clear(runsBox).append(h('h3', { class: 'dp-card-title', text: `Runs: ${job.label || job.id}` }));
    const res = await ctx.api(`/api/cron/jobs/${encodeURIComponent(job.id)}/runs`);
    if (!res.ok) { runsBox.append(h('div', { class: 'dp-state dp-error', text: errMsg(res) })); return; }
    const runs = listOf(res.data, 'runs');
    runsBox.append(runs.length ? table([
      { label: 'Time', render: (r) => fmtTime(r.at || r.startedAt || r.timestamp) },
      { label: 'Status', render: (r) => badge(String(r.status || (r.ok === false ? 'failed' : 'ok')), r.ok === false ? 'bad' : 'ok') },
      { label: 'Detail', render: (r) => r.error || r.message || r.trigger },
    ], runs) : emptyState('No runs recorded'));
  }

  async function load() {
    clear(formBox).append(createForm());
    clear(runsBox);
    await loadInto(body, () => getOrThrow(ctx, '/api/cron/jobs'), (el, data) => {
      const jobs = listOf(data, 'jobs');
      if (!jobs.length) { el.append(emptyState('No scheduled routines')); return; }
      const call = (job, op, msg) => async () => {
        const r = await act(ctx, ctx.api(`/api/cron/jobs/${encodeURIComponent(job.id)}/${op}`, { method: 'POST', body: {} }), msg);
        if (r.ok) load();
      };
      el.append(table([
        { label: 'Label', render: (j) => j.label || j.id },
        { label: 'Schedule', render: (j) => (j.every === 'interval' ? `every ${j.minutes}m` : [j.every, j.at, j.tz].filter(Boolean).join(' ')) },
        { label: 'State', render: (j) => badge(j.paused || j.enabled === false ? 'paused' : 'active', j.paused || j.enabled === false ? 'warn' : 'ok') },
        { label: 'Next run', render: (j) => (j.nextRun || j.nextRunAt ? fmtTime(j.nextRun || j.nextRunAt) : undefined) },
        {
          label: 'Actions',
          render: (j) => h('div', { class: 'dp-row-actions' },
            j.paused || j.enabled === false ? button('Resume', call(j, 'resume', 'Resumed')) : button('Pause', call(j, 'pause', 'Paused')),
            button('Run now', call(j, 'trigger', 'Triggered')),
            button('Runs', () => showRuns(j)),
            button('Delete', async () => {
              if (!ctx.confirm(`Delete routine "${j.label || j.id}"?`)) return;
              const r = await act(ctx, ctx.api(`/api/cron/jobs/${encodeURIComponent(j.id)}`, { method: 'DELETE' }), 'Deleted');
              if (r.ok) load();
            }, { danger: true })),
        },
      ], jobs));
    });
  }
  await load();
}

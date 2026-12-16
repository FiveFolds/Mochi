/**
 * static/pages/cron.js — Scheduled Routines Manager (#cron)
 *
 * Wired to GET /api/cron/targets, GET/POST /api/cron/jobs, DELETE /api/cron/jobs/:id,
 * POST /api/cron/jobs/:id/(pause|resume|trigger), and GET /api/cron/jobs/:id/runs.
 *
 * Uses ONLY real GET /api/cron/targets values (no fabricated default target); disables creation
 * with retry guidance when targets are unavailable while keeping existing routines operable;
 * distinguishes accepted manual trigger from completed run; zero inline styles.
 */

import {
  h,
  clear,
  pageHeader,
  card,
  metricGrid,
  metricTile,
  button,
  badge,
  pillBadge,
  banner,
  table,
  field,
  toggleSwitch,
  openDrawer,
  confirmDialog,
  loadingState,
  emptyState,
  emptyBox,
  errorState,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  listOf,
  num,
  fmtNum,
  fmtTime,
  fmtRelative,
} from './_ui.js';

const WEEKDAYS = [
  { v: '0', t: 'Sunday' },
  { v: '1', t: 'Monday' },
  { v: '2', t: 'Tuesday' },
  { v: '3', t: 'Wednesday' },
  { v: '4', t: 'Thursday' },
  { v: '5', t: 'Friday' },
  { v: '6', t: 'Saturday' },
];

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function defaultTimezone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz || 'UTC';
  } catch {
    return 'UTC';
  }
}

function defaultOnceValue() {
  const d = new Date(Date.now() + 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatSchedule(job) {
  if (!job) return '—';
  if (job.every === 'interval') {
    return job.minutes ? `every ${fmtNum(job.minutes)}m` : 'interval';
  }
  if (job.every === 'weekly') {
    const day = WEEKDAY_SHORT[num(job.weekday, 0)] || 'Sun';
    return `weekly · ${day} ${job.at || '—'}${job.tz ? ` (${job.tz})` : ''}`;
  }
  if (job.every === 'once') {
    return `once · ${fmtTime(job.due)}`;
  }
  return `daily · ${job.at || '—'}${job.tz ? ` (${job.tz})` : ''}`;
}

export async function mount(container, ctx) {
  let disposed = false;
  let loader = null;
  let availableTargets = [];
  let targetsAvailable = false;

  const body = h('div', { class: 'dp-body' });

  const refresh = async (silent = false) => {
    if (disposed || !loader || typeof loader.refresh !== 'function') return;
    await loader.refresh(silent);
  };

  const triggerManualJob = async (job) => {
    const res = await ctx.api(`/api/cron/jobs/${encodeURIComponent(job.id)}/trigger`, {
      method: 'POST',
      body: {},
    });
    if (!res.ok) {
      ctx.toast(errMsg(res, 'Failed to trigger routine'), 'error');
      return res;
    }
    const data = res.data && typeof res.data === 'object' ? res.data : {};
    if (data.ok === false) {
      ctx.toast(data.error || 'Routine trigger was not accepted', 'error');
      return res;
    }
    const runs = listOf(data, 'runs');
    const latest = runs[0];
    if (latest && latest.ok === false) {
      ctx.toast(latest.error || 'Trigger dispatched, but the run reported an error', 'warning');
    } else {
      ctx.toast(`Trigger accepted for "${job.label || job.id}" — inspect Run History for status`, 'info');
    }
    return res;
  };

  const openRunsDrawer = async (job) => {
    const drawerBody = h('div', null, loadingState(`Loading run history for ${job.label || job.id}…`));
    let drawer = null;

    const loadRuns = async () => {
      clear(drawerBody).append(loadingState('Loading execution history…'));
      const res = await ctx.api(`/api/cron/jobs/${encodeURIComponent(job.id)}/runs`);
      if (disposed) return;
      clear(drawerBody);
      if (!res.ok) {
        drawerBody.append(errorState(errMsg(res, 'Failed to load run history'), loadRuns));
        return;
      }
      const runs = listOf(res.data, 'runs');
      if (!runs.length) {
        drawerBody.append(emptyBox('No executions recorded for this routine yet.'));
        return;
      }
      drawerBody.append(
        table(
          [
            {
              label: 'Dispatched',
              class: 'tabular-nums',
              render: (r) => h('span', { title: fmtTime(r.at), text: fmtTime(r.at) }),
            },
            {
              label: 'Trigger',
              render: (r) => badge(r.via || 'schedule', r.via === 'manual' ? 'info' : 'mono'),
            },
            {
              label: 'Outcome',
              render: (r) => pillBadge(r.ok === false ? 'Failed' : 'Dispatched', r.ok === false ? 'bad' : 'ok'),
            },
            {
              label: 'Detail',
              render: (r) => r.error || 'Accepted for dispatch',
            },
          ],
          runs,
        ),
      );
    };

    drawer = openDrawer({
      title: `Run history · ${job.label || job.id}`,
      subtitle: `${formatSchedule(job)}${job.transport ? ` → ${job.transport}` : ''}`,
      body: drawerBody,
      footer: h(
        'div',
        { class: 'dp-between' },
        button(
          'Trigger now',
          async () => {
            const r = await triggerManualJob(job);
            if (r && r.ok) {
              await loadRuns();
              await refresh(true);
            }
          },
          { icon: 'play', size: 'sm' },
        ),
        button('Close', () => drawer && drawer.close(), { ghost: true }),
      ),
    });

    await loadRuns();
  };

  const openCreateDrawer = () => {
    if (!targetsAvailable || !availableTargets.length) {
      ctx.toast('Delivery targets are unavailable. Retry loading targets first.', 'warning');
      return;
    }

    const labelInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'e.g. Morning briefing',
      maxlength: '80',
      autocomplete: 'off',
    });

    const everySelect = h(
      'select',
      { class: 'dp-select' },
      [
        { v: 'daily', t: 'Daily (at specific time)' },
        { v: 'weekly', t: 'Weekly (day + time)' },
        { v: 'interval', t: 'Interval (every N minutes)' },
        { v: 'once', t: 'One-shot (specific date & time)' },
      ].map((o) => h('option', { value: o.v, text: o.t })),
    );
    everySelect.value = 'daily';

    const targetSelect = h(
      'select',
      { class: 'dp-select' },
      availableTargets.map((t) => h('option', { value: t, text: t })),
    );
    targetSelect.value = availableTargets[0];

    const atInput = h('input', { type: 'time', class: 'dp-input dp-mono', value: '09:00' });
    const weekdaySelect = h(
      'select',
      { class: 'dp-select' },
      WEEKDAYS.map((w) => h('option', { value: w.v, text: w.t })),
    );
    weekdaySelect.value = '1';

    const minutesInput = h('input', {
      type: 'number',
      class: 'dp-input dp-mono',
      min: '1',
      max: '525600',
      value: '60',
    });

    const onceInput = h('input', {
      type: 'datetime-local',
      class: 'dp-input dp-mono',
      value: defaultOnceValue(),
    });

    const tzInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      value: defaultTimezone(),
      placeholder: 'UTC or America/New_York',
    });

    const promptInput = h('textarea', {
      class: 'dp-textarea',
      rows: '4',
      maxlength: '1200',
      placeholder: 'Prompt to dispatch to Mochi when this routine runs…',
    });

    let startEnabled = true;
    const enabledToggle = toggleSwitch(
      startEnabled,
      (v) => {
        startEnabled = Boolean(v);
      },
      'Enabled immediately after creation',
    );

    const scheduleFieldsSlot = h('div', { class: 'dp-form' });

    const syncScheduleFields = () => {
      clear(scheduleFieldsSlot);
      const mode = everySelect.value;
      if (mode === 'daily') {
        scheduleFieldsSlot.append(
          h('div', { class: 'dp-grid-2' }, field('Time (HH:MM)', atInput), field('Timezone (IANA)', tzInput)),
        );
      } else if (mode === 'weekly') {
        scheduleFieldsSlot.append(
          h(
            'div',
            { class: 'dp-grid-2' },
            field('Day of week', weekdaySelect),
            field('Time (HH:MM)', atInput),
          ),
          field('Timezone (IANA)', tzInput),
        );
      } else if (mode === 'interval') {
        scheduleFieldsSlot.append(
          field('Repeat every (minutes)', minutesInput, 'Minimum interval enforced by server policy'),
        );
      } else {
        scheduleFieldsSlot.append(
          field('Run at (local date & time)', onceInput, 'Must be within the next 365 days'),
        );
      }
    };

    everySelect.addEventListener('change', syncScheduleFields);
    syncScheduleFields();

    let drawer = null;
    const submit = async () => {
      const text = (promptInput.value || '').trim();
      const label = (labelInput.value || '').trim();
      if (!text) {
        ctx.toast('Prompt text is required', 'warning');
        return;
      }
      if (!targetSelect.value) {
        ctx.toast('Select a delivery target', 'warning');
        return;
      }

      const mode = everySelect.value || 'daily';
      const payload = {
        label: label || text.slice(0, 60),
        every: mode,
        transport: targetSelect.value,
        tz: (tzInput.value || '').trim() || 'UTC',
        text,
      };

      if (mode === 'daily') {
        payload.at = atInput.value || '09:00';
      } else if (mode === 'weekly') {
        payload.at = atInput.value || '09:00';
        payload.weekday = num(weekdaySelect.value, 1);
      } else if (mode === 'interval') {
        payload.minutes = Math.max(1, Math.floor(num(minutesInput.value, 60)));
      } else if (mode === 'once') {
        const dueMs = Date.parse(onceInput.value);
        if (!Number.isFinite(dueMs) || dueMs <= Date.now() + 1000) {
          ctx.toast('Choose a future date and time for a one-shot routine', 'warning');
          return;
        }
        payload.due = dueMs;
      }

      const res = await act(
        ctx,
        ctx.api('/api/cron/jobs', { method: 'POST', body: payload }),
        startEnabled ? 'Routine created' : 'Routine created (pausing…)',
      );
      if (res && res.ok && !(res.data && res.data.ok === false)) {
        if (!startEnabled && res.data && res.data.id) {
          const pauseRes = await ctx.api(`/api/cron/jobs/${encodeURIComponent(res.data.id)}/pause`, {
            method: 'POST',
            body: {},
          });
          if (!pauseRes.ok) {
            ctx.toast(`Routine created, but initial pause failed: ${errMsg(pauseRes)}`, 'warning');
          }
        }
        if (drawer && typeof drawer.close === 'function') drawer.close();
        await refresh(false);
      }
    };

    const form = h(
      'form',
      {
        class: 'dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      field('Routine label', labelInput, 'Short descriptive name (max 80 chars)'),
      h(
        'div',
        { class: 'dp-grid-2' },
        field('Schedule cadence', everySelect),
        field('Delivery target', targetSelect, 'Loaded from /api/cron/targets'),
      ),
      scheduleFieldsSlot,
      field('Prompt', promptInput, 'Dispatched as a scheduled owner message (max 1200 chars, no credentials)'),
      enabledToggle,
    );

    drawer = openDrawer({
      title: 'New scheduled routine',
      subtitle: 'Configure cadence, delivery target, and prompt',
      body: form,
      footer: h(
        'div',
        { class: 'dp-row-actions' },
        button('Cancel', () => drawer && drawer.close(), { ghost: true }),
        button('Create routine', submit, { primary: true, icon: 'plus' }),
      ),
    });
  };

  const newRoutineBtn = button('New routine', openCreateDrawer, {
    primary: true,
    icon: 'plus',
    size: 'sm',
    disabled: true,
  });

  container.append(
    pageHeader(
      'Cron Routines',
      'Scheduled recurring and one-shot prompts with delivery targets and run history',
      newRoutineBtn,
      button('Refresh', () => refresh(false), { ghost: true, icon: 'refresh', size: 'sm' }),
    ),
    body,
  );

  loader = await loadInto(
    body,
    async () => {
      const [jobsData, targetsRes] = await Promise.all([
        getOrThrow(ctx, '/api/cron/jobs'),
        ctx.api('/api/cron/targets'),
      ]);
      const targetsOk = Boolean(targetsRes && targetsRes.ok);
      const targets = targetsOk
        ? listOf(targetsRes.data, 'targets').filter((t) => typeof t === 'string' && t.trim())
        : [];
      return {
        jobs: listOf(jobsData, 'jobs'),
        targetsOk,
        targetsError: targetsOk ? '' : errMsg(targetsRes, 'Failed to load delivery targets'),
        targets,
      };
    },
    (el, { jobs, targetsOk, targetsError, targets }) => {
      if (disposed || typeof document === 'undefined' || container.isConnected === false) return;

      availableTargets = targets;
      targetsAvailable = targetsOk && targets.length > 0;
      newRoutineBtn.disabled = !targetsAvailable;

      if (!targetsOk) {
        el.append(
          banner(
            `Delivery targets unavailable (${targetsError}). Existing routines remain operable, but creating new routines is disabled until targets load.`,
            'warn',
            button('Retry targets', () => refresh(false), { size: 'sm' }),
          ),
        );
      } else if (!targets.length) {
        el.append(
          banner(
            'Server returned no delivery targets. Routine creation is disabled until at least one target is configured.',
            'warn',
            button('Retry targets', () => refresh(false), { size: 'sm' }),
          ),
        );
      }

      const activeJobs = jobs.filter((j) => !j.paused);
      const pausedCount = jobs.length - activeJobs.length;
      const nextDueJob = activeJobs
        .filter((j) => Number.isFinite(Number(j.due)) && Number(j.due) > 0)
        .sort((a, b) => Number(a.due) - Number(b.due))[0];

      el.append(
        metricGrid(
          metricTile(
            'Scheduled routines',
            fmtNum(jobs.length),
            targetsAvailable
              ? `${fmtNum(targets.length)} delivery target${targets.length === 1 ? '' : 's'} available`
              : 'Delivery targets unavailable',
          ),
          metricTile(
            'Active',
            fmtNum(activeJobs.length),
            nextDueJob ? `Next due ${fmtRelative(nextDueJob.due)}` : 'No active schedules',
          ),
          metricTile(
            'Paused',
            fmtNum(pausedCount),
            pausedCount > 0 ? 'Skipped until resumed' : 'All routines active',
            { tone: pausedCount > 0 ? 'warn' : undefined },
          ),
        ),
      );

      if (!jobs.length) {
        el.append(
          card(
            null,
            emptyState(
              'No scheduled routines yet',
              targetsAvailable
                ? 'Create a daily, weekly, interval, or one-shot prompt delivered to a configured target.'
                : 'Load available delivery targets above before creating a routine.',
              targetsAvailable
                ? button('New routine', openCreateDrawer, { primary: true, icon: 'plus' })
                : button('Retry targets', () => refresh(false), { size: 'sm' }),
            ),
          ),
        );
        return;
      }

      const runJobOp = (job, op, okMsg) => async () => {
        const res = await act(
          ctx,
          ctx.api(`/api/cron/jobs/${encodeURIComponent(job.id)}/${op}`, { method: 'POST', body: {} }),
          okMsg,
        );
        if (res && res.ok && !(res.data && res.data.ok === false)) {
          await refresh(true);
        }
      };

      el.append(
        card(
          {
            title: 'Configured routines',
            subtitle: 'Pause, resume, manually trigger, or inspect dispatch history',
            action: badge(`${fmtNum(jobs.length)} / 50 max`, 'mono'),
          },
          table(
            [
              {
                label: 'Routine',
                render: (j) => {
                  const preview = typeof j.text === 'string' && j.text.length > 90 ? `${j.text.slice(0, 90)}…` : (j.text || '');
                  return h(
                    'div',
                    { class: 'dp-stack' },
                    h('strong', { text: j.label || j.id }),
                    preview ? h('span', { class: 'dp-muted dp-wrap-text', text: preview }) : null,
                  );
                },
              },
              {
                label: 'Schedule',
                render: (j) => h('code', { class: 'dp-mono', text: formatSchedule(j) }),
              },
              {
                label: 'Target',
                render: (j) => (j.transport ? badge(j.transport, 'mono') : '—'),
              },
              {
                label: 'Status',
                render: (j) => pillBadge(j.paused ? 'Paused' : 'Active', j.paused ? 'warn' : 'ok'),
              },
              {
                label: 'Next / last run',
                class: 'tabular-nums',
                render: (j) =>
                  h(
                    'div',
                    { class: 'dp-stack' },
                    h('span', { text: j.paused ? 'Paused' : j.due ? fmtTime(j.due) : '—' }),
                    j.lastRunAt
                      ? h('span', { class: 'dp-muted', text: `Last ${fmtRelative(j.lastRunAt)}` })
                      : h('span', { class: 'dp-muted', text: 'Never run' }),
                  ),
              },
              {
                label: 'Actions',
                align: 'right',
                render: (j) =>
                  h(
                    'div',
                    { class: 'dp-row-actions' },
                    j.paused
                      ? button('Resume', runJobOp(j, 'resume', `Resumed "${j.label || j.id}"`), { size: 'sm', icon: 'play' })
                      : button('Pause', runJobOp(j, 'pause', `Paused "${j.label || j.id}"`), { size: 'sm', icon: 'pause' }),
                    button(
                      'Trigger now',
                      async () => {
                        const r = await triggerManualJob(j);
                        if (r && r.ok) await refresh(true);
                      },
                      { size: 'sm', icon: 'play' },
                    ),
                    button('History', () => openRunsDrawer(j), { size: 'sm', icon: 'logs' }),
                    button(
                      'Delete',
                      async () => {
                        const ok = await confirmDialog({
                          title: `Delete routine "${j.label || j.id}"?`,
                          message: 'This deletes the scheduled routine and its recorded execution history.',
                          confirmLabel: 'Delete routine',
                          danger: true,
                        });
                        if (!ok) return;
                        const r = await act(
                          ctx,
                          ctx.api(`/api/cron/jobs/${encodeURIComponent(j.id)}`, { method: 'DELETE' }),
                          'Routine deleted',
                        );
                        if (r && r.ok && !(r.data && r.data.ok === false)) {
                          await refresh(false);
                        }
                      },
                      { danger: true, size: 'sm', icon: 'trash' },
                    ),
                  ),
              },
            ],
            jobs,
          ),
        ),
      );
    },
  );

  return () => {
    disposed = true;
  };
}

export { mount as render };

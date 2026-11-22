import {
  h,
  pageHeader,
  loadInto,
  card,
  metricTile,
  segmentedTabs,
  table,
  emptyBox,
  button,
  errMsg,
  fmtNum,
  fmtPct,
  fmtUsd,
  num,
} from './_ui.js';

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const body = h('div', { class: 'dp-section' });
  let selectedDays = '7';

  const rangeTabs = segmentedTabs(
    [
      { id: '7', label: '7 days' },
      { id: '30', label: '30 days' },
      { id: '90', label: '90 days' },
    ],
    selectedDays,
    (next) => {
      selectedDays = next;
      load();
    },
  );

  wrap.append(body);
  root.append(
    pageHeader(
      'Analytics',
      'Token throughput, cache efficiency, cost, and model usage telemetry',
      rangeTabs,
      button('Refresh', () => load(), { primary: true, icon: 'refresh' }),
    ),
    wrap,
  );

  async function load() {
    const d = selectedDays || '7';
    await loadInto(
      body,
      async () => {
        const [u, m] = await Promise.all([
          ctx.api(`/api/analytics/usage?days=${d}`),
          ctx.api(`/api/analytics/models?days=${d}`),
        ]);
        if (!u.ok) throw new Error(errMsg(u, 'Failed to load usage'));
        return { usage: u.data || {}, models: m.ok ? (m.data || {}) : {} };
      },
      (el, { usage, models }) => {
        const s = usage.summary || {};
        el.append(
          h(
            'section',
            { class: 'dp-grid-4', 'aria-label': 'Usage metrics' },
            metricTile('Input tokens', fmtNum(s.inputTokens), `${d}-day window`),
            metricTile('Output tokens', fmtNum(s.outputTokens), `${fmtNum(s.cacheReadTokens)} cache read`),
            metricTile('Cache hit rate', fmtPct(s.cacheHitRate), 'Prompt token reuse'),
            metricTile('Turns & cost', fmtNum(s.turns), `Est. ${fmtUsd(s.costUsd)}`),
          ),
        );

        const daily = Array.isArray(usage.daily) ? usage.daily : [];
        if (!daily.length) {
          el.append(card('Daily Token Throughput', emptyBox('No usage recorded in this range')));
        } else {
          const max = Math.max(1, ...daily.map((r) => num(r.inputTokens) + num(r.outputTokens)));
          const chart = h('div', { class: 'dp-bars' });
          for (const r of daily) {
            const total = num(r.inputTokens) + num(r.outputTokens);
            const bar = h('div', { class: 'dp-bar', title: `${r.date}: ${fmtNum(total)} tokens` });
            bar.style.height = `${Math.max(2, Math.round((total / max) * 100))}%`;
            chart.append(
              h('div', { class: 'dp-bar-col' },
                bar,
                h('span', { class: 'dp-bar-label', text: String(r.date || '').slice(5) })),
            );
          }
          el.append(card('Daily Token Throughput', chart));
        }

        const rows = Array.isArray(models.models) ? models.models : [];
        el.append(
          card(
            'Model Breakdown',
            rows.length
              ? table(
                  [
                    { label: 'Model', render: (r) => h('code', { class: 'dp-mono', text: r.model || r.name }) },
                    { label: 'Input', render: (r) => fmtNum(r.inputTokens) },
                    { label: 'Output', render: (r) => fmtNum(r.outputTokens) },
                    { label: 'Turns', render: (r) => fmtNum(r.turns) },
                    { label: 'Cost', render: (r) => fmtUsd(r.costUsd) },
                  ],
                  rows,
                )
              : emptyBox('No model usage recorded'),
          ),
        );
      },
    );
  }

  await load();
}

import { h, pageHeader, loadInto, card, kvGrid, table, emptyState, field, button, errMsg, fmtNum, fmtPct, fmtUsd, num } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const days = h('select', { class: 'dp-input' }, ['7', '30', '90'].map((d) => h('option', { value: d, text: `Last ${d} days` })));
  days.addEventListener('change', () => load());
  root.append(pageHeader('Analytics', 'Token, cache, cost and model usage', field('Range', days), button('Refresh', () => load())), body);

  async function load() {
    const d = days.value || '7';
    await loadInto(body, async () => {
      const [u, m] = await Promise.all([
        ctx.api(`/api/analytics/usage?days=${d}`),
        ctx.api(`/api/analytics/models?days=${d}`),
      ]);
      if (!u.ok) throw new Error(errMsg(u, 'Failed to load usage'));
      return { usage: u.data || {}, models: m.ok ? (m.data || {}) : {} };
    }, (el, { usage, models }) => {
      const s = usage.summary || {};
      el.append(h('div', { class: 'dp-grid' },
        card('Tokens', kvGrid([
          ['Input', fmtNum(s.inputTokens)], ['Output', fmtNum(s.outputTokens)],
          ['Cache read', fmtNum(s.cacheReadTokens)], ['Cache hit rate', fmtPct(s.cacheHitRate)],
        ])),
        card('Activity', kvGrid([
          ['Turns', fmtNum(s.turns)], ['Cost', fmtUsd(s.costUsd)],
        ]))));

      const daily = Array.isArray(usage.daily) ? usage.daily : [];
      if (!daily.length) {
        el.append(card('Daily usage', emptyState('No usage recorded in this range')));
      } else {
        const max = Math.max(1, ...daily.map((r) => num(r.inputTokens) + num(r.outputTokens)));
        const chart = h('div', { class: 'dp-bars' });
        for (const r of daily) {
          const total = num(r.inputTokens) + num(r.outputTokens);
          const bar = h('div', { class: 'dp-bar', title: `${r.date}: ${fmtNum(total)} tokens` });
          bar.style.height = `${Math.max(2, Math.round((total / max) * 100))}%`;
          chart.append(h('div', { class: 'dp-bar-col' }, bar, h('span', { class: 'dp-bar-label', text: String(r.date || '').slice(5) })));
        }
        el.append(card('Daily usage', chart));
      }

      const rows = Array.isArray(models.models) ? models.models : [];
      el.append(card('Models', rows.length ? table([
        { label: 'Model', render: (r) => r.model || r.name },
        { label: 'Input', render: (r) => fmtNum(r.inputTokens) },
        { label: 'Output', render: (r) => fmtNum(r.outputTokens) },
        { label: 'Turns', render: (r) => fmtNum(r.turns) },
        { label: 'Cost', render: (r) => fmtUsd(r.costUsd) },
      ], rows) : emptyState('No model usage recorded')));
    });
  }
  await load();
}

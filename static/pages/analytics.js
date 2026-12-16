/**
 * static/pages/analytics.js — Token Usage, Cost & Model Telemetry (#analytics)
 *
 * Wired to GET /api/analytics/usage?days=N and GET /api/analytics/models?days=N.
 * 100% NaN-safe, feeds identical share ratio to Model Breakdown label and bar,
 * uses peak scaling only on the explicitly labeled daily series, separates failed
 * model fetches from zero usage, and uses two-line mobile-safe chart rows with zero inline styles.
 */

import {
  h,
  pageHeader,
  toolbar,
  card,
  metricGrid,
  metricTile,
  progressBar,
  button,
  badge,
  segmentedTabs,
  table,
  emptyState,
  errorState,
  loadInto,
  errMsg,
  num,
  fmtNum,
  fmtPct,
  fmtUsd,
} from './_ui.js';

function safeRatio(part, whole) {
  const p = num(part, 0);
  const w = num(whole, 0);
  if (w <= 0 || p <= 0) return 0;
  return Math.min(1, Math.max(0, p / w));
}

export async function mount(container, ctx) {
  let disposed = false;
  let selectedDays = '7';
  let loader = null;

  const body = h('div', { class: 'dp-section' });

  const refresh = async (silent = false) => {
    if (disposed || !loader || typeof loader.refresh !== 'function') return;
    await loader.refresh(silent);
  };

  const rangeTabs = segmentedTabs(
    [
      { id: '7', label: '7d' },
      { id: '14', label: '14d' },
      { id: '30', label: '30d' },
      { id: '90', label: '90d' },
    ],
    selectedDays,
    (next) => {
      selectedDays = next;
      refresh(false);
    },
  );

  const rangeLabel = h('span', { class: 'dp-muted dp-mono tabular-nums', text: 'Window: last 7 days' });

  const wrap = h(
    'div',
    { class: 'dp-body' },
    toolbar(h('div', { class: 'dp-toolbar-tabs' }, rangeTabs), rangeLabel),
    body,
  );

  container.append(
    pageHeader(
      'Analytics',
      'Token totals, cache reuse, model share, and estimated spend',
      button('Refresh', () => refresh(false), { ghost: true, icon: 'refresh', size: 'sm' }),
    ),
    wrap,
  );

  loader = await loadInto(
    body,
    async () => {
      const d = selectedDays || '7';
      const [usageRes, modelsRes] = await Promise.all([
        ctx.api(`/api/analytics/usage?days=${encodeURIComponent(d)}`),
        ctx.api(`/api/analytics/models?days=${encodeURIComponent(d)}`),
      ]);
      if (!usageRes.ok) throw new Error(errMsg(usageRes, 'Failed to load usage analytics'));
      const modelsOk = Boolean(modelsRes && modelsRes.ok);
      return {
        days: d,
        usage: usageRes.data && typeof usageRes.data === 'object' ? usageRes.data : {},
        modelsOk,
        modelsError: modelsOk ? '' : errMsg(modelsRes, 'Failed to load model breakdown'),
        modelsData: modelsOk && modelsRes.data && typeof modelsRes.data === 'object' ? modelsRes.data : {},
      };
    },
    (el, { days, usage, modelsOk, modelsError, modelsData }) => {
      if (disposed || typeof document === 'undefined' || container.isConnected === false) return;

      rangeLabel.textContent = `Window: last ${days} days`;

      const summary = usage.summary && typeof usage.summary === 'object' ? usage.summary : {};
      const daily = Array.isArray(usage.daily) ? usage.daily : [];
      const models = Array.isArray(modelsData.models) ? modelsData.models : [];

      const turns = num(summary.turns, 0);
      const inputTokens = num(summary.inputTokens, 0);
      const outputTokens = num(summary.outputTokens, 0);
      const cacheReadTokens = num(summary.cacheReadTokens, 0);
      const totalTokens = inputTokens + outputTokens;
      const costUsd = num(summary.costUsd, 0);
      const cacheHitRate =
        summary.cacheHitRate !== undefined && Number.isFinite(Number(summary.cacheHitRate))
          ? Math.max(0, Math.min(1, Number(summary.cacheHitRate)))
          : safeRatio(cacheReadTokens, inputTokens + cacheReadTokens);
      const activeDays = daily.filter((r) => num(r.turns, 0) > 0 || num(r.inputTokens, 0) + num(r.outputTokens, 0) > 0).length;
      const avgCostPerTurn = turns > 0 ? costUsd / turns : 0;

      // Joined NaN-safe KPI strip
      el.append(
        metricGrid(
          metricTile(
            'Turns',
            fmtNum(turns),
            `${fmtNum(activeDays)} active day${activeDays === 1 ? '' : 's'} in ${days}d`,
          ),
          metricTile(
            'Total tokens',
            fmtNum(totalTokens),
            `${fmtNum(inputTokens)} in · ${fmtNum(outputTokens)} out`,
          ),
          metricTile(
            'Cache hit rate',
            fmtPct(cacheHitRate),
            `${fmtNum(cacheReadTokens)} cached tokens read`,
          ),
          metricTile(
            'Estimated cost',
            fmtUsd(costUsd),
            turns > 0 ? `Avg ${fmtUsd(avgCostPerTurn)} / turn` : 'No billable turns',
          ),
        ),
      );

      // Model Breakdown — separate fetch failure from empty usage; same `share` for label and bar
      if (!modelsOk) {
        el.append(
          card(
            {
              title: 'Model breakdown',
              subtitle: `Share of total tokens across models (${days}d)`,
            },
            errorState(modelsError, () => refresh(false)),
          ),
        );
      } else if (!models.length) {
        el.append(
          card(
            {
              title: 'Model breakdown',
              subtitle: `Share of total tokens across models (${days}d)`,
            },
            emptyState(
              'No model usage recorded',
              'Send a message in Chat to capture per-model token and cost telemetry.',
            ),
          ),
        );
      } else {
        const totalModelTokens = models.reduce(
          (acc, m) => acc + num(m.inputTokens, 0) + num(m.outputTokens, 0),
          0,
        );

        const barsList = h(
          'div',
          { class: 'dp-divided-list' },
          models.map((m) => {
            const mIn = num(m.inputTokens, 0);
            const mOut = num(m.outputTokens, 0);
            const mTotal = mIn + mOut;
            const mTurns = num(m.turns, 0);
            // Same share value drives BOTH percentage label and progress bar fill
            const share = safeRatio(mTotal, totalModelTokens);

            return h(
              'div',
              { class: 'dp-divided-item dp-stack' },
              h(
                'div',
                { class: 'dp-between' },
                h(
                  'div',
                  { class: 'dp-row' },
                  h('code', { class: 'dp-mono dp-wrap-text', text: m.model || 'unknown' }),
                  badge(`${fmtNum(mTurns)} turn${mTurns === 1 ? '' : 's'}`, 'mono'),
                ),
                h(
                  'div',
                  { class: 'dp-row dp-mono tabular-nums' },
                  h('span', { text: `${fmtNum(mTotal)} tok` }),
                  h('span', { class: 'dp-muted', text: fmtPct(share) }),
                  h('span', { text: fmtUsd(m.costUsd) }),
                ),
              ),
              totalModelTokens > 0 ? progressBar(share, { tone: 'accent' }) : null,
            );
          }),
        );

        const modelTable = table(
          [
            { label: 'Model', render: (r) => h('code', { class: 'dp-mono', text: r.model || 'unknown' }) },
            { label: 'Turns', align: 'right', class: 'tabular-nums', render: (r) => fmtNum(r.turns) },
            { label: 'Input', align: 'right', class: 'tabular-nums', render: (r) => fmtNum(r.inputTokens) },
            { label: 'Output', align: 'right', class: 'tabular-nums', render: (r) => fmtNum(r.outputTokens) },
            { label: 'Cache read', align: 'right', class: 'tabular-nums', render: (r) => fmtNum(r.cacheReadTokens) },
            { label: 'Cost', align: 'right', class: 'tabular-nums dp-mono', render: (r) => fmtUsd(r.costUsd) },
          ],
          models,
        );

        el.append(
          card(
            {
              title: 'Model breakdown',
              subtitle: `Bars and percentages show share of ${fmtNum(totalModelTokens)} total tokens (${days}d)`,
              action: badge(`${fmtNum(models.length)} model${models.length === 1 ? '' : 's'}`, 'mono'),
            },
            barsList,
            modelTable,
          ),
        );
      }

      // Daily Usage Timeline — two-line mobile-safe rows (date + exact totals on line 1, bar on line 2)
      if (!daily.length) {
        el.append(
          card(
            {
              title: 'Daily usage timeline',
              subtitle: `Day-by-day token totals over the last ${days} days`,
            },
            emptyState(
              'No daily usage recorded in this window',
              'Expand the date range or start a conversation to see daily token totals.',
            ),
          ),
        );
      } else {
        const maxDayTokens = daily.reduce(
          (max, r) => Math.max(max, num(r.inputTokens, 0) + num(r.outputTokens, 0)),
          0,
        );
        const chronological = [...daily].reverse();

        const timelineList = h(
          'div',
          { class: 'dp-divided-list' },
          chronological.map((r) => {
            const dIn = num(r.inputTokens, 0);
            const dOut = num(r.outputTokens, 0);
            const dTotal = dIn + dOut;
            const dTurns = num(r.turns, 0);
            const ratio = safeRatio(dTotal, maxDayTokens);

            return h(
              'div',
              { class: 'dp-divided-item dp-stack' },
              h(
                'div',
                { class: 'dp-between' },
                h('span', { class: 'dp-mono tabular-nums', text: String(r.date || '—') }),
                h(
                  'div',
                  { class: 'dp-row dp-mono tabular-nums' },
                  h('span', { title: `${fmtNum(dIn)} in / ${fmtNum(dOut)} out`, text: `${fmtNum(dTotal)} tok` }),
                  h('span', { class: 'dp-muted', text: `${fmtNum(dTurns)} turn${dTurns === 1 ? '' : 's'}` }),
                  h('span', { text: fmtUsd(r.costUsd) }),
                ),
              ),
              maxDayTokens > 0 ? progressBar(ratio, { tone: 'ok' }) : null,
            );
          }),
        );

        el.append(
          card(
            {
              title: 'Daily usage timeline',
              subtitle: maxDayTokens > 0
                ? `Most recent days first · bars scaled relative to peak day (${fmtNum(maxDayTokens)} tokens)`
                : 'Most recent days first · zero tokens recorded',
              action: badge(`${fmtNum(daily.length)} day${daily.length === 1 ? '' : 's'}`, 'mono'),
            },
            timelineList,
          ),
        );
      }
    },
  );

  return () => {
    disposed = true;
  };
}

export { mount as render };

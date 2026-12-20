/**
 * static/pages/status.js — Operational Status Overview (#status)
 *
 * Calm operational view backed by /api/status, /api/sessions/stats, and /api/profiles.
 * Uses silent 15s background polling via loadInto().refresh(true), tri-state health,
 * verified profile displayName || id, and honest unavailable states without invented fallbacks.
 */

import {
  h,
  pageHeader,
  card,
  metricGrid,
  metricTile,
  kvGrid,
  progressBar,
  button,
  badge,
  pillBadge,
  banner,
  loadInto,
  getOrThrow,
  num,
  fmtNum,
  fmtBytes,
  fmtPct,
  fmtDuration,
  fmtTime,
  fmtRelative,
} from './_ui.js';

const POLL_INTERVAL_MS = 15000;

function formatVersion(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '0.0.0') return '';
  return trimmed.startsWith('v') ? trimmed : `v${trimmed}`;
}

function resolveProfileState(profilesRes) {
  if (!profilesRes || !profilesRes.ok || !profilesRes.data || typeof profilesRes.data !== 'object') {
    return { available: false, id: '', label: 'Unavailable', model: '' };
  }
  const activeId = typeof profilesRes.data.active === 'string' && profilesRes.data.active.trim()
    ? profilesRes.data.active.trim()
    : '';
  const list = Array.isArray(profilesRes.data.profiles) ? profilesRes.data.profiles : [];
  const match = activeId ? list.find((p) => p && p.id === activeId) : null;
  if (!activeId) {
    return { available: false, id: '', label: 'Unavailable', model: '' };
  }
  const display = match && typeof match.displayName === 'string' && match.displayName.trim()
    ? match.displayName.trim()
    : activeId;
  return {
    available: true,
    id: activeId,
    label: display,
    model: match && typeof match.model === 'string' ? match.model.trim() : '',
  };
}

function resolveStorageHealth(storage) {
  if (!storage || typeof storage !== 'object' || typeof storage.healthy !== 'boolean') {
    return { state: 'unavailable', label: 'Unavailable', tone: 'warn', pill: 'warn' };
  }
  if (storage.healthy === true) {
    return { state: 'healthy', label: 'Healthy', tone: 'ok', pill: 'ok' };
  }
  return { state: 'degraded', label: 'Degraded', tone: 'danger', pill: 'bad' };
}

export async function mount(container, ctx) {
  let disposed = false;
  let polling = false;
  let timer = null;
  let loader = null;

  const body = h('div', { class: 'dp-body' });

  const triggerRefresh = async (silent = false) => {
    if (disposed || polling) return;
    polling = true;
    try {
      if (loader && typeof loader.refresh === 'function') {
        await loader.refresh(silent);
      }
    } finally {
      polling = false;
    }
  };

  container.append(
    pageHeader(
      'Status',
      'Current runtime health, storage status, and active profile',
      button('Chat', () => ctx.navigate('chat'), { icon: 'chat', size: 'sm' }),
      button('Sandbox', () => ctx.navigate('sandbox'), { icon: 'sandbox', size: 'sm' }),
      button('Logs', () => ctx.navigate('logs'), { icon: 'logs', size: 'sm' }),
      button('System', () => ctx.navigate('system'), { icon: 'system', size: 'sm' }),
      button('Refresh', () => triggerRefresh(false), { ghost: true, icon: 'refresh', size: 'sm' }),
    ),
    body,
  );

  loader = await loadInto(
    body,
    async () => {
      const [status, sessionStatsRes, profilesRes] = await Promise.all([
        getOrThrow(ctx, '/api/status'),
        ctx.api('/api/sessions/stats'),
        ctx.api('/api/profiles'),
      ]);
      return {
        status: status && typeof status === 'object' ? status : {},
        sessionStatsOk: Boolean(sessionStatsRes && sessionStatsRes.ok && sessionStatsRes.data),
        sessionStats: sessionStatsRes && sessionStatsRes.ok ? sessionStatsRes.data || {} : null,
        profilesRes,
        checkedAt: Date.now(),
      };
    },
    (el, { status, sessionStatsOk, sessionStats, profilesRes, checkedAt }) => {
      if (disposed || typeof document === 'undefined' || container.isConnected === false) return;

      const storage = status.storage && typeof status.storage === 'object' ? status.storage : {};
      const health = resolveStorageHealth(storage);
      const mem = status.memory && typeof status.memory === 'object' ? status.memory : {};
      const transportsObj = status.transports && typeof status.transports === 'object' ? status.transports : {};
      const webTransport = transportsObj.web;

      const versionLabel = formatVersion(status.version);
      const profile = resolveProfileState(profilesRes);

      const hasSessionCount = sessionStatsOk && typeof sessionStats.totalSessions === 'number'
        ? true
        : typeof status.activeSessions === 'number';
      const totalSessions = sessionStatsOk && typeof sessionStats.totalSessions === 'number'
        ? sessionStats.totalSessions
        : typeof status.activeSessions === 'number'
          ? status.activeSessions
          : null;
      const totalMessages = sessionStatsOk && typeof sessionStats.totalMessages === 'number'
        ? sessionStats.totalMessages
        : null;
      const lastActivityAt = sessionStatsOk ? sessionStats.lastActivityAt : null;

      const hasHeapUsed = typeof mem.heapUsed === 'number' && Number.isFinite(mem.heapUsed);
      const hasHeapTotal = typeof mem.heapTotal === 'number' && Number.isFinite(mem.heapTotal) && mem.heapTotal > 0;
      const hasRss = typeof mem.rss === 'number' && Number.isFinite(mem.rss);
      const heapRatio = hasHeapUsed && hasHeapTotal ? Math.min(1, Math.max(0, mem.heapUsed / mem.heapTotal)) : null;

      // Surface actionable degradation banners only (never persistent healthy banners)
      if (health.state === 'degraded') {
        el.append(
          banner(
            `Storage check failed: ${storage.error || 'SQLite probe reported unhealthy status'}`,
            'danger',
            button('Open System Diagnostics', () => ctx.navigate('system'), { size: 'sm' }),
          ),
        );
      } else if (health.state === 'unavailable') {
        el.append(
          banner(
            'Storage health status was not reported by the server.',
            'warn',
            button('Retry', () => triggerRefresh(false), { size: 'sm' }),
          ),
        );
      }

      if (!sessionStatsOk || !profile.available) {
        const missing = [
          !profile.available ? 'active profile' : '',
          !sessionStatsOk ? 'session statistics' : '',
        ].filter(Boolean).join(' and ');
        el.append(
          banner(
            `Could not read ${missing}. Displayed values reflect only confirmed endpoints.`,
            'warn',
            button('Retry', () => triggerRefresh(false), { size: 'sm' }),
          ),
        );
      }

      const uptimeSubParts = [];
      if (versionLabel) uptimeSubParts.push(versionLabel);
      if (status.startedAt) uptimeSubParts.push(`started ${fmtRelative(status.startedAt)}`);

      const profileSub = sessionStatsOk
        ? `${hasSessionCount ? fmtNum(totalSessions) : '—'} session${totalSessions === 1 ? '' : 's'} · ${totalMessages !== null ? fmtNum(totalMessages) : '—'} msg${totalMessages === 1 ? '' : 's'}`
        : 'Session stats unavailable';

      const storageSub = storage.backend
        ? `${String(storage.backend).toUpperCase()}${health.state === 'degraded' ? ' · probe failed' : ''}`
        : 'Backend not reported';

      const memorySub = hasHeapUsed && hasHeapTotal
        ? `Heap ${fmtBytes(mem.heapUsed)} / ${fmtBytes(mem.heapTotal)}`
        : 'Heap figures unavailable';

      // One joined operational KPI strip
      el.append(
        metricGrid(
          metricTile(
            'Runtime uptime',
            typeof status.uptimeSeconds === 'number' ? fmtDuration(status.uptimeSeconds) : '—',
            uptimeSubParts.join(' · '),
          ),
          metricTile(
            'Storage health',
            health.label,
            storageSub,
            { tone: health.state === 'healthy' ? undefined : health.tone },
          ),
          metricTile(
            'Active profile',
            profile.label,
            profileSub,
            { tone: profile.available ? undefined : 'warn' },
          ),
          metricTile(
            'Process memory',
            hasRss ? fmtBytes(mem.rss) : '—',
            memorySub,
            { tone: heapRatio !== null && heapRatio > 0.9 ? 'warn' : undefined },
          ),
        ),
      );

      // Runtime & Active Context (left column)
      const runtimeRows = [];
      if (versionLabel) {
        runtimeRows.push(['Version', h('code', { class: 'dp-mono', text: versionLabel })]);
      }
      runtimeRows.push(
        ['Service uptime', typeof status.uptimeSeconds === 'number' ? fmtDuration(status.uptimeSeconds) : '—'],
        [
          'Process uptime',
          typeof status.processUptimeSeconds === 'number' ? fmtDuration(status.processUptimeSeconds) : '—',
        ],
        ['Started at', status.startedAt ? fmtTime(status.startedAt) : '—'],
        [
          'Active profile',
          profile.available
            ? h(
                'div',
                { class: 'dp-row' },
                h('span', { text: profile.label }),
                badge(profile.id, 'mono'),
                profile.model ? badge(profile.model, 'info') : null,
              )
            : badge('Unavailable', 'warn'),
        ],
        [
          'Sessions / messages',
          sessionStatsOk
            ? `${totalSessions !== null ? fmtNum(totalSessions) : '—'} / ${totalMessages !== null ? fmtNum(totalMessages) : '—'}`
            : 'Unavailable',
        ],
        [
          'Active session',
          status.activeSessionId
            ? h('code', { class: 'dp-mono', text: String(status.activeSessionId) })
            : '—',
        ],
        ['Last chat activity', lastActivityAt ? fmtRelative(lastActivityAt) : '—'],
      );

      if (webTransport && typeof webTransport === 'object' && typeof webTransport.active === 'boolean') {
        runtimeRows.push([
          'Web transport',
          pillBadge(webTransport.active ? 'Web active' : 'Web inactive', webTransport.active ? 'ok' : 'neutral'),
        ]);
      }

      runtimeRows.push(['Last checked', fmtTime(checkedAt)]);

      const runtimeCard = card(
        {
          title: 'Runtime & active context',
          subtitle: `Refreshes every 15s · Last checked ${fmtTime(checkedAt)}`,
        },
        kvGrid(runtimeRows),
      );

      // Storage & Memory (right column)
      const storageRows = [
        ['Backend', storage.backend ? String(storage.backend).toUpperCase() : '—'],
        ['Health', pillBadge(health.label, health.pill)],
        ['Data directory', storage.dataDir ? h('code', { class: 'dp-mono', text: String(storage.dataDir) }) : '—'],
        ['Resident set (RSS)', hasRss ? fmtBytes(mem.rss) : '—'],
        [
          'V8 heap used',
          hasHeapUsed
            ? `${fmtBytes(mem.heapUsed)}${heapRatio !== null ? ` (${fmtPct(heapRatio)})` : ''}`
            : '—',
        ],
        ['V8 heap total', hasHeapTotal ? fmtBytes(mem.heapTotal) : '—'],
        ['External buffers', typeof mem.external === 'number' ? fmtBytes(mem.external) : '—'],
      ];

      const storageCardChildren = [kvGrid(storageRows)];
      if (heapRatio !== null) {
        storageCardChildren.push(
          progressBar(heapRatio, {
            label: 'Heap utilization',
            valueText: fmtPct(heapRatio),
            tone: heapRatio > 0.9 ? 'warn' : 'ok',
          }),
        );
      }

      const storageCard = card(
        {
          title: 'Storage & process memory',
          subtitle: 'Local SQLite store and Node.js memory footprint',
          action: pillBadge(health.label, health.pill),
        },
        ...storageCardChildren,
      );

      el.append(h('div', { class: 'dp-grid-2' }, runtimeCard, storageCard));
    },
  );

  timer = setInterval(() => {
    if (disposed || typeof document === 'undefined' || container.isConnected === false) return;
    triggerRefresh(true);
  }, POLL_INTERVAL_MS);

  return () => {
    disposed = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export { mount as render };

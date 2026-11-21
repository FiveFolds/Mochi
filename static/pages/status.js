import { h, pageHeader, loadInto, getOrThrow, card, kvGrid, badge, button, fmtBytes, fmtDuration, fmtNum } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const refresh = button('Refresh', () => load());
  root.append(
    pageHeader(
      'Status',
      'Runtime, storage, memory stores, sandbox environment & transport health',
      button('Memories', () => ctx.navigate('memories')),
      button('Sandbox Control', () => ctx.navigate('sandbox')),
      refresh,
    ),
    body,
  );
  let timer = null;

  async function load() {
    await loadInto(
      body,
      async () => {
        const [st, mems, sb] = await Promise.all([
          getOrThrow(ctx, '/api/status'),
          ctx.api('/api/memories?hindsight=false'),
          ctx.api('/api/sandbox'),
        ]);
        return {
          status: st,
          memories: mems.ok ? mems.data : null,
          sandbox: sb.ok ? sb.data : null,
        };
      },
      (el, { status: s, memories, sandbox }) => {
        if (!root.isConnected || typeof document === 'undefined') return;
        const storage = s.storage || {};
        const transports = s.transports && typeof s.transports === 'object' ? s.transports : {};
        const mem = s.memory || {};
        const memCounts = (memories && memories.counts) || {};
        const sbRes = (sandbox && sandbox.resources) || {};
        const sbDocker = (sandbox && sandbox.docker) || {};

        el.append(
          h(
            'div',
            { class: 'dp-grid' },
            card(
              'Runtime',
              kvGrid([
                ['Version', s.version],
                ['Uptime', fmtDuration(s.uptimeSeconds)],
                ['Active sessions', fmtNum(s.activeSessions)],
                ['Active profile', s.profile || s.activeProfile || 'default'],
              ]),
            ),
            card(
              'Storage',
              kvGrid([
                ['Backend', storage.backend],
                ['Health', badge(storage.healthy ? 'healthy' : 'unhealthy', storage.healthy ? 'ok' : 'bad')],
                ['Data directory', h('code', { class: 'dp-mono', text: storage.dataDir || '—' })],
              ]),
            ),
            card(
              'Process Memory',
              kvGrid([
                ['RSS', fmtBytes(mem.rss)],
                ['Heap used', fmtBytes(mem.heapUsed)],
                ['Heap total', fmtBytes(mem.heapTotal)],
              ]),
            ),
            card(
              'Transports',
              Object.keys(transports).length
                ? kvGrid(
                    Object.entries(transports).map(([name, t]) => {
                      const on = t === true || (t && (t.active || t.running || t.enabled || t.connected || t.configured));
                      return [name, badge(on ? 'active' : 'inactive', on ? 'ok' : '')];
                    }),
                  )
                : h('div', { class: 'dp-state dp-empty', text: 'No transports reported' }),
            ),
            card(
              'Mochi Memory Stores',
              kvGrid([
                ['Total stored memories', fmtNum(memCounts.total || 0)],
                ['Owner facts', fmtNum(memCounts.facts || 0)],
                ['Learned lessons', fmtNum(memCounts.lessons || 0)],
                ['Self-corrections', fmtNum(memCounts.selfLessons || 0)],
              ]),
              h('div', { class: 'dp-row', style: 'margin-top:10px;' }, button('Open Memories Browser →', () => ctx.navigate('memories'))),
            ),
            card(
              'Sandbox Subsystem',
              kvGrid([
                ['Docker daemon', badge(sbDocker.available ? 'connected' : 'offline', sbDocker.available ? 'ok' : 'warn')],
                ['Owner authorization', badge(sandbox && sandbox.ownerAuthorized ? 'authorized' : 'restricted', sandbox && sandbox.ownerAuthorized ? 'ok' : 'warn')],
                ['Quotas', `${sbRes.cpus || 2} CPUs · ${sbRes.memory || '3g'} RAM · ${sbRes.disk || '35G'}`],
              ]),
              h('div', { class: 'dp-row', style: 'margin-top:10px;' }, button('Open Sandbox Control →', () => ctx.navigate('sandbox'))),
            ),
          ),
        );
      },
    );
  }

  await load();
  timer = setInterval(() => {
    if (typeof document !== 'undefined' && root.isConnected !== false) load();
  }, 15000);
  return () => {
    if (timer) clearInterval(timer);
  };
}

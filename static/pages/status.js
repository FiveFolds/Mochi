import { h, pageHeader, loadInto, getOrThrow, card, pillBadge, button, icon, fmtBytes, fmtDuration, fmtNum } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const refresh = button('Refresh', () => load(), { primary: true, icon: 'refresh' });
  root.append(
    pageHeader(
      'Status',
      'Runtime, storage, memory stores, sandbox environment, and transport health',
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

        const row = (k, v) => h('div', { class: 'dp-kv-row' }, h('span', { class: 'dp-kv-label', text: k }), h('span', { class: 'dp-kv-val' }, v === undefined || v === null || v === '' ? '—' : v));
        const drow = (k, v) => h('div', { class: 'dp-kv-row dp-kv-row-divided' }, h('span', { class: 'dp-kv-label', text: k }), h('span', { class: 'dp-kv-val' }, v));
        const head = (title, right, sub) => h('header', { class: 'dp-card-header' },
          sub ? h('div', null, h('h2', { class: 'dp-card-title', text: title }), h('p', { class: 'dp-muted', text: sub })) : h('h2', { class: 'dp-card-title', text: title }), right);
        const tile = (label, val) => h('div', { class: 'dp-mini-tile' }, h('span', { class: 'dp-mini-tile-label', text: label }), h('span', { class: 'dp-mini-tile-val', text: val }));
        const link = (label, page) => h('button', { type: 'button', class: 'dp-action-link', onclick: () => ctx.navigate(page) }, h('span', { text: label }), icon('arrow_forward', 16));
        const tNames = Object.entries(transports);
        el.append(
          h('div', { class: 'dp-grid-4' },
            h('article', { class: 'dp-card' }, head('Runtime', icon('memory', 18, 'dp-text-muted')),
              h('div', { class: 'dp-kv-list' }, row('Version', s.version), row('Uptime', fmtDuration(s.uptimeSeconds)), row('Active sessions', fmtNum(s.activeSessions)), row('Active profile', s.profile || s.activeProfile || 'default'))),
            h('article', { class: 'dp-card' }, head('Storage', pillBadge(storage.healthy ? 'Healthy' : 'Unhealthy', storage.healthy ? 'ok' : 'bad')),
              h('div', { class: 'dp-kv-list' }, row('Backend', storage.backend), h('div', { class: 'dp-kv-list' }, h('span', { class: 'dp-kv-label', text: 'Data directory' }), h('code', { class: 'dp-code-box', text: storage.dataDir || '—' })))),
            h('article', { class: 'dp-card' }, head('Process Memory', icon('speed', 18, 'dp-text-muted')),
              h('div', { class: 'dp-kv-list' }, row('RSS', fmtBytes(mem.rss)), row('Heap used', fmtBytes(mem.heapUsed)), row('Heap total', fmtBytes(mem.heapTotal)))),
            h('article', { class: 'dp-card' }, head('Transports', icon('sensors', 18, 'dp-text-muted')),
              tNames.length
                ? h('div', { class: 'dp-kv-list' }, tNames.map(([name, t]) => {
                    const on = t === true || (t && (t.active || t.running || t.enabled || t.connected || t.configured));
                    return row(name, pillBadge(on ? 'Active' : 'Inactive', on ? 'ok' : 'neutral'));
                  }))
                : h('div', { class: 'dp-state dp-empty', text: 'No transports reported' }))),
          h('div', { class: 'dp-grid-2' },
            h('article', { class: 'dp-card dp-card-flex' },
              h('div', { class: 'dp-kv-list' }, head('Mochi Memory Stores', icon('database', 20, 'dp-text-primary'), 'Semantic facts, learned lessons, and self-corrections'),
                h('div', { class: 'dp-mini-grid-2' }, tile('Total stored memories', fmtNum(memCounts.total || 0)), tile('Owner facts', fmtNum(memCounts.facts || 0)), tile('Learned lessons', fmtNum(memCounts.lessons || 0)), tile('Self-corrections', fmtNum(memCounts.selfLessons || 0)))),
              h('footer', { class: 'dp-card-footer' }, link('Open Memories Browser', 'memories'))),
            h('article', { class: 'dp-card dp-card-flex' },
              h('div', { class: 'dp-kv-list' }, head('Sandbox Subsystem', icon('deployed_code', 20, 'dp-text-warn'), 'Container isolation and owner authorization'),
                drow('Docker daemon', pillBadge(sbDocker.available ? 'Connected' : 'Offline', sbDocker.available ? 'ok' : 'warn')),
                drow('Owner authorization', pillBadge(sandbox && sandbox.ownerAuthorized ? 'Authorized' : 'Restricted', sandbox && sandbox.ownerAuthorized ? 'ok' : 'warn')),
                drow('Quotas', `${sbRes.cpus || 2} CPUs · ${sbRes.memory || '3g'} RAM · ${sbRes.disk || '35G'}`)),
              h('footer', { class: 'dp-card-footer' }, link('Open Sandbox Control', 'sandbox')))),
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

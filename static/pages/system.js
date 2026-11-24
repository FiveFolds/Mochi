import {
  h,
  pageHeader,
  loadInto,
  getOrThrow,
  card,
  button,
  pillBadge,
  icon,
  act,
  fmtBytes,
  fmtNum,
  fmtDuration,
} from './_ui.js';

function jsonBlock(v) {
  return h('pre', { class: 'dp-pre', text: v === undefined ? '—' : JSON.stringify(v, null, 2) });
}

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const body = h('div', { class: 'dp-section' });
  const result = h('pre', { class: 'dp-pre dp-action-result', hidden: true });

  wrap.append(body, result);
  root.append(
    pageHeader(
      'System',
      'Host hardware, Node.js runtime health, storage diagnostics, and maintenance checks',
      button('Open Sandbox Control', () => ctx.navigate('sandbox')),
      button('Open Memories', () => ctx.navigate('memories')),
      button('Refresh', () => load(), { primary: true, icon: 'refresh' }),
    ),
    wrap,
  );

  async function runAction(action) {
    const res = await act(ctx, ctx.api('/api/system/actions', { method: 'POST', body: { action } }), `${action} finished`);
    result.hidden = false;
    result.textContent = JSON.stringify(res.data ?? { ok: false, status: res.status }, null, 2);
  }

  async function load() {
    await loadInto(body, () => getOrThrow(ctx, '/api/system'), (el, s) => {
      const host = s.host || {};
      const rt = s.runtime || {};
      const st = s.storage || {};
      const disk = s.disk || {};
      const sb = s.sandboxes || {};
      const row = (k, v) =>
        h('div', { class: 'dp-kv-row' },
          h('span', { class: 'dp-kv-label', text: k }),
          h('span', { class: 'dp-kv-val' }, v === undefined || v === null || v === '' ? '—' : v));

      el.append(
        h(
          'div',
          { class: 'dp-grid-4' },
          h('article', { class: 'dp-card' },
            h('header', { class: 'dp-card-header', style: 'margin-bottom:14px' },
              h('h2', { class: 'dp-card-title', text: 'Host Machine' }),
              icon('memory', 18, 'dp-text-muted')),
            h('div', { class: 'dp-kv-list' },
              row('Hostname', host.hostname),
              row('Platform', `${host.platform || '—'} (${host.arch || '—'})`),
              row('CPU Cores', fmtNum(host.cpus)),
              row('Total / Free RAM', `${host.totalMemory !== undefined ? fmtBytes(host.totalMemory) : '—'} / ${host.freeMemory !== undefined ? fmtBytes(host.freeMemory) : '—'}`))),
          h('article', { class: 'dp-card' },
            h('header', { class: 'dp-card-header', style: 'margin-bottom:14px' },
              h('h2', { class: 'dp-card-title', text: 'Node Runtime' }),
              icon('speed', 18, 'dp-text-muted')),
            h('div', { class: 'dp-kv-list' },
              row('Mochi Version', rt.version),
              row('Node.js', rt.nodeVersion),
              row('Process PID', rt.pid),
              row('Uptime', rt.uptimeSeconds !== undefined ? fmtDuration(rt.uptimeSeconds) : '—'))),
          h('article', { class: 'dp-card' },
            h('header', { class: 'dp-card-header', style: 'margin-bottom:14px' },
              h('h2', { class: 'dp-card-title', text: 'Storage Engine' }),
              pillBadge(st.healthy !== false ? 'Healthy' : 'Unhealthy', st.healthy !== false ? 'ok' : 'bad')),
            h('div', { class: 'dp-kv-list' },
              row('Backend', st.backend || 'sqlite'),
              h('div', { class: 'dp-kv-list', style: 'gap:4px' },
                h('span', { class: 'dp-kv-label', text: 'Data Directory' }),
                h('code', { class: 'dp-code-box', text: st.dataDir || '—' })))),
          h('article', { class: 'dp-card' },
            h('header', { class: 'dp-card-header', style: 'margin-bottom:14px' },
              h('h2', { class: 'dp-card-title', text: 'Disk Capacity' }),
              icon('database', 18, 'dp-text-primary')),
            h('div', { class: 'dp-kv-list' },
              row('Free Space', disk.freeBytes !== undefined ? fmtBytes(disk.freeBytes) : '—'),
              row('Total Capacity', disk.totalBytes !== undefined ? fmtBytes(disk.totalBytes) : '—'))),
        ),
        h(
          'div',
          { class: 'dp-grid-3' },
          h('article', { class: 'dp-card dp-card-flex' },
            h('div', { class: 'dp-kv-list' },
              h('header', { class: 'dp-card-header' },
                h('h2', { class: 'dp-card-title', text: 'Sandbox Environment' }),
                icon('deployed_code', 18, 'dp-text-warn')),
              row('Container Image', sb.image || 'kamakura-sandbox:local'),
              row('Instance', sb.instance || 'default'),
              h('div', { class: 'dp-kv-list', style: 'gap:4px' },
                h('span', { class: 'dp-kv-label', text: 'Bind Root' }),
                h('code', { class: 'dp-code-box', text: sb.root || './sandboxes' }))),
            h('footer', { class: 'dp-card-footer' },
              h('button', { type: 'button', class: 'dp-action-link', onclick: () => ctx.navigate('sandbox') },
                h('span', { text: 'Manage Sandboxes' }),
                icon('arrow_forward', 16)))),
          card('Local Devices', jsonBlock(s.localDevices)),
          card('Background Jobs', jsonBlock(s.backgroundJobs)),
        ),
        card(
          'Diagnostic Actions',
          h('div', { class: 'dp-row' },
            button('Storage check', () => runAction('storage-check')),
            button('Disk check', () => runAction('disk-check')),
            button('Runtime check', () => runAction('runtime-check'))),
        ),
      );
    });
  }

  await load();
}

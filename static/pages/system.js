import { h, pageHeader, loadInto, getOrThrow, card, kvGrid, button, badge, act, fmtBytes, fmtNum, fmtDuration } from './_ui.js';

function jsonBlock(v) {
  return h('pre', { class: 'dp-pre', text: v === undefined ? '—' : JSON.stringify(v, null, 2) });
}

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const result = h('pre', { class: 'dp-pre dp-action-result', hidden: true });
  root.append(
    pageHeader(
      'System',
      'Host hardware, runtime health, storage verification & sandbox controls',
      button('Open Sandbox Control', () => ctx.navigate('sandbox'), { primary: true }),
      button('Open Memories', () => ctx.navigate('memories')),
      button('Refresh', () => load()),
    ),
    body,
    result,
  );

  async function runAction(action) {
    const res = await act(ctx, ctx.api('/api/system/actions', { method: 'POST', body: { action } }), `${action} finished`);
    result.hidden = false;
    result.textContent = JSON.stringify(res.data ?? { ok: false, status: res.status }, null, 2);
  }

  async function load() {
    await loadInto(body, () => getOrThrow(ctx, '/api/system'), (el, s) => {
      const host = s.host || {},
        rt = s.runtime || {},
        st = s.storage || {},
        disk = s.disk || {},
        sb = s.sandboxes || {};
      el.append(
        h(
          'div',
          { class: 'dp-grid' },
          card(
            'Host Machine',
            kvGrid([
              ['Hostname', host.hostname],
              ['Platform / Arch', `${host.platform || '—'} (${host.arch || '—'})`],
              ['CPU Cores', fmtNum(host.cpus)],
              ['Total Memory', host.totalMemory !== undefined ? fmtBytes(host.totalMemory) : undefined],
              ['Free Memory', host.freeMemory !== undefined ? fmtBytes(host.freeMemory) : undefined],
            ]),
          ),
          card(
            'Node Runtime',
            kvGrid([
              ['Mochi Version', rt.version],
              ['Node.js', rt.nodeVersion],
              ['Process PID', rt.pid],
              ['Uptime', rt.uptimeSeconds !== undefined ? fmtDuration(rt.uptimeSeconds) : undefined],
            ]),
          ),
          card(
            'Storage Engine',
            kvGrid([
              ['Backend', badge(st.backend || 'sqlite', st.healthy !== false ? 'ok' : 'bad')],
              ['Health', badge(st.healthy !== false ? 'healthy' : 'unhealthy', st.healthy !== false ? 'ok' : 'bad')],
              ['Data Directory', h('code', { class: 'dp-mono', text: st.dataDir || '—' })],
            ]),
          ),
          card(
            'Disk Capacity',
            kvGrid([
              ['Free Space', disk.freeBytes !== undefined ? fmtBytes(disk.freeBytes) : undefined],
              ['Total Capacity', disk.totalBytes !== undefined ? fmtBytes(disk.totalBytes) : undefined],
            ]),
          ),
        ),
        h(
          'div',
          { class: 'dp-grid' },
          card(
            'Sandbox Environment',
            kvGrid([
              ['Container Image', h('code', { class: 'dp-mono', text: sb.image || 'kamakura-sandbox:local' })],
              ['Instance', sb.instance || 'default'],
              ['Bind Root', h('code', { class: 'dp-mono', text: sb.root || './sandboxes' })],
            ]),
            h('div', { class: 'dp-row', style: 'margin-top:10px;' }, button('Manage Sandboxes →', () => ctx.navigate('sandbox'))),
          ),
          card('Local Devices', jsonBlock(s.localDevices)),
          card('Background Jobs', jsonBlock(s.backgroundJobs)),
        ),
        card(
          'Diagnostic Actions',
          h(
            'div',
            { class: 'dp-row' },
            button('Storage check', () => runAction('storage-check')),
            button('Disk check', () => runAction('disk-check')),
            button('Runtime check', () => runAction('runtime-check')),
          ),
        ),
      );
    });
  }
  await load();
}

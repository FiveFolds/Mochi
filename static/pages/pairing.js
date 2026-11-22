import {
  h,
  clear,
  pageHeader,
  loadInto,
  getOrThrow,
  emptyBox,
  button,
  pillBadge,
  icon,
  act,
  table,
  card,
  listOf,
  fmtTime,
} from './_ui.js';

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const codeBox = h('div');
  const body = h('div', { class: 'dp-section' });

  wrap.append(codeBox, body);
  root.append(
    pageHeader(
      'Pairing',
      'One-time kama CLI pairing codes, paired local devices, and WhatsApp link state',
      button('Generate code', () => genCode(), { primary: true, icon: 'passkey' }),
      button('Refresh', () => load(), { icon: 'refresh' }),
    ),
    wrap,
  );

  async function genCode() {
    const r = await act(ctx, ctx.api('/api/pairing/code', { method: 'POST', body: {} }));
    if (!r.ok) return;
    const d = r.data || {};
    clear(codeBox).append(
      card(
        'One-Time CLI Pairing Code',
        h('div', { class: 'dp-row dp-between', style: 'margin:0' },
          h('div', { class: 'dp-kv-list', style: 'gap:4px' },
            h('code', { class: 'dp-mono dp-secret', style: 'font-size:18px;font-weight:600;color:var(--primary-container)', text: d.code || '' }),
            h('p', { class: 'dp-muted', text: d.expiresAt ? `Expires ${fmtTime(d.expiresAt)}` : 'Single-use pairing token' })),
          button('Dismiss', () => clear(codeBox), { size: 'sm' })),
      ),
    );
    load();
  }

  async function load() {
    await loadInto(body, () => getOrThrow(ctx, '/api/pairing'), (el, data) => {
      const devices = listOf(data, 'devices');
      const wa = data && data.whatsapp;

      const cliOverview = h(
        'article',
        { class: 'dp-card dp-card-flex' },
        h('div', { class: 'dp-kv-list' },
          h('header', { class: 'dp-card-header' },
            h('h2', { class: 'dp-card-title', text: 'CLI Pairing (kama)' }),
            icon('passkey', 18, 'dp-text-primary')),
          h('p', { class: 'dp-muted', text: 'Generate a short-lived one-time code to pair a workstation CLI device with this Mochi control plane.' }),
          h('div', { class: 'dp-kv-row' },
            h('span', { class: 'dp-kv-label', text: 'Paired devices' }),
            h('span', { class: 'dp-kv-val', text: String(devices.length) }))),
        h('footer', { class: 'dp-card-footer' },
          h('span', { class: 'dp-muted', text: '2-minute token TTL' }),
          button('Generate code', () => genCode(), { size: 'sm', primary: true })),
      );

      const waEntries = wa && typeof wa === 'object' ? Object.entries(wa).filter(([, v]) => typeof v !== 'object') : [];
      const waConnected = Boolean(wa && (wa.connected || wa.linked || wa.status === 'connected'));
      const waOverview = h(
        'article',
        { class: 'dp-card' },
        h('header', { class: 'dp-card-header', style: 'margin-bottom:14px' },
          h('h2', { class: 'dp-card-title', text: 'WhatsApp Pairing' }),
          pillBadge(wa ? (waConnected ? 'Connected' : 'Standby') : 'Not Configured', waConnected ? 'ok' : 'neutral')),
        waEntries.length
          ? h('div', { class: 'dp-kv-list', style: 'gap:8px' },
              waEntries.map(([k, v]) =>
                h('div', { class: 'dp-kv-row' },
                  h('span', { class: 'dp-kv-label', text: k }),
                  h('span', { class: 'dp-kv-val', text: String(v) }))))
          : h('p', { class: 'dp-muted', text: 'WhatsApp link state will appear here when the WhatsApp transport is enabled.' }),
      );

      el.append(h('div', { class: 'dp-grid-2' }, cliOverview, waOverview));

      el.append(
        card(
          'Paired Local Devices',
          devices.length
            ? table(
                [
                  { label: 'Device', render: (d) => h('strong', { text: d.name || d.label || d.deviceId }) },
                  { label: 'ID', render: (d) => h('code', { class: 'dp-mono', text: d.deviceId }) },
                  { label: 'Paired', render: (d) => fmtTime(d.pairedAt || d.createdAt) },
                  { label: 'Last seen', render: (d) => (d.lastSeen || d.lastSeenAt ? fmtTime(d.lastSeen || d.lastSeenAt) : '—') },
                  {
                    label: 'Actions',
                    render: (d) =>
                      button(
                        'Revoke',
                        async () => {
                          if (!ctx.confirm('Revoke this device?')) return;
                          const r = await act(ctx, ctx.api('/api/pairing/revoke', { method: 'POST', body: { deviceId: d.deviceId } }), 'Device revoked');
                          if (r.ok) load();
                        },
                        { danger: true, size: 'sm' },
                      ),
                  },
                ],
                devices,
              )
            : emptyBox('No paired local devices registered yet.'),
        ),
      );
    });
  }

  await load();
}

import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, table, card, kvGrid, listOf, fmtTime } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const codeBox = h('div');
  root.append(pageHeader('Pairing', 'Paired devices and one-time pairing codes', button('Generate code', () => genCode(), { primary: true }), button('Refresh', () => load())), codeBox, body);

  async function genCode() {
    const r = await act(ctx, ctx.api('/api/pairing/code', { method: 'POST', body: {} }));
    if (!r.ok) return;
    const d = r.data || {};
    clear(codeBox).append(card('Pairing code',
      h('code', { class: 'dp-mono dp-secret', text: d.code || '' }),
      h('p', { class: 'dp-muted', text: d.expiresAt ? `Expires ${fmtTime(d.expiresAt)}` : '' }),
      h('div', { class: 'dp-row' }, button('Dismiss', () => clear(codeBox)))));
    load();
  }

  async function load() {
    await loadInto(body, () => getOrThrow(ctx, '/api/pairing'), (el, data) => {
      const devices = listOf(data, 'devices');
      el.append(card('Paired devices', devices.length ? table([
        { label: 'Device', render: (d) => d.name || d.label || d.deviceId },
        { label: 'ID', render: (d) => h('code', { class: 'dp-mono', text: d.deviceId }) },
        { label: 'Paired', render: (d) => fmtTime(d.pairedAt || d.createdAt) },
        { label: 'Last seen', render: (d) => (d.lastSeen || d.lastSeenAt ? fmtTime(d.lastSeen || d.lastSeenAt) : undefined) },
        {
          label: 'Actions',
          render: (d) => button('Revoke', async () => {
            if (!ctx.confirm('Revoke this device?')) return;
            const r = await act(ctx, ctx.api('/api/pairing/revoke', { method: 'POST', body: { deviceId: d.deviceId } }), 'Device revoked');
            if (r.ok) load();
          }, { danger: true }),
        },
      ], devices) : emptyState('No paired devices')));
      const wa = data && data.whatsapp;
      if (wa && typeof wa === 'object') {
        el.append(card('WhatsApp', kvGrid(Object.entries(wa).filter(([, v]) => typeof v !== 'object').map(([k, v]) => [k, String(v)]))));
      }
    });
  }
  await load();
}

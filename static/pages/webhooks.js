import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, table, field, card, listOf, fmtTime, fmtNum } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const secretBox = h('div');
  const deliveriesBox = h('div');
  root.append(pageHeader('Webhooks', 'Inbound subscriptions and delivery log', button('Refresh', () => load())), secretBox, body, deliveriesBox);

  function createForm() {
    const name = h('input', { type: 'text', class: 'dp-input', placeholder: 'hook-name', autocomplete: 'off' });
    const signature = h('select', { class: 'dp-input' }, ['generic', 'github', 'gitlab', 'linear'].map((v) => h('option', { value: v, text: v })));
    const deliver = h('select', { class: 'dp-input' }, ['log', 'web', 'telegram', 'discord', 'whatsapp', 'webhook_url'].map((v) => h('option', { value: v, text: v })));
    signature.value = 'generic';
    deliver.value = 'log';
    const submit = async () => {
      if (!name.value.trim()) { ctx.toast('Webhook name is required', 'error'); return; }
      const r = await act(ctx, ctx.api('/api/webhooks', { method: 'POST', body: { name: name.value.trim(), signature: signature.value, deliver: deliver.value, enabled: true } }), 'Webhook created');
      if (r.ok) {
        const secret = r.data && r.data.secret;
        clear(secretBox);
        if (secret) {
          secretBox.append(card('Signing secret (shown once)',
            h('p', { class: 'dp-muted', text: 'Copy this secret now. It will not be displayed again.' }),
            h('code', { class: 'dp-mono dp-secret', text: secret }),
            h('div', { class: 'dp-row' }, button('Dismiss', () => clear(secretBox)))));
        }
        load();
      }
    };
    return h('form', { class: 'dp-card dp-form', onsubmit: (e) => { e.preventDefault(); submit(); } },
      h('h3', { class: 'dp-card-title', text: 'New webhook' }),
      h('div', { class: 'dp-row dp-wrap' }, field('Name', name), field('Signature', signature), field('Deliver to', deliver), button('Create', submit, { primary: true })));
  }

  async function showDeliveries(name) {
    clear(deliveriesBox).append(h('div', { class: 'dp-state dp-loading', text: 'Loading deliveries…' }));
    const res = await ctx.api(name ? `/api/webhooks/${encodeURIComponent(name)}/deliveries` : '/api/webhooks/deliveries');
    clear(deliveriesBox);
    if (!res.ok) { deliveriesBox.append(h('div', { class: 'dp-state dp-error', text: errMsg(res) })); return; }
    const items = listOf(res.data, 'deliveries');
    deliveriesBox.append(card(name ? `Deliveries: ${name}` : 'Recent deliveries', items.length ? table([
      { label: 'Time', render: (d) => fmtTime(d.timestamp) },
      { label: 'Route', render: (d) => d.route },
      { label: 'Direction', render: (d) => d.direction },
      { label: 'Event', render: (d) => d.event },
      { label: 'Result', render: (d) => badge(d.ok ? 'ok' : 'failed', d.ok ? 'ok' : 'bad') },
      { label: 'Latency', render: (d) => (d.latencyMs !== undefined ? `${fmtNum(d.latencyMs)} ms` : undefined) },
      { label: 'Error', render: (d) => d.error },
    ], items) : emptyState('No deliveries recorded')));
  }

  async function load() {
    clear(deliveriesBox);
    await loadInto(body, () => getOrThrow(ctx, '/api/webhooks'), (el, data) => {
      el.append(createForm());
      const hooks = listOf(data, 'subscriptions', 'webhooks');
      el.append(button('All deliveries', () => showDeliveries('')));
      if (!hooks.length) { el.append(emptyState('No webhooks configured')); return; }
      el.append(table([
        { label: 'Name', render: (w) => w.name },
        { label: 'Inbound path', render: (w) => h('code', { class: 'dp-mono', text: `/api/webhooks/in/${w.name}` }) },
        { label: 'Signature', render: (w) => w.signature },
        { label: 'Deliver', render: (w) => w.deliver },
        { label: 'State', render: (w) => badge(w.enabled ? 'enabled' : 'disabled', w.enabled ? 'ok' : '') },
        {
          label: 'Actions',
          render: (w) => h('div', { class: 'dp-row-actions' },
            button(w.enabled ? 'Disable' : 'Enable', async () => {
              const r = await act(ctx, ctx.api(`/api/webhooks/${encodeURIComponent(w.name)}/enabled`, { method: 'PUT', body: { enabled: !w.enabled } }));
              if (r.ok) load();
            }),
            button('Test', async () => {
              const r = await act(ctx, ctx.api(`/api/webhooks/${encodeURIComponent(w.name)}/test`, { method: 'POST', body: {} }), 'Test event sent');
              if (r.ok) showDeliveries(w.name);
            }),
            button('Deliveries', () => showDeliveries(w.name)),
            button('Delete', async () => {
              if (!ctx.confirm(`Delete webhook "${w.name}"?`)) return;
              const r = await act(ctx, ctx.api(`/api/webhooks/${encodeURIComponent(w.name)}`, { method: 'DELETE' }), 'Webhook deleted');
              if (r.ok) load();
            }, { danger: true })),
        },
      ], hooks));
    });
  }
  await load();
}

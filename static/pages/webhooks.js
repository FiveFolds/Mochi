import {
  h,
  clear,
  pageHeader,
  loadInto,
  getOrThrow,
  errMsg,
  emptyBox,
  button,
  pillBadge,
  act,
  table,
  field,
  card,
  listOf,
  fmtTime,
  fmtNum,
} from './_ui.js';

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const secretBox = h('div');
  const formBox = h('div');
  const body = h('div', { class: 'dp-section' });
  const deliveriesBox = h('div');
  let createOpen = false;

  wrap.append(secretBox, formBox, body, deliveriesBox);
  root.append(
    pageHeader(
      'Webhooks',
      'Inbound HMAC-verified triggers, outbound event deliveries, and delivery logs',
      button('All deliveries', () => showDeliveries('')),
      button('New Webhook', () => {
        createOpen = !createOpen;
        renderCreateForm();
      }, { primary: true, icon: 'add' }),
      button('Refresh', () => load(), { icon: 'refresh' }),
    ),
    wrap,
  );

  function renderCreateForm() {
    clear(formBox);
    if (!createOpen) return;
    const name = h('input', { type: 'text', class: 'dp-input dp-mono', placeholder: 'hook-name', autocomplete: 'off' });
    const signature = h('select', { class: 'dp-input' }, ['generic', 'github', 'gitlab', 'linear'].map((v) => h('option', { value: v, text: v })));
    const deliver = h('select', { class: 'dp-input' }, ['log', 'web', 'telegram', 'discord', 'whatsapp', 'webhook_url'].map((v) => h('option', { value: v, text: v })));
    signature.value = 'generic';
    deliver.value = 'log';

    const submit = async () => {
      if (!name.value.trim()) {
        ctx.toast('Webhook name is required', 'error');
        return;
      }
      const r = await act(
        ctx,
        ctx.api('/api/webhooks', {
          method: 'POST',
          body: { name: name.value.trim(), signature: signature.value, deliver: deliver.value, enabled: true },
        }),
        'Webhook created',
      );
      if (r.ok) {
        const secret = r.data && r.data.secret;
        clear(secretBox);
        if (secret) {
          secretBox.append(
            card(
              'Signing Secret (Shown Once)',
              h('p', { class: 'dp-muted', style: 'margin-bottom:8px', text: 'Copy this secret now. It will not be displayed again.' }),
              h('code', { class: 'dp-mono dp-secret', text: secret }),
              h('div', { class: 'dp-row', style: 'margin-top:10px' }, button('Dismiss', () => clear(secretBox), { size: 'sm' })),
            ),
          );
        }
        createOpen = false;
        clear(formBox);
        load();
      }
    };

    formBox.append(
      h(
        'form',
        {
          class: 'dp-card dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            submit();
          },
        },
        h('div', { class: 'dp-card-header', style: 'margin-bottom:12px' },
          h('h3', { class: 'dp-card-title', style: 'margin:0', text: 'Create Webhook Subscription' }),
          button('Close', () => { createOpen = false; clear(formBox); }, { size: 'sm' })),
        h('div', { class: 'dp-grid-3' }, field('Name', name), field('Signature', signature), field('Deliver to', deliver)),
        h('div', { class: 'dp-row' }, button('Create webhook', submit, { primary: true })),
      ),
    );
  }

  async function showDeliveries(name) {
    clear(deliveriesBox).append(h('div', { class: 'dp-state dp-loading', text: 'Loading deliveries…' }));
    const res = await ctx.api(name ? `/api/webhooks/${encodeURIComponent(name)}/deliveries` : '/api/webhooks/deliveries');
    clear(deliveriesBox);
    if (!res.ok) {
      deliveriesBox.append(h('div', { class: 'dp-state dp-error', text: errMsg(res) }));
      return;
    }
    const items = listOf(res.data, 'deliveries');
    deliveriesBox.append(
      card(
        name ? `Deliveries: ${name}` : 'Recent Deliveries',
        items.length
          ? table(
              [
                { label: 'Time', render: (d) => fmtTime(d.timestamp) },
                { label: 'Route', render: (d) => h('code', { class: 'dp-mono', text: d.route }) },
                { label: 'Direction', render: (d) => d.direction },
                { label: 'Event', render: (d) => d.event },
                { label: 'Result', render: (d) => pillBadge(d.ok ? 'OK' : 'Failed', d.ok ? 'ok' : 'bad') },
                { label: 'Latency', render: (d) => (d.latencyMs !== undefined ? `${fmtNum(d.latencyMs)} ms` : '—') },
                { label: 'Error', render: (d) => d.error || '—' },
              ],
              items,
            )
          : emptyBox('No deliveries recorded yet.'),
        h('div', { class: 'dp-row', style: 'margin-top:12px' }, button('Close', () => clear(deliveriesBox), { size: 'sm' })),
      ),
    );
  }

  async function load() {
    clear(deliveriesBox);
    await loadInto(body, () => getOrThrow(ctx, '/api/webhooks'), (el, data) => {
      const hooks = listOf(data, 'subscriptions', 'webhooks');
      if (!hooks.length) {
        el.append(emptyBox('No webhooks configured. Click New Webhook to create an endpoint.'));
        return;
      }
      el.append(
        table(
          [
            { label: 'Name', render: (w) => h('strong', { text: w.name }) },
            { label: 'Inbound Path', render: (w) => h('code', { class: 'dp-mono', text: `/api/webhooks/in/${w.name}` }) },
            { label: 'Signature', render: (w) => h('span', { class: 'dp-chip', text: w.signature }) },
            { label: 'Deliver', render: (w) => h('span', { class: 'dp-chip', text: w.deliver }) },
            { label: 'State', render: (w) => pillBadge(w.enabled ? 'Enabled' : 'Disabled', w.enabled ? 'ok' : 'warn') },
            {
              label: 'Actions',
              render: (w) =>
                h(
                  'div',
                  { class: 'dp-row-actions' },
                  button(
                    w.enabled ? 'Disable' : 'Enable',
                    async () => {
                      const r = await act(ctx, ctx.api(`/api/webhooks/${encodeURIComponent(w.name)}/enabled`, { method: 'PUT', body: { enabled: !w.enabled } }));
                      if (r.ok) load();
                    },
                    { size: 'sm' },
                  ),
                  button(
                    'Test',
                    async () => {
                      const r = await act(ctx, ctx.api(`/api/webhooks/${encodeURIComponent(w.name)}/test`, { method: 'POST', body: {} }), 'Test event sent');
                      if (r.ok) showDeliveries(w.name);
                    },
                    { size: 'sm' },
                  ),
                  button('Deliveries', () => showDeliveries(w.name), { size: 'sm' }),
                  button(
                    'Delete',
                    async () => {
                      if (!ctx.confirm(`Delete webhook "${w.name}"?`)) return;
                      const r = await act(ctx, ctx.api(`/api/webhooks/${encodeURIComponent(w.name)}`, { method: 'DELETE' }), 'Webhook deleted');
                      if (r.ok) load();
                    },
                    { danger: true, size: 'sm' },
                  ),
                ),
            },
          ],
          hooks,
        ),
      );
    });
  }

  await load();
}

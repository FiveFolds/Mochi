/**
 * static/pages/webhooks.js - Inbound Webhooks manager with Create drawer,
 * copyable inbound URL (no secrets), Enable toggleSwitch, "Send test event"
 * checking returned delivery outcome, named Delete confirmation, and Delivery History drawer.
 */

import {
  h,
  clear,
  pageHeader,
  card,
  kvGrid,
  button,
  badge,
  pillBadge,
  table,
  field,
  toggleSwitch,
  codeBlock,
  banner,
  openDrawer,
  confirmDialog,
  emptyBox,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  listOf,
  fmtTime,
  fmtNum,
} from './_ui.js';

const SIGNATURE_SCHEMES = ['generic', 'github', 'gitlab', 'linear'];
const DELIVER_TARGETS = ['log', 'web', 'telegram', 'discord', 'whatsapp', 'webhook_url'];

function fullInboundUrl(name) {
  const path = `/api/webhooks/in/${encodeURIComponent(name)}`;
  if (typeof window !== 'undefined' && window.location && window.location.origin) {
    return `${window.location.origin}${path}`;
  }
  return path;
}

async function copyText(text, ctx, label = 'Copied to clipboard') {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(String(text));
      ctx.toast(label, 'success');
      return true;
    }
  } catch {
    /* clipboard blocked */
  }
  ctx.toast('Clipboard write denied — select and copy the text manually', 'warning');
  return false;
}

function formatDestination(w) {
  const mode = w.deliver || 'log';
  return w.deliverTarget ? `${mode} → ${w.deliverTarget}` : mode;
}

export async function mount(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const secretSlot = h('div');
  const body = h('div', { class: 'dp-section' });
  let loader = null;

  wrap.append(secretSlot, body);
  root.append(
    pageHeader(
      'Webhooks',
      'Signed inbound webhook routes, delivery destinations, and delivery history',
      button('All Deliveries', () => openDeliveriesDrawer(''), { icon: 'logs' }),
      button('New Webhook', () => openCreateDrawer(), { primary: true, icon: 'plus' }),
      button('Refresh', () => loader && loader.refresh(false), { ghost: true, icon: 'refresh' }),
    ),
    wrap,
  );

  function showCreatedSecret(name, secret) {
    clear(secretSlot);
    if (!secret) return;
    secretSlot.append(
      card(
        {
          title: `Signing Secret for "${name}" (Shown Once)`,
          subtitle: 'Copy and store this secret now — it cannot be retrieved again after dismissing.',
          action: button('Dismiss', () => clear(secretSlot), { size: 'sm', ghost: true }),
        },
        codeBlock(secret, { title: 'Signing Secret', copy: true }),
        h(
          'div',
          { class: 'dp-row' },
          button('Copy Secret', () => copyText(secret, ctx, 'Signing secret copied'), { primary: true, size: 'sm', icon: 'copy' }),
          button('Copy Inbound URL', () => copyText(fullInboundUrl(name), ctx, 'Inbound URL copied'), { size: 'sm', icon: 'copy' }),
        ),
      ),
    );
  }

  function openCreateDrawer(seed = null) {
    const nameInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'github-deploy',
      autocomplete: 'off',
      value: seed ? `${seed.name}-copy` : '',
    });
    const descInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Optional human-readable description',
      value: seed?.description || '',
    });
    const sigSelect = h(
      'select',
      { class: 'dp-select' },
      SIGNATURE_SCHEMES.map((s) => h('option', { value: s, text: s })),
    );
    sigSelect.value = seed?.signature || 'generic';

    const eventsInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: '* (or comma-separated: push, pull_request)',
      value: Array.isArray(seed?.events) && seed.events.length ? seed.events.join(', ') : '*',
    });

    const deliverSelect = h(
      'select',
      { class: 'dp-select' },
      DELIVER_TARGETS.map((t) => h('option', { value: t, text: t })),
    );
    deliverSelect.value = seed?.deliver || 'log';

    const deliverTargetInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'https://example.com/hook (required for webhook_url)',
      value: seed?.deliverTarget || '',
    });

    const promptInput = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '3',
      placeholder: '{__raw__}',
    });
    promptInput.value = seed?.promptTemplate || '{__raw__}';

    const secretInput = h('input', {
      type: 'password',
      class: 'dp-input dp-mono',
      placeholder: 'Leave blank to auto-generate whsec_…',
      autocomplete: 'new-password',
    });

    let deliverOnly = Boolean(seed?.deliverOnly);
    let enabled = seed ? Boolean(seed.enabled) : true;

    const deliverOnlyToggle = toggleSwitch(
      deliverOnly,
      (checked) => {
        deliverOnly = Boolean(checked);
      },
      'Deliver only (skip agent turn)',
    );

    const enabledToggle = toggleSwitch(
      enabled,
      (checked) => {
        enabled = Boolean(checked);
      },
      'Enabled immediately',
    );

    const targetFieldWrap = field(
      'Deliver Target',
      deliverTargetInput,
      'Required public HTTPS/HTTP URL when delivery mode is webhook_url; optional destination override otherwise.',
    );

    const syncTargetHints = () => {
      const isUrl = deliverSelect.value === 'webhook_url';
      deliverTargetInput.placeholder = isUrl
        ? 'https://example.com/hook (required)'
        : 'Optional target chat/channel override';
    };
    deliverSelect.addEventListener('change', syncTargetHints);
    syncTargetHints();

    let drawer = null;
    async function submit() {
      const name = nameInput.value.trim();
      if (!name) {
        ctx.toast('Webhook name is required', 'error');
        return;
      }
      const events = eventsInput.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const payload = {
        name,
        description: descInput.value.trim(),
        signature: sigSelect.value,
        events: events.length ? events : ['*'],
        deliver: deliverSelect.value,
        deliverOnly,
        promptTemplate: promptInput.value || '{__raw__}',
        enabled,
      };
      if (deliverTargetInput.value.trim()) {
        payload.deliverTarget = deliverTargetInput.value.trim();
      }
      if (secretInput.value.trim()) {
        payload.secret = secretInput.value.trim();
      }

      const res = await act(ctx, ctx.api('/api/webhooks', { method: 'POST', body: payload }), `Webhook "${name}" created`);
      secretInput.value = '';
      if (res.ok && !(res.data && res.data.ok === false)) {
        drawer?.close();
        if (res.data && res.data.secret) showCreatedSecret(name, res.data.secret);
        if (loader) await loader.refresh(false);
      }
    }

    const formEl = h(
      'form',
      {
        class: 'dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      field('Route Name', nameInput, 'Lowercase letters, digits, hyphens, underscores (1–64 chars).'),
      field('Description', descInput),
      field('Signature Scheme', sigSelect, 'HMAC verification header format expected from sender.'),
      field('Allowed Events', eventsInput, 'Comma-separated event names, or * for all events.'),
      field('Delivery Mode', deliverSelect),
      targetFieldWrap,
      field('Prompt Template', promptInput, 'Use {field.path}, {__raw__}, and {__route__} placeholders.'),
      field('Custom Signing Secret (Optional)', secretInput, 'Leave blank to generate a cryptographic whsec_ secret.'),
      h('div', { class: 'dp-stack' }, deliverOnlyToggle, enabledToggle),
    );

    drawer = openDrawer({
      title: seed ? `Clone Webhook (${seed.name})` : 'Create Inbound Webhook',
      subtitle: 'Registers a signed POST /api/webhooks/in/:name endpoint.',
      body: formEl,
      onClose: () => {
        secretInput.value = '';
      },
      footer: h(
        'div',
        { class: 'dp-row-actions' },
        button('Cancel', () => drawer?.close(), { ghost: true }),
        button('Create Webhook', submit, { primary: true }),
      ),
    });
  }

  function openInspectDrawer(w) {
    const endpoint = fullInboundUrl(w.name);
    let drawer = null;
    drawer = openDrawer({
      title: w.name,
      subtitle: w.description || 'Inbound webhook subscription details',
      body: h(
        'div',
        { class: 'dp-stack' },
        kvGrid([
          ['Status', pillBadge(w.enabled ? 'Enabled' : 'Disabled', w.enabled ? 'ok' : 'warn')],
          ['Signature Scheme', badge(w.signature || 'generic', 'info')],
          ['Signing Secret', badge(w.secret_set ? 'Configured (write-only)' : 'Not set', 'ok')],
          ['Events', Array.isArray(w.events) && w.events.length ? w.events.join(', ') : '*'],
          ['Delivery Mode', badge(w.deliver || 'log')],
          ['Deliver Target', w.deliverTarget ? h('code', { class: 'dp-mono dp-wrap-text', text: w.deliverTarget }) : 'Default'],
          ['Deliver Only', w.deliverOnly ? 'Yes (skip agent turn)' : 'No (triggers agent)'],
          ['Created', h('span', { class: 'tabular-nums', text: fmtTime(w.createdAt) })],
          ['Updated', h('span', { class: 'tabular-nums', text: fmtTime(w.updatedAt) })],
        ]),
        codeBlock(endpoint, { title: 'Inbound Endpoint URL (no secrets)', copy: true }),
        codeBlock(w.promptTemplate || '{__raw__}', { title: 'Prompt Template', copy: true }),
      ),
      footer: h(
        'div',
        { class: 'dp-between' },
        button('Clone as New', () => {
          drawer?.close();
          openCreateDrawer(w);
        }, { icon: 'copy' }),
        button('Close', () => drawer?.close(), { primary: true }),
      ),
    });
  }

  async function openDeliveriesDrawer(name) {
    const host = h('div', { class: 'dp-stack' });
    let drawer = null;

    async function fetchDeliveries() {
      clear(host);
      host.append(banner('Loading delivery history…', 'info'));
      const url = name
        ? `/api/webhooks/${encodeURIComponent(name)}/deliveries?limit=100`
        : '/api/webhooks/deliveries?limit=100';
      const res = await ctx.api(url);
      clear(host);
      if (!res.ok) {
        host.append(banner(errMsg(res, 'Failed to load deliveries'), 'danger', button('Retry', fetchDeliveries, { size: 'sm' })));
        return;
      }
      const items = listOf(res.data, 'deliveries').slice().reverse();
      if (!items.length) {
        host.append(emptyBox('No webhook deliveries recorded yet.'));
        return;
      }
      host.append(
        table(
          [
            { label: 'Time', class: 'tabular-nums', render: (d) => fmtTime(d.timestamp) },
            { label: 'Route', render: (d) => h('code', { class: 'dp-mono', text: d.route }) },
            { label: 'Direction', render: (d) => badge(d.direction || 'inbound') },
            { label: 'Event', render: (d) => h('code', { class: 'dp-mono', text: d.event || '—' }) },
            {
              label: 'Outcome',
              render: (d) =>
                h(
                  'div',
                  { class: 'dp-row' },
                  pillBadge(d.ok ? 'OK' : 'Failed', d.ok ? 'ok' : 'bad'),
                  d.statusCode !== undefined ? badge(String(d.statusCode), 'mono') : null,
                  d.duplicate ? badge('dup', 'warn') : null,
                ),
            },
            {
              label: 'Latency',
              class: 'tabular-nums',
              align: 'right',
              render: (d) => (d.latencyMs !== undefined ? `${fmtNum(d.latencyMs)} ms` : '—'),
            },
            { label: 'Detail', render: (d) => h('span', { class: 'dp-wrap-text', text: d.error || d.deliverTarget || d.deliver || '—' }) },
          ],
          items,
        ),
      );
    }

    drawer = openDrawer({
      title: name ? `Deliveries · ${name}` : 'All Webhook Deliveries',
      subtitle: 'Most recent 100 inbound & outbound delivery records',
      body: host,
      footer: h(
        'div',
        { class: 'dp-between' },
        button('Refresh', fetchDeliveries, { ghost: true, icon: 'refresh' }),
        button('Close', () => drawer?.close(), { primary: true }),
      ),
    });

    await fetchDeliveries();
  }

  loader = await loadInto(
    body,
    async () => {
      const [hooksData, delivRes] = await Promise.all([
        getOrThrow(ctx, '/api/webhooks'),
        ctx.api('/api/webhooks/deliveries?limit=100'),
      ]);
      const deliveries = delivRes.ok && delivRes.data ? listOf(delivRes.data, 'deliveries') : [];
      const latestByRoute = new Map();
      for (const d of deliveries) {
        const prev = latestByRoute.get(d.route);
        if (!prev || Number(d.timestamp || 0) >= Number(prev.timestamp || 0)) {
          latestByRoute.set(d.route, d);
        }
      }
      return {
        hooks: listOf(hooksData, 'subscriptions', 'webhooks'),
        latestByRoute,
      };
    },
    (el, { hooks, latestByRoute }) => {
      if (!hooks.length) {
        el.append(
          emptyBox(
            'No webhooks configured yet. Create a signed inbound endpoint to receive external triggers.',
            button('New Webhook', () => openCreateDrawer(), { primary: true, size: 'sm', icon: 'plus' }),
          ),
        );
        return;
      }

      el.append(
        table(
          [
            {
              label: 'Webhook',
              render: (w) =>
                h(
                  'div',
                  { class: 'dp-stack' },
                  h('strong', { text: w.name }),
                  w.description ? h('span', { class: 'dp-field-hint', text: w.description }) : null,
                  h(
                    'div',
                    { class: 'dp-row' },
                    h('code', { class: 'dp-mono dp-muted', text: `/api/webhooks/in/${w.name}` }),
                    button('Copy URL', () => copyText(fullInboundUrl(w.name), ctx, 'Inbound URL copied'), {
                      size: 'sm',
                      ghost: true,
                      icon: 'copy',
                      title: 'Copy full inbound URL (without secrets)',
                    }),
                  ),
                ),
            },
            {
              label: 'Enabled',
              render: (w) =>
                toggleSwitch(
                  Boolean(w.enabled),
                  async (checked) => {
                    const res = await act(
                      ctx,
                      ctx.api(`/api/webhooks/${encodeURIComponent(w.name)}/enabled`, {
                        method: 'PUT',
                        body: { enabled: Boolean(checked) },
                      }),
                      `${w.name} ${checked ? 'enabled' : 'disabled'}`,
                    );
                    if (res.ok && !(res.data && res.data.ok === false) && loader) {
                      await loader.refresh(true);
                    } else if (loader) {
                      await loader.refresh(false);
                    }
                  },
                  '',
                  { ariaLabel: `Enable webhook ${w.name}` },
                ),
            },
            {
              label: 'Destination',
              render: (w) =>
                h(
                  'div',
                  { class: 'dp-stack' },
                  h(
                    'div',
                    { class: 'dp-row' },
                    badge(w.deliver || 'log'),
                    badge(w.signature || 'generic', 'info'),
                    w.deliverOnly ? badge('deliver-only', 'mono') : null,
                  ),
                  w.deliverTarget ? h('code', { class: 'dp-mono dp-muted dp-wrap-text', text: w.deliverTarget }) : null,
                ),
            },
            {
              label: 'Last Event',
              render: (w) => {
                const last = latestByRoute.get(w.name);
                if (!last) return h('span', { class: 'dp-muted', text: 'No deliveries' });
                return h(
                  'div',
                  { class: 'dp-stack' },
                  h(
                    'div',
                    { class: 'dp-row' },
                    pillBadge(last.ok ? 'OK' : 'Failed', last.ok ? 'ok' : 'bad'),
                    h('code', { class: 'dp-mono', text: last.event || 'event' }),
                  ),
                  h('span', { class: 'dp-field-hint tabular-nums', text: fmtTime(last.timestamp) }),
                );
              },
            },
            {
              label: 'Actions',
              align: 'right',
              render: (w) =>
                h(
                  'div',
                  { class: 'dp-row-actions' },
                  button('Details', () => openInspectDrawer(w), { size: 'sm', ghost: true }),
                  button(
                    'Send test event',
                    async () => {
                      const res = await ctx.api(`/api/webhooks/${encodeURIComponent(w.name)}/test`, { method: 'POST', body: {} });
                      if (!res.ok) {
                        ctx.toast(errMsg(res, `Test event failed for ${w.name}`), 'error');
                        await openDeliveriesDrawer(w.name);
                        return;
                      }
                      const delivery = res.data && res.data.delivery;
                      const succeeded = res.data && res.data.ok !== false && (!delivery || delivery.ok !== false);
                      if (succeeded) {
                        ctx.toast(`Test event delivered for ${w.name}`, 'success');
                      } else {
                        const detail = (delivery && delivery.error) || (res.data && res.data.error) || 'delivery failed';
                        ctx.toast(`Test event failed for ${w.name}: ${detail}`, 'error');
                      }
                      if (loader) await loader.refresh(true);
                      await openDeliveriesDrawer(w.name);
                    },
                    { size: 'sm', icon: 'play' },
                  ),
                  button('History', () => openDeliveriesDrawer(w.name), { size: 'sm' }),
                  button(
                    'Delete',
                    async () => {
                      const ok = await confirmDialog({
                        title: `Delete webhook "${w.name}"?`,
                        message: `Deletes route /api/webhooks/in/${w.name} (destination: ${formatDestination(w)}). Inbound requests will immediately return 404.`,
                        confirmLabel: 'Delete Webhook',
                        danger: true,
                      });
                      if (!ok) return;
                      const res = await act(
                        ctx,
                        ctx.api(`/api/webhooks/${encodeURIComponent(w.name)}`, { method: 'DELETE' }),
                        `Webhook "${w.name}" deleted`,
                      );
                      if (res.ok && !(res.data && res.data.ok === false) && loader) {
                        await loader.refresh(false);
                      }
                    },
                    { danger: true, size: 'sm' },
                  ),
                ),
            },
          ],
          hooks,
        ),
      );
    },
  );
}

export const render = mount;

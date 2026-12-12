import {
  h,
  pageHeader,
  loadInto,
  getOrThrow,
  errMsg,
  emptyBox,
  button,
  pillBadge,
  act,
  field,
  listOf,
} from './_ui.js';

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const body = h('div', { class: 'dp-section' });
  wrap.append(body);
  root.append(
    pageHeader(
      'Channels',
      'Telegram, Discord, WhatsApp, and Web transport connectors (tokens are write-only)',
      button('Refresh', () => load(), { primary: true, icon: 'refresh' }),
    ),
    wrap,
  );

  function channelCard(c) {
    const id = c.id || c.name;
    const fieldDefs = Array.isArray(c.fields) ? c.fields : Array.isArray(c.keys) ? c.keys : [];
    const inputs = new Map();
    const form = h('form', {
      class: 'dp-form',
      onsubmit: (e) => {
        e.preventDefault();
        save();
      },
    });

    for (const f of fieldDefs) {
      const key = f.key || f.name;
      const secret = f.isPassword || f.secret || /TOKEN|SECRET|KEY|PASSWORD/.test(key);
      const input = h('input', {
        type: secret ? 'password' : 'text',
        class: 'dp-input dp-mono',
        autocomplete: 'off',
        placeholder: f.isSet ? '•••••••• (leave blank to keep)' : f.placeholder || '',
      });
      if (!secret && f.value !== undefined && f.value !== null) {
        input.value = String(f.value);
      }
      inputs.set(key, input);
      form.append(field(key, input, f.description));
    }

    async function save() {
      const payload = {};
      for (const [k, el] of inputs) {
        if (el.value !== '') payload[k] = el.value;
      }
      if (!Object.keys(payload).length) {
        ctx.toast('Nothing to save', 'info');
        return;
      }
      const r = await act(ctx, ctx.api(`/api/channels/${encodeURIComponent(id)}`, { method: 'PUT', body: payload }), `${id} saved`);
      if (r.ok) load();
    }

    return h(
      'article',
      { class: 'dp-card dp-card-flex' },
      h(
        'div',
        { class: 'dp-kv-list' },
        h(
          'header',
          { class: 'dp-card-header' },
          h('h2', { class: 'dp-card-title', text: c.label || c.name || id }),
          h(
            'div',
            { class: 'dp-row', style: 'margin:0;gap:6px' },
            pillBadge(c.configured ? 'Configured' : 'Unconfigured', c.configured ? 'ok' : 'neutral'),
            (c.running !== undefined || c.active !== undefined)
              ? pillBadge((c.running ?? c.active) ? 'Active' : 'Stopped', (c.running ?? c.active) ? 'ok' : 'warn')
              : null,
          ),
        ),
        c.description ? h('p', { class: 'dp-muted', text: c.description }) : null,
        inputs.size ? form : null,
      ),
      h(
        'footer',
        { class: 'dp-card-footer' },
        button('Test connection', async () => {
          const r = await ctx.api(`/api/channels/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} });
          if (!r.ok) {
            ctx.toast(errMsg(r, 'Test failed'), 'error');
            return;
          }
          const d = r.data || {};
          ctx.toast(
            d.ok === false
              ? `${id}: ${d.error || d.message || 'test failed'}`
              : `${id}: ${d.message || 'test ok'}`,
            d.ok === false ? 'error' : 'success',
          );
        }),
        inputs.size ? button('Save', save, { primary: true }) : null,
      ),
    );
  }

  async function load() {
    await loadInto(body, () => getOrThrow(ctx, '/api/channels'), (el, data) => {
      const channels = listOf(data, 'channels');
      if (!channels.length) {
        el.append(emptyBox('No channels available'));
        return;
      }
      el.append(h('div', { class: 'dp-grid-3' }, channels.map(channelCard)));
    });
  }

  await load();
}

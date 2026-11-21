import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, card, field, listOf } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  root.append(pageHeader('Channels', 'Messaging transports (tokens are write-only)', button('Refresh', () => load())), body);

  function channelCard(c) {
    const id = c.id || c.name;
    const fieldDefs = Array.isArray(c.fields) ? c.fields : (Array.isArray(c.keys) ? c.keys : []);
    const inputs = new Map();
    const form = h('form', { class: 'dp-form', onsubmit: (e) => { e.preventDefault(); save(); } });
    for (const f of fieldDefs) {
      const key = f.key || f.name;
      const secret = f.isPassword || f.secret || /TOKEN|SECRET|KEY|PASSWORD/.test(key);
      const input = h('input', {
        type: secret ? 'password' : 'text', class: 'dp-input', autocomplete: 'off',
        placeholder: f.isSet ? (f.maskedPreview || 'configured — leave blank to keep') : (f.placeholder || ''),
      });
      if (!secret && f.value !== undefined && f.value !== null) input.value = String(f.value);
      inputs.set(key, input);
      form.append(field(key, input, f.description));
    }
    async function save() {
      const payload = {};
      for (const [k, el] of inputs) if (el.value !== '') payload[k] = el.value;
      if (!Object.keys(payload).length) { ctx.toast('Nothing to save', 'info'); return; }
      const r = await act(ctx, ctx.api(`/api/channels/${encodeURIComponent(id)}`, { method: 'PUT', body: payload }), `${id} saved`);
      if (r.ok) load();
    }
    return card(null,
      h('div', { class: 'dp-row dp-between' },
        h('h3', { class: 'dp-card-title', text: c.label || id }),
        h('span', null, badge(c.configured ? 'configured' : 'not configured', c.configured ? 'ok' : ''), ' ',
          c.running !== undefined ? badge(c.running ? 'running' : 'stopped', c.running ? 'ok' : '') : null)),
      c.description ? h('p', { class: 'dp-muted', text: c.description }) : null,
      inputs.size ? form : null,
      h('div', { class: 'dp-row' },
        inputs.size ? button('Save', save, { primary: true }) : null,
        button('Test', async () => {
          const r = await ctx.api(`/api/channels/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} });
          if (!r.ok) { ctx.toast(errMsg(r, 'Test failed'), 'error'); return; }
          const d = r.data || {};
          ctx.toast(d.ok === false ? `${id}: ${d.error || 'test failed'}` : `${id}: test ok`, d.ok === false ? 'error' : 'success');
        })));
  }

  async function load() {
    await loadInto(body, () => getOrThrow(ctx, '/api/channels'), (el, data) => {
      const channels = listOf(data, 'channels');
      if (!channels.length) { el.append(emptyState('No channels available')); return; }
      el.append(h('div', { class: 'dp-grid' }, channels.map(channelCard)));
    });
  }
  await load();
}

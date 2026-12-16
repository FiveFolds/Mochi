/**
 * static/pages/channels.js - Transport Channels configuration completeness manager
 * (Telegram, Discord, WhatsApp). Preserves blank secrets while allowing clearing
 * non-secret fields, checks required settings via POST /api/channels/:id/test,
 * and surfaces real restart guidance.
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
  field,
  banner,
  openDrawer,
  emptyBox,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  listOf,
} from './_ui.js';

const CHANNEL_DESCRIPTIONS = {
  telegram: 'Bot API settings for owner chats and configured Telegram groups.',
  discord: 'Discord bot settings for owner DMs and allowed Discord users.',
  whatsapp: 'WhatsApp Baileys settings for owner and allowed +E.164 phone numbers.',
};

export async function mount(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const bannerSlot = h('div');
  const body = h('div', { class: 'dp-section' });
  let loader = null;

  function showRestartBanner(channelName) {
    clear(bannerSlot);
    bannerSlot.append(
      banner(
        `${channelName} settings saved. Restart the server to apply transport changes.`,
        'warn',
        button('Dismiss', () => clear(bannerSlot), { size: 'sm', ghost: true }),
      ),
    );
  }

  wrap.append(bannerSlot, body);
  root.append(
    pageHeader(
      'Channels',
      'Configuration completeness for Telegram, Discord, and WhatsApp transports',
      button('Refresh', () => loader && loader.refresh(false), { ghost: true, icon: 'refresh' }),
    ),
    wrap,
  );

  function openConfigureDrawer(channel) {
    const id = channel.id || channel.name;
    const label = channel.name || channel.label || id;
    const fieldDefs = Array.isArray(channel.fields) ? channel.fields : [];
    const controls = [];

    const formEl = h('form', {
      class: 'dp-form',
      onsubmit: (e) => {
        e.preventDefault();
        save();
      },
    });

    for (const f of fieldDefs) {
      const key = f.key || f.name;
      const isSecret = Boolean(f.isPassword || f.secret || /TOKEN|SECRET|KEY|PASSWORD/.test(key));
      const initialVal = !isSecret && f.value !== undefined && f.value !== null ? String(f.value) : '';
      const input = h('input', {
        type: isSecret ? 'password' : 'text',
        class: 'dp-input dp-mono',
        autocomplete: isSecret ? 'new-password' : 'off',
        placeholder: isSecret
          ? f.isSet
            ? `${f.maskedPreview || '••••••••'} (leave blank to preserve)`
            : 'Enter secret value'
          : f.isSet
            ? 'Clear input to unset'
            : 'Not set',
      });
      if (!isSecret) input.value = initialVal;

      const hintText = isSecret
        ? `${f.description ? `${f.description} — ` : ''}${f.isSet ? 'Currently set. Leave blank to preserve stored secret.' : 'Write-only secret.'}`
        : `${f.description || ''}${f.isSet ? ' (Clear text to remove)' : ''}`.trim();

      controls.push({ key, isSecret, initialVal, wasSet: Boolean(f.isSet), input });
      formEl.append(field(key, input, hintText));
    }

    let drawer = null;
    async function save() {
      const payload = {};
      for (const c of controls) {
        const val = c.input.value;
        if (c.isSecret) {
          // Blank secret preserves the stored value; never submit masked previews
          if (val !== '') payload[c.key] = val;
        } else {
          // Clearing a previously-set non-secret field sends '' so backend deletes it
          if (val !== c.initialVal || (val === '' && c.wasSet && c.initialVal !== '')) {
            payload[c.key] = val;
          }
        }
      }

      if (!Object.keys(payload).length) {
        ctx.toast('No changes to save', 'info');
        return;
      }

      const res = await act(
        ctx,
        ctx.api(`/api/channels/${encodeURIComponent(id)}`, { method: 'PUT', body: payload }),
        `${label} settings saved`,
      );
      if (res.ok && !(res.data && res.data.ok === false)) {
        for (const c of controls) {
          if (c.isSecret) c.input.value = '';
        }
        drawer?.close();
        if (res.data && res.data.restartRequired) showRestartBanner(label);
        if (loader) await loader.refresh(false);
      }
    }

    drawer = openDrawer({
      title: `Configure ${label}`,
      subtitle: CHANNEL_DESCRIPTIONS[id] || 'Update channel environment settings',
      body: formEl,
      footer: h(
        'div',
        { class: 'dp-row-actions' },
        button('Cancel', () => drawer?.close(), { ghost: true }),
        button('Save Changes', save, { primary: true }),
      ),
    });
  }

  function channelCard(c) {
    const id = c.id || c.name;
    const label = c.name || c.label || id;
    const fields = Array.isArray(c.fields) ? c.fields : [];
    const setCount = fields.filter((f) => f.isSet).length;
    const checkResultSlot = h('div');

    const statusPill = c.configured
      ? pillBadge('Configured', 'ok')
      : setCount > 0
        ? pillBadge('Incomplete', 'warn')
        : pillBadge('Not Configured', 'neutral');

    const kvRows = fields.map((f) => {
      const key = f.key || f.name;
      const isSecret = Boolean(f.isPassword);
      const valEl = !f.isSet
        ? badge('Unset')
        : isSecret
          ? h('code', { class: 'dp-mono', text: f.maskedPreview || '••••••••' })
          : h('code', { class: 'dp-mono dp-wrap-text', text: String(f.value ?? '') });
      return [key, valEl];
    });

    async function checkSettings() {
      clear(checkResultSlot);
      checkResultSlot.append(banner(`Checking ${label} settings…`, 'info'));
      const res = await ctx.api(`/api/channels/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} });
      clear(checkResultSlot);

      if (!res.ok) {
        const msg = errMsg(res, 'Settings check failed');
        checkResultSlot.append(banner(msg, 'danger'));
        ctx.toast(`${label}: ${msg}`, 'error');
        return;
      }

      const d = res.data || {};
      const passed = d.ok === true;
      const msg = d.message || (passed ? 'Required settings configured' : 'Missing required settings');
      checkResultSlot.append(
        banner(
          passed ? `${label}: ${msg}.` : `${label}: ${msg}.`,
          passed ? 'ok' : 'warn',
        ),
      );
      ctx.toast(`${label}: ${msg}`, passed ? 'success' : 'warning');
    }

    return card(
      {
        title: label,
        subtitle: c.description || CHANNEL_DESCRIPTIONS[id] || '',
        action: statusPill,
        class: 'dp-card-flex',
      },
      kvRows.length ? kvGrid(kvRows) : emptyBox('No configurable fields for this channel.'),
      checkResultSlot,
      h(
        'div',
        { class: 'dp-card-footer dp-between' },
        badge(`${setCount}/${fields.length} fields set`, 'mono'),
        h(
          'div',
          { class: 'dp-row-actions' },
          button('Check settings', checkSettings, { size: 'sm', icon: 'check' }),
          fields.length ? button('Configure', () => openConfigureDrawer(c), { primary: true, size: 'sm', icon: 'sliders' }) : null,
        ),
      ),
    );
  }

  loader = await loadInto(
    body,
    () => getOrThrow(ctx, '/api/channels'),
    (el, data) => {
      const channels = listOf(data, 'channels');
      if (!channels.length) {
        el.append(emptyBox('No transport channels available.'));
        return;
      }

      el.append(h('div', { class: 'dp-grid' }, channels.map(channelCard)));
    },
  );
}

export const render = mount;

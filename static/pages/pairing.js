/**
 * static/pages/pairing.js - Separated Device & Session Pairing:
 * 1. Local CLI Devices (kamakura-cli) one-time code (clears on expiry) & revocation
 * 2. WhatsApp Credentials (file presence only — no inferred connectivity)
 * 3. Paired Browser Sessions (shows Unavailable on read failure, named revocation)
 */

import {
  h,
  clear,
  pageHeader,
  card,
  metricGrid,
  metricTile,
  kvGrid,
  button,
  badge,
  pillBadge,
  table,
  codeBlock,
  banner,
  confirmDialog,
  emptyBox,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  listOf,
  fmtTime,
  fmtRelative,
} from './_ui.js';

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
  ctx.toast('Clipboard write denied — select and copy the code manually', 'warning');
  return false;
}

export async function mount(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const codeSlot = h('div');
  const body = h('div', { class: 'dp-section' });
  let countdownTimer = null;
  let loader = null;

  const stopCountdown = () => {
    if (countdownTimer !== null) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  };

  wrap.append(codeSlot, body);
  root.append(
    pageHeader(
      'Pairing & Sessions',
      'CLI device pairing, WhatsApp credential presence, and signed browser sessions',
      button('Generate CLI Code', () => generateCliCode(), { primary: true, icon: 'key' }),
      button('Refresh', () => loader && loader.refresh(false), { ghost: true, icon: 'refresh' }),
    ),
    wrap,
  );

  async function generateCliCode() {
    const res = await ctx.api('/api/pairing/code', { method: 'POST', body: {} });
    if (!res.ok) {
      ctx.toast(
        res.status === 429
          ? 'Too many pairing codes generated — wait a minute and try again.'
          : errMsg(res, 'Failed to generate pairing code'),
        'error',
      );
      return;
    }

    stopCountdown();
    const d = res.data || {};
    const code = typeof d.code === 'string' ? d.code : '';
    const expiresAt = Number(d.expiresAt || 0);
    if (!code) {
      ctx.toast('Server did not return a pairing code', 'error');
      return;
    }

    const expiryEl = h('span', {
      class: 'dp-muted tabular-nums',
      text: expiresAt ? `Expires ${fmtTime(expiresAt)}` : 'Single-use pairing code',
    });

    const clearExpiredCode = () => {
      stopCountdown();
      clear(codeSlot);
      codeSlot.append(
        banner(
          'Pairing code expired and was cleared. Generate a new code to pair a device.',
          'info',
          button('Generate New Code', () => generateCliCode(), { size: 'sm' }),
        ),
      );
    };

    const updateCountdown = () => {
      if (!expiresAt) return;
      const remSec = Math.ceil((expiresAt - Date.now()) / 1000);
      if (remSec <= 0) {
        clearExpiredCode();
        return;
      }
      const m = Math.floor(remSec / 60);
      const s = remSec % 60;
      expiryEl.textContent = `Expires at ${fmtTime(expiresAt)} (${m}:${String(s).padStart(2, '0')} remaining)`;
    };

    if (expiresAt && expiresAt <= Date.now()) {
      clearExpiredCode();
      return;
    }

    clear(codeSlot);
    codeSlot.append(
      card(
        {
          title: 'One-Time CLI Pairing Code',
          subtitle: 'Run kamakura-cli pair with this single-use code before it expires.',
          action: button('Dismiss', () => {
            stopCountdown();
            clear(codeSlot);
          }, { size: 'sm', ghost: true }),
        },
        codeBlock(code, { title: 'Pairing Code', copy: true }),
        h(
          'div',
          { class: 'dp-between' },
          expiryEl,
          button('Copy Code', () => copyText(code, ctx, 'Pairing code copied'), { primary: true, size: 'sm', icon: 'copy' }),
        ),
      ),
    );

    if (expiresAt) {
      updateCountdown();
      countdownTimer = setInterval(updateCountdown, 1000);
    }

    ctx.toast('One-time CLI pairing code generated', 'success');
    if (loader) await loader.refresh(true);
  }

  loader = await loadInto(
    body,
    async () => {
      const [pairingData, sessionsRes, channelsRes] = await Promise.all([
        getOrThrow(ctx, '/api/pairing'),
        ctx.api('/api/auth/sessions'),
        ctx.api('/api/channels'),
      ]);
      const sessionsOk = Boolean(sessionsRes.ok && sessionsRes.data);
      const browserSessions = sessionsOk ? listOf(sessionsRes.data, 'sessions') : null;
      const channels = channelsRes.ok && channelsRes.data ? listOf(channelsRes.data, 'channels') : [];
      const waChannel = channels.find((c) => c.id === 'whatsapp') || null;
      return {
        devices: listOf(pairingData, 'devices'),
        whatsapp: (pairingData && pairingData.whatsapp) || {},
        waChannel,
        sessionsOk,
        browserSessions,
        sessionsError: sessionsOk ? '' : errMsg(sessionsRes, 'Unable to read browser sessions'),
      };
    },
    (el, { devices, whatsapp, waChannel, sessionsOk, browserSessions, sessionsError }) => {
      const connectedCli = devices.filter((d) => d.connected).length;
      const waHasCreds = Boolean(whatsapp.linked || whatsapp.connected);
      const waEnabled = Boolean(whatsapp.enabled);

      el.append(
        metricGrid(
          metricTile(
            'Paired CLI Devices',
            String(devices.length),
            connectedCli ? `${connectedCli} connected` : 'Local connector devices',
          ),
          metricTile(
            'WhatsApp Credentials',
            waHasCreds ? 'Present' : waEnabled ? 'Missing' : 'Disabled',
            waHasCreds ? 'Linking data on disk' : waEnabled ? 'Enabled without credentials' : 'Bridge disabled',
            { tone: waHasCreds ? 'ok' : waEnabled ? 'warn' : undefined },
          ),
          metricTile(
            'Browser Sessions',
            sessionsOk ? String(browserSessions.length) : 'Unavailable',
            sessionsOk ? 'Active signed sessions' : 'Could not read sessions',
            { tone: sessionsOk ? undefined : 'warn' },
          ),
        ),
      );

      // Section 1: Local CLI Devices (kamakura-cli)
      const cliCard = card(
        {
          title: 'Local CLI Devices (kamakura-cli)',
          subtitle: 'Paired workstation connectors authorized for local shell and desktop actions',
          action: button('Generate Code', () => generateCliCode(), { primary: true, size: 'sm', icon: 'key' }),
        },
        devices.length
          ? table(
              [
                {
                  label: 'Device',
                  render: (d) =>
                    h(
                      'div',
                      { class: 'dp-stack' },
                      h('strong', { text: d.name || d.label || d.deviceId }),
                      h('code', { class: 'dp-mono dp-muted', text: d.deviceId }),
                    ),
                },
                { label: 'Platform', render: (d) => badge(d.platform || 'unknown', 'mono') },
                {
                  label: 'Session',
                  render: (d) =>
                    d.connected
                      ? pillBadge(d.paused ? 'Connected · Paused' : 'Connected', d.paused ? 'warn' : 'ok')
                      : pillBadge('Not connected', 'neutral'),
                },
                {
                  label: 'Paired',
                  class: 'tabular-nums',
                  render: (d) => fmtTime(d.pairedAt || d.createdAt),
                },
                {
                  label: 'Actions',
                  align: 'right',
                  render: (d) => {
                    const deviceLabel = d.name || d.label || d.deviceId;
                    return button(
                      'Revoke',
                      async () => {
                        const ok = await confirmDialog({
                          title: `Revoke CLI device "${deviceLabel}"?`,
                          message: `Revokes "${deviceLabel}" (${d.deviceId}${d.platform ? `, ${d.platform}` : ''}). Active connector sessions will disconnect immediately and require a new pairing code.`,
                          confirmLabel: 'Revoke Device',
                          danger: true,
                        });
                        if (!ok) return;
                        const res = await act(
                          ctx,
                          ctx.api('/api/pairing/revoke', { method: 'POST', body: { deviceId: d.deviceId } }),
                          `Revoked "${deviceLabel}"`,
                        );
                        if (res.ok && !(res.data && res.data.ok === false) && loader) {
                          await loader.refresh(false);
                        }
                      },
                      { danger: true, size: 'sm' },
                    );
                  },
                },
              ],
              devices,
            )
          : emptyBox(
              'No paired kamakura-cli devices yet. Generate a one-time pairing code to link a workstation.',
              button('Generate CLI Code', () => generateCliCode(), { primary: true, size: 'sm' }),
            ),
      );

      // Section 2: WhatsApp Credentials (file presence only — connectivity is not measured here)
      const waStatusPill = waHasCreds
        ? pillBadge('Credentials Present', 'ok')
        : waEnabled
          ? pillBadge('Credentials Missing', 'warn')
          : pillBadge('Disabled', 'neutral');

      const waCard = card(
        {
          title: 'WhatsApp Credentials',
          subtitle: 'Credential file presence in auth storage — live bridge connectivity is not probed here',
          action: waStatusPill,
        },
        kvGrid([
          ['Bridge Setting', waEnabled ? badge('Enabled', 'ok') : badge('Disabled')],
          ['Linking Data', waHasCreds ? badge('Credentials found on disk', 'ok') : badge('No credential files found', 'warn')],
          [
            'Channel Config',
            waChannel
              ? waChannel.configured
                ? badge('Required settings present', 'ok')
                : badge('Missing required settings', 'warn')
              : 'Unavailable',
          ],
        ]),
        h(
          'div',
          { class: 'dp-row-actions' },
          button('Open Channels Settings', () => ctx.navigate('channels'), { size: 'sm', icon: 'channels' }),
        ),
      );

      // Section 3: Paired Browser Sessions
      const sessionsContent = !sessionsOk
        ? banner(
            `Browser sessions unavailable: ${sessionsError}`,
            'danger',
            button('Retry', () => loader && loader.refresh(false), { size: 'sm' }),
          )
        : browserSessions.length
          ? table(
              [
                {
                  label: 'Browser Session',
                  render: (s) =>
                    h(
                      'div',
                      { class: 'dp-stack' },
                      h('strong', { text: s.label || 'Browser' }),
                      h('code', { class: 'dp-mono dp-muted', text: s.id }),
                    ),
                },
                {
                  label: 'Created',
                  class: 'tabular-nums',
                  render: (s) =>
                    h(
                      'div',
                      { class: 'dp-stack' },
                      h('span', { text: fmtTime(s.createdAt) }),
                      s.createdAt ? h('span', { class: 'dp-field-hint', text: fmtRelative(s.createdAt) }) : null,
                    ),
                },
                {
                  label: 'Expires',
                  class: 'tabular-nums',
                  render: (s) => fmtTime(s.expiresAt),
                },
                {
                  label: 'Actions',
                  align: 'right',
                  render: (s) => {
                    const sessionLabel = s.label || s.id;
                    return button(
                      'Revoke',
                      async () => {
                        const ok = await confirmDialog({
                          title: `Revoke session "${sessionLabel}"?`,
                          message: `Invalidates browser session "${sessionLabel}" (${s.id}). That browser must sign in again to access Mochi.`,
                          confirmLabel: 'Revoke Session',
                          danger: true,
                        });
                        if (!ok) return;
                        const res = await act(
                          ctx,
                          ctx.api(`/api/auth/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE' }),
                          `Revoked session "${sessionLabel}"`,
                        );
                        if (res.ok && !(res.data && res.data.ok === false) && loader) {
                          await loader.refresh(false);
                        }
                      },
                      { danger: true, size: 'sm' },
                    );
                  },
                },
              ],
              browserSessions,
            )
          : emptyBox('No cookie-paired browser sessions active. Sign in via the Web UI login screen to create one.');

      const sessionsCard = card(
        {
          title: 'Paired Browser Sessions',
          subtitle: 'Signed HttpOnly browser sessions issued via Web UI sign-in',
          action: sessionsOk
            ? badge(`${browserSessions.length} active`, browserSessions.length ? 'info' : '')
            : pillBadge('Unavailable', 'warn'),
        },
        sessionsContent,
      );

      el.append(cliCard, waCard, sessionsCard);
    },
  );

  return () => {
    stopCountdown();
  };
}

export const render = mount;

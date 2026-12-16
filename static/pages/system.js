/**
 * static/pages/system.js - Structured System Monitoring, Diagnostics Runner,
 * and visually separated Web Access Security (Operator Password, Token Rotation,
 * Browser Sessions, Sign Out).
 */

import {
  h,
  clear,
  pageHeader,
  card,
  metricGrid,
  metricTile,
  kvGrid,
  progressBar,
  button,
  badge,
  pillBadge,
  field,
  codeBlock,
  banner,
  openDrawer,
  confirmDialog,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  num,
  fmtBytes,
  fmtNum,
  fmtPct,
  fmtDuration,
  fmtTime,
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
  ctx.toast('Clipboard write denied — select and copy the text manually', 'warning');
  return false;
}

function clampRatio(part, total) {
  const t = num(total, 0);
  if (t <= 0) return 0;
  return Math.max(0, Math.min(1, num(part, 0) / t));
}

function formatLoadAverage(arr) {
  if (!Array.isArray(arr) || !arr.length) return '—';
  return arr.slice(0, 3).map((v) => num(v, 0).toFixed(2)).join(' / ');
}

function diagnosticSummary(action, data) {
  if (!data || typeof data !== 'object') return [['Status', 'No payload returned']];
  if (action === 'storage-check') {
    const s = data.storage || {};
    const rows = [
      ['Backend', h('code', { class: 'dp-mono', text: s.backend || 'sqlite' })],
      ['Healthy', pillBadge(s.healthy === true ? 'Healthy' : 'Unhealthy', s.healthy === true ? 'ok' : 'bad')],
      ['Data Directory', h('code', { class: 'dp-mono dp-wrap-text', text: s.dataDir || '—' })],
    ];
    if (s.error) rows.push(['Error', s.error]);
    return rows;
  }
  if (action === 'disk-check') {
    const d = data.disk || {};
    const free = num(d.freeBytes, 0);
    const total = num(d.totalBytes, 0);
    if (total <= 0) {
      return [
        ['Path', h('code', { class: 'dp-mono dp-wrap-text', text: d.path || '—' })],
        ['Capacity', 'Unavailable (probe returned zero capacity)'],
      ];
    }
    const freeRatio = free / total;
    return [
      ['Path', h('code', { class: 'dp-mono dp-wrap-text', text: d.path || '—' })],
      ['Free Space', h('span', { class: 'tabular-nums', text: `${fmtBytes(free)} (${fmtPct(freeRatio)})` })],
      ['Total Capacity', h('span', { class: 'tabular-nums', text: fmtBytes(total) })],
    ];
  }
  if (action === 'runtime-check') {
    return [
      ['Node.js Version', h('code', { class: 'dp-mono', text: data.nodeVersion || '—' })],
      ['Process PID', h('code', { class: 'dp-mono tabular-nums', text: data.pid !== undefined ? String(data.pid) : '—' })],
    ];
  }
  return [['Result', data.ok === true ? 'Passed' : 'Failed']];
}

export async function mount(root, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const body = h('div', { class: 'dp-section' });
  const diagResults = new Map();
  const diagSlot = h('div', { class: 'dp-divided-list' });
  let loader = null;

  wrap.append(body);
  root.append(
    pageHeader(
      'System & Security',
      'Host resources, storage diagnostics, and Web UI access controls',
      button('Sandbox', () => ctx.navigate('sandbox'), { icon: 'sandbox' }),
      button('Pairing', () => ctx.navigate('pairing'), { icon: 'pairing' }),
      button('Refresh', () => loader && loader.refresh(false), { ghost: true, icon: 'refresh' }),
    ),
    wrap,
  );

  function renderDiagnosticResults() {
    clear(diagSlot);
    if (!diagResults.size) {
      diagSlot.append(
        h('p', {
          class: 'dp-field-hint',
          text: 'Run any diagnostic check to verify SQLite storage, disk free space, or Node.js runtime health.',
        }),
      );
      return;
    }

    const labels = {
      'storage-check': 'Storage Check',
      'disk-check': 'Disk Check',
      'runtime-check': 'Runtime Check',
    };

    for (const [action, entry] of diagResults) {
      const tone = entry.ok ? 'ok' : entry.warn ? 'warn' : 'bad';
      const statusText = entry.ok ? 'Pass' : entry.warn ? 'Warn' : 'Fail';
      diagSlot.append(
        h(
          'div',
          { class: 'dp-divided-item dp-stack' },
          h(
            'div',
            { class: 'dp-between' },
            h(
              'div',
              { class: 'dp-row' },
              h('strong', { text: labels[action] || action }),
              pillBadge(statusText, tone),
            ),
            h('span', { class: 'dp-field-hint tabular-nums', text: fmtTime(entry.at) }),
          ),
          entry.error
            ? banner(entry.error, 'danger')
            : kvGrid(diagnosticSummary(action, entry.data)),
        ),
      );
    }
  }

  async function runDiagnostic(action) {
    const res = await ctx.api('/api/system/actions', { method: 'POST', body: { action } });
    if (!res.ok) {
      const msg = errMsg(res, `${action} failed`);
      diagResults.set(action, { ok: false, error: msg, at: Date.now() });
      renderDiagnosticResults();
      ctx.toast(msg, 'error');
      return;
    }
    const d = res.data || {};
    const passed = d.ok === true;
    const diskProbeEmpty = action === 'disk-check' && (!d.disk || num(d.disk.totalBytes, 0) <= 0);
    const isDiskLow =
      action === 'disk-check' &&
      !diskProbeEmpty &&
      num(d.disk.freeBytes, 0) / num(d.disk.totalBytes, 1) < 0.1;

    const finalOk = passed && !diskProbeEmpty && !isDiskLow;
    const finalWarn = (passed && isDiskLow) || (passed && diskProbeEmpty);

    diagResults.set(action, { ok: finalOk, warn: finalWarn, data: d, at: Date.now() });
    renderDiagnosticResults();

    if (!passed) {
      ctx.toast(`${action}: failed`, 'error');
    } else if (finalWarn) {
      ctx.toast(`${action}: completed with warnings`, 'warning');
    } else {
      ctx.toast(`${action}: passed`, 'success');
    }
  }

  async function runAllDiagnostics() {
    await Promise.all([
      runDiagnostic('storage-check'),
      runDiagnostic('disk-check'),
      runDiagnostic('runtime-check'),
    ]);
  }

  function openPasswordDrawer(authStatus) {
    const passInput = h('input', {
      type: 'password',
      class: 'dp-input',
      placeholder: 'At least 6 characters',
      autocomplete: 'new-password',
    });
    const confirmInput = h('input', {
      type: 'password',
      class: 'dp-input',
      placeholder: 'Re-enter new password',
      autocomplete: 'new-password',
    });
    const operatorInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Optional operator label (display hint)',
      value: authStatus?.operatorNameHint || '',
      autocomplete: 'off',
    });

    let drawer = null;
    const submit = async () => {
      const pw = passInput.value;
      if (pw.length < 6 || pw.length > 256) {
        ctx.toast('Password must be between 6 and 256 characters', 'error');
        return;
      }
      if (pw !== confirmInput.value) {
        ctx.toast('Passwords do not match', 'error');
        return;
      }
      const payload = { newPassword: pw };
      if (operatorInput.value.trim()) payload.operatorName = operatorInput.value.trim();
      const res = await act(ctx, ctx.api('/api/auth/password', { method: 'PUT', body: payload }), 'Operator password updated');
      passInput.value = '';
      confirmInput.value = '';
      if (res.ok && !(res.data && res.data.ok === false)) {
        drawer?.close();
        if (loader) await loader.refresh(false);
      }
    };

    const form = h(
      'form',
      {
        class: 'dp-form',
        onsubmit: (e) => {
          e.preventDefault();
          submit();
        },
      },
      field('New Operator Password', passInput, 'Stored hashed with scrypt in your private data directory (6–256 chars).'),
      field('Confirm Password', confirmInput),
      field('Operator Label (Optional)', operatorInput, 'Shown as a display hint only.'),
    );

    drawer = openDrawer({
      title: authStatus?.passwordConfigured ? 'Update Operator Password' : 'Set Operator Password',
      subtitle: 'Allow signing in to the Web UI with a password in addition to DEBUG_WEBCHAT_TOKEN.',
      body: form,
      onClose: () => {
        passInput.value = '';
        confirmInput.value = '';
      },
      footer: h(
        'div',
        { class: 'dp-row-actions' },
        button('Cancel', () => drawer?.close(), { ghost: true }),
        button('Save Password', submit, { primary: true }),
      ),
    });
  }

  async function clearPassword() {
    const ok = await confirmDialog({
      title: 'Clear Operator Password?',
      message: 'After clearing the operator password, sign-in will require DEBUG_WEBCHAT_TOKEN.',
      confirmLabel: 'Clear Password',
      danger: true,
    });
    if (!ok) return;
    const res = await act(ctx, ctx.api('/api/auth/password', { method: 'PUT', body: { clear: true } }), 'Operator password cleared');
    if (res.ok && !(res.data && res.data.ok === false) && loader) {
      await loader.refresh(false);
    }
  }

  async function rotateAccessToken() {
    const ok = await confirmDialog({
      title: 'Rotate Access Token (DEBUG_WEBCHAT_TOKEN)?',
      message: 'Immediately replaces the active access token and writes the new value to .env. Any client using the old token will lose access.',
      confirmLabel: 'Rotate Token',
      danger: true,
    });
    if (!ok) return;

    const res = await ctx.api('/api/auth/rotate-token', { method: 'POST', body: {} });
    if (!res.ok || !res.data || res.data.ok === false || typeof res.data.token !== 'string' || !res.data.token) {
      ctx.toast(errMsg(res, 'Failed to rotate access token'), 'error');
      return;
    }

    const nextToken = res.data.token;
    // Only refresh existing bearer-token storage if this tab was authenticated via stored token
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem('mochi_token')) {
        localStorage.setItem('mochi_token', nextToken);
      } else if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('mochi_token')) {
        sessionStorage.setItem('mochi_token', nextToken);
      }
    } catch {
      /* ignore storage errors */
    }

    ctx.toast('Access token rotated', 'success');

    let drawer = null;
    drawer = openDrawer({
      title: 'New Access Token (Shown Once)',
      subtitle: 'Copy and save this DEBUG_WEBCHAT_TOKEN now. It will not be shown again once closed.',
      body: h(
        'div',
        { class: 'dp-stack' },
        banner('The previous token has been invalidated immediately.', 'warn'),
        codeBlock(nextToken, { title: 'DEBUG_WEBCHAT_TOKEN', copy: true }),
      ),
      footer: h(
        'div',
        { class: 'dp-row-actions' },
        button('Copy Token', () => copyText(nextToken, ctx, 'New access token copied'), { primary: true, icon: 'copy' }),
        button('Done', () => drawer?.close(), { ghost: true }),
      ),
    });
  }

  async function handleSignOut() {
    const ok = await confirmDialog({
      title: 'Sign Out?',
      message: 'Your current browser session cookie and stored token will be cleared.',
      confirmLabel: 'Sign Out',
    });
    if (!ok) return;
    if (typeof ctx.signOut === 'function') {
      await ctx.signOut();
      return;
    }
    const res = await ctx.api('/api/auth/logout', { method: 'POST', body: {} });
    if (!res.ok || (res.data && res.data.ok === false)) {
      ctx.toast('Couldn’t confirm sign-out on the server.', 'error');
      return;
    }
    ctx.toast('Signed out', 'info');
  }

  loader = await loadInto(
    body,
    async () => {
      const [sysData, authRes] = await Promise.all([
        getOrThrow(ctx, '/api/system'),
        ctx.api('/api/auth/status'),
      ]);
      const authOk = Boolean(authRes.ok && authRes.data);
      return {
        sys: sysData || {},
        authOk,
        auth: authOk ? authRes.data : {},
        authError: authOk ? '' : errMsg(authRes, 'Unable to read web access status'),
      };
    },
    (el, { sys, authOk, auth, authError }) => {
      const host = sys.host || {};
      const rt = sys.runtime || {};
      const st = sys.storage || {};
      const disk = sys.disk || {};
      const sb = sys.sandboxes || {};
      const devCount = sys.localDevices && typeof sys.localDevices.count === 'number' ? sys.localDevices.count : null;

      const totalMem = num(host.totalMemory, 0);
      const freeMem = num(host.freeMemory, 0);
      const usedMem = Math.max(0, totalMem - freeMem);
      const memRatio = clampRatio(usedMem, totalMem);

      const totalDisk = num(disk.totalBytes, 0);
      const freeDisk = num(disk.freeBytes, 0);
      const usedDisk = Math.max(0, totalDisk - freeDisk);
      const diskUsedRatio = clampRatio(usedDisk, totalDisk);
      const diskAvailable = totalDisk > 0;

      const versionLabel = rt.version && rt.version !== '0.0.0' ? `v${rt.version}` : '';

      // Top KPI summary strip
      el.append(
        metricGrid(
          metricTile(
            'Memory Used',
            totalMem > 0 ? fmtPct(memRatio) : 'Unavailable',
            totalMem > 0 ? `${fmtBytes(usedMem)} / ${fmtBytes(totalMem)}` : 'Memory probe unavailable',
            totalMem > 0 ? { tone: memRatio > 0.9 ? 'danger' : memRatio > 0.75 ? 'warn' : 'ok' } : {},
          ),
          metricTile(
            'Disk Free',
            diskAvailable ? fmtBytes(freeDisk) : 'Unavailable',
            diskAvailable ? `of ${fmtBytes(totalDisk)}` : 'Disk capacity probe failed',
            diskAvailable ? { tone: diskUsedRatio > 0.9 ? 'danger' : diskUsedRatio > 0.8 ? 'warn' : 'ok' } : { tone: 'warn' },
          ),
          metricTile(
            'Process Uptime',
            rt.uptimeSeconds !== undefined ? fmtDuration(rt.uptimeSeconds) : '—',
            rt.nodeVersion ? `Node ${rt.nodeVersion}` : '',
          ),
          metricTile(
            'Paired CLI Devices',
            devCount !== null ? fmtNum(devCount) : '—',
            'Registered local connectors',
          ),
        ),
      );

      // Monitoring & Diagnostics section
      const hostCard = card(
        {
          title: 'Host & Hardware',
          subtitle: host.hostname || 'Local machine telemetry',
          action: host.cpus !== undefined ? badge(`${fmtNum(host.cpus)} CPU${num(host.cpus) === 1 ? '' : 's'}`, 'mono') : null,
        },
        kvGrid([
          ['Hostname', h('code', { class: 'dp-mono', text: host.hostname || '—' })],
          ['Platform', `${host.platform || '—'} ${host.release || ''} (${host.arch || '—'})`.trim()],
          ['Load Average (1m / 5m / 15m)', h('span', { class: 'dp-mono tabular-nums', text: formatLoadAverage(host.loadAverage) })],
          ['Memory Used / Total', h('span', { class: 'tabular-nums', text: totalMem > 0 ? `${fmtBytes(usedMem)} / ${fmtBytes(totalMem)}` : 'Unavailable' })],
          ['Memory Free', h('span', { class: 'tabular-nums', text: totalMem > 0 ? fmtBytes(freeMem) : 'Unavailable' })],
        ]),
        totalMem > 0
          ? progressBar(memRatio, {
              tone: memRatio > 0.9 ? 'danger' : memRatio > 0.75 ? 'warn' : 'ok',
              label: `RAM ${fmtPct(memRatio)} used`,
            })
          : null,
      );

      const storageHealthy = st.healthy === true;
      const storageState = st.healthy === true ? 'Healthy' : st.healthy === false ? 'Unhealthy' : 'Unknown';
      const storageVariant = st.healthy === true ? 'ok' : st.healthy === false ? 'bad' : 'neutral';

      const diskRows = [
        ['Storage Backend', h('code', { class: 'dp-mono', text: st.backend || 'sqlite' })],
        ['Data Directory', h('code', { class: 'dp-mono dp-wrap-text', text: st.dataDir || '—' })],
        ['Disk Mount Path', h('code', { class: 'dp-mono dp-wrap-text', text: disk.path || '—' })],
        [
          'Free / Total Space',
          diskAvailable
            ? h('span', { class: 'tabular-nums', text: `${fmtBytes(freeDisk)} / ${fmtBytes(totalDisk)}` })
            : 'Unavailable',
        ],
      ];
      if (st.error) {
        diskRows.push(['Storage Error', st.error]);
      }

      const diskCard = card(
        {
          title: 'Disk & Storage',
          subtitle: 'SQLite state store and filesystem capacity',
          action: pillBadge(storageState, storageVariant),
        },
        kvGrid(diskRows),
        diskAvailable
          ? progressBar(diskUsedRatio, {
              tone: diskUsedRatio > 0.9 ? 'danger' : diskUsedRatio > 0.8 ? 'warn' : 'ok',
              label: `Disk ${fmtPct(diskUsedRatio)} used (${fmtBytes(freeDisk)} free)`,
            })
          : banner('Disk capacity could not be read for this data directory.', 'warn'),
      );

      const runtimeCard = card(
        {
          title: 'Runtime & Sandboxes',
          subtitle: 'Process identity and sandbox configuration',
          action: versionLabel ? badge(versionLabel, 'mono') : null,
        },
        kvGrid([
          ['Node.js Runtime', h('code', { class: 'dp-mono', text: rt.nodeVersion || '—' })],
          ['Process PID', h('code', { class: 'dp-mono tabular-nums', text: rt.pid !== undefined ? String(rt.pid) : '—' })],
          ['Uptime', h('span', { class: 'tabular-nums', text: rt.uptimeSeconds !== undefined ? fmtDuration(rt.uptimeSeconds) : '—' })],
          ['Sandbox Image', h('code', { class: 'dp-mono dp-wrap-text', text: sb.image || '—' })],
          ['Sandbox Instance', h('code', { class: 'dp-mono', text: sb.instance || 'default' })],
          ['Sandbox Bind Root', h('code', { class: 'dp-mono dp-wrap-text', text: sb.root || '—' })],
          ['Paired CLI Devices', h('span', { class: 'tabular-nums', text: devCount !== null ? fmtNum(devCount) : '—' })],
        ]),
        h(
          'div',
          { class: 'dp-row-actions' },
          button('Manage Sandboxes', () => ctx.navigate('sandbox'), { size: 'sm', icon: 'sandbox' }),
          button('Manage Devices', () => ctx.navigate('pairing'), { size: 'sm', icon: 'pairing' }),
        ),
      );

      renderDiagnosticResults();
      const diagCard = card(
        {
          title: 'Diagnostics Runner',
          subtitle: 'On-demand checks returning live storage, disk, and runtime probes',
          action: button('Run All Checks', runAllDiagnostics, { primary: true, size: 'sm', icon: 'play' }),
        },
        h(
          'div',
          { class: 'dp-row' },
          button('Storage Check', () => runDiagnostic('storage-check'), { size: 'sm' }),
          button('Disk Check', () => runDiagnostic('disk-check'), { size: 'sm' }),
          button('Runtime Check', () => runDiagnostic('runtime-check'), { size: 'sm' }),
        ),
        diagSlot,
      );

      const monitoringSection = h(
        'div',
        { class: 'dp-section' },
        h('div', { class: 'dp-grid-2' }, hostCard, diskCard),
        h('div', { class: 'dp-grid-2' }, runtimeCard, diagCard),
      );

      // Visually separated Web Access Security section
      const passConfigured = Boolean(auth.passwordConfigured);
      const sessionCount = authOk && typeof auth.sessionCount === 'number' ? auth.sessionCount : null;

      const securityBody = !authOk
        ? banner(
            `Web access status unavailable: ${authError}`,
            'danger',
            button('Retry', () => loader && loader.refresh(false), { size: 'sm' }),
          )
        : h(
            'div',
            { class: 'dp-divided-list' },
            h(
              'div',
              { class: 'dp-divided-item dp-between' },
              h(
                'div',
                { class: 'dp-stack' },
                h('strong', { text: 'Operator Password' }),
                h('span', {
                  class: 'dp-field-hint',
                  text: passConfigured
                    ? `Password authentication is enabled${auth.operatorNameHint ? ` (${auth.operatorNameHint})` : ''}.`
                    : 'Not configured — sign-in currently requires DEBUG_WEBCHAT_TOKEN.',
                }),
              ),
              h(
                'div',
                { class: 'dp-row-actions' },
                button(passConfigured ? 'Change Password' : 'Set Operator Password', () => openPasswordDrawer(auth), {
                  primary: true,
                  size: 'sm',
                  icon: 'lock',
                }),
                passConfigured
                  ? button('Clear Password', clearPassword, { danger: true, size: 'sm', icon: 'unlock' })
                  : null,
              ),
            ),
            h(
              'div',
              { class: 'dp-divided-item dp-between' },
              h(
                'div',
                { class: 'dp-stack' },
                h('strong', { text: 'Access Token (DEBUG_WEBCHAT_TOKEN)' }),
                h('span', {
                  class: 'dp-field-hint',
                  text: 'Rotating replaces the bearer token immediately and writes the new secret to .env.',
                }),
              ),
              h(
                'div',
                { class: 'dp-row-actions' },
                button('Rotate Access Token', rotateAccessToken, { danger: true, size: 'sm', icon: 'key' }),
              ),
            ),
            h(
              'div',
              { class: 'dp-divided-item dp-between' },
              h(
                'div',
                { class: 'dp-stack' },
                h('strong', { text: 'Browser Sessions & Sign Out' }),
                h('span', {
                  class: 'dp-field-hint tabular-nums',
                  text:
                    sessionCount !== null
                      ? `${fmtNum(sessionCount)} active browser session${sessionCount === 1 ? '' : 's'} · ${auth.sessionAuthenticated ? 'Cookie authenticated' : 'Token authenticated'}`
                      : 'Review and revoke signed browser cookies.',
                }),
              ),
              h(
                'div',
                { class: 'dp-row-actions' },
                button('Manage Sessions', () => ctx.navigate('pairing'), { size: 'sm', icon: 'shield' }),
                button('Sign Out', handleSignOut, { ghost: true, size: 'sm', icon: 'logout' }),
              ),
            ),
          );

      const securitySection = h(
        'div',
        { class: 'dp-section' },
        card(
          {
            title: 'Web Access Security',
            subtitle: 'Authentication credentials, token rotation, and session revocation',
            action: authOk
              ? pillBadge(passConfigured ? 'Password + Token' : 'Token Only', passConfigured ? 'ok' : 'info')
              : pillBadge('Unavailable', 'warn'),
          },
          securityBody,
        ),
      );

      el.append(monitoringSection, securitySection);
    },
  );
}

export const render = mount;

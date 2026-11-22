import {
  h,
  clear,
  pageHeader,
  loadInto,
  getOrThrow,
  emptyBox,
  button,
  badge,
  pillBadge,
  icon,
  act,
  table,
  field,
  card,
  listOf,
  fmtNum,
  fmtDuration,
} from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const actionOutput = h('div');

  root.append(
    pageHeader(
      'Sandbox Control',
      'Isolated owner containers, egress firewall guards, resource quotas, and test execution',
      button('Probe Docker', () => runAction({ action: 'probe' }, 'Docker probe finished')),
      button('Idle Cleanup', () => runAction({ action: 'cleanup' }, 'Idle cleanup pass completed')),
      button('Refresh', () => load(), { primary: true, icon: 'refresh' }),
    ),
    body,
  );

  async function runAction(payload, okMsg) {
    const r = await act(ctx, ctx.api('/api/sandbox/actions', { method: 'POST', body: payload }), okMsg);
    clear(actionOutput);
    if (r.data) {
      actionOutput.append(
        card(
          `Action Result: ${payload.action}`,
          h('pre', { class: 'dp-pre', text: JSON.stringify(r.data, null, 2) }),
          h('div', { class: 'dp-row', style: 'margin-top:10px' }, button('Dismiss', () => clear(actionOutput), { size: 'sm' })),
        ),
      );
    }
    await load();
  }

  async function load() {
    await loadInto(body, () => getOrThrow(ctx, '/api/sandbox'), (el, data) => {
      const docker = data.docker || {};
      const res = data.resources || {};
      const sec = data.security || {};
      const containers = listOf(data, 'containers');
      const allowed = Array.isArray(data.allowedOwners) ? data.allowedOwners : [];
      const row = (k, v, cls = '') =>
        h('div', { class: 'dp-kv-row' },
          h('span', { class: 'dp-kv-label', text: k }),
          h('span', { class: `dp-kv-val${cls ? ' ' + cls : ''}` }, v === undefined || v === null || v === '' ? '—' : v));

      if (actionOutput.childNodes.length) {
        el.append(actionOutput);
      }

      // 1. Top 3 Status Cards
      const authBtn = data.ownerAuthorized
        ? button('Revoke current owner', () => runAction({ action: 'revoke-owner', owner: data.owner }, 'Owner revoked'), { danger: true })
        : button('Authorize current owner', () => runAction({ action: 'authorize-owner', owner: data.owner }, 'Owner authorized'), { primary: true });
      authBtn.classList.add('dp-btn-full');

      el.append(
        h('section', { class: 'dp-grid-3', 'aria-label': 'Sandbox runtime overview' },
          h('article', { class: 'dp-card' },
            h('header', { class: 'dp-card-header', style: 'margin-bottom:14px' },
              h('h2', { class: 'dp-card-title', text: 'Docker Runtime & Isolation' }),
              pillBadge(docker.available ? 'Connected' : 'Offline', docker.available ? 'ok' : 'warn')),
            h('div', { class: 'dp-kv-list', style: 'gap:8px' },
              h('div', { style: 'display:flex;flex-direction:column;gap:2px;padding-bottom:6px;border-bottom:1px solid var(--outline-variant)' },
                h('span', { class: 'dp-muted', style: 'font-size:11px', text: 'Engine / Driver' }),
                h('span', { style: 'font-size:13px;color:var(--on-surface)', text: docker.available ? `${docker.engineVersion || 'ok'} (${docker.storageDriver || 'overlay2'})` : (docker.error || 'Docker daemon unreachable at /var/run/docker.sock') })),
              row('Instance slug', res.instance || 'default'),
              row('Active containers', fmtNum(containers.length)),
              row('Sandbox socket', docker.socketPath || '/var/run/docker.sock'))),
          h('article', { class: 'dp-card dp-card-flex' },
            h('div', { class: 'dp-kv-list' },
              h('header', { class: 'dp-card-header' },
                h('h2', { class: 'dp-card-title', text: 'Owner Authorization' }),
                pillBadge(data.ownerAuthorized ? 'Authorized' : 'Restricted', data.ownerAuthorized ? 'ok' : 'warn')),
              row('Current Web Owner', data.owner || '—'),
              row('Allowed owners', allowed.length ? allowed.join(', ') : 'none', allowed.length ? '' : 'dp-text-muted'),
              row('Egress guard', sec.isolatedEgressGuard ? 'enforced (netns)' : 'disabled', sec.isolatedEgressGuard ? 'dp-text-ok' : 'dp-text-warn'),
              row('No-new-privileges', sec.noNewPrivileges ? 'enabled' : 'disabled', sec.noNewPrivileges ? 'dp-text-ok' : 'dp-text-warn')),
            h('footer', null, authBtn)),
          h('article', { class: 'dp-card' },
            h('header', { class: 'dp-card-header', style: 'margin-bottom:14px' },
              h('h2', { class: 'dp-card-title', text: 'Resource Quotas & Lifecycle' }),
              icon('tune', 18, 'dp-text-muted')),
            h('div', { class: 'dp-kv-list', style: 'gap:8px' },
              row('Sandbox image', res.image || 'kamakura-sandbox:local'),
              row('Egress image', res.egressImage || 'kamakura-egress:local'),
              row('CPU / Memory / Disk', `${res.cpus || 2} CPUs · ${res.memory || '3g'} · ${res.disk || '35G'}`),
              row('PID limit', fmtNum(res.pids || 256)),
              row('Idle pause / stop', `${fmtDuration(res.idleSeconds || 1800)} / ${fmtDuration(res.stopIdleSeconds || 21600)}`),
              row('Quota enforcement', sec.allowSoftQuota ? 'soft fallback' : 'hard ext4 loopback', sec.allowSoftQuota ? 'dp-text-warn' : 'dp-text-ok')))),
      );

      // 2. Active Containers
      el.append(
        card(
          'Active Sandbox & Egress Guard Containers',
          containers.length
            ? table([
                { label: 'Container', render: (c) => h('code', { class: 'dp-mono', text: c.name }) },
                { label: 'Role', render: (c) => pillBadge(c.isEgressGuard ? 'egress-guard' : 'owner-box', c.isEgressGuard ? 'warn' : 'ok') },
                { label: 'Owner', render: (c) => h('code', { class: 'dp-mono', text: c.owner }) },
                { label: 'Image', render: (c) => c.image },
                { label: 'State', render: (c) => pillBadge(c.state, c.state === 'running' ? 'ok' : 'warn') },
                { label: 'Status', render: (c) => c.status },
                {
                  label: 'Controls',
                  render: (c) => h('div', { class: 'dp-row-actions' },
                    c.state === 'running'
                      ? button('Pause', () => runAction({ action: 'pause', container: c.name }, `Paused ${c.name}`), { size: 'sm' })
                      : c.state === 'paused'
                        ? button('Unpause', () => runAction({ action: 'unpause', container: c.name }, `Unpaused ${c.name}`), { size: 'sm' })
                        : button('Start', () => runAction({ action: 'start', container: c.name }, `Started ${c.name}`), { size: 'sm' }),
                    c.state === 'running' || c.state === 'paused'
                      ? button('Stop', () => runAction({ action: 'stop', container: c.name }, `Stopped ${c.name}`), { danger: true, size: 'sm' })
                      : null),
                },
              ], containers)
            : emptyBox(
                docker.available
                  ? 'No sandbox containers are currently running. Containers launch automatically on the first authorized worker command.'
                  : 'Docker daemon is not reachable on this host; configure Sandbox limits below or start the Docker service.',
              ),
        ),
      );

      // 3. Sandbox Test Execution
      const cmdInput = h('input', {
        type: 'text',
        class: 'dp-input dp-mono',
        value: 'uname -a && id && df -h /work',
        'aria-label': 'Diagnostic command',
        placeholder: 'Shell command to execute inside owner sandbox…',
      });
      const runExec = () => runAction({ action: 'test-exec', command: cmdInput.value }, 'Sandbox test command executed');
      el.append(
        h('form', {
          class: 'dp-card dp-form',
          style: 'gap:12px',
          onsubmit: (e) => {
            e.preventDefault();
            runExec();
          },
        },
        h('div', null,
          h('h3', { class: 'dp-card-title', style: 'margin-bottom:4px', text: 'Sandbox Test Execution' }),
          h('p', { class: 'dp-muted', text: "Run an isolated diagnostic command inside the current owner's /work container." })),
        h('div', { class: 'dp-row dp-wrap', style: 'margin:0;align-items:center' },
          h('div', { style: 'flex:1;min-width:240px' }, cmdInput),
          button('Execute in sandbox', runExec, { primary: true, icon: 'play_arrow' }))),
      );

      // 4. Configure Resource Quotas & Security Boundaries
      const cpusInput = h('input', { type: 'number', class: 'dp-input dp-mono', step: '0.5', min: '0.5', max: '32', value: String(res.cpus ?? 2) });
      const memInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: String(res.memory ?? '3g') });
      const diskInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: String(res.disk ?? '35G') });
      const pidsInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '16', max: '1024', value: String(res.pids ?? 256) });
      const idleInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '0', max: '2592000', value: String(res.idleSeconds ?? 1800) });
      const stopIdleInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '0', max: '2592000', value: String(res.stopIdleSeconds ?? 21600) });
      const timeoutInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '1', max: '120', value: String(res.commandTimeoutSeconds ?? 30) });
      const maxOutInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '1024', max: '100000', value: String(res.maxOutputBytes ?? 16000) });
      const imageInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: String(res.image ?? 'kamakura-sandbox:local') });
      const egressInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: String(res.egressImage ?? 'kamakura-egress:local') });
      const allowedInput = h('textarea', { class: 'dp-input dp-mono', rows: '2', placeholder: 'One numeric owner ID per line' });
      allowedInput.value = allowed.join('\n');
      const deniedIpsInput = h('textarea', { class: 'dp-input dp-mono', rows: '2', placeholder: 'One denied IP/CIDR per line' });
      deniedIpsInput.value = (Array.isArray(sec.deniedIps) ? sec.deniedIps : []).join('\n');
      const softQuotaInput = h('input', { type: 'checkbox', checked: Boolean(sec.allowSoftQuota) });

      const saveLimits = async () => {
        const payload = {
          cpus: Number(cpusInput.value) || 2,
          memory: memInput.value.trim() || '3g',
          disk: diskInput.value.trim() || '35G',
          pids: Number(pidsInput.value) || 256,
          idleSeconds: Number(idleInput.value) || 1800,
          stopIdleSeconds: Number(stopIdleInput.value) || 21600,
          commandTimeoutSeconds: Number(timeoutInput.value) || 30,
          maxOutputBytes: Number(maxOutInput.value) || 16000,
          image: imageInput.value.trim() || 'kamakura-sandbox:local',
          egressImage: egressInput.value.trim() || 'kamakura-egress:local',
          allowed: allowedInput.value.split('\n').map((s) => s.trim()).filter(Boolean),
          deniedIps: deniedIpsInput.value.split('\n').map((s) => s.trim()).filter(Boolean),
          allowSoftQuota: Boolean(softQuotaInput.checked),
        };
        const r = await act(ctx, ctx.api('/api/sandbox/config', { method: 'PUT', body: payload }), 'Sandbox configuration saved');
        if (r.ok) load();
      };

      el.append(
        h('form', {
          class: 'dp-card dp-form',
          style: 'gap:16px',
          onsubmit: (e) => {
            e.preventDefault();
            saveLimits();
          },
        },
        h('h3', { class: 'dp-card-title', style: 'margin:0', text: 'Configure Resource Quotas & Security Boundaries' }),
        h('div', { class: 'dp-grid-4' },
          field('CPU Quota (cores)', cpusInput),
          field('Memory Limit', memInput, 'e.g. 3g, 512m'),
          field('Disk Quota', diskInput, 'e.g. 35G, 10G'),
          field('PID Limit', pidsInput, '16..1024'),
          field('Idle Pause (seconds)', idleInput, 'Pause container after inactivity'),
          field('Idle Stop (seconds)', stopIdleInput, 'Stop container after total inactivity'),
          field('Command Timeout (s)', timeoutInput, '1..120s per command'),
          field('Max Output (bytes)', maxOutInput, '1024..100000 bytes')),
        h('div', { class: 'dp-grid-4' },
          field('Sandbox Container Image', imageInput),
          field('Egress Firewall Image', egressInput),
          field('Authorized Owner IDs', allowedInput, 'One numeric ID per line'),
          field('Denied Egress IPs', deniedIpsInput, 'Blocked host/LAN IPs')),
        h('div', { class: 'dp-card-footer' },
          h('label', { class: 'dp-inline', style: 'cursor:pointer' }, softQuotaInput, h('span', { text: 'Allow Soft Disk Quota Fallback (when ext4 loopback mount is absent)' })),
          button('Save sandbox settings', saveLimits, { primary: true }))),
      );
    });
  }

  await load();
}

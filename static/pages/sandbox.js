import { h, clear, pageHeader, loadInto, getOrThrow, errMsg, emptyState, button, badge, act, table, field, card, kvGrid, listOf, fmtNum, fmtTime, fmtDuration } from './_ui.js';

export async function render(root, ctx) {
  const body = h('div', { class: 'dp-body' });
  const actionOutput = h('div');

  root.append(
    pageHeader(
      'Sandbox Control',
      'Isolated owner containers, egress firewall guards, resource quotas & test execution',
      button('Probe Docker', () => runAction({ action: 'probe' }, 'Docker probe finished')),
      button('Idle Cleanup', () => runAction({ action: 'cleanup' }, 'Idle cleanup pass completed')),
      button('Refresh', () => load()),
    ),
    body,
    actionOutput,
  );

  async function runAction(payload, okMsg) {
    const r = await act(ctx, ctx.api('/api/sandbox/actions', { method: 'POST', body: payload }), okMsg);
    clear(actionOutput);
    if (r.data) {
      actionOutput.append(
        card(
          `Action Result: ${payload.action}`,
          h('pre', { class: 'dp-pre', text: JSON.stringify(r.data, null, 2) }),
          h('div', { class: 'dp-row' }, button('Dismiss', () => clear(actionOutput))),
        ),
      );
    }
    load();
  }

  async function load() {
    await loadInto(body, () => getOrThrow(ctx, '/api/sandbox'), (el, data) => {
      const docker = data.docker || {};
      const res = data.resources || {};
      const sec = data.security || {};
      const containers = listOf(data, 'containers');
      const allowed = Array.isArray(data.allowedOwners) ? data.allowedOwners : [];

      // 1. Overview Grid
      el.append(
        h(
          'div',
          { class: 'dp-grid' },
          card(
            'Docker Runtime & Isolation',
            kvGrid([
              ['Docker daemon', badge(docker.available ? 'connected' : 'offline', docker.available ? 'ok' : 'warn')],
              ['Engine / Driver', docker.available ? `${docker.engineVersion || 'ok'} (${docker.storageDriver || 'overlay2'})` : docker.error || 'Not running'],
              ['Instance slug', h('code', { class: 'dp-mono', text: res.instance || 'default' })],
              ['Active containers', fmtNum(containers.length)],
              ['Sandbox socket', h('code', { class: 'dp-mono', text: docker.socketPath || '/var/run/docker.sock' })],
            ]),
          ),
          card(
            'Owner Authorization & Permissions',
            kvGrid([
              ['Current Web Owner', h('code', { class: 'dp-mono', text: data.owner || '—' })],
              ['Owner status', badge(data.ownerAuthorized ? 'authorized' : 'restricted', data.ownerAuthorized ? 'ok' : 'warn')],
              ['Allowed owners', allowed.length ? allowed.join(', ') : 'none'],
              ['Egress guard', badge(sec.isolatedEgressGuard ? 'enforced (container netns)' : 'off', 'ok')],
              ['No-new-privileges', badge(sec.noNewPrivileges ? 'enabled' : 'disabled', 'ok')],
            ]),
            h(
              'div',
              { class: 'dp-row', style: 'margin-top:12px;' },
              data.ownerAuthorized
                ? button('Revoke current owner', () => runAction({ action: 'revoke-owner', owner: data.owner }, 'Owner revoked'), { danger: true })
                : button('Authorize current owner', () => runAction({ action: 'authorize-owner', owner: data.owner }, 'Owner authorized'), { primary: true }),
            ),
          ),
          card(
            'Resource Quotas & Lifecycle',
            kvGrid([
              ['Sandbox image', h('code', { class: 'dp-mono', text: res.image || 'kamakura-sandbox:local' })],
              ['Egress image', h('code', { class: 'dp-mono', text: res.egressImage || 'kamakura-egress:local' })],
              ['CPU / Memory / Disk', `${res.cpus || 2} CPUs · ${res.memory || '3g'} RAM · ${res.disk || '35G'} Disk`],
              ['PID limit', fmtNum(res.pids || 256)],
              ['Idle pause / stop', `${fmtDuration(res.idleSeconds || 1800)} / ${fmtDuration(res.stopIdleSeconds || 21600)}`],
              ['Quota enforcement', badge(sec.allowSoftQuota ? 'soft fallback' : 'hard ext4 loopback', sec.allowSoftQuota ? 'warn' : 'ok')],
            ]),
          ),
        ),
      );

      // 2. Active Containers Table
      el.append(
        card(
          'Active Sandbox & Egress Guard Containers',
          containers.length
            ? table(
                [
                  { label: 'Container', render: (c) => h('code', { class: 'dp-mono', text: c.name }) },
                  { label: 'Role', render: (c) => badge(c.isEgressGuard ? 'egress-guard' : 'owner-box', c.isEgressGuard ? 'warn' : 'ok') },
                  { label: 'Owner', render: (c) => h('code', { class: 'dp-mono', text: c.owner }) },
                  { label: 'Image', render: (c) => c.image },
                  { label: 'State', render: (c) => badge(c.state, c.state === 'running' ? 'ok' : 'warn') },
                  { label: 'Status', render: (c) => c.status },
                  {
                    label: 'Controls',
                    render: (c) =>
                      h(
                        'div',
                        { class: 'dp-row-actions' },
                        c.state === 'running'
                          ? button('Pause', () => runAction({ action: 'pause', container: c.name }, `Paused ${c.name}`))
                          : c.state === 'paused'
                          ? button('Unpause', () => runAction({ action: 'unpause', container: c.name }, `Unpaused ${c.name}`))
                          : button('Start', () => runAction({ action: 'start', container: c.name }, `Started ${c.name}`)),
                        c.state === 'running' || c.state === 'paused'
                          ? button('Stop', () => runAction({ action: 'stop', container: c.name }, `Stopped ${c.name}`), { danger: true })
                          : null,
                      ),
                  },
                ],
                containers,
              )
            : emptyState(
                docker.available
                  ? 'No sandbox containers are currently running. Containers launch automatically on the first authorized worker command.'
                  : 'Docker daemon is not reachable on this host; configure Sandbox limits below or start the Docker service.',
              ),
        ),
      );

      // 3. Sandbox Command Test Runner
      const cmdInput = h('input', {
        type: 'text',
        class: 'dp-input dp-mono',
        value: 'uname -a && id && df -h /work',
        placeholder: 'Shell command to execute inside owner sandbox…',
      });
      const execForm = h(
        'form',
        {
          class: 'dp-card dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            runAction({ action: 'test-exec', command: cmdInput.value }, 'Sandbox test command executed');
          },
        },
        h('h3', { class: 'dp-card-title', text: 'Sandbox Test Execution' }),
        h('p', { class: 'dp-muted', text: 'Run an isolated diagnostic command inside the current owner’s /work container.' }),
        h(
          'div',
          { class: 'dp-row dp-wrap' },
          h('div', { style: 'flex:1;min-width:260px;' }, cmdInput),
          button('Execute in sandbox', () => runAction({ action: 'test-exec', command: cmdInput.value }, 'Sandbox test command executed'), { primary: true }),
        ),
      );
      el.append(execForm);

      // 4. Resource & Security Limits Editor
      const cpusInput = h('input', { type: 'number', class: 'dp-input', step: '0.5', min: '0.5', max: '32', value: String(res.cpus ?? 2) });
      const memInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: String(res.memory ?? '3g') });
      const diskInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: String(res.disk ?? '35G') });
      const pidsInput = h('input', { type: 'number', class: 'dp-input', min: '16', max: '1024', value: String(res.pids ?? 256) });
      const idleInput = h('input', { type: 'number', class: 'dp-input', min: '0', max: '2592000', value: String(res.idleSeconds ?? 1800) });
      const stopIdleInput = h('input', { type: 'number', class: 'dp-input', min: '0', max: '2592000', value: String(res.stopIdleSeconds ?? 21600) });
      const timeoutInput = h('input', { type: 'number', class: 'dp-input', min: '1', max: '120', value: String(res.commandTimeoutSeconds ?? 30) });
      const maxOutInput = h('input', { type: 'number', class: 'dp-input', min: '1024', max: '100000', value: String(res.maxOutputBytes ?? 16000) });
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
          allowed: allowedInput.value
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
          deniedIps: deniedIpsInput.value
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
          allowSoftQuota: Boolean(softQuotaInput.checked),
        };
        const r = await act(ctx, ctx.api('/api/sandbox/config', { method: 'PUT', body: payload }), 'Sandbox configuration saved');
        if (r.ok) load();
      };

      el.append(
        h(
          'form',
          {
            class: 'dp-card dp-form',
            onsubmit: (e) => {
              e.preventDefault();
              saveLimits();
            },
          },
          h('h3', { class: 'dp-card-title', text: 'Configure Resource Quotas & Security Boundaries' }),
          h(
            'div',
            { class: 'dp-grid' },
            field('CPU Quota (cores)', cpusInput),
            field('Memory Limit', memInput, 'e.g. 3g, 512m'),
            field('Disk Quota', diskInput, 'e.g. 35G, 10G'),
            field('PID Limit', pidsInput, '16..1024'),
            field('Idle Pause (seconds)', idleInput, 'Pause container after inactivity'),
            field('Idle Stop (seconds)', stopIdleInput, 'Stop container after total inactivity'),
            field('Command Timeout (seconds)', timeoutInput, '1..120s per command'),
            field('Max Output (bytes)', maxOutInput, '1024..100000 bytes'),
            field('Sandbox Container Image', imageInput),
            field('Egress Firewall Image', egressInput),
            field('Authorized Owner IDs', allowedInput, 'One numeric ID per line'),
            field('Denied Egress IPs', deniedIpsInput, 'Blocked host/LAN IPs'),
          ),
          h(
            'label',
            { class: 'dp-field dp-field-inline', style: 'margin-top:8px;' },
            softQuotaInput,
            h('span', { class: 'dp-field-label', text: 'Allow Soft Disk Quota Fallback (when ext4 loopback mount is absent)' }),
          ),
          h('div', { class: 'dp-row', style: 'margin-top:12px;' }, button('Save sandbox settings', saveLimits, { primary: true })),
        ),
      );
    });
  }

  await load();
}

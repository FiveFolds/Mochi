/**
 * static/pages/sandbox.js — Docker Sandbox Control Console (#sandbox)
 *
 * Wired to GET /api/sandbox, PUT /api/sandbox/config, and POST /api/sandbox/actions
 * (probe, cleanup, authorize-owner, revoke-owner, start, stop, pause, unpause, remove, test-exec).
 * Renders ONLY actual returned values (no invented fallbacks), groups container controls by
 * lifecycle state, confirms destructive removals by container name, and avoids inline styles.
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
  field,
  toggleSwitch,
  codeBlock,
  banner,
  confirmDialog,
  emptyBox,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  listOf,
  fmtNum,
  fmtDuration,
  fmtRelative,
} from './_ui.js';

function containerStateVariant(state) {
  const s = String(state || '').toLowerCase();
  if (s === 'running') return 'ok';
  if (s === 'paused' || s === 'restarting' || s === 'created') return 'warn';
  if (s === 'exited' || s === 'dead') return 'bad';
  return 'neutral';
}

function presentStr(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : '';
}

function presentNum(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export async function mount(container, ctx) {
  let disposed = false;
  let loader = null;
  let lastNotice = null; // { tone, text }
  let lastExec = null; // { ok, command, exitCode, timedOut, stdout, stderr, error, workspace, quota }
  let commandDraft = 'uname -a && id && df -h /work';
  let restartNotice = false;

  const statusPillSlot = h('span');
  const body = h('div', { class: 'dp-body' });

  const refresh = async (silent = false) => {
    if (disposed || !loader || typeof loader.refresh !== 'function') return;
    await loader.refresh(silent);
  };

  async function runSandboxAction(payload, okMsg) {
    const res = await ctx.api('/api/sandbox/actions', { method: 'POST', body: payload });
    if (!res.ok) {
      const msg = errMsg(res, `Sandbox action "${payload.action}" failed`);
      lastNotice = { tone: 'danger', text: msg };
      ctx.toast(msg, 'error');
      await refresh(true);
      return res;
    }
    const d = res.data && typeof res.data === 'object' ? res.data : {};

    if (payload.action === 'probe') {
      if (d.dockerAvailable === true) {
        const parts = [];
        if (presentStr(d.engineVersion)) parts.push(presentStr(d.engineVersion));
        if (presentStr(d.storageDriver)) parts.push(presentStr(d.storageDriver));
        if (presentNum(d.containerCount) !== null) {
          parts.push(`${fmtNum(d.containerCount)} container${d.containerCount === 1 ? '' : 's'}`);
        }
        const msg = parts.length ? `Docker reachable (${parts.join(', ')})` : 'Docker daemon reachable';
        lastNotice = { tone: 'ok', text: msg };
        ctx.toast(msg, 'success');
      } else {
        const msg = presentStr(d.error) || 'Docker daemon is unreachable';
        lastNotice = { tone: 'warn', text: msg };
        ctx.toast(msg, 'warning');
      }
    } else if (payload.action === 'cleanup') {
      const succeeded = d.ok === true;
      const msg = presentStr(d.message) || (succeeded ? 'Idle sandbox cleanup completed' : 'Cleanup unavailable');
      lastNotice = { tone: succeeded ? 'ok' : 'warn', text: msg };
      ctx.toast(msg, succeeded ? 'success' : 'warning');
    } else if (payload.action === 'test-exec') {
      const stdout = typeof d.stdout === 'string'
        ? d.stdout
        : typeof d.output === 'string'
          ? d.output
          : '';
      const stderr = typeof d.stderr === 'string' ? d.stderr : '';
      lastExec = {
        ok: d.ok === true,
        command: presentStr(d.command) || payload.command,
        exitCode: presentNum(d.exitCode),
        timedOut: d.timedOut === true,
        stdout,
        stderr,
        error: presentStr(d.error),
        workspace: presentStr(d.workspace),
        quota: presentStr(d.quota),
      };
      if (d.ok === true) {
        ctx.toast('Diagnostic command exited with status 0', 'success');
      } else {
        const reason = lastExec.error
          || (lastExec.timedOut
            ? 'Command timed out'
            : lastExec.exitCode !== null
              ? `Command exited with code ${lastExec.exitCode}`
              : 'Sandbox execution failed');
        ctx.toast(reason, 'warning');
      }
    } else if (d.ok === false) {
      const msg = presentStr(d.error) || presentStr(d.message) || `Action "${payload.action}" failed`;
      lastNotice = { tone: 'warn', text: msg };
      ctx.toast(msg, 'warning');
    } else {
      lastNotice = { tone: 'ok', text: okMsg || `Action "${payload.action}" completed` };
      if (okMsg) ctx.toast(okMsg, 'success');
    }

    await refresh(true);
    return res;
  }

  container.append(
    pageHeader(
      'Sandbox Control',
      'Docker availability, owner access, active containers, and resource policy',
      statusPillSlot,
      button('Probe Docker', () => runSandboxAction({ action: 'probe' }), { icon: 'refresh', size: 'sm' }),
      button('Cleanup Idle', () => runSandboxAction({ action: 'cleanup' }), { icon: 'trash', size: 'sm' }),
      button('Refresh', () => refresh(false), { ghost: true, icon: 'refresh', size: 'sm' }),
    ),
    body,
  );

  loader = await loadInto(
    body,
    () => getOrThrow(ctx, '/api/sandbox'),
    (el, data) => {
      if (disposed || typeof document === 'undefined' || container.isConnected === false) return;

      const docker = data && data.docker && typeof data.docker === 'object' ? data.docker : {};
      const resources = data && data.resources && typeof data.resources === 'object' ? data.resources : {};
      const security = data && data.security && typeof data.security === 'object' ? data.security : {};
      const containers = listOf(data, 'containers');
      const allowedOwners = Array.isArray(data && data.allowedOwners) ? data.allowedOwners : [];
      const ownerId = presentStr(data && data.owner);
      const ownerAuthorized = data && typeof data.ownerAuthorized === 'boolean' ? data.ownerAuthorized : null;
      const dockerAvailable = typeof docker.available === 'boolean' ? docker.available : null;

      // Sync header status pill
      clear(statusPillSlot);
      statusPillSlot.append(
        pillBadge(
          dockerAvailable === true ? 'Docker Connected' : dockerAvailable === false ? 'Docker Offline' : 'Docker Unknown',
          dockerAvailable === true ? 'ok' : 'warn',
        ),
      );

      // Actionable notices
      if (restartNotice) {
        el.append(
          banner(
            'Sandbox settings saved. Container recreation or restart may be required for updated limits or images.',
            'warn',
            button('Dismiss', () => { restartNotice = false; refresh(true); }, { size: 'sm', ghost: true }),
          ),
        );
      }

      if (lastNotice) {
        el.append(
          banner(
            lastNotice.text,
            lastNotice.tone,
            button('Dismiss', () => { lastNotice = null; refresh(true); }, { size: 'sm', ghost: true }),
          ),
        );
      } else if (dockerAvailable === false && presentStr(docker.error)) {
        el.append(banner(presentStr(docker.error), 'warn'));
      }

      const runningCount = containers.filter((c) => String(c.state || '').toLowerCase() === 'running').length;
      const egressCount = containers.filter((c) => Boolean(c.isEgressGuard)).length;

      const engineValue = dockerAvailable === true
        ? (presentStr(docker.engineVersion) || 'Connected')
        : dockerAvailable === false
          ? 'Offline'
          : 'Unavailable';
      const engineSub = dockerAvailable === true
        ? (presentStr(docker.storageDriver) ? `Driver: ${presentStr(docker.storageDriver)}` : '')
        : (presentStr(docker.socketPath) || '');

      const cpuVal = presentNum(resources.cpus);
      const memVal = presentStr(resources.memory);
      const diskVal = presentStr(resources.disk);
      const pidsVal = presentNum(resources.pids);

      const ceilingValueParts = [];
      if (cpuVal !== null) ceilingValueParts.push(`${cpuVal} CPU`);
      if (memVal) ceilingValueParts.push(memVal);
      const ceilingSubParts = [];
      if (diskVal) ceilingSubParts.push(`${diskVal} disk`);
      if (pidsVal !== null) ceilingSubParts.push(`${fmtNum(pidsVal)} PIDs`);

      const ownerStatusText = ownerAuthorized === true
        ? 'Authorized'
        : ownerAuthorized === false
          ? 'Restricted'
          : 'Unavailable';

      // Joined KPI strip
      el.append(
        metricGrid(
          metricTile(
            'Docker engine',
            engineValue,
            engineSub,
            { tone: dockerAvailable === true ? undefined : 'warn' },
          ),
          metricTile(
            'Containers',
            fmtNum(containers.length),
            `${fmtNum(runningCount)} running · ${fmtNum(egressCount)} egress guard`,
          ),
          metricTile(
            'Owner access',
            ownerStatusText,
            `${ownerId ? `Owner ${ownerId} · ` : ''}${fmtNum(allowedOwners.length)} allowed`,
            { tone: ownerAuthorized === true ? undefined : 'warn' },
          ),
          metricTile(
            'Resource limits',
            ceilingValueParts.length ? ceilingValueParts.join(' · ') : '—',
            ceilingSubParts.join(' · '),
          ),
        ),
      );

      // Active Containers Table
      const instanceLabel = presentStr(resources.instance);
      const containersCard = card(
        {
          title: 'Active sandbox & egress containers',
          subtitle: instanceLabel ? `Managed containers for instance "${instanceLabel}"` : 'Managed Docker containers',
          action: badge(`${fmtNum(containers.length)} total`, 'mono'),
        },
        containers.length
          ? table(
              [
                {
                  label: 'Container',
                  render: (c) =>
                    h(
                      'div',
                      { class: 'dp-stack' },
                      h('code', { class: 'dp-mono', text: c.name || c.id || '—' }),
                      c.id
                        ? h('span', {
                            class: 'dp-muted dp-mono',
                            text: `${c.id}${c.created ? ' · ' + fmtRelative(c.created) : ''}`,
                          })
                        : null,
                    ),
                },
                {
                  label: 'Role',
                  render: (c) => pillBadge(c.isEgressGuard ? 'egress-guard' : 'owner-box', c.isEgressGuard ? 'info' : 'ok'),
                },
                {
                  label: 'Owner',
                  render: (c) => h('code', { class: 'dp-mono', text: presentStr(c.owner) || '—' }),
                },
                {
                  label: 'Image',
                  render: (c) => h('code', { class: 'dp-mono', text: presentStr(c.image) || '—' }),
                },
                {
                  label: 'State',
                  render: (c) => pillBadge(presentStr(c.state) || 'unknown', containerStateVariant(c.state)),
                },
                {
                  label: 'Status',
                  render: (c) => presentStr(c.status) || '—',
                },
                {
                  label: 'Lifecycle',
                  align: 'right',
                  render: (c) => {
                    const targetName = presentStr(c.name) || presentStr(c.id);
                    const st = String(c.state || '').toLowerCase();
                    const isRunning = st === 'running';
                    const isPaused = st === 'paused';
                    const lifecycleBtns = [];

                    if (isRunning) {
                      lifecycleBtns.push(
                        button('Pause', () => runSandboxAction({ action: 'pause', container: targetName }, `Paused ${targetName}`), { size: 'sm', icon: 'pause' }),
                        button('Stop', () => runSandboxAction({ action: 'stop', container: targetName }, `Stopped ${targetName}`), { size: 'sm', icon: 'stop' }),
                      );
                    } else if (isPaused) {
                      lifecycleBtns.push(
                        button('Unpause', () => runSandboxAction({ action: 'unpause', container: targetName }, `Unpaused ${targetName}`), { size: 'sm', icon: 'play' }),
                        button('Stop', () => runSandboxAction({ action: 'stop', container: targetName }, `Stopped ${targetName}`), { size: 'sm', icon: 'stop' }),
                      );
                    } else {
                      lifecycleBtns.push(
                        button('Start', () => runSandboxAction({ action: 'start', container: targetName }, `Started ${targetName}`), { size: 'sm', icon: 'play' }),
                      );
                    }

                    lifecycleBtns.push(
                      button(
                        'Remove',
                        async () => {
                          const ok = await confirmDialog({
                            title: `Remove container "${targetName}"?`,
                            message: `Force-removing "${targetName}" terminates any running processes inside it immediately. Persistent /work data on disk is preserved.`,
                            confirmLabel: `Remove ${targetName}`,
                            danger: true,
                          });
                          if (!ok) return;
                          await runSandboxAction({ action: 'remove', container: targetName }, `Removed ${targetName}`);
                        },
                        { size: 'sm', danger: true, icon: 'trash' },
                      ),
                    );

                    return h('div', { class: 'dp-row-actions' }, lifecycleBtns);
                  },
                },
              ],
              containers,
            )
          : emptyBox(
              dockerAvailable === true
                ? 'No sandbox or egress containers are currently provisioned.'
                : 'Docker daemon is not reachable on this host.',
            ),
      );
      el.append(containersCard);

      // Diagnostic Test Exec Runner
      const cmdInput = h('input', {
        type: 'text',
        class: 'dp-input dp-mono dp-search-input',
        value: commandDraft,
        placeholder: 'Shell command to execute inside owner sandbox…',
        'aria-label': 'Sandbox diagnostic command',
        oninput: (e) => {
          commandDraft = e.target.value;
        },
      });

      const runTestExec = async () => {
        const cmd = (cmdInput.value || '').trim();
        if (!cmd) {
          ctx.toast('Enter a command to execute', 'warning');
          return;
        }
        commandDraft = cmd;
        await runSandboxAction({ action: 'test-exec', command: cmd });
      };

      const execChildren = [
        h(
          'form',
          {
            class: 'dp-toolbar',
            onsubmit: (e) => {
              e.preventDefault();
              runTestExec();
            },
          },
          h('div', { class: 'dp-search-box' }, cmdInput),
          button('Run test exec', runTestExec, { primary: true, icon: 'terminal', type: 'submit' }),
        ),
      ];

      if (lastExec) {
        const exitBadges = [];
        if (lastExec.timedOut) {
          exitBadges.push(pillBadge('Timed out', 'warn'));
        }
        if (lastExec.exitCode !== null) {
          exitBadges.push(
            pillBadge(`Exit ${lastExec.exitCode}`, lastExec.exitCode === 0 && !lastExec.timedOut ? 'ok' : 'bad'),
          );
        } else if (!lastExec.timedOut) {
          exitBadges.push(pillBadge(lastExec.ok ? 'Succeeded' : 'Failed', lastExec.ok ? 'ok' : 'bad'));
        }
        if (lastExec.workspace) exitBadges.push(badge(`cwd: ${lastExec.workspace}`, 'mono'));
        if (lastExec.quota) exitBadges.push(badge(`quota: ${lastExec.quota}`, 'mono'));

        execChildren.push(
          h(
            'div',
            { class: 'dp-between' },
            h(
              'div',
              { class: 'dp-row' },
              ...exitBadges,
              h('code', { class: 'dp-mono dp-wrap-text', text: `$ ${lastExec.command}` }),
            ),
            button('Clear output', () => { lastExec = null; refresh(true); }, { size: 'sm', ghost: true }),
          ),
        );

        if (lastExec.error) {
          execChildren.push(banner(lastExec.error, 'danger'));
        }
        if (lastExec.stdout) {
          execChildren.push(
            codeBlock(lastExec.stdout, { title: 'Stdout', lang: 'shell', copy: true }),
          );
        }
        if (lastExec.stderr) {
          execChildren.push(
            codeBlock(lastExec.stderr, { title: 'Stderr', lang: 'shell', copy: true }),
          );
        }
        if (!lastExec.stdout && !lastExec.stderr && !lastExec.error) {
          execChildren.push(
            codeBlock('(no output returned)', { title: 'Output', copy: false }),
          );
        }
      }

      el.append(
        card(
          {
            title: 'Diagnostic test execution',
            subtitle: ownerId
              ? `Run a shell check inside owner ${ownerId}'s /work sandbox`
              : 'Run a shell check inside the owner sandbox',
          },
          ...execChildren,
        ),
      );

      // Structured Policy & Runtime Cards (2 columns, zero invented fallbacks)
      const ownerAuthAction = ownerAuthorized === true
        ? button(
            'Revoke current owner',
            async () => {
              const target = ownerId || 'current owner';
              const ok = await confirmDialog({
                title: `Revoke sandbox access for "${target}"?`,
                message: `Removing "${target}" from allowed owners blocks new sandbox command executions until re-authorized.`,
                confirmLabel: 'Revoke Access',
                danger: true,
              });
              if (!ok) return;
              await runSandboxAction({ action: 'revoke-owner', owner: ownerId }, `Revoked sandbox access for ${target}`);
            },
            { danger: true, size: 'sm', icon: 'lock' },
          )
        : ownerId
          ? button(
              'Authorize current owner',
              () => runSandboxAction({ action: 'authorize-owner', owner: ownerId }, `Authorized sandbox access for ${ownerId}`),
              { size: 'sm', icon: 'unlock' },
            )
          : null;

      const allowedBadges = allowedOwners.length
        ? h('div', { class: 'dp-row' }, allowedOwners.map((id) => badge(id, 'mono')))
        : 'None configured';

      const capDropList = Array.isArray(security.capDrop) && security.capDrop.length
        ? badge(security.capDrop.join(', '), 'mono')
        : '—';

      const ownerPolicyCard = card(
        {
          title: 'Owner authorization & isolation',
          subtitle: 'Access control list and container security boundaries',
          action: ownerAuthAction,
        },
        kvGrid([
          ['Current owner', ownerId ? h('code', { class: 'dp-mono', text: ownerId }) : '—'],
          ['Owner status', pillBadge(ownerStatusText, ownerAuthorized === true ? 'ok' : 'warn')],
          ['Allowed owners', allowedBadges],
          ['Isolated network', presentStr(security.networkName) ? h('code', { class: 'dp-mono', text: presentStr(security.networkName) }) : '—'],
          [
            'Egress firewall',
            typeof security.isolatedEgressGuard === 'boolean'
              ? pillBadge(security.isolatedEgressGuard ? 'Enforced (netns)' : 'Disabled', security.isolatedEgressGuard ? 'ok' : 'warn')
              : '—',
          ],
          [
            'No-new-privileges',
            typeof security.noNewPrivileges === 'boolean'
              ? pillBadge(security.noNewPrivileges ? 'Enabled' : 'Disabled', security.noNewPrivileges ? 'ok' : 'warn')
              : '—',
          ],
          ['Dropped capabilities', capDropList],
          [
            'Disk quota mode',
            typeof security.allowSoftQuota === 'boolean'
              ? pillBadge(security.allowSoftQuota ? 'Soft fallback' : 'Hard ext4 loopback', security.allowSoftQuota ? 'warn' : 'ok')
              : '—',
          ],
        ]),
      );

      const timeoutVal = presentNum(resources.commandTimeoutSeconds);
      const maxOutVal = presentNum(resources.maxOutputBytes);
      const idleVal = presentNum(resources.idleSeconds);
      const stopIdleVal = presentNum(resources.stopIdleSeconds);

      const runtimePolicyCard = card(
        {
          title: 'Runtime endpoints & lifecycle',
          subtitle: 'Docker sockets, container images, and idle windows',
          action: pillBadge(
            dockerAvailable === true ? 'Reachable' : dockerAvailable === false ? 'Offline' : 'Unknown',
            dockerAvailable === true ? 'ok' : 'warn',
          ),
        },
        kvGrid([
          ['Docker socket', presentStr(docker.socketPath) ? h('code', { class: 'dp-mono', text: presentStr(docker.socketPath) }) : '—'],
          ['Engine version', presentStr(docker.engineVersion) || '—'],
          ['Storage driver', presentStr(docker.storageDriver) || '—'],
          ['Sandbox image', presentStr(resources.image) ? h('code', { class: 'dp-mono', text: presentStr(resources.image) }) : '—'],
          ['Egress image', presentStr(resources.egressImage) ? h('code', { class: 'dp-mono', text: presentStr(resources.egressImage) }) : '—'],
          ['Instance slug', instanceLabel ? h('code', { class: 'dp-mono', text: instanceLabel }) : '—'],
          ['Sandbox root', presentStr(security.root) ? h('code', { class: 'dp-mono', text: presentStr(security.root) }) : '—'],
          ['Idle pause / stop', idleVal !== null || stopIdleVal !== null ? `${idleVal !== null ? fmtDuration(idleVal) : '—'} / ${stopIdleVal !== null ? fmtDuration(stopIdleVal) : '—'}` : '—'],
          ['Timeout / max output', timeoutVal !== null || maxOutVal !== null ? `${timeoutVal !== null ? `${timeoutVal}s` : '—'} · ${maxOutVal !== null ? `${fmtNum(maxOutVal)} B` : '—'}` : '—'],
        ]),
      );

      el.append(h('div', { class: 'dp-grid-2' }, ownerPolicyCard, runtimePolicyCard));

      // Editable Resource Limits & Security Boundaries
      const cpusInput = h('input', { type: 'number', class: 'dp-input dp-mono', step: '0.5', min: '0.5', max: '32', value: cpuVal !== null ? String(cpuVal) : '', placeholder: 'e.g. 2' });
      const memInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: memVal, placeholder: 'e.g. 3g' });
      const diskInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: diskVal, placeholder: 'e.g. 35G' });
      const pidsInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '16', max: '1024', value: pidsVal !== null ? String(pidsVal) : '', placeholder: 'e.g. 256' });
      const idleInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '0', max: '2592000', value: idleVal !== null ? String(idleVal) : '', placeholder: 'Seconds' });
      const stopIdleInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '0', max: '2592000', value: stopIdleVal !== null ? String(stopIdleVal) : '', placeholder: 'Seconds' });
      const timeoutInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '1', max: '120', value: timeoutVal !== null ? String(timeoutVal) : '', placeholder: '1–120' });
      const maxOutInput = h('input', { type: 'number', class: 'dp-input dp-mono', min: '1024', max: '100000', value: maxOutVal !== null ? String(maxOutVal) : '', placeholder: 'Bytes' });
      const imageInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: presentStr(resources.image), placeholder: 'Container image tag' });
      const egressInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: presentStr(resources.egressImage), placeholder: 'Egress image tag' });
      const allowedInput = h('textarea', { class: 'dp-textarea dp-mono', rows: '3', placeholder: 'One owner ID per line' });
      allowedInput.value = allowedOwners.join('\n');
      const deniedIpsInput = h('textarea', { class: 'dp-textarea dp-mono', rows: '3', placeholder: 'One denied IP/CIDR per line' });
      deniedIpsInput.value = (Array.isArray(security.deniedIps) ? security.deniedIps : []).join('\n');

      let softQuotaEnabled = Boolean(security.allowSoftQuota);
      const softQuotaSwitch = toggleSwitch(
        softQuotaEnabled,
        (next) => {
          softQuotaEnabled = Boolean(next);
        },
        'Allow soft disk quota fallback (when ext4 loopback mount is unavailable)',
      );

      const saveConfig = async () => {
        const payload = {
          allowed: allowedInput.value.split('\n').map((s) => s.trim()).filter(Boolean),
          deniedIps: deniedIpsInput.value.split('\n').map((s) => s.trim()).filter(Boolean),
          allowSoftQuota: softQuotaEnabled,
        };
        const parsePositive = (raw) => {
          const t = String(raw || '').trim();
          if (!t) return null;
          const n = Number(t);
          return Number.isFinite(n) ? n : null;
        };
        const cNum = parsePositive(cpusInput.value);
        if (cNum !== null) payload.cpus = cNum;
        if (memInput.value.trim()) payload.memory = memInput.value.trim();
        if (diskInput.value.trim()) payload.disk = diskInput.value.trim();
        const pNum = parsePositive(pidsInput.value);
        if (pNum !== null) payload.pids = pNum;
        const iNum = parsePositive(idleInput.value);
        if (iNum !== null) payload.idleSeconds = iNum;
        const sNum = parsePositive(stopIdleInput.value);
        if (sNum !== null) payload.stopIdleSeconds = sNum;
        const tNum = parsePositive(timeoutInput.value);
        if (tNum !== null) payload.commandTimeoutSeconds = tNum;
        const mNum = parsePositive(maxOutInput.value);
        if (mNum !== null) payload.maxOutputBytes = mNum;
        if (imageInput.value.trim()) payload.image = imageInput.value.trim();
        if (egressInput.value.trim()) payload.egressImage = egressInput.value.trim();

        const r = await act(ctx, ctx.api('/api/sandbox/config', { method: 'PUT', body: payload }), 'Sandbox policy saved');
        if (r && r.ok && !(r.data && r.data.ok === false)) {
          restartNotice = Boolean(r.data && r.data.restartRequired);
          await refresh(true);
        }
      };

      const configForm = h(
        'form',
        {
          class: 'dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            saveConfig();
          },
        },
        h(
          'div',
          { class: 'dp-grid-4' },
          field('CPU quota (cores)', cpusInput, '0.5–32 cores'),
          field('Memory limit', memInput, 'e.g. 3g, 512m'),
          field('Disk quota', diskInput, 'e.g. 35G, 10G'),
          field('PID limit', pidsInput, '16–1024 processes'),
          field('Idle pause (s)', idleInput, 'Pause after inactivity'),
          field('Idle stop (s)', stopIdleInput, 'Stop after inactivity'),
          field('Command timeout (s)', timeoutInput, '1–120 seconds'),
          field('Max output (bytes)', maxOutInput, '1024–100000 bytes'),
        ),
        h(
          'div',
          { class: 'dp-grid-2' },
          field('Sandbox image', imageInput),
          field('Egress guard image', egressInput),
          field('Authorized owner IDs', allowedInput, 'One owner ID per line'),
          field('Denied egress IPs / CIDRs', deniedIpsInput, 'Blocked host or LAN ranges'),
        ),
        h(
          'div',
          { class: 'dp-between dp-card-footer' },
          softQuotaSwitch,
          button('Save sandbox policy', saveConfig, { type: 'submit', icon: 'check' }),
        ),
      );

      el.append(
        card(
          {
            title: 'Resource limits & security policy',
            subtitle: 'Update container quotas, image tags, allowed owners, and egress blocklist',
          },
          configForm,
        ),
      );
    },
  );

  return () => {
    disposed = true;
  };
}

export { mount as render };

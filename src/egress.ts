import type Docker from 'dockerode';
import { Writable } from 'node:stream';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { logger } from './logger.js';

export function networkName(instance: string): string {
  const name = process.env.SANDBOX_NETWORK_NAME || `kamakura-${instance}-sandboxes`;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(name)) throw new Error('Invalid sandbox network name');
  return name;
}
export const TAILSCALE_UDP_PORT = 41641;
export function tailscaleUdpPort(user: string, allowedUsers: Iterable<string>): number {
  const base = Number(process.env.SANDBOX_TAILSCALE_PORT || TAILSCALE_UDP_PORT);
  if (!Number.isInteger(base) || base < 1024 || base > 65535) throw new Error('Invalid SANDBOX_TAILSCALE_PORT');
  const index = [...new Set(allowedUsers)].sort().indexOf(user);
  if (index < 0 || base + index > 65535) throw new Error('No stable Tailscale UDP port is assigned to this sandbox owner');
  return base + index;
}
export function deniedAddresses(): string[] {
  const addresses = (process.env.SANDBOX_DENIED_IPS || '').split(',').map(x => x.trim()).filter(Boolean);
  if (addresses.some(x => !isIP(x))) throw new Error('SANDBOX_DENIED_IPS must contain numeric host/LAN public addresses');
  return [...new Set(addresses)].sort();
}
export function assertPortableNetwork(info: Docker.NetworkInspectInfo, instance: string): void {
  if (info.Name !== networkName(instance) || info.Driver !== 'bridge' || info.Internal ||
      info.Options?.['com.docker.network.bridge.enable_icc'] === 'false' ||
      info.Labels?.['kamakura.network-policy'] !== 'guard-v2' || info.Labels?.['kamakura.sandbox'] !== instance) {
    throw new Error('Portable sandbox network missing or invalid; old host-firewall networks are not reused');
  }
}
/** The guard gave no answer in time (a busy host): nothing was verified and nothing was changed. */
export class GuardBusy extends Error { constructor() { super('The sandbox is busy and did not answer in time; nothing was run. Wait a few seconds and try the same step again.'); } }
export async function guardCommand(docker: Docker, container: Docker.Container, mode: 'install' | 'check', timeoutMs = 10000): Promise<string> {
  const exec = await container.exec({ Cmd: ['python3', '/opt/kamakura/egress-guard.py', mode],
    User: '0', AttachStdout: true, AttachStderr: true, Tty: false });
  const stream = await exec.start({ hijack: true, stdin: false });
  const chunks: Buffer[] = [];
  let bytes = 0;
  const sink = new Writable({ write(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    if (bytes <= 16384) chunks.push(chunk);
    done();
  } });
  docker.modem.demuxStream(stream, sink, sink);
  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => { stream.destroy(); reject(new Error('Egress guard check timed out')); }, timeoutMs);
      stream.once('end', resolve); stream.once('error', reject);
    });
  } finally { clearTimeout(timer); }
  if ((await exec.inspect()).ExitCode !== 0 || bytes > 16384) throw new Error('Egress guard enforcement unavailable');
  const text = Buffer.concat(chunks).toString('utf8').trim();
  const proof = JSON.parse(text);
  if (!/^[a-f0-9]{64}$/.test(proof.policy) || !/^net:\[\d+\]$/.test(proof.namespace)) throw new Error('Invalid egress guard proof');
  return text;
}
function policyProof(proof: string): { identity: string; namespace: string } {
  const value = JSON.parse(proof) as { policy: string; namespace: string };
  return { identity: value.policy, namespace: value.namespace };
}
/**
 * SANDBOX_HOST_SSH_IP: owner opt-in for direct ssh (TCP 22 only) to the computer hosting the box,
 * e.g. OrbStack's host.docker.internal 0.250.250.254, instead of a Tailscale relay. Unset changes nothing.
 */
export function hostSshAddress(): string {
  const value = (process.env.SANDBOX_HOST_SSH_IP || '').trim();
  if (value && isIP(value) !== 4) throw new Error('SANDBOX_HOST_SSH_IP must be one IPv4 address');
  return value;
}
export function guardOptions(name: string, image: string, instance: string, user: string, coreIps: string[], denied: string[], tailscalePort = TAILSCALE_UDP_PORT, hostSsh = ''): Docker.ContainerCreateOptions {
  if ([...coreIps, ...denied].some(x => !isIP(x))) throw new Error('Invalid egress address');
  if (!Number.isInteger(tailscalePort) || tailscalePort < 1 || tailscalePort > 65535) throw new Error('Invalid Tailscale UDP port');
  if (hostSsh && isIP(hostSsh) !== 4) throw new Error('Invalid host ssh address');
  return {
    name, Image: image, User: '0', Entrypoint: ['python3', '/opt/kamakura/egress-guard.py'], Cmd: [],
    ExposedPorts: { [`${tailscalePort}/udp`]: {} },
    // HOST_SSH is only present when opted in, so guards without it keep their exact fingerprint.
    Env: [`CORE_IPS=${coreIps.sort().join(',')}`, `DENIED_IPS=${denied.join(',')}`, `TAILSCALE_UDP_PORT=${tailscalePort}`, ...(hostSsh ? [`HOST_SSH=${hostSsh}`] : [])],
    Labels: { 'kamakura.egress': instance, 'kamakura.owner': user },
    HostConfig: {
      NetworkMode: networkName(instance), ReadonlyRootfs: true, Privileged: false,
      PortBindings: { [`${tailscalePort}/udp`]: [{ HostIp: '0.0.0.0', HostPort: String(tailscalePort) }] },
      CapDrop: ['ALL'], CapAdd: ['NET_ADMIN'], SecurityOpt: ['no-new-privileges:true'],
      Mounts: [], Devices: [], DeviceRequests: [], PidsLimit: 16,
      Memory: 64 * 1024 * 1024, MemorySwap: 64 * 1024 * 1024, NanoCpus: 100000000,
      Tmpfs: { '/run': 'rw,noexec,nosuid,nodev,size=1m', '/tmp': 'rw,noexec,nosuid,nodev,size=1m' },
      // Reinstall the firewall after Docker restarts; owners remain stopped
      // until the manager verifies the live policy and starts them on demand.
      RestartPolicy: { Name: 'no' }, Init: true,
      LogConfig: { Type: 'local', Config: { 'max-size': '1m', 'max-file': '1', compress: 'false' } },
    },
  };
}

/** Each owner has a trusted, mount-free firewall filesystem and PID namespace.
 * The owner shares ONLY its guarded network, never its filesystem/capabilities. */
export class EgressGuards {
  constructor(private readonly docker: Docker, private readonly instance: string, private readonly image: string) {}
  async network(core?: Docker.Container): Promise<string[]> {
    const name = networkName(this.instance);
    let network = this.docker.getNetwork(name);
    try { assertPortableNetwork(await network.inspect(), this.instance); }
    catch (error) {
      if ((error as { statusCode?: number }).statusCode !== 404) throw error;
      network = await this.docker.createNetwork({ Name: name, Driver: 'bridge', Internal: false,
        Labels: { 'kamakura.network-policy': 'guard-v2', 'kamakura.sandbox': this.instance } });
      assertPortableNetwork(await network.inspect(), this.instance);
    }
    if (!core) throw new Error('A Docker core container is required for guarded desktop connectivity');
    let info = await core.inspect();
    if (!info.NetworkSettings.Networks?.[name]) {
      await network.connect({ Container: info.Id });
      info = await core.inspect();
    }
    // Only core's address on the network the guard itself runs on. The box can reach no other,
    // and counting them locked every owner box whenever an unrelated network re-assigned core
    // (searxng flipped 192.168.155.2/.3 three times, Nov 18-19).
    const shared = info.NetworkSettings.Networks?.[name];
    return [shared?.IPAddress, shared?.GlobalIPv6Address].filter((x): x is string => Boolean(x));
  }
  async ready(user: string, coreIps: string[], removeOwner: () => Promise<void>, tailscalePort = TAILSCALE_UDP_PORT): Promise<{ container: Docker.Container; identity: string; namespace: string; legacyIdentity: string }> {
    const name = `kamakura-${this.instance}-egress-u${user}`;
    const image = await this.docker.getImage(this.image).inspect();
    const options = guardOptions(name, this.image, this.instance, user, coreIps, deniedAddresses(), tailscalePort, hostSshAddress());
    const fingerprint = createHash('sha256').update(JSON.stringify(options)).update(image.Id).digest('hex');
    options.Labels!['kamakura.config'] = fingerprint;
    let guard = this.docker.getContainer(name);
    let ownerRemoved = false;
    const invalidateOwner = async () => {
      if (!ownerRemoved) { await removeOwner(); ownerRemoved = true; }
    };
    try {
      const info = await guard.inspect();
      if (info.Config.Labels?.['kamakura.egress'] !== this.instance || info.Config.Labels?.['kamakura.owner'] !== user) throw new Error('Egress guard name collision');
      if (info.Image === image.Id && info.Config.Labels?.['kamakura.config'] === fingerprint &&
          info.HostConfig.NetworkMode === networkName(this.instance)) {
        let stage = 'start';
        try {
          // Reuse the same provider container after Docker/host restarts. The
          // guard's entrypoint reinstalls rules before this confirms the live
          // namespace, so the existing owner root layer remains attached.
          const wasRunning = info.State.Running;
          if (!wasRunning) await guard.start();
          stage = 'install';
          if (!wasRunning) await guardCommand(this.docker, guard, 'install');
          stage = 'check';
          // A loaded host can push the check past its limit; that is no answer, not a failed check. Ask twice more with
          // longer limits. Still no answer: this call fails, but the box is left as it was. Stopping it for a slow host
          // killed everything running in it (Nov 12, nine times in an hour while the machine was busy). A real failure
          // (bad policy, wrong namespace) still locks the box at once.
          let raw: string | undefined;
          for (const limit of [10000, 30000, 30000]) {
            try { raw = await guardCommand(this.docker, guard, 'check', limit); break; }
            catch (error) {
              if (!/timed out/i.test(String((error as Error)?.message))) throw error;
              logger.warn({ event: 'egress_guard_check_retry', user: user.slice(0, 24), limit }, 'Egress guard check timed out; retrying');
            }
          }
          if (raw === undefined) throw new GuardBusy();
          const proof = policyProof(raw);
          const started = (await guard.inspect()).State.StartedAt;
          return { container: guard, identity: `${info.Id}:${proof.identity}`, namespace: proof.namespace, legacyIdentity: info.Id + ':' + started + ':' + raw };
        } catch (error) {
          // Diagnosis only: the lockout that follows needs to say which step failed.
          if (error instanceof GuardBusy) { logger.warn({ event: 'egress_guard_busy', user: user.slice(0, 24) }, 'Egress guard did not answer in time; box left as it was'); throw error; }
          logger.warn({ event: 'egress_guard_check_failed', user: user.slice(0, 24), stage, wasRunning: info.State.Running, error: String((error as Error)?.message ?? error).slice(0, 300) }, 'Egress guard failed; owner box locked for reconciliation');
          await invalidateOwner(); throw error;
        }
      }
      // Diagnosis only (never part of the fingerprint): which guard setting changed and locked the owner box.
      const oldEnv = new Set(info.Config.Env ?? []), newEnv = new Set(options.Env ?? []);
      logger.warn({ event: 'egress_guard_changed', user: user.slice(0, 24), image: info.Image === image.Id ? 'same' : 'changed', network: info.HostConfig.NetworkMode === networkName(this.instance) ? 'same' : `${info.HostConfig.NetworkMode} -> ${networkName(this.instance)}`, envRemoved: [...oldEnv].filter(v => !newEnv.has(v) && /^(CORE_IPS|DENIED_IPS|TAILSCALE_UDP_PORT)=/.test(v)), envAdded: [...newEnv].filter(v => !oldEnv.has(v)) }, 'Egress guard settings changed; owner box locked for reconciliation');
      // Owner must be removed before its network provider is replaced.
      await invalidateOwner();
      await guard.remove({ force: true });
    } catch (error) { if ((error as { statusCode?: number }).statusCode !== 404) throw error; }
    // A restored owner may outlive a missing provider object. Remove it BEFORE
    // creating or starting any replacement network namespace, including 404.
    await invalidateOwner();
    guard = await this.docker.createContainer(options);
    try {
      await guard.start();
      await guardCommand(this.docker, guard, 'install');
      const raw = await guardCommand(this.docker, guard, 'check');
      const proof = policyProof(raw);
      const info = await guard.inspect();
      return { container: guard, identity: `${info.Id}:${proof.identity}`, namespace: proof.namespace, legacyIdentity: info.Id + ':' + info.State.StartedAt + ':' + raw };
    } catch (error) { await guard.remove({ force: true }).catch(() => undefined); throw error; }
  }
  async remove(user: string): Promise<void> {
    const guard = this.docker.getContainer(`kamakura-${this.instance}-egress-u${user}`);
    try {
      const info = await guard.inspect();
      if (info.Config.Labels?.['kamakura.egress'] !== this.instance || info.Config.Labels?.['kamakura.owner'] !== user) throw new Error('Egress guard name collision');
      await guard.remove({ force: true });
    } catch (error) { if ((error as { statusCode?: number }).statusCode !== 404) throw error; }
  }
}

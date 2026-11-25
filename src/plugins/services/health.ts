import type {ServiceEntry, ServicesConfig} from './config.js';

/** What a probe found. `down` is the only state that permits a restart. */
export type Health = 'up' | 'down' | 'unknown';

export interface ProbeResult {
  id: string;
  label: string;
  health: Health;
  /** Human summary she can say out loud, already free of internal ids. */
  detail: string;
  httpStatus?: number;
  containerState?: string;
  latencyMs?: number;
  checkedAt: number;
}

/** The Docker surface this needs; injected so the tests never touch a daemon. */
export interface ContainerState {
  status?: string;
  running?: boolean;
  restartCount?: number;
  startedAt?: string;
}

export interface ServicesRuntime {
  probe(url: string, signal: AbortSignal): Promise<{ok: boolean; status?: number}>;
  state(container: string): Promise<ContainerState | undefined>;
  restart(container: string): Promise<void>;
  now(): number;
}

const defaultRuntime = (timeoutMs: number): ServicesRuntime => {
  const socketPath = process.env.CORE_DOCKER_SOCKET_PATH || '/var/run/docker.sock';
  let docker: import('dockerode') | undefined;
  const get = async () => {
    if (!docker) docker = new (await import('dockerode')).default({socketPath, timeout: 15000});
    return docker;
  };
  return {
    async probe(url, signal) {
      try {
        const response = await fetch(url, {signal, redirect: 'manual', headers: {'user-agent': 'kamakura-health/1.0'}});
        // 5xx means the app answered but is broken; 4xx means it is up and asking for a login.
        return {ok: response.status < 500, status: response.status};
      } catch (error) {
        const name = (error as Error)?.name;
        if (name === 'TimeoutError' || name === 'AbortError') return {ok: false};
        return {ok: false};
      }
    },
    async state(container) {
      try {
        const container_ = (await get()).getContainer(container);
        const info = await container_.inspect();
        return {
          status: info.State?.Status,
          running: Boolean(info.State?.Running),
          restartCount: info.RestartCount,
          startedAt: info.State?.StartedAt,
        };
      } catch { return undefined; }
    },
    async restart(container) {
      const container_ = (await get()).getContainer(container);
      await container_.restart({t: 10});
    },
    now: () => Date.now(),
  };
};

/**
 * Probe one declared service. A health check is only ever a GET to the configured URL plus a Docker inspect of the
 * configured container: the model chooses an id, never a host, port, path or command.
 */
export async function probeService(entry: ServiceEntry, runtime: ServicesRuntime, timeoutMs: number): Promise<ProbeResult> {
  const checkedAt = runtime.now();
  const container = entry.container ? await runtime.state(entry.container) : undefined;
  const containerDown = Boolean(entry.container) && (!container || container.running === false || container.status === 'exited' || container.status === 'dead');
  let http: {ok: boolean; status?: number} | undefined;
  let latencyMs: number | undefined;
  if (entry.url) {
    const began = runtime.now();
    http = await runtime.probe(entry.url, AbortSignal.timeout(timeoutMs));
    latencyMs = runtime.now() - began;
  }
  // Both signals matter: a static site can answer while its container is healthy, and a container can be "running"
  // while the app inside it has crashed. A missing container is only conclusive for a container-backed service.
  let health: Health;
  if (containerDown) health = 'down';
  else if (http && !http.ok) health = 'down';
  else if (http?.ok || container?.running) health = 'up';
  else health = 'unknown';

  const parts: string[] = [];
  if (entry.container) {
    if (!container) parts.push('the container is not there');
    else if (containerDown) parts.push('the container is not running');
    else parts.push('the container is running');
  }
  if (http) {
    if (!http.ok) parts.push(entry.url ? 'the page would not load' : 'the check failed');
    else if (http.status !== undefined) parts.push(`it answered (${http.status})`);
  }
  if (latencyMs !== undefined && health === 'up') parts.push(`in ${latencyMs < 1000 ? latencyMs + 'ms' : (latencyMs / 1000).toFixed(1) + 's'}`);

  return {
    id: entry.id, label: entry.label, health,
    detail: parts.join(', ') || 'no check is configured for it',
    ...(http?.status !== undefined ? {httpStatus: http.status} : {}),
    ...(container?.status ? {containerState: container.status} : {}),
    ...(latencyMs !== undefined ? {latencyMs} : {}),
    checkedAt,
  };
}

export async function probeAll(config: ServicesConfig, runtime: ServicesRuntime): Promise<ProbeResult[]> {
  return Promise.all(config.services.map(entry => probeService(entry, runtime, config.timeoutMs)));
}

/**
 * Restart, but only a service declared `restart: true`, only a container-backed one, and only when a fresh probe
 * says it is actually down. That ordering is the safety property: a healthy service is never bounced, and a model
 * cannot restart something it has not first been shown to be down.
 */
export async function restartService(config: ServicesConfig, id: string, runtime: ServicesRuntime, cooldowns: Map<string, number>): Promise<{ok: boolean; reason: string; probe?: ProbeResult}> {
  const entry = config.services.find(service => service.id === id);
  if (!entry) return {ok: false, reason: `There is no service called "${id}". Tell them which ones you actually have.`};
  if (!entry.restart) return {ok: false, reason: `${entry.label} is not set up to be restarted by you. Tell the owner it looks down.`};
  if (!entry.container) return {ok: false, reason: `${entry.label} has no container to restart. Tell the owner it looks down.`};
  const last = cooldowns.get(id) ?? 0;
  if (runtime.now() - last < config.cooldownMs) {
    const minutes = Math.ceil((config.cooldownMs - (runtime.now() - last)) / 60000);
    return {ok: false, reason: `${entry.label} was already restarted a moment ago. Say it is still coming back rather than restarting it again; try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`};
  }
  const before = await probeService(entry, runtime, config.timeoutMs);
  if (before.health !== 'down') return {ok: false, reason: `${entry.label} is up right now (${before.detail}), so there is nothing to restart. Tell them it is working.`, probe: before};
  await runtime.restart(entry.container);
  cooldowns.set(id, runtime.now());
  const after = await probeService(entry, runtime, config.timeoutMs);
  return {
    ok: true,
    reason: after.health === 'up'
      ? `Restarted ${entry.label} and it is answering again (${after.detail}).`
      : `Restarted ${entry.label}; it has not started answering yet (${after.detail}). It may take a minute.`,
    probe: after,
  };
}

export const servicesRuntime = (timeoutMs: number): ServicesRuntime => defaultRuntime(timeoutMs);

import { existsSync } from 'node:fs';
import Docker from 'dockerode';
import type { RouteContext, RouteHandler } from './types.js';
import { HttpError } from './types.js';
import { config } from '../config.js';
import { sandboxes, rootPolicy, sandboxNetwork } from '../sandbox.js';
import { redactCredentials } from '../credentials.js';

interface SandboxContainerView {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  owner: string;
  instance: string;
  quotaMode: string;
  created: number;
  isEgressGuard: boolean;
}

async function inspectDockerState(): Promise<{
  dockerAvailable: boolean;
  dockerError?: string;
  engineVersion?: string;
  driver?: string;
  containers: SandboxContainerView[];
}> {
  const socketPath = config.sandbox.socketPath || '/var/run/docker.sock';
  const fallbackSocket = '/var/run/docker.sock';
  const actualSocket = existsSync(socketPath) ? socketPath : existsSync(fallbackSocket) ? fallbackSocket : socketPath;
  const docker = new Docker({ socketPath: actualSocket, timeout: 3000 });
  try {
    const [ver, info, rawContainers] = await Promise.all([
      docker.version().catch(() => null),
      docker.info().catch(() => null),
      docker.listContainers({ all: true }).catch(() => []),
    ]);
    if (!ver && !info) {
      return {
        dockerAvailable: false,
        dockerError: `Docker daemon unreachable at ${actualSocket}`,
        containers: [],
      };
    }
    const instance = config.sandbox.instance || 'default';
    const relevant = rawContainers.filter((c) => {
      const labels = c.Labels || {};
      const names = (c.Names || []).join(' ');
      return (
        labels['kamakura.sandbox'] === instance ||
        labels['kamakura.egress'] === instance ||
        names.includes(`kamakura-${instance}`)
      );
    });
    const containers: SandboxContainerView[] = relevant.map((c) => {
      const labels = c.Labels || {};
      const name = (c.Names?.[0] || c.Id.slice(0, 12)).replace(/^\//, '');
      return {
        id: c.Id.slice(0, 12),
        name,
        image: c.Image,
        state: c.State || 'unknown',
        status: c.Status || '',
        owner: labels['kamakura.owner'] || 'system',
        instance: labels['kamakura.sandbox'] || labels['kamakura.egress'] || instance,
        quotaMode: labels['kamakura.quota'] || (config.sandbox.allowSoftQuota ? 'soft' : 'hard-ext4'),
        created: (c.Created || 0) * 1000,
        isEgressGuard: Boolean(labels['kamakura.egress'] || name.includes('egress')),
      };
    });
    return {
      dockerAvailable: true,
      engineVersion: ver?.Version || info?.ServerVersion || 'connected',
      driver: info?.Driver || 'overlay2',
      containers,
    };
  } catch (e) {
    return {
      dockerAvailable: false,
      dockerError: redactCredentials((e as Error).message || 'Docker daemon unavailable'),
      containers: [],
    };
  }
}

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  if (path !== '/api/sandbox' && !path.startsWith('/api/sandbox/')) return false;

  try {
    // GET /api/sandbox
    if (path === '/api/sandbox' && method === 'GET') {
      const cfg = deps.configManager.getConfig();
      const sbCfg = (cfg.sandbox as Record<string, unknown>) || {};
      const dockerState = await inspectDockerState();
      const rootPol = (() => {
        try {
          return rootPolicy();
        } catch {
          return { writable: true, size: undefined };
        }
      })();
      const allowedList = Array.isArray(sbCfg.allowed)
        ? (sbCfg.allowed as string[])
        : [...(config.sandbox.allowed ?? [])];
      const ownerAuthorized = allowedList.includes(deps.owner) || config.sandbox.allowed.has(deps.owner);

      reply(200, {
        owner: deps.owner,
        ownerAuthorized,
        allowedOwners: allowedList,
        docker: {
          available: dockerState.dockerAvailable,
          error: dockerState.dockerError,
          engineVersion: dockerState.engineVersion,
          storageDriver: dockerState.driver,
          socketPath: config.sandbox.socketPath,
          coreSocketPath: config.sandbox.coreSocketPath,
        },
        containers: dockerState.containers,
        resources: {
          image: sbCfg.image ?? config.sandbox.image,
          egressImage: sbCfg.egressImage ?? config.sandbox.egressImage,
          instance: sbCfg.instance ?? config.sandbox.instance,
          distro: sbCfg.distro ?? process.env.SANDBOX_DISTRO ?? 'ubuntu',
          cpus: sbCfg.cpus ?? config.sandbox.cpus,
          memory: sbCfg.memory ?? '3g',
          memoryBytes: config.sandbox.memory,
          disk: sbCfg.disk ?? '35G',
          diskBytes: config.sandbox.disk,
          pids: sbCfg.pids ?? config.sandbox.pids,
          idleSeconds: sbCfg.idleSeconds ?? Math.floor(config.sandbox.idleMs / 1000),
          stopIdleSeconds: sbCfg.stopIdleSeconds ?? Math.floor(config.sandbox.stopIdleMs / 1000),
          commandTimeoutSeconds: sbCfg.commandTimeoutSeconds ?? Math.floor(config.sandbox.commandMs / 1000),
          maxOutputBytes: sbCfg.maxOutputBytes ?? config.sandbox.maxOutput,
        },
        security: {
          networkName: sbCfg.networkName || sandboxNetwork(String(sbCfg.instance ?? config.sandbox.instance)).name,
          deniedIps: sbCfg.deniedIps ?? [],
          hostSshIp: sbCfg.hostSshIp ?? '',
          allowSoftQuota: Boolean(sbCfg.allowSoftQuota ?? config.sandbox.allowSoftQuota),
          rootfsSize: sbCfg.rootfsSize ?? rootPol.size ?? '',
          root: sbCfg.root ?? config.sandbox.root,
          rootView: sbCfg.rootView ?? config.sandbox.rootView ?? '',
          capDrop: ['ALL'],
          capAdd: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'SETGID', 'SETUID', 'SETPCAP', 'NET_BIND_SERVICE'],
          noNewPrivileges: true,
          isolatedEgressGuard: true,
        },
      });
      return true;
    }

    // PUT /api/sandbox/config
    if (path === '/api/sandbox/config' && (method === 'PUT' || method === 'PATCH' || method === 'POST')) {
      const body = await ctx.readJson();
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HttpError(400, 'Body must be a JSON object');
      }
      const res = deps.configManager.updateConfig({ sandbox: body });
      // Also update live in-memory allowed owners set if changed
      if (Array.isArray(body.allowed)) {
        config.sandbox.allowed.clear();
        for (const id of body.allowed) {
          if (typeof id === 'string' && id.trim()) config.sandbox.allowed.add(id.trim());
        }
      }
      reply(200, {
        ok: true,
        applied: res.applied,
        restartRequired: res.restartRequired,
        sandbox: (res.config as Record<string, unknown>).sandbox,
      });
      return true;
    }

    // POST /api/sandbox/actions
    if (path === '/api/sandbox/actions' && method === 'POST') {
      const body = await ctx.readJson();
      const action = typeof body?.action === 'string' ? body.action : '';
      const targetOwner = typeof body?.owner === 'string' && body.owner.trim() ? body.owner.trim() : deps.owner;

      if (action === 'authorize-owner') {
        const currentCfg = (deps.configManager.getConfig().sandbox as Record<string, unknown>) || {};
        const list = new Set<string>(Array.isArray(currentCfg.allowed) ? (currentCfg.allowed as string[]) : [...config.sandbox.allowed]);
        list.add(targetOwner);
        config.sandbox.allowed.add(targetOwner);
        deps.configManager.updateConfig({ sandbox: { allowed: [...list] } });
        reply(200, { ok: true, action, owner: targetOwner, allowedOwners: [...list] });
        return true;
      }

      if (action === 'revoke-owner') {
        const currentCfg = (deps.configManager.getConfig().sandbox as Record<string, unknown>) || {};
        const list = new Set<string>(Array.isArray(currentCfg.allowed) ? (currentCfg.allowed as string[]) : [...config.sandbox.allowed]);
        list.delete(targetOwner);
        config.sandbox.allowed.delete(targetOwner);
        deps.configManager.updateConfig({ sandbox: { allowed: [...list] } });
        reply(200, { ok: true, action, owner: targetOwner, allowedOwners: [...list] });
        return true;
      }

      if (action === 'cleanup') {
        try {
          await sandboxes.cleanup();
          reply(200, { ok: true, action, message: 'Idle sandbox cleanup pass completed' });
        } catch (e) {
          reply(200, {
            ok: false,
            action,
            message: redactCredentials((e as Error).message || 'Docker daemon not reachable for cleanup'),
          });
        }
        return true;
      }

      if (action === 'probe') {
        const state = await inspectDockerState();
        reply(200, {
          ok: state.dockerAvailable,
          action,
          dockerAvailable: state.dockerAvailable,
          engineVersion: state.engineVersion,
          storageDriver: state.driver,
          containerCount: state.containers.length,
          error: state.dockerError,
        });
        return true;
      }

      if (action === 'pause' || action === 'unpause' || action === 'stop' || action === 'start' || action === 'remove') {
        const instance = config.sandbox.instance || 'default';
        const containerName =
          typeof body?.container === 'string' && body.container.trim()
            ? body.container.trim()
            : `kamakura-${instance}-u${targetOwner}`;
        const socketPath = existsSync(config.sandbox.socketPath) ? config.sandbox.socketPath : '/var/run/docker.sock';
        const docker = new Docker({ socketPath, timeout: 5000 });
        try {
          const c = docker.getContainer(containerName);
          const info = await c.inspect();
          const labels = info?.Config?.Labels || {};
          const managed = labels['kamakura.sandbox'] === instance || labels['kamakura.egress'] === instance;
          if (!managed) {
            reply(403, { ok: false, action, container: containerName, error: 'Container is not a managed Kamakura sandbox' });
            return true;
          }
          if (action === 'pause') await c.pause();
          else if (action === 'unpause') await c.unpause();
          else if (action === 'stop') await c.stop();
          else if (action === 'start') await c.start();
          else if (action === 'remove') await c.remove({ force: true });
          reply(200, { ok: true, action, container: containerName });
        } catch (e) {
          reply(200, {
            ok: false,
            action,
            container: containerName,
            error: redactCredentials((e as Error).message || `Failed to ${action} container`),
          });
        }
        return true;
      }

      if (action === 'test-exec') {
        const command = typeof body?.command === 'string' && body.command.trim() ? body.command.trim() : 'uname -a && id && df -h /work';
        if (command.length > 1000) throw new HttpError(400, 'Test command must be <= 1000 chars');
        try {
          const result = await sandboxes.run(targetOwner, command);
          reply(200, {
            ok: result.exitCode === 0 && !result.timedOut,
            action,
            owner: targetOwner,
            command,
            exitCode: result.exitCode,
            timedOut: result.timedOut,
            output: redactCredentials(result.output),
            workspace: result.workspace,
            quota: result.quota,
          });
        } catch (e) {
          reply(200, {
            ok: false,
            action,
            owner: targetOwner,
            command,
            error: redactCredentials((e as Error).message || 'Sandbox execution unavailable'),
          });
        }
        return true;
      }

      throw new HttpError(400, `Unknown sandbox action: ${action}`);
    }

    return false;
  } catch (e) {
    if (e instanceof HttpError) {
      reply(e.status, { error: e.message });
      return true;
    }
    const any = e as any;
    if (typeof any?.statusCode === 'number') {
      reply(any.statusCode, { error: redactCredentials(String(any.message ?? 'Sandbox config error')) });
      return true;
    }
    throw e;
  }
};

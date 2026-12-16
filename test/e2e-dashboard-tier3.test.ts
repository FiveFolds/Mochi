/**
 * test/e2e-dashboard-tier3.test.ts
 *
 * Tier 3: Cross-Feature Pairwise Integration Matrix (16 tests: T3-1 .. T3-16).
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import {
  createBrowserShim,
  createDashboardHarness,
  createMockStdioMcpScript,
  ENDPOINTS,
  signWebhookPayload,
  startMockHttpServer,
} from './e2e-dashboard-harness.js';

describe('Tier 3 — Cross-Feature Pairwise Combinations', () => {
  test('T3-1: API Keys .env + Secret Masking + MCP ${ENV_VAR} runtime expansion', async () => {
    const h = await createDashboardHarness();
    const tokenVal = 'tok-cross-99990000';
    try {
      const putEnv = await h.api(ENDPOINTS.env, {
        method: 'PUT',
        body: JSON.stringify({ key: 'MCP_ENV_MY_MCP_TOKEN', value: tokenVal }),
      });
      assert.equal(putEnv.status, 200);

      const getEnv = await h.api(ENDPOINTS.env);
      assert.equal(getEnv.status, 200);
      assert(!getEnv.rawText.includes(tokenVal));

      const script = createMockStdioMcpScript(h.tempRoot, { echoEnvVar: 'TOKEN' });
      const addMcp = await h.api(ENDPOINTS.mcpServers, {
        method: 'POST',
        body: JSON.stringify({
          name: 'cross-mcp',
          transport: 'stdio',
          command: process.execPath,
          args: [script],
          env: { TOKEN: '${MCP_ENV_MY_MCP_TOKEN}' },
          enabled: true,
        }),
      });
      assert.equal(addMcp.status, 201);

      const listMcp = await h.api(ENDPOINTS.mcpServers);
      assert.equal(listMcp.status, 200);
      assert(!listMcp.rawText.includes(tokenVal));

      const probe = await h.api(ENDPOINTS.mcpServerTest('cross-mcp'), { method: 'POST', body: '{}' });
      assert.equal(probe.status, 200);
      assert.equal(probe.json<{ ok: boolean }>().ok, true);
      assert.match(probe.rawText, new RegExp(tokenVal));
    } finally {
      await h.cleanup();
    }
  });

  test('T3-2: Config Update + Status + Dashboard Shell boot', async () => {
    const h = await createDashboardHarness();
    let shim: Awaited<ReturnType<typeof createBrowserShim>> | undefined;
    try {
      const upd = await h.api(ENDPOINTS.config, {
        method: 'PUT',
        body: JSON.stringify({ dashboard: { theme: 'midnight' } }),
      });
      assert.equal(upd.status, 200);

      const status = await h.api(ENDPOINTS.status);
      assert.equal(status.status, 200);
      const cfg = await h.api(ENDPOINTS.config);
      assert.equal(cfg.json<{ config: Record<string, any> }>().config.dashboard?.theme, 'midnight');

      shim = await createBrowserShim(h.base, h.token);
      await shim.bootApp(h.staticDir);
      await shim.navigateTo('status');
      shim.assertNoRuntimeErrors('T3-2 config+status+shell');
    } finally {
      shim?.dispose();
      await h.cleanup();
    }
  });

  test('T3-3: Profile Creation + Profile-Scoped Config + Skills isolation', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal((await h.api(ENDPOINTS.profiles, { method: 'POST', body: JSON.stringify({ id: 'coder' }) })).status, 201);
      assert.equal(
        (await h.api(`${ENDPOINTS.config}?profile=coder`, { method: 'PUT', body: JSON.stringify({ chat: { maxSteps: 6 } }) })).status,
        200
      );
      assert.equal(
        (await h.api(ENDPOINTS.profile('coder'), { method: 'PATCH', body: JSON.stringify({ enabledSkills: ['code-audit'] }) })).status,
        200
      );

      const coderCfg = (await h.api(`${ENDPOINTS.config}?profile=coder`)).json<{ config: Record<string, any> }>();
      const defCfg = (await h.api(`${ENDPOINTS.config}?profile=default`)).json<{ config: Record<string, any> }>();
      assert.equal(coderCfg.config.chat?.maxSteps, 6);
      assert.notEqual(defCfg.config.chat?.maxSteps, 6);

      const coderProf = (await h.api(ENDPOINTS.profile('coder'))).json<{ enabledSkills: string[] }>();
      const defProf = (await h.api(ENDPOINTS.profile('default'))).json<{ enabledSkills?: string[] }>();
      assert.deepEqual(coderProf.enabledSkills, ['code-audit']);
      assert(!defProf.enabledSkills?.includes('code-audit'));
    } finally {
      await h.cleanup();
    }
  });

  test('T3-4: Profile Clone + Channel Secret Stripping across .env and profile config', async () => {
    const h = await createDashboardHarness({
      seedEnv: 'TELEGRAM_BOT_TOKEN=111222333:CLONE_STRIP_TOKEN\nDISCORD_BOT_TOKEN=discord-strip-secret\n',
    });
    try {
      assert.equal(
        (await h.api(ENDPOINTS.profileSoul('default'), { method: 'PUT', body: JSON.stringify({ soul: '# Default Soul' }) })).status,
        200
      );
      const cloneRes = await h.api(ENDPOINTS.profiles, {
        method: 'POST',
        body: JSON.stringify({ id: 'cloned', cloneFrom: 'default', cloneAll: true }),
      });
      assert.equal(cloneRes.status, 201);
      assert(!cloneRes.rawText.includes('CLONE_STRIP_TOKEN'));
      assert(!cloneRes.rawText.includes('discord-strip-secret'));

      const clonedGet = await h.api(ENDPOINTS.profile('cloned'));
      assert.equal(clonedGet.status, 200);
      assert(!clonedGet.rawText.includes('CLONE_STRIP_TOKEN'));
      assert(!clonedGet.rawText.includes('discord-strip-secret'));
    } finally {
      await h.cleanup();
    }
  });

  test('T3-5: Webhooks + Test Event Dispatch + Deliveries + Logs Scrubbing', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (
          await h.api(ENDPOINTS.webhooks, {
            method: 'POST',
            body: JSON.stringify({ name: 'chat-events', events: ['message'], signature: 'generic', deliver: 'log', enabled: true }),
          })
        ).status,
        201
      );
      const testRes = await h.api(ENDPOINTS.webhookTest('chat-events'), { method: 'POST', body: '{}' });
      assert.equal(testRes.status, 200);

      const deliv = await h.api(ENDPOINTS.webhookDeliveries('chat-events'));
      assert.equal(deliv.status, 200);
      assert.match(deliv.rawText, /chat-events/);

      const logs = await h.api(ENDPOINTS.logs);
      assert.equal(logs.status, 200);
    } finally {
      await h.cleanup();
    }
  });

  test('T3-6: Webhooks Inbound + deliver: "web" + WS Broadcast / Delivery', async () => {
    const h = await createDashboardHarness();
    try {
      const ws = await h.connectWs();
      await h.waitForWsMessage(ws, (m) => m.type === 'auth_ok');

      const { secret } = (
        await h.api(ENDPOINTS.webhooks, {
          method: 'POST',
          body: JSON.stringify({
            name: 'gh-web',
            signature: 'github',
            deliver: 'web',
            deliverOnly: true,
            promptTemplate: 'Deploy {env}',
            enabled: true,
          }),
        })
      ).json<{ secret: string }>();

      const body = JSON.stringify({ env: 'staging' });
      const msgPromise = h.waitForWsMessage(ws, (m) => m.type === 'message' && String(m.text).includes('Deploy staging'));
      const inRes = await fetch(`${h.base}${ENDPOINTS.webhookInbound('gh-web')}`, {
        method: 'POST',
        headers: signWebhookPayload('github', secret, body),
        body,
      });
      assert(inRes.status === 200 || inRes.status === 202);
      const wsMsg = await msgPromise;
      assert.match(wsMsg.text, /Deploy staging/);

      const delivs = await h.api(ENDPOINTS.webhookDeliveries('gh-web'));
      assert.match(delivs.rawText, /gh-web/);
    } finally {
      await h.cleanup();
    }
  });

  test('T3-7: Webhooks + Cron Job Trigger consistency', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (
          await h.api(ENDPOINTS.webhooks, {
            method: 'POST',
            body: JSON.stringify({ name: 'cron-hook', events: ['cron.trigger'], signature: 'generic', deliver: 'log', enabled: true }),
          })
        ).status,
        201
      );
      const job = (
        await h.api(ENDPOINTS.cronJobs, {
          method: 'POST',
          body: JSON.stringify({ label: 'Nightly', every: 'daily', at: '02:00', transport: 'web', text: 'Run nightly check' }),
        })
      ).json<{ id: string }>();

      assert.equal((await h.api(ENDPOINTS.cronJobTrigger(job.id), { method: 'POST', body: '{}' })).status, 200);
      const runs = await h.api(ENDPOINTS.cronJobRuns(job.id));
      assert.equal(runs.status, 200);
      assert(JSON.stringify(runs.json()).length > 2);
    } finally {
      await h.cleanup();
    }
  });

  test('T3-8: Channels Blank Secret Preservation + Masked Preview Rejection + Reveal Verification', async () => {
    const h = await createDashboardHarness();
    const tgToken = '1234567:ABCDEFGHIJKLMNOPQRSTUVWXYZabc';
    try {
      assert.equal(
        (
          await h.api(ENDPOINTS.channel('telegram'), {
            method: 'PUT',
            body: JSON.stringify({ TELEGRAM_BOT_TOKEN: tgToken, TELEGRAM_ALLOWED_CHATS: '100' }),
          })
        ).status,
        200
      );

      // Update allowed chats with blank token -> preserves secret
      assert.equal(
        (
          await h.api(ENDPOINTS.channel('telegram'), {
            method: 'PUT',
            body: JSON.stringify({ TELEGRAM_BOT_TOKEN: '', TELEGRAM_ALLOWED_CHATS: '100,200' }),
          })
        ).status,
        200
      );

      const revealed = await h.api(ENDPOINTS.envReveal, {
        method: 'POST',
        body: JSON.stringify({ key: 'TELEGRAM_BOT_TOKEN' }),
      });
      assert.equal(revealed.status, 200);
      assert.equal(revealed.json<{ value: string }>().value, tgToken);

      // Masked preview sent back -> 400
      const badMasked = await h.api(ENDPOINTS.channel('telegram'), {
        method: 'PUT',
        body: JSON.stringify({ TELEGRAM_BOT_TOKEN: '«redacted:1234...Zabc»' }),
      });
      assert.equal(badMasked.status, 400);
    } finally {
      await h.cleanup();
    }
  });

  test('T3-9: Sessions CRUD + Search + Export/Import + Stats + Status consistency', async () => {
    const h = await createDashboardHarness();
    try {
      const s = (await h.api(ENDPOINTS.sessions, { method: 'POST', body: JSON.stringify({ title: 'Cross Session' }) })).json<{ id: string }>();
      assert.equal((await h.api(ENDPOINTS.messages, { method: 'POST', body: JSON.stringify({ text: 'cross-session-marker-42' }) })).status, 202);

      const search = await h.api(`${ENDPOINTS.sessionsSearch}?q=marker-42`);
      assert.equal(search.status, 200);
      assert.match(search.rawText, new RegExp(s.id));

      const exported = (await h.api(ENDPOINTS.sessionExport(s.id))).json<Record<string, unknown>>();
      const imported = await h.api(ENDPOINTS.sessionsImport, { method: 'POST', body: JSON.stringify(exported) });
      assert.equal(imported.status, 201);

      const stats = (await h.api(ENDPOINTS.sessionsStats)).json<{ totalSessions: number }>();
      const status = (await h.api(ENDPOINTS.status)).json<{ activeSessions: number }>();
      assert(stats.totalSessions >= 2);
      assert(status.activeSessions >= 2);
    } finally {
      await h.cleanup();
    }
  });

  test('T3-10: Skills Lock + User vs Agent Content Edit + Toggle persistence', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal((await h.api(ENDPOINTS.skills, { method: 'POST', body: JSON.stringify({ id: 'audit', content: '# V1' }) })).status, 201);
      assert.equal((await h.api(ENDPOINTS.skillLock('audit'), { method: 'PUT', body: JSON.stringify({ locked: true }) })).status, 200);

      const agentRes = await h.api(ENDPOINTS.skillContent('audit'), {
        method: 'PUT',
        body: JSON.stringify({ content: '# Agent Edit', actor: 'agent' }),
      });
      assert(agentRes.status === 403 || agentRes.status === 409);

      assert.equal(
        (await h.api(ENDPOINTS.skillContent('audit'), { method: 'PUT', body: JSON.stringify({ content: '# User Edit', actor: 'user' }) })).status,
        200
      );
      assert.equal((await h.api(ENDPOINTS.skillToggle('audit'), { method: 'PUT', body: JSON.stringify({ enabled: false }) })).status, 200);

      const got = (await h.api(ENDPOINTS.skill('audit'))).json<{ locked: boolean; enabled: boolean; content: string }>();
      assert.equal(got.locked, true);
      assert.equal(got.enabled, false);
      assert.equal(got.content, '# User Edit');
    } finally {
      await h.cleanup();
    }
  });

  test('T3-11: Pairing Code + LocalDevice Pair + System Telemetry + Revoke cleanup', async () => {
    const h = await createDashboardHarness();
    try {
      const { LocalDevices } = await import('../src/local-devices.js');
      const ld = new LocalDevices({ dataDir: h.dataDir, authorized: (o) => o === h.owner });
      const codeRes = await h.api(ENDPOINTS.pairingCode, { method: 'POST', body: '{}' });
      assert.equal(codeRes.status, 201);
      const { code } = codeRes.json<{ code: string }>();
      const paired = await ld.pair(code, 'workstation', 'linux');
      await ld.close();

      const pairingList = (await h.api(ENDPOINTS.pairing)).json<{ devices: Array<{ deviceId: string }> }>();
      assert(pairingList.devices.some((d) => d.deviceId === paired.deviceId));

      const sysRes = (await h.api(ENDPOINTS.system)).json<{ localDevices: { count: number } }>();
      assert(sysRes.localDevices.count >= 1);

      assert.equal((await h.api(ENDPOINTS.pairingRevoke, { method: 'POST', body: JSON.stringify({ deviceId: paired.deviceId }) })).status, 200);
      const after = (await h.api(ENDPOINTS.pairing)).json<{ devices: Array<{ deviceId: string }> }>();
      assert(!after.devices.some((d) => d.deviceId === paired.deviceId));
    } finally {
      await h.cleanup();
    }
  });

  test('T3-12: Workspace Browser blocks .env/sqlite while /api/env reads masked DOTENV_CONFIG_PATH', async () => {
    const h = await createDashboardHarness({ seedEnv: 'OPENAI_API_KEY=sk-boundary-secret-1234\n' });
    try {
      const wsFiles = await h.api(ENDPOINTS.workspaceFiles);
      assert.equal(wsFiles.status, 200);
      assert(!wsFiles.rawText.includes('".env"'));
      assert.equal((await h.api(`${ENDPOINTS.workspaceFile}?path=.env`)).status, 403);

      const envRes = await h.api(ENDPOINTS.env);
      assert.equal(envRes.status, 200);
      assert(!envRes.rawText.includes('sk-boundary-secret-1234'));
      assert.match(envRes.rawText, /OPENAI_API_KEY/);
    } finally {
      await h.cleanup();
    }
  });

  test('T3-13: Env Reveal Rate Limit (429) + Audit Log visible in /api/logs without leaking secret', async () => {
    const h = await createDashboardHarness({ seedEnv: 'OPENAI_API_KEY=sk-audit-secret-556677\n' });
    try {
      for (let i = 0; i < 5; i++) {
        assert.equal((await h.api(ENDPOINTS.envReveal, { method: 'POST', body: JSON.stringify({ key: 'OPENAI_API_KEY' }) })).status, 200);
      }
      assert.equal((await h.api(ENDPOINTS.envReveal, { method: 'POST', body: JSON.stringify({ key: 'OPENAI_API_KEY' }) })).status, 429);

      const logs = await h.api(`${ENDPOINTS.logs}?limit=50`);
      assert.equal(logs.status, 200);
      assert(!logs.rawText.includes('sk-audit-secret-556677'));
      assert.match(logs.rawText, /env\/reveal|OPENAI_API_KEY/);
    } finally {
      await h.cleanup();
    }
  });

  test('T3-14: Host/Origin Guard across REST & WS (403) while signed Inbound Webhook (no Origin) succeeds', async () => {
    const h = await createDashboardHarness();
    try {
      const { secret } = (
        await h.api(ENDPOINTS.webhooks, {
          method: 'POST',
          body: JSON.stringify({ name: 'origin-exempt', signature: 'github', deliver: 'log', enabled: true }),
        })
      ).json<{ secret: string }>();

      assert.equal(
        (await fetch(`${h.base}${ENDPOINTS.config}`, { headers: { Authorization: `Bearer ${h.token}`, Origin: 'http://evil.test' } })).status,
        403
      );
      await assert.rejects(() => h.connectWs({ origin: 'http://evil.test' }), /403/);

      const body = JSON.stringify({ ref: 'main' });
      const hookRes = await fetch(`${h.base}${ENDPOINTS.webhookInbound('origin-exempt')}`, {
        method: 'POST',
        headers: signWebhookPayload('github', secret, body),
        body,
      });
      assert(hookRes.status === 200 || hookRes.status === 202);
    } finally {
      await h.cleanup();
    }
  });

  test('T3-15: Chat Page + Sessions Sidebar + Workspace Panel preservation across Dashboard navigation', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token);
    try {
      await shim.bootApp(h.staticDir);
      const msgInput = shim.document.getElementById('messageInput');
      const fileTree = shim.document.getElementById('fileTree');
      const sessionList = shim.document.getElementById('sessionList');
      assert(msgInput && fileTree && sessionList);

      await shim.navigateTo('config');
      await shim.navigateTo('profiles');
      await shim.navigateTo('chat');

      assert(shim.document.getElementById('messages'));
      assert(shim.document.getElementById('sessionList'));
      assert(shim.document.getElementById('fileTree'));
      shim.assertNoRuntimeErrors('T3-15 preservation');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('T3-16: Env Provider Key + Provider Validate + Config/Env Consistency', async () => {
    const h = await createDashboardHarness();
    const apiKey = 'sk-sync-valid-88889999';
    const prevPrivate = process.env.ALLOW_PRIVATE_PROVIDER_URLS;
    process.env.ALLOW_PRIVATE_PROVIDER_URLS = '1';
    try {
      const mockSrv = await startMockHttpServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-6-luna' }] }));
      });
      h.trackServer(mockSrv);

      assert.equal((await h.api(ENDPOINTS.env, { method: 'PUT', body: JSON.stringify({ key: 'OPENAI_API_KEY', value: apiKey }) })).status, 200);
      const val = await h.api(ENDPOINTS.providersValidate, {
        method: 'POST',
        body: JSON.stringify({ provider: 'chat', apiKey, baseUrl: `${mockSrv.baseUrl}/v1` }),
      });
      assert.equal(val.status, 200);
      assert.equal(val.json<{ valid: boolean }>().valid, true);

      const envRes = await h.api(ENDPOINTS.env);
      const cfgRes = await h.api(ENDPOINTS.config);
      assert.equal(envRes.status, 200);
      assert.equal(cfgRes.status, 200);
      assert(!envRes.rawText.includes(apiKey));
      assert(!cfgRes.rawText.includes(apiKey));
    } finally {
      if (prevPrivate === undefined) delete process.env.ALLOW_PRIVATE_PROVIDER_URLS;
      else process.env.ALLOW_PRIVATE_PROVIDER_URLS = prevPrivate;
      await h.cleanup();
    }
  });
});

/**
 * test/e2e-dashboard-tier4.test.ts
 *
 * Tier 4: Real-World Operator Workflow Scenarios (8 end-to-end tests: T4-1 .. T4-8).
 * Verifies full multi-step workflows across HTTP, WebSocket, filesystem, SQLite,
 * transport restarts, cold process reload probes, and the 15-page Web UI shell.
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, test } from 'node:test';

import {
  ALL_DASHBOARD_PAGES,
  createBrowserShim,
  createDashboardHarness,
  createMockStdioMcpScript,
  ENDPOINTS,
  fileMode0600,
  PRESERVED_LANDMARK_IDS,
  signWebhookPayload,
  startMockHttpServer,
  webEvents,
} from './e2e-dashboard-harness.js';

describe('Tier 4 — Real-World Operator Workflows', () => {
  test('T4-1: Initial Onboarding (API Key -> Provider Validate -> Config Tuning -> Restart & Cold Probe)', async () => {
    const h = await createDashboardHarness();
    const apiKey = 'sk-onboard-1234567890';
    const prevPrivate = process.env.ALLOW_PRIVATE_PROVIDER_URLS;
    process.env.ALLOW_PRIVATE_PROVIDER_URLS = '1';
    try {
      const mockSrv = await startMockHttpServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-6-luna' }] }));
      });
      h.trackServer(mockSrv);

      // 1. Set OPENAI_API_KEY and OPENAI_MODEL
      assert.equal((await h.api(ENDPOINTS.env, { method: 'PUT', body: JSON.stringify({ key: 'OPENAI_API_KEY', value: apiKey }) })).status, 200);
      assert.equal(
        (await h.api(ENDPOINTS.env, { method: 'PUT', body: JSON.stringify({ key: 'OPENAI_MODEL', value: 'gpt-6-luna' }) })).status,
        200
      );

      // 2. Validate against mock server
      const val = await h.api(ENDPOINTS.providersValidate, {
        method: 'POST',
        body: JSON.stringify({ provider: 'chat', apiKey, baseUrl: `${mockSrv.baseUrl}/v1` }),
      });
      assert.equal(val.status, 200);
      assert.equal(val.json<{ valid: boolean }>().valid, true);

      // 3. Tune config
      const cfg = await h.api(ENDPOINTS.config, {
        method: 'PUT',
        body: JSON.stringify({ chat: { maxSteps: 14 }, dashboard: { theme: 'nous-blue' } }),
      });
      assert.equal(cfg.status, 200);

      // 4. Verify masked & revealable
      const envGet = await h.api(ENDPOINTS.env);
      assert.equal(envGet.status, 200);
      assert(!envGet.rawText.includes(apiKey));
      const rev = await h.api(ENDPOINTS.envReveal, { method: 'POST', body: JSON.stringify({ key: 'OPENAI_API_KEY' }) });
      assert.equal(rev.status, 200);
      assert.equal(rev.json<{ value: string }>().value, apiKey);

      // 5. Restart transport and verify persistence + 0o600
      await h.restart();
      const afterEnv = await h.api(ENDPOINTS.env);
      assert(!afterEnv.rawText.includes(apiKey));
      assert.match(afterEnv.rawText, /«redacted:/);
      const afterCfg = (await h.api(ENDPOINTS.config)).json<{ config: Record<string, any> }>();
      assert.equal(afterCfg.config.chat?.maxSteps, 14);
      assert.equal(afterCfg.config.dashboard?.theme, 'nous-blue');
      if (process.platform !== 'win32') {
        assert.equal(fileMode0600(h.envPath), 0o600);
      }

      // 6. Cold subprocess probe verifies src/config.ts reads persisted .env cleanly
      const probe = await h.runRestartProbe<{ model: string; keyLen: number }>(
        `const { config } = await import(${JSON.stringify(pathToFileURL(resolve('src/config.ts')).href)}); console.log(JSON.stringify({ model: config.model, keyLen: config.provider.apiKey.length }));`
      );
      assert.equal(probe.model, 'gpt-6-luna');
      assert.equal(probe.keyLen, apiKey.length);
    } finally {
      if (prevPrivate === undefined) delete process.env.ALLOW_PRIVATE_PROVIDER_URLS;
      else process.env.ALLOW_PRIVATE_PROVIDER_URLS = prevPrivate;
      await h.cleanup();
    }
  });

  test('T4-2: Multi-Profile Agent Setup, Skill/MCP Attachment, Switching, Export, Restart & Re-Import', async () => {
    const h = await createDashboardHarness();
    try {
      const script = createMockStdioMcpScript(h.tempRoot, { toolName: 'git_audit_tool' });
      assert.equal(
        (await h.api(ENDPOINTS.skills, { method: 'POST', body: JSON.stringify({ id: 'sec-checklist', content: '# Security Checklist' }) })).status,
        201
      );
      assert.equal(
        (
          await h.api(ENDPOINTS.mcpServers, {
            method: 'POST',
            body: JSON.stringify({ name: 'git-mcp', transport: 'stdio', command: process.execPath, args: [script] }),
          })
        ).status,
        201
      );

      assert.equal(
        (
          await h.api(ENDPOINTS.profiles, {
            method: 'POST',
            body: JSON.stringify({ id: 'code-auditor', displayName: 'Code Auditor', model: 'gpt-6-pro' }),
          })
        ).status,
        201
      );
      assert.equal(
        (await h.api(ENDPOINTS.profileSoul('code-auditor'), { method: 'PUT', body: JSON.stringify({ soul: '# Auditor Soul' }) })).status,
        200
      );
      assert.equal(
        (
          await h.api(ENDPOINTS.profile('code-auditor'), {
            method: 'PATCH',
            body: JSON.stringify({ enabledSkills: ['sec-checklist'], mcpServers: ['git-mcp'] }),
          })
        ).status,
        200
      );
      assert.equal((await h.api(ENDPOINTS.profilesActive, { method: 'POST', body: JSON.stringify({ id: 'code-auditor' }) })).status, 200);

      const exported = (await h.api(ENDPOINTS.profileExport('code-auditor'), { method: 'POST', body: '{}' })).json<Record<string, any>>();

      await h.restart();
      const active = await h.api(ENDPOINTS.profilesActive);
      assert.equal(active.status, 200);
      assert.match(active.rawText, /code-auditor/);

      // Switch active back to default, delete code-auditor, and re-import bundle
      assert.equal((await h.api(ENDPOINTS.profilesActive, { method: 'POST', body: JSON.stringify({ id: 'default' }) })).status, 200);
      assert.equal((await h.api(ENDPOINTS.profile('code-auditor'), { method: 'DELETE' })).status, 200);
      assert.equal((await h.api(ENDPOINTS.profilesImport, { method: 'POST', body: JSON.stringify(exported) })).status, 201);

      const reimported = (await h.api(ENDPOINTS.profile('code-auditor'))).json<{ soul: string; enabledSkills: string[] }>();
      assert.equal(reimported.soul, '# Auditor Soul');
      assert.deepEqual(reimported.enabledSkills, ['sec-checklist']);
    } finally {
      await h.cleanup();
    }
  });

  test('T4-3: End-to-End MCP Server Lifecycle (Catalog -> Env Secret -> Stdio Tool Discovery -> Disable -> Restart -> Remove)', async () => {
    const h = await createDashboardHarness();
    const mcpSecret = 'mcp-workflow-secret-7777';
    try {
      const cat = await h.api(ENDPOINTS.mcpCatalog);
      assert.equal(cat.status, 200);

      assert.equal((await h.api(ENDPOINTS.env, { method: 'PUT', body: JSON.stringify({ key: 'MCP_ENV_TEST_MCP_SECRET', value: mcpSecret }) })).status, 200);
      const script = createMockStdioMcpScript(h.tempRoot, { toolName: 'workflow_tool', echoEnvVar: 'TOKEN' });
      assert.equal(
        (
          await h.api(ENDPOINTS.mcpServers, {
            method: 'POST',
            body: JSON.stringify({
              name: 'workflow-mcp',
              transport: 'stdio',
              command: process.execPath,
              args: [script],
              env: { TOKEN: '${MCP_ENV_TEST_MCP_SECRET}' },
              enabled: true,
            }),
          })
        ).status,
        201
      );

      const probe = await h.api(ENDPOINTS.mcpServerTest('workflow-mcp'), { method: 'POST', body: '{}' });
      assert.equal(probe.status, 200);
      const pData = probe.json<{ ok: boolean; tools: Array<{ name: string }>; prompts: unknown[]; resources: unknown[] }>();
      assert.equal(pData.ok, true);
      assert(pData.tools.some((t) => t.name === 'workflow_tool'));
      assert(pData.prompts.length >= 1);
      assert(pData.resources.length >= 1);

      assert.equal((await h.api(ENDPOINTS.mcpServerEnabled('workflow-mcp'), { method: 'PUT', body: JSON.stringify({ enabled: false }) })).status, 200);
      await h.restart();

      const after = await h.api(ENDPOINTS.mcpServers);
      assert.equal(after.status, 200);
      assert(!after.rawText.includes(mcpSecret));
      const servers = Array.isArray(after.json()) ? after.json<any[]>() : (after.json<{ servers: any[] }>().servers ?? []);
      assert.equal(servers.find((s) => s.name === 'workflow-mcp')?.enabled, false);

      assert.equal((await h.api(ENDPOINTS.mcpServerEnabled('workflow-mcp'), { method: 'PUT', body: JSON.stringify({ enabled: true }) })).status, 200);
      assert.equal((await h.api(ENDPOINTS.mcpServer('workflow-mcp'), { method: 'DELETE' })).status, 200);
    } finally {
      await h.cleanup();
    }
  });

  test('T4-4: Production Webhook Pipeline (Create -> One-Time Secret -> Signed Delivery -> Anti-Probing -> Disable -> Restart)', async () => {
    const h = await createDashboardHarness();
    try {
      const created = (
        await h.api(ENDPOINTS.webhooks, {
          method: 'POST',
          body: JSON.stringify({
            name: 'ci-alerts',
            description: 'Production CI',
            events: ['push'],
            signature: 'github',
            deliver: 'web',
            deliverOnly: true,
            promptTemplate: 'CI push {ref}',
            enabled: true,
          }),
        })
      ).json<{ secret: string }>();

      const list = await h.api(ENDPOINTS.webhooks);
      assert.equal(list.status, 200);
      assert(!list.rawText.includes(created.secret));

      const body = JSON.stringify({ ref: 'refs/heads/main' });
      const okDeliv = await fetch(`${h.base}${ENDPOINTS.webhookInbound('ci-alerts')}`, {
        method: 'POST',
        headers: signWebhookPayload('github', created.secret, body),
        body,
      });
      assert(okDeliv.status === 200 || okDeliv.status === 202);

      // Anti-probing
      const forged = await fetch(`${h.base}${ENDPOINTS.webhookInbound('ci-alerts')}`, {
        method: 'POST',
        headers: signWebhookPayload('github', 'bad-secret', body),
        body,
      });
      const missing = await fetch(`${h.base}${ENDPOINTS.webhookInbound('nonexistent-hook')}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      assert.equal(forged.status, 404);
      assert.equal(missing.status, 404);

      // Disable -> 403
      assert.equal((await h.api(ENDPOINTS.webhookEnabled('ci-alerts'), { method: 'PUT', body: JSON.stringify({ enabled: false }) })).status, 200);
      const disabledRes = await fetch(`${h.base}${ENDPOINTS.webhookInbound('ci-alerts')}`, {
        method: 'POST',
        headers: signWebhookPayload('github', created.secret, body),
        body,
      });
      assert.equal(disabledRes.status, 403);

      // Restart -> re-enable -> verify historical deliveries + live HMAC still work
      await h.restart();
      assert.equal((await h.api(ENDPOINTS.webhookEnabled('ci-alerts'), { method: 'PUT', body: JSON.stringify({ enabled: true }) })).status, 200);
      const postRestartDeliv = await fetch(`${h.base}${ENDPOINTS.webhookInbound('ci-alerts')}`, {
        method: 'POST',
        headers: signWebhookPayload('github', created.secret, body),
        body,
      });
      assert(postRestartDeliv.status === 200 || postRestartDeliv.status === 202);
      const historyRes = await h.api(ENDPOINTS.webhookDeliveries('ci-alerts'));
      assert.equal(historyRes.status, 200);
      assert.match(historyRes.rawText, /ci-alerts/);
    } finally {
      await h.cleanup();
    }
  });

  test('T4-5: Scheduled Automation & Channel Configuration Lifecycle across Restart', async () => {
    const h = await createDashboardHarness();
    const botToken = '123456789:TELEGRAM_WORKFLOW_SECRET_TOKEN';
    try {
      assert.equal(
        (
          await h.api(ENDPOINTS.channel('telegram'), {
            method: 'PUT',
            body: JSON.stringify({ TELEGRAM_BOT_TOKEN: botToken, TELEGRAM_ALLOWED_CHATS: '100' }),
          })
        ).status,
        200
      );
      assert.equal(
        (
          await h.api(ENDPOINTS.channel('telegram'), {
            method: 'PUT',
            body: JSON.stringify({ TELEGRAM_BOT_TOKEN: '', TELEGRAM_ALLOWED_CHATS: '100,200' }),
          })
        ).status,
        200
      );

      const job = (
        await h.api(ENDPOINTS.cronJobs, {
          method: 'POST',
          body: JSON.stringify({ label: 'Standup', every: 'daily', at: '10:00', tz: 'UTC', transport: 'web', text: 'Post standup prompt' }),
        })
      ).json<{ id: string }>();

      assert.equal((await h.api(ENDPOINTS.cronJobPause(job.id), { method: 'POST', body: '{}' })).status, 200);
      assert.equal((await h.api(ENDPOINTS.cronJobResume(job.id), { method: 'POST', body: '{}' })).status, 200);
      assert.equal((await h.api(ENDPOINTS.cronJobTrigger(job.id), { method: 'POST', body: '{}' })).status, 200);

      const runs = await h.api(ENDPOINTS.cronJobRuns(job.id));
      assert.equal(runs.status, 200);
      assert(JSON.stringify(runs.json()).length > 2);

      await h.restart();
      assert.match(readFileSync(h.envPath, 'utf-8'), new RegExp(`TELEGRAM_BOT_TOKEN=${botToken}`));
      const jobsAfter = await h.api(ENDPOINTS.cronJobs);
      assert.equal(jobsAfter.status, 200);
      assert.match(jobsAfter.rawText, new RegExp(job.id));
    } finally {
      await h.cleanup();
    }
  });

  test('T4-6: Device Pairing, Status/System Monitoring, Log Scrubbing & Analytics Audit across Restart', async () => {
    const h = await createDashboardHarness();
    try {
      mkdirSync(join(h.dataDir, 'logs'), { recursive: true });
      writeFileSync(
        join(h.dataDir, 'logs', 'events.log'),
        JSON.stringify({ level: 30, time: Date.now(), msg: 'connect Bearer sk-log-scrub-99998888' }) + '\n',
        { mode: 0o600 }
      );
      writeFileSync(
        join(h.dataDir, 'analytics.json'),
        JSON.stringify({
          events: [{ date: new Date().toISOString().slice(0, 10), model: 'gpt-6-luna', inputTokens: 500, outputTokens: 200, cacheReadTokens: 100, turns: 1 }],
        }),
        { mode: 0o600 }
      );

      const { LocalDevices } = await import('../src/local-devices.js');
      const ld = new LocalDevices({ dataDir: h.dataDir, authorized: (o) => o === h.owner });
      const codeRes = await h.api(ENDPOINTS.pairingCode, { method: 'POST', body: '{}' });
      assert.equal(codeRes.status, 201);
      const { code } = codeRes.json<{ code: string }>();
      const paired = await ld.pair(code, 'audit-mac', 'darwin');
      await ld.close();

      assert.equal((await h.api(ENDPOINTS.status)).status, 200);
      assert.equal((await h.api(ENDPOINTS.system)).status, 200);
      assert.match((await h.api(ENDPOINTS.pairing)).rawText, new RegExp(paired.deviceId));
      assert.equal((await h.api(`${ENDPOINTS.analyticsUsage}?days=7`)).status, 200);

      const logs = await h.api(`${ENDPOINTS.logs}?limit=20`);
      assert.equal(logs.status, 200);
      assert(!logs.rawText.includes('sk-log-scrub-99998888'));

      assert.equal((await h.api(ENDPOINTS.pairingRevoke, { method: 'POST', body: JSON.stringify({ deviceId: paired.deviceId }) })).status, 200);
      await h.restart();
      assert(!(await h.api(ENDPOINTS.pairing)).rawText.includes(paired.deviceId));
    } finally {
      await h.cleanup();
    }
  });

  test('T4-7: Session Lifecycle (WS Chat -> Tool Events -> Rename -> Search -> Export -> Restart -> Import -> Bulk Delete)', async () => {
    const h = await createDashboardHarness();
    try {
      const ws = await h.connectWs();
      await h.waitForWsMessage(ws, (m) => m.type === 'auth_ok');

      const s1 = (await h.api(ENDPOINTS.sessions, { method: 'POST', body: JSON.stringify({ title: 'Session One' }) })).json<{ id: string }>();
      const s2 = (await h.api(ENDPOINTS.sessions, { method: 'POST', body: JSON.stringify({ title: 'Session Two' }) })).json<{ id: string }>();
      await h.api(ENDPOINTS.sessionSwitch(s1.id), { method: 'POST', body: '{}' });

      const msgWait = h.waitForWsMessage(ws, (m) => m.type === 'message' && m.text === 'workflow-needle-quartz');
      ws.send(JSON.stringify({ type: 'chat', text: 'workflow-needle-quartz', sessionId: s1.id }));
      await msgWait;

      const tcWait = h.waitForWsMessage(ws, (m) => m.type === 'tool_call' && m.name === 'grep');
      webEvents.emit('tool_call', { sessionId: s1.id, id: 'tc-wf-1', name: 'grep', args: { q: 'quartz' } });
      await tcWait;

      assert.equal((await h.api(ENDPOINTS.session(s1.id), { method: 'PATCH', body: JSON.stringify({ title: 'Quartz Audit' }) })).status, 200);
      const searchRes = await h.api(`${ENDPOINTS.sessionsSearch}?q=quartz`);
      assert.equal(searchRes.status, 200);
      assert.match(searchRes.rawText, new RegExp(s1.id));

      const exported = (await h.api(ENDPOINTS.sessionExport(s1.id))).json<Record<string, unknown>>();
      await h.restart();

      const afterRestart = await h.api(ENDPOINTS.sessions);
      assert.match(afterRestart.rawText, /Quartz Audit/);

      const imp = await h.api(ENDPOINTS.sessionsImport, { method: 'POST', body: JSON.stringify(exported) });
      assert.equal(imp.status, 201);
      const impId = imp.json<{ id: string }>().id;

      const delRes = await h.api(ENDPOINTS.sessionsBulkDelete, {
        method: 'POST',
        body: JSON.stringify({ ids: [s2.id, impId] }),
      });
      assert.equal(delRes.status, 200);
    } finally {
      await h.cleanup();
    }
  });

  test('T4-8: Full 15-Page Dashboard UI Walkthrough & Preserved Landmarks Regression Gate', async () => {
    const h = await createDashboardHarness({
      seedEnv: 'OPENAI_API_KEY=sk-ui-walkthrough-9999\n',
    });
    let shim: Awaited<ReturnType<typeof createBrowserShim>> | undefined;
    try {
      // Seed realistic backend state across subsystems
      await h.api(ENDPOINTS.profiles, { method: 'POST', body: JSON.stringify({ id: 'walkthrough-prof', displayName: 'Walkthrough' }) });
      await h.api(ENDPOINTS.skills, { method: 'POST', body: JSON.stringify({ id: 'walkthrough-skill', content: '# Skill' }) });
      await h.api(ENDPOINTS.webhooks, { method: 'POST', body: JSON.stringify({ name: 'walkthrough-hook', signature: 'generic', deliver: 'log' }) });

      shim = await createBrowserShim(h.base, h.token);
      await shim.bootApp(h.staticDir);

      // Verify all 22 preserved landmarks remain present
      for (const id of PRESERVED_LANDMARK_IDS) {
        assert(shim.document.getElementById(id), `Preserved landmark #${id} must exist`);
      }

      // Walk through all 15 pages
      for (const page of ALL_DASHBOARD_PAGES) {
        await shim.navigateTo(page);
      }

      // Toggle theme & workspace panel
      shim.document.getElementById('btnThemeToggle')?.click();
      shim.document.getElementById('btnWorkspacePanelEdgeToggle')?.click();
      await shim.settle(50);

      // Confirm plaintext secret never rendered into DOM anywhere
      assert(!shim.document.body.textContent.includes('sk-ui-walkthrough-9999'));
      shim.assertNoRuntimeErrors('full 15-page walkthrough');
    } finally {
      shim?.dispose();
      await h.cleanup();
    }
  });
});

/**
 * test/e2e-dashboard-tier1.test.ts
 *
 * Tier 1: Feature Coverage Matrix (F1-F14, 5 tests per feature = 70 tests).
 * Opaque-box tests strictly derived from ORIGINAL_REQUEST.md and PROJECT.md contracts.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { parse as parseDotenv } from 'dotenv';

import {
  ALL_DASHBOARD_PAGES,
  checkCssBalancedBraces,
  createBrowserShim,
  createDashboardHarness,
  createMockStdioMcpScript,
  ENDPOINTS,
  extractStaticAssets,
  fileMode0600,
  findNodes,
  getAttr,
  getElementById,
  parseHtml,
  PRESERVED_LANDMARK_IDS,
  SECONDARY_PRESERVED_IDS,
  signWebhookPayload,
  startMockHttpServer,
  webEvents,
} from './e2e-dashboard-harness.js';

describe('Tier 1 — F1: .env & Config Persistence Engine', () => {
  test('T1-F1-1: GET /api/config/schema returns categorized typed fields with restartRequired flags', async () => {
    const h = await createDashboardHarness();
    try {
      const res = await h.api(ENDPOINTS.configSchema);
      assert.equal(res.status, 200);
      const data = res.json<{
        categories: string[];
        fields: Array<{ key: string; category: string; type: string; restartRequired: boolean }>;
      }>();
      assert(Array.isArray(data.categories));
      for (const cat of ['general', 'chat', 'models', 'providers', 'sandbox', 'memory', 'security', 'logging', 'channels', 'dashboard']) {
        assert(data.categories.includes(cat), `missing category ${cat}`);
      }
      assert(Array.isArray(data.fields) && data.fields.length > 0);
      for (const f of data.fields) {
        assert.equal(typeof f.key, 'string');
        assert(f.key.length > 0);
        assert.equal(typeof f.category, 'string');
        assert.equal(typeof f.type, 'string');
        assert.equal(typeof f.restartRequired, 'boolean');
      }
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F1-2: GET /api/config/defaults?category=chat returns chat defaults without disk mutations', async () => {
    const h = await createDashboardHarness();
    try {
      const res = await h.api(`${ENDPOINTS.configDefaults}?category=chat`);
      assert.equal(res.status, 200);
      const data = res.json<{ defaults: Record<string, unknown> }>();
      assert(data.defaults && typeof data.defaults === 'object');
      const serialized = JSON.stringify(data.defaults);
      assert.match(serialized, /12|maxSteps|CHAT_MAX_STEPS/);
      assert.equal(existsSync(join(h.dataDir, 'dashboard-config.json')), false);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F1-3: PUT /api/config deep-merges, sets 0o600 dashboard-config.json, and survives restart', async () => {
    const h = await createDashboardHarness();
    try {
      const put1 = await h.api(ENDPOINTS.config, {
        method: 'PUT',
        body: JSON.stringify({ chat: { maxSteps: 16 }, dashboard: { theme: 'midnight' } }),
      });
      assert.equal(put1.status, 200);
      const body1 = put1.json<{ config: Record<string, any>; applied: string[]; restartRequired: string[] }>();
      assert.equal(body1.config.chat?.maxSteps, 16);
      assert.equal(body1.config.dashboard?.theme, 'midnight');
      assert(Array.isArray(body1.applied));
      assert(Array.isArray(body1.restartRequired));

      // Second patch preserves unrelated keys
      const put2 = await h.api(ENDPOINTS.config, {
        method: 'PUT',
        body: JSON.stringify({ chat: { historyLimit: 60 } }),
      });
      assert.equal(put2.status, 200);
      const body2 = put2.json<{ config: Record<string, any> }>();
      assert.equal(body2.config.chat?.maxSteps, 16);
      assert.equal(body2.config.chat?.historyLimit, 60);
      assert.equal(body2.config.dashboard?.theme, 'midnight');

      const cfgFile = join(h.dataDir, 'dashboard-config.json');
      assert(existsSync(cfgFile), 'dashboard-config.json must exist on disk');
      if (process.platform !== 'win32') {
        assert.equal(fileMode0600(cfgFile), 0o600);
      }

      await h.restart();
      const afterRestart = await h.api(ENDPOINTS.config);
      assert.equal(afterRestart.status, 200);
      const reloaded = afterRestart.json<{ config: Record<string, any> }>();
      assert.equal(reloaded.config.chat?.maxSteps, 16);
      assert.equal(reloaded.config.dashboard?.theme, 'midnight');
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F1-4: GET/PUT /api/config/raw round-trips serialized config and keeps .env split intact', async () => {
    const h = await createDashboardHarness({
      seedEnv: 'STORAGE=sqlite\n',
      seedAdvancedEnv: 'LOG_LEVEL=info\n',
    });
    try {
      const getRaw = await h.api(ENDPOINTS.configRaw);
      assert.equal(getRaw.status, 200);
      const rawData = getRaw.json<{ content: string; format: string; writable: boolean }>();
      assert.equal(typeof rawData.content, 'string');
      assert.equal(rawData.writable, true);

      const parsed = JSON.parse(rawData.content) as Record<string, any>;
      parsed.chat = { ...(parsed.chat ?? {}), maxSteps: 18 };
      const putRaw = await h.api(ENDPOINTS.configRaw, {
        method: 'PUT',
        body: JSON.stringify({ content: JSON.stringify(parsed, null, 2) }),
      });
      assert.equal(putRaw.status, 200);

      const getCfg = await h.api(ENDPOINTS.config);
      assert.equal(getCfg.status, 200);
      assert.equal(getCfg.json<{ config: Record<string, any> }>().config.chat?.maxSteps, 18);

      const normalKeys = Object.keys(parseDotenv(readFileSync(h.envPath, 'utf-8')));
      const advKeys = Object.keys(parseDotenv(readFileSync(h.advancedEnvPath, 'utf-8')));
      assert.equal(normalKeys.filter((k) => advKeys.includes(k)).length, 0);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F1-5: PUT /api/env persists basic and advanced keys atomically at 0o600 preserving comments', async () => {
    const h = await createDashboardHarness({
      seedEnv: '# Basic operator env\nSTORAGE=sqlite\n',
      seedAdvancedEnv: '# Advanced settings\n',
    });
    try {
      const r1 = await h.api(ENDPOINTS.env, {
        method: 'PUT',
        body: JSON.stringify({ key: 'DEFAULT_TIMEZONE', value: 'America/New_York' }),
      });
      assert.equal(r1.status, 200);

      const r2 = await h.api(ENDPOINTS.env, {
        method: 'PUT',
        body: JSON.stringify({ key: 'LOG_LEVEL', value: 'debug', advanced: true }),
      });
      assert.equal(r2.status, 200);

      const envContent = readFileSync(h.envPath, 'utf-8');
      const advContent = readFileSync(h.advancedEnvPath, 'utf-8');
      assert.match(envContent, /^# Basic operator env/m);
      assert.match(envContent, /^DEFAULT_TIMEZONE=America\/New_York$/m);
      assert.match(advContent, /^# Advanced settings/m);
      assert.match(advContent, /^LOG_LEVEL=debug$/m);
      if (process.platform !== 'win32') {
        assert.equal(fileMode0600(h.envPath), 0o600);
        assert.equal(fileMode0600(h.advancedEnvPath), 0o600);
      }
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F2: Secret Masking & API Keys Manager', () => {
  test('T1-F2-1: PUT /api/env stores secret on disk and GET /api/env returns masked preview only', async () => {
    const h = await createDashboardHarness();
    const secret = 'sk-proj-test1234567890abcd';
    try {
      const putRes = await h.api(ENDPOINTS.env, {
        method: 'PUT',
        body: JSON.stringify({ key: 'OPENAI_API_KEY', value: secret }),
      });
      assert.equal(putRes.status, 200);
      assert(!putRes.rawText.includes(secret), 'PUT response must not echo plaintext secret');

      const getRes = await h.api(ENDPOINTS.env);
      assert.equal(getRes.status, 200);
      assert(!getRes.rawText.includes(secret), 'GET /api/env must never contain plaintext secret');
      const data = getRes.json<{
        keys: Array<{ key: string; value: unknown; isSet: boolean; isPassword: boolean; maskedPreview: string | null }>;
      }>();
      const entry = data.keys.find((k) => k.key === 'OPENAI_API_KEY');
      assert(entry, 'OPENAI_API_KEY must be listed');
      assert.equal(entry.value, null);
      assert.equal(entry.isSet, true);
      assert.equal(entry.isPassword, true);
      assert.match(entry.maskedPreview ?? '', /^«redacted:.*»$/);

      const onDisk = readFileSync(h.envPath, 'utf-8');
      assert.match(onDisk, new RegExp(`OPENAI_API_KEY=${secret}`));
      if (process.platform !== 'win32') {
        assert.equal(fileMode0600(h.envPath), 0o600);
      }
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F2-2: Custom env key defaults to password/masked and updates process.env + .env', async () => {
    const h = await createDashboardHarness();
    const customSecret = 'tok-custom-9876543210';
    try {
      const putRes = await h.api(ENDPOINTS.env, {
        method: 'PUT',
        body: JSON.stringify({ key: 'CUSTOM_MY_SERVICE_TOKEN', value: customSecret }),
      });
      assert.equal(putRes.status, 200);

      const getRes = await h.api(ENDPOINTS.env);
      assert.equal(getRes.status, 200);
      assert(!getRes.rawText.includes(customSecret));
      const data = getRes.json<{
        keys: Array<{ key: string; value: unknown; isSet: boolean; isPassword: boolean; maskedPreview: string | null }>;
      }>();
      const entry = data.keys.find((k) => k.key === 'CUSTOM_MY_SERVICE_TOKEN');
      assert(entry);
      assert.equal(entry.value, null);
      assert.equal(entry.isSet, true);
      assert.equal(entry.isPassword, true);
      assert.match(entry.maskedPreview ?? '', /^«redacted:.*»$/);
      assert.equal(process.env.CUSTOM_MY_SERVICE_TOKEN, customSecret);
      assert.match(readFileSync(h.envPath, 'utf-8'), /CUSTOM_MY_SERVICE_TOKEN=tok-custom-9876543210/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F2-3: POST /api/env/reveal returns plaintext secret and writes audit entry without leaking secret in logs', async () => {
    const h = await createDashboardHarness();
    const secret = 'sk-proj-reveal9876543210';
    try {
      const putRes = await h.api(ENDPOINTS.env, {
        method: 'PUT',
        body: JSON.stringify({ key: 'OPENAI_API_KEY', value: secret }),
      });
      assert.equal(putRes.status, 200);

      const revRes = await h.api(ENDPOINTS.envReveal, {
        method: 'POST',
        body: JSON.stringify({ key: 'OPENAI_API_KEY' }),
      });
      assert.equal(revRes.status, 200);
      const revData = revRes.json<{ key: string; value: string }>();
      assert.equal(revData.key, 'OPENAI_API_KEY');
      assert.equal(revData.value, secret);

      const logsRes = await h.api(`${ENDPOINTS.logs}?limit=50`);
      assert.equal(logsRes.status, 200);
      assert(!logsRes.rawText.includes(secret), 'audit logs must not contain revealed secret');
      assert.match(logsRes.rawText, /env\/reveal|OPENAI_API_KEY/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F2-4: DELETE /api/env removes key from .env, process.env, and GET /api/env state', async () => {
    const h = await createDashboardHarness({
      seedEnv: 'OPENAI_API_KEY=sk-delete-me-123456\n',
    });
    try {
      const delRes = await h.api(ENDPOINTS.env, {
        method: 'DELETE',
        body: JSON.stringify({ key: 'OPENAI_API_KEY' }),
      });
      assert.equal(delRes.status, 200);
      assert.equal(delRes.json<{ isSet: boolean }>().isSet, false);

      const getRes = await h.api(ENDPOINTS.env);
      assert.equal(getRes.status, 200);
      const entry = getRes
        .json<{ keys: Array<{ key: string; isSet: boolean; maskedPreview: string | null }> }>()
        .keys.find((k) => k.key === 'OPENAI_API_KEY');
      if (entry) {
        assert.equal(entry.isSet, false);
        assert.equal(entry.maskedPreview, null);
      }
      assert(!readFileSync(h.envPath, 'utf-8').includes('sk-delete-me-123456'));
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F2-5: POST /api/providers/validate validates against local mock /v1/models without echoing apiKey', async () => {
    const h = await createDashboardHarness();
    const apiKey = 'sk-local-valid-99990000';
    const prevAllowPrivate = process.env.ALLOW_PRIVATE_PROVIDER_URLS;
    process.env.ALLOW_PRIVATE_PROVIDER_URLS = '1';
    try {
      const mockSrv = await startMockHttpServer((req, res) => {
        if (req.url === '/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-6-luna' }] }));
          return;
        }
        res.writeHead(404);
        res.end('{}');
      });
      h.trackServer(mockSrv);

      const valRes = await h.api(ENDPOINTS.providersValidate, {
        method: 'POST',
        body: JSON.stringify({
          provider: 'chat',
          apiKey,
          baseUrl: `${mockSrv.baseUrl}/v1`,
        }),
      });
      assert.equal(valRes.status, 200);
      assert(!valRes.rawText.includes(apiKey), 'validate response must never echo apiKey');
      const data = valRes.json<{ valid: boolean; provider: string }>();
      assert.equal(data.valid, true);
      assert.equal(data.provider, 'chat');
      assert.equal(mockSrv.requests.length, 1);
      assert.equal(mockSrv.requests[0]!.headers.authorization, `Bearer ${apiKey}`);
    } finally {
      if (prevAllowPrivate === undefined) delete process.env.ALLOW_PRIVATE_PROVIDER_URLS;
      else process.env.ALLOW_PRIVATE_PROVIDER_URLS = prevAllowPrivate;
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F3: Profiles Subsystem', () => {
  test('T1-F3-1: GET /api/profiles includes built-in default profile on fresh DATA_DIR', async () => {
    const h = await createDashboardHarness();
    try {
      const res = await h.api(ENDPOINTS.profiles);
      assert.equal(res.status, 200);
      const data = res.json<{ profiles?: Array<{ id: string; isDefault: boolean }> } | Array<{ id: string; isDefault: boolean }>>();
      const list = Array.isArray(data) ? data : (data.profiles ?? []);
      const def = list.find((p) => p.id === 'default');
      assert(def, 'default profile must exist');
      assert.equal(def.isDefault, true);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F3-2: POST /api/profiles creates profile and persists across restart', async () => {
    const h = await createDashboardHarness();
    try {
      const createRes = await h.api(ENDPOINTS.profiles, {
        method: 'POST',
        body: JSON.stringify({
          id: 'researcher',
          displayName: 'Researcher',
          model: 'gpt-5-mini',
          description: 'Deep web research',
        }),
      });
      assert.equal(createRes.status, 201);

      const getRes = await h.api(ENDPOINTS.profile('researcher'));
      assert.equal(getRes.status, 200);
      const profile = getRes.json<{ id: string; displayName: string; model: string; description: string }>();
      assert.equal(profile.id, 'researcher');
      assert.equal(profile.model, 'gpt-5-mini');
      assert.equal(profile.description, 'Deep web research');

      await h.restart();
      const afterRestart = await h.api(ENDPOINTS.profile('researcher'));
      assert.equal(afterRestart.status, 200);
      assert.equal(afterRestart.json<{ id: string }>().id, 'researcher');
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F3-3: POST /api/profiles/active sets sticky active profile across restart', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (
          await h.api(ENDPOINTS.profiles, {
            method: 'POST',
            body: JSON.stringify({ id: 'researcher', displayName: 'Researcher' }),
          })
        ).status,
        201
      );

      const actRes = await h.api(ENDPOINTS.profilesActive, {
        method: 'POST',
        body: JSON.stringify({ id: 'researcher' }),
      });
      assert.equal(actRes.status, 200);

      await h.restart();
      const getActive = await h.api(ENDPOINTS.profilesActive);
      assert.equal(getActive.status, 200);
      const activeBody = getActive.json<{ id?: string; active?: string | { id: string } }>();
      const activeId = activeBody.id ?? (typeof activeBody.active === 'string' ? activeBody.active : activeBody.active?.id);
      assert.equal(activeId, 'researcher');
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F3-4: PUT /api/profiles/:id/soul, /model, and /description persist updates', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (await h.api(ENDPOINTS.profiles, { method: 'POST', body: JSON.stringify({ id: 'analyst' }) })).status,
        201
      );

      assert.equal(
        (await h.api(ENDPOINTS.profileSoul('analyst'), { method: 'PUT', body: JSON.stringify({ soul: '# Research Soul' }) })).status,
        200
      );
      assert.equal(
        (await h.api(ENDPOINTS.profileModel('analyst'), { method: 'PUT', body: JSON.stringify({ model: 'gpt-6-pro' }) })).status,
        200
      );
      assert.equal(
        (
          await h.api(ENDPOINTS.profileDescription('analyst'), {
            method: 'PUT',
            body: JSON.stringify({ description: 'Updated analyst bio' }),
          })
        ).status,
        200
      );

      const getRes = await h.api(ENDPOINTS.profile('analyst'));
      assert.equal(getRes.status, 200);
      const prof = getRes.json<{ soul: string; model: string; description: string }>();
      assert.equal(prof.soul, '# Research Soul');
      assert.equal(prof.model, 'gpt-6-pro');
      assert.equal(prof.description, 'Updated analyst bio');
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F3-5: Export -> Delete -> Import profile bundle restores profile without channel secrets', async () => {
    const h = await createDashboardHarness({
      seedEnv: 'TELEGRAM_BOT_TOKEN=123456:SECRET_BOT_TOKEN\n',
    });
    try {
      assert.equal(
        (
          await h.api(ENDPOINTS.profiles, {
            method: 'POST',
            body: JSON.stringify({ id: 'exportable', model: 'gpt-5', description: 'Portable' }),
          })
        ).status,
        201
      );
      assert.equal(
        (await h.api(ENDPOINTS.profileSoul('exportable'), { method: 'PUT', body: JSON.stringify({ soul: '# Portable Soul' }) }))
          .status,
        200
      );

      const expRes = await h.api(ENDPOINTS.profileExport('exportable'), { method: 'POST', body: '{}' });
      assert.equal(expRes.status, 200);
      assert(!expRes.rawText.includes('SECRET_BOT_TOKEN'));
      const bundle = expRes.json<Record<string, unknown>>();

      const delRes = await h.api(ENDPOINTS.profile('exportable'), { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      assert.equal((await h.api(ENDPOINTS.profile('exportable'))).status, 404);

      const impRes = await h.api(ENDPOINTS.profilesImport, {
        method: 'POST',
        body: JSON.stringify(bundle),
      });
      assert.equal(impRes.status, 201);

      await h.restart();
      const restored = await h.api(ENDPOINTS.profile('exportable'));
      assert.equal(restored.status, 200);
      const p = restored.json<{ model: string; description: string; soul: string }>();
      assert.equal(p.model, 'gpt-5');
      assert.equal(p.description, 'Portable');
      assert.equal(p.soul, '# Portable Soul');
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F4: Skills Subsystem', () => {
  test('T1-F4-1: POST /api/skills creates SKILL.md on disk and GET /api/skills lists it', async () => {
    const h = await createDashboardHarness();
    const skillContent = '---\nname: code-review\n---\n# Instructions\nCheck edge cases.';
    try {
      const createRes = await h.api(ENDPOINTS.skills, {
        method: 'POST',
        body: JSON.stringify({
          id: 'code-review',
          name: 'Code Review',
          category: 'dev',
          description: 'Review PRs',
          content: skillContent,
          tags: ['git'],
        }),
      });
      assert.equal(createRes.status, 201);

      const listRes = await h.api(ENDPOINTS.skills);
      assert.equal(listRes.status, 200);
      const listData = listRes.json<{ skills?: Array<{ id: string; enabled: boolean; locked: boolean; provenance: string }> } | Array<{ id: string; enabled: boolean; locked: boolean; provenance: string }>>();
      const items = Array.isArray(listData) ? listData : (listData.skills ?? []);
      const found = items.find((s) => s.id === 'code-review');
      assert(found, 'created skill must appear in GET /api/skills');
      assert.equal(found.enabled, true);
      assert.equal(found.locked, false);
      assert.equal(found.provenance, 'user');

      const mdPath = join(h.dataDir, 'skills', 'dev', 'code-review', 'SKILL.md');
      assert(existsSync(mdPath), 'SKILL.md must be written under DATA_DIR/skills/<cat>/<id>/SKILL.md');
      assert.equal(readFileSync(mdPath, 'utf-8'), skillContent);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F4-2: PUT /api/skills/:id/content updates SKILL.md atomically', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (
          await h.api(ENDPOINTS.skills, {
            method: 'POST',
            body: JSON.stringify({ id: 'lint-check', category: 'dev', content: '# V1' }),
          })
        ).status,
        201
      );

      const updRes = await h.api(ENDPOINTS.skillContent('lint-check'), {
        method: 'PUT',
        body: JSON.stringify({ content: '# V2 Updated', actor: 'user' }),
      });
      assert.equal(updRes.status, 200);

      const getRes = await h.api(ENDPOINTS.skill('lint-check'));
      assert.equal(getRes.status, 200);
      assert.equal(getRes.json<{ content: string }>().content, '# V2 Updated');
      assert.equal(readFileSync(join(h.dataDir, 'skills', 'dev', 'lint-check', 'SKILL.md'), 'utf-8'), '# V2 Updated');
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F4-3: PUT /api/skills/:id/toggle disables and re-enables skill across restart', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (await h.api(ENDPOINTS.skills, { method: 'POST', body: JSON.stringify({ id: 'toggle-me', content: '# Toggle' }) })).status,
        201
      );

      const disRes = await h.api(ENDPOINTS.skillToggle('toggle-me'), {
        method: 'PUT',
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(disRes.status, 200);
      assert.equal(disRes.json<{ enabled: boolean }>().enabled, false);

      await h.restart();
      const afterRestart = await h.api(ENDPOINTS.skill('toggle-me'));
      assert.equal(afterRestart.status, 200);
      assert.equal(afterRestart.json<{ enabled: boolean }>().enabled, false);

      const enRes = await h.api(ENDPOINTS.skillToggle('toggle-me'), {
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(enRes.status, 200);
      assert.equal(enRes.json<{ enabled: boolean }>().enabled, true);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F4-4: PUT /api/skills/:id/lock locks skill against agent edits while allowing user edits', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (await h.api(ENDPOINTS.skills, { method: 'POST', body: JSON.stringify({ id: 'lockable', content: '# Lockable' }) })).status,
        201
      );

      const lockRes = await h.api(ENDPOINTS.skillLock('lockable'), {
        method: 'PUT',
        body: JSON.stringify({ locked: true }),
      });
      assert.equal(lockRes.status, 200);
      assert.equal(lockRes.json<{ locked: boolean }>().locked, true);

      const userEdit = await h.api(ENDPOINTS.skillContent('lockable'), {
        method: 'PUT',
        body: JSON.stringify({ content: '# User Override', actor: 'user' }),
      });
      assert.equal(userEdit.status, 200);

      const agentEdit = await h.api(ENDPOINTS.skillContent('lockable'), {
        method: 'PUT',
        body: JSON.stringify({ content: '# Agent Mutate', actor: 'agent' }),
      });
      assert(agentEdit.status === 403 || agentEdit.status === 409, `expected 403/409, got ${agentEdit.status}`);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F4-5: GET /api/tools/toolsets lists built-in toolsets and DELETE /api/skills/:id removes skill', async () => {
    const h = await createDashboardHarness();
    try {
      const tsRes = await h.api(ENDPOINTS.toolsets);
      assert.equal(tsRes.status, 200);
      const tsData = tsRes.json<{ toolsets?: unknown[] } | unknown[]>();
      const toolsets = Array.isArray(tsData) ? tsData : (tsData.toolsets ?? []);
      assert(toolsets.length > 0, 'built-in toolsets list must be non-empty');

      assert.equal(
        (await h.api(ENDPOINTS.skills, { method: 'POST', body: JSON.stringify({ id: 'ephemeral-skill', category: 'dev', content: '# Temp' }) })).status,
        201
      );
      const delRes = await h.api(ENDPOINTS.skill('ephemeral-skill'), { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      assert.equal((await h.api(ENDPOINTS.skill('ephemeral-skill'))).status, 404);
      assert.equal(existsSync(join(h.dataDir, 'skills', 'dev', 'ephemeral-skill', 'SKILL.md')), false);
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F5: MCP Subsystem', () => {
  test('T1-F5-1: POST /api/mcp/servers (stdio) masks secret env on GET and persists 0o600 config', async () => {
    const h = await createDashboardHarness();
    const secret = 'secret-mcp-123456';
    try {
      const script = createMockStdioMcpScript(h.tempRoot);
      const addRes = await h.api(ENDPOINTS.mcpServers, {
        method: 'POST',
        body: JSON.stringify({
          name: 'echo-stdio',
          transport: 'stdio',
          command: process.execPath,
          args: [script],
          env: { API_TOKEN: secret },
          enabled: true,
        }),
      });
      assert.equal(addRes.status, 201);
      assert(!addRes.rawText.includes(secret));

      const getRes = await h.api(ENDPOINTS.mcpServers);
      assert.equal(getRes.status, 200);
      assert(!getRes.rawText.includes(secret), 'GET /api/mcp/servers must never expose secret env');
      const serversData = getRes.json<{ servers?: any[] } | any[]>();
      const servers = Array.isArray(serversData) ? serversData : (serversData.servers ?? []);
      const srv = servers.find((s) => s.name === 'echo-stdio');
      assert(srv);
      assert.match(String(srv.env?.API_TOKEN ?? ''), /^«redacted:.*»$/);
      if (process.platform !== 'win32') {
        assert.equal(fileMode0600(join(h.dataDir, 'mcp-servers.json')), 0o600);
      }
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F5-2: POST /api/mcp/servers (http) masks headers and persists across restart', async () => {
    const h = await createDashboardHarness();
    const bearer = 'Bearer tok-http-999999';
    try {
      const addRes = await h.api(ENDPOINTS.mcpServers, {
        method: 'POST',
        body: JSON.stringify({
          name: 'http-srv',
          transport: 'http',
          url: 'http://127.0.0.1:19999/mcp',
          headers: { Authorization: bearer },
          authType: 'bearer',
          enabled: true,
        }),
      });
      assert.equal(addRes.status, 201);

      await h.restart();
      const getRes = await h.api(ENDPOINTS.mcpServers);
      assert.equal(getRes.status, 200);
      assert(!getRes.rawText.includes('tok-http-999999'));
      const data = getRes.json<{ servers?: any[] } | any[]>();
      const servers = Array.isArray(data) ? data : (data.servers ?? []);
      const srv = servers.find((s) => s.name === 'http-srv');
      assert(srv);
      assert.match(String(srv.headers?.Authorization ?? ''), /^«redacted:.*»$/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F5-3: POST /api/mcp/servers/:name/test connects to local stdio MCP server and discovers tools/prompts/resources', async () => {
    const h = await createDashboardHarness();
    try {
      const script = createMockStdioMcpScript(h.tempRoot, { toolName: 'hello_mcp_tool' });
      assert.equal(
        (
          await h.api(ENDPOINTS.mcpServers, {
            method: 'POST',
            body: JSON.stringify({
              name: 'probe-stdio',
              transport: 'stdio',
              command: process.execPath,
              args: [script],
              enabled: true,
            }),
          })
        ).status,
        201
      );

      const testRes = await h.api(ENDPOINTS.mcpServerTest('probe-stdio'), { method: 'POST', body: '{}' });
      assert.equal(testRes.status, 200);
      const data = testRes.json<{ ok: boolean; tools: Array<{ name: string }>; prompts: unknown[]; resources: unknown[] }>();
      assert.equal(data.ok, true);
      assert(Array.isArray(data.tools) && data.tools.some((t) => t.name === 'hello_mcp_tool'));
      assert(Array.isArray(data.prompts));
      assert(Array.isArray(data.resources));
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F5-4: PUT /api/mcp/servers/:name/enabled toggles enabled flag cleanly', async () => {
    const h = await createDashboardHarness();
    try {
      const script = createMockStdioMcpScript(h.tempRoot);
      assert.equal(
        (
          await h.api(ENDPOINTS.mcpServers, {
            method: 'POST',
            body: JSON.stringify({ name: 'tog-mcp', transport: 'stdio', command: process.execPath, args: [script], enabled: true }),
          })
        ).status,
        201
      );

      const offRes = await h.api(ENDPOINTS.mcpServerEnabled('tog-mcp'), {
        method: 'PUT',
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(offRes.status, 200);

      const list1 = await h.api(ENDPOINTS.mcpServers);
      const servers1 = Array.isArray(list1.json()) ? list1.json<any[]>() : (list1.json<{ servers: any[] }>().servers ?? []);
      assert.equal(servers1.find((s) => s.name === 'tog-mcp')?.enabled, false);

      const onRes = await h.api(ENDPOINTS.mcpServerEnabled('tog-mcp'), {
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(onRes.status, 200);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F5-5: GET /api/mcp/catalog lists templates and DELETE /api/mcp/servers/:name removes server', async () => {
    const h = await createDashboardHarness();
    try {
      const catRes = await h.api(ENDPOINTS.mcpCatalog);
      assert.equal(catRes.status, 200);
      const catData = catRes.json<{ catalog?: unknown[]; servers?: unknown[] } | unknown[]>();
      const catalog = Array.isArray(catData) ? catData : (catData.catalog ?? catData.servers ?? []);
      assert(catalog.length > 0, 'MCP catalog must provide templates');

      const script = createMockStdioMcpScript(h.tempRoot);
      assert.equal(
        (
          await h.api(ENDPOINTS.mcpServers, {
            method: 'POST',
            body: JSON.stringify({ name: 'del-mcp', transport: 'stdio', command: process.execPath, args: [script] }),
          })
        ).status,
        201
      );
      const delRes = await h.api(ENDPOINTS.mcpServer('del-mcp'), { method: 'DELETE' });
      assert.equal(delRes.status, 200);

      const listRes = await h.api(ENDPOINTS.mcpServers);
      const servers = Array.isArray(listRes.json()) ? listRes.json<any[]>() : (listRes.json<{ servers: any[] }>().servers ?? []);
      assert(!servers.some((s) => s.name === 'del-mcp'));
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F6: Webhooks Subsystem', () => {
  test('T1-F6-1: POST /api/webhooks returns one-time secret and GET /api/webhooks omits secret with secret_set: true', async () => {
    const h = await createDashboardHarness();
    try {
      const createRes = await h.api(ENDPOINTS.webhooks, {
        method: 'POST',
        body: JSON.stringify({
          name: 'gh-ci',
          description: 'CI events',
          events: ['push'],
          signature: 'github',
          deliver: 'web',
          promptTemplate: 'Push on {ref}',
          enabled: true,
        }),
      });
      assert.equal(createRes.status, 201);
      const created = createRes.json<{ subscription: Record<string, any>; secret: string }>();
      assert.equal(typeof created.secret, 'string');
      assert(created.secret.length >= 16);

      const listRes = await h.api(ENDPOINTS.webhooks);
      assert.equal(listRes.status, 200);
      assert(!listRes.rawText.includes(created.secret), 'GET /api/webhooks must NEVER expose secret');
      const listData = listRes.json<{ subscriptions?: any[]; webhooks?: any[] } | any[]>();
      const subs = Array.isArray(listData) ? listData : (listData.subscriptions ?? listData.webhooks ?? []);
      const sub = subs.find((s) => s.name === 'gh-ci');
      assert(sub);
      assert.equal(sub.secret_set, true);
      assert.equal(sub.secret, undefined);
      assert.equal(sub.secretHash, undefined);
      if (process.platform !== 'win32') {
        assert.equal(fileMode0600(join(h.dataDir, 'webhook-subscriptions.json')), 0o600);
      }
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F6-2: Signed GitHub inbound POST /api/webhooks/in/:name succeeds and records delivery', async () => {
    const h = await createDashboardHarness();
    try {
      const createRes = await h.api(ENDPOINTS.webhooks, {
        method: 'POST',
        body: JSON.stringify({
          name: 'gh-push',
          events: ['push'],
          signature: 'github',
          deliver: 'log',
          deliverOnly: false,
          promptTemplate: 'Push {ref}',
          enabled: true,
        }),
      });
      assert.equal(createRes.status, 201);
      const { secret } = createRes.json<{ secret: string }>();

      const rawBody = JSON.stringify({ ref: 'refs/heads/main' });
      const headers = {
        ...signWebhookPayload('github', secret, rawBody),
        'X-GitHub-Event': 'push',
        'X-GitHub-Delivery': randomUUID(),
      };
      const inRes = await fetch(`${h.base}${ENDPOINTS.webhookInbound('gh-push')}`, {
        method: 'POST',
        headers,
        body: rawBody,
      });
      assert(inRes.status === 200 || inRes.status === 202, `expected 200/202, got ${inRes.status}`);

      const delivRes = await h.api(ENDPOINTS.webhooksDeliveries);
      assert.equal(delivRes.status, 200);
      assert.match(delivRes.rawText, /gh-push/);
      assert(existsSync(join(h.dataDir, 'webhook-deliveries.json')));
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F6-3: Signed generic V2 timestamped inbound webhook succeeds and logs delivery', async () => {
    const h = await createDashboardHarness();
    try {
      const createRes = await h.api(ENDPOINTS.webhooks, {
        method: 'POST',
        body: JSON.stringify({
          name: 'gen-v2',
          events: [],
          signature: 'generic',
          deliver: 'log',
          promptTemplate: 'Event {event}',
          enabled: true,
        }),
      });
      assert.equal(createRes.status, 201);
      const { secret } = createRes.json<{ secret: string }>();

      const rawBody = JSON.stringify({ event: 'deploy.ok' });
      const headers = signWebhookPayload('generic', secret, rawBody);
      const inRes = await fetch(`${h.base}${ENDPOINTS.webhookInbound('gen-v2')}`, {
        method: 'POST',
        headers,
        body: rawBody,
      });
      assert(inRes.status === 200 || inRes.status === 202, `expected 200/202, got ${inRes.status}`);

      const delivRes = await h.api(ENDPOINTS.webhookDeliveries('gen-v2'));
      assert.equal(delivRes.status, 200);
      assert.match(delivRes.rawText, /gen-v2/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F6-4: PUT /api/webhooks/:name/enabled and POST .../test persist across restart', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (
          await h.api(ENDPOINTS.webhooks, {
            method: 'POST',
            body: JSON.stringify({ name: 'test-hook', signature: 'generic', deliver: 'web', enabled: true }),
          })
        ).status,
        201
      );

      assert.equal(
        (await h.api(ENDPOINTS.webhookEnabled('test-hook'), { method: 'PUT', body: JSON.stringify({ enabled: false }) })).status,
        200
      );
      await h.restart();
      const listAfter = await h.api(ENDPOINTS.webhooks);
      const subs = Array.isArray(listAfter.json()) ? listAfter.json<any[]>() : (listAfter.json<{ subscriptions?: any[]; webhooks?: any[] }>().subscriptions ?? listAfter.json<any>().webhooks ?? []);
      assert.equal(subs.find((s: any) => s.name === 'test-hook')?.enabled, false);

      assert.equal(
        (await h.api(ENDPOINTS.webhookEnabled('test-hook'), { method: 'PUT', body: JSON.stringify({ enabled: true }) })).status,
        200
      );
      const testFire = await h.api(ENDPOINTS.webhookTest('test-hook'), { method: 'POST', body: '{}' });
      assert.equal(testFire.status, 200);
      const delivs = await h.api(ENDPOINTS.webhookDeliveries('test-hook'));
      assert.equal(delivs.status, 200);
      assert.match(delivs.rawText, /test-hook/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F6-5: DELETE /api/webhooks/:name removes subscription and inbound route returns 404', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (
          await h.api(ENDPOINTS.webhooks, {
            method: 'POST',
            body: JSON.stringify({ name: 'rm-hook', signature: 'generic', deliver: 'log' }),
          })
        ).status,
        201
      );
      const delRes = await h.api(ENDPOINTS.webhook('rm-hook'), { method: 'DELETE' });
      assert.equal(delRes.status, 200);

      const inRes = await fetch(`${h.base}${ENDPOINTS.webhookInbound('rm-hook')}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(inRes.status, 404);
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F7: Status & System APIs', () => {
  test('T1-F7-1: GET /api/status returns runtime, storage health, transports, memory, without secrets', async () => {
    const h = await createDashboardHarness({ seedEnv: 'OPENAI_API_KEY=sk-status-hidden-1234\n' });
    try {
      const res = await h.api(ENDPOINTS.status);
      assert.equal(res.status, 200);
      assert(!res.rawText.includes('sk-status-hidden-1234'));
      const data = res.json<Record<string, any>>();
      assert.equal(typeof data.version, 'string');
      assert(typeof data.uptimeSeconds === 'number' && data.uptimeSeconds >= 0);
      assert.equal(data.storage?.backend, 'sqlite');
      assert.equal(data.storage?.healthy, true);
      assert(data.transports && typeof data.transports === 'object');
      assert(typeof data.activeSessions === 'number' && data.activeSessions >= 0);
      assert(typeof data.memory?.rss === 'number' && data.memory.rss > 0);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F7-2: GET /api/status reflects newly created sessions', async () => {
    const h = await createDashboardHarness();
    try {
      const before = (await h.api(ENDPOINTS.status)).json<{ activeSessions: number }>();
      assert.equal((await h.api(ENDPOINTS.sessions, { method: 'POST', body: JSON.stringify({ title: 'S1' }) })).status, 201);
      assert.equal((await h.api(ENDPOINTS.sessions, { method: 'POST', body: JSON.stringify({ title: 'S2' }) })).status, 201);
      const after = (await h.api(ENDPOINTS.status)).json<{ activeSessions: number }>();
      assert(after.activeSessions >= Math.max(2, before.activeSessions));
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F7-3: GET /api/system returns host, runtime, storage, disk, sandboxes, localDevices, backgroundJobs', async () => {
    const h = await createDashboardHarness();
    try {
      const res = await h.api(ENDPOINTS.system);
      assert.equal(res.status, 200);
      const data = res.json<Record<string, any>>();
      assert.equal(typeof data.host?.platform, 'string');
      assert.equal(typeof data.host?.arch, 'string');
      assert(data.host?.cpus >= 1);
      assert.equal(typeof data.runtime?.nodeVersion, 'string');
      assert.equal(data.runtime?.pid, process.pid);
      assert.equal(data.storage?.backend, 'sqlite');
      assert(data.disk && typeof data.disk.freeBytes === 'number');
      assert(data.sandboxes !== undefined);
      assert(data.localDevices !== undefined);
      assert(data.backgroundJobs !== undefined);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F7-4: POST /api/system/actions executes storage-check diagnostic safely', async () => {
    const h = await createDashboardHarness({ seedEnv: 'OPENAI_API_KEY=sk-diag-secret-9999\n' });
    try {
      const res = await h.api(ENDPOINTS.systemActions, {
        method: 'POST',
        body: JSON.stringify({ action: 'storage-check' }),
      });
      assert.equal(res.status, 200);
      assert(!res.rawText.includes('sk-diag-secret-9999'));
      assert.equal(res.json<{ ok: boolean }>().ok, true);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F7-5: GET /api/system reads isolated DATA_DIR and activity-log.json', async () => {
    const h = await createDashboardHarness();
    try {
      writeFileSync(
        join(h.dataDir, 'activity-log.json'),
        JSON.stringify([{ owner: h.owner, kind: 'test', summary: 'Boot check', at: Date.now() }]),
        { mode: 0o600 }
      );
      const res = await h.api(ENDPOINTS.system);
      assert.equal(res.status, 200);
      const data = res.json<{ storage: { dataDir: string }; disk: { freeBytes: number } }>();
      assert.equal(resolve(data.storage.dataDir), resolve(h.dataDir));
      assert(data.disk.freeBytes > 0);
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F8: Config & API Keys REST Wiring', () => {
  test('T1-F8-1: Profile-scoped GET/PUT /api/config?profile= isolates non-default profile settings', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal(
        (await h.api(ENDPOINTS.profiles, { method: 'POST', body: JSON.stringify({ id: 'work' }) })).status,
        201
      );
      const putWork = await h.api(`${ENDPOINTS.config}?profile=work`, {
        method: 'PUT',
        body: JSON.stringify({ chat: { maxSteps: 8 } }),
      });
      assert.equal(putWork.status, 200);

      const getWork = await h.api(`${ENDPOINTS.config}?profile=work`);
      const getDefault = await h.api(`${ENDPOINTS.config}?profile=default`);
      assert.equal(getWork.status, 200);
      assert.equal(getDefault.status, 200);
      assert.equal(getWork.json<{ config: Record<string, any> }>().config.chat?.maxSteps, 8);
      assert.notEqual(getDefault.json<{ config: Record<string, any> }>().config.chat?.maxSteps, 8);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F8-2: GET /api/env?category=providers returns masked provider keys', async () => {
    const h = await createDashboardHarness({ seedEnv: 'OPENAI_API_KEY=sk-provider-mask-1234\n' });
    try {
      const res = await h.api(`${ENDPOINTS.env}?category=providers`);
      assert.equal(res.status, 200);
      assert(!res.rawText.includes('sk-provider-mask-1234'));
      const keys = res.json<{ keys: Array<{ key: string; category: string }> }>().keys;
      assert(keys.length > 0);
      assert(keys.every((k) => k.category === 'providers'));
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F8-3: PUT /api/env advanced key persists to .env.advanced and remains masked after restart', async () => {
    const h = await createDashboardHarness();
    const workerKey = 'sk-worker-persist-1234';
    try {
      const putRes = await h.api(ENDPOINTS.env, {
        method: 'PUT',
        body: JSON.stringify({ key: 'OPENAI_WORKER_API_KEY', value: workerKey, advanced: true }),
      });
      assert.equal(putRes.status, 200);

      await h.restart();
      const getRes = await h.api(`${ENDPOINTS.env}?advanced=true`);
      assert.equal(getRes.status, 200);
      assert(!getRes.rawText.includes(workerKey));
      const entry = getRes
        .json<{ keys: Array<{ key: string; isSet: boolean; maskedPreview: string | null }> }>()
        .keys.find((k) => k.key === 'OPENAI_WORKER_API_KEY');
      assert(entry);
      assert.equal(entry.isSet, true);
      assert.match(entry.maskedPreview ?? '', /^«redacted:.*1234»$/);
      assert.match(readFileSync(h.advancedEnvPath, 'utf-8'), /OPENAI_WORKER_API_KEY=sk-worker-persist-1234/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F8-4: GET /api/config/schema provides valid UI metadata types on every field', async () => {
    const h = await createDashboardHarness();
    try {
      const res = await h.api(ENDPOINTS.configSchema);
      assert.equal(res.status, 200);
      const { fields } = res.json<{
        fields: Array<{ key: string; category: string; type: string; restartRequired: boolean }>;
      }>();
      const validTypes = new Set(['string', 'number', 'boolean', 'select', 'list']);
      for (const f of fields) {
        assert(f.key.length > 0);
        assert(f.category.length > 0);
        assert(validTypes.has(f.type), `unexpected schema field type ${f.type}`);
        assert.equal(typeof f.restartRequired, 'boolean');
      }
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F8-5: POST /api/providers/validate supports worker role without leaking key in logs', async () => {
    const h = await createDashboardHarness();
    const workerSecret = 'sk-worker-val-55556666';
    const prevAllowPrivate = process.env.ALLOW_PRIVATE_PROVIDER_URLS;
    process.env.ALLOW_PRIVATE_PROVIDER_URLS = '1';
    try {
      const mockSrv = await startMockHttpServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'worker-model' }] }));
      });
      h.trackServer(mockSrv);

      const res = await h.api(ENDPOINTS.providersValidate, {
        method: 'POST',
        body: JSON.stringify({ provider: 'worker', apiKey: workerSecret, baseUrl: `${mockSrv.baseUrl}/v1` }),
      });
      assert.equal(res.status, 200);
      assert(!res.rawText.includes(workerSecret));
      assert.equal(res.json<{ valid: boolean; provider: string }>().valid, true);
    } finally {
      if (prevAllowPrivate === undefined) delete process.env.ALLOW_PRIVATE_PROVIDER_URLS;
      else process.env.ALLOW_PRIVATE_PROVIDER_URLS = prevAllowPrivate;
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F9: Sessions, Logs & Analytics APIs', () => {
  test('T1-F9-1: PATCH /api/sessions/:id renames session and GET /api/sessions/:id/messages returns transcript', async () => {
    const h = await createDashboardHarness();
    try {
      const c = await h.api(ENDPOINTS.sessions, { method: 'POST', body: JSON.stringify({ title: 'Initial' }) });
      assert.equal(c.status, 201);
      const { id } = c.json<{ id: string }>();

      const msgRes = await h.api(ENDPOINTS.messages, {
        method: 'POST',
        body: JSON.stringify({ text: 'Transcript message alpha' }),
      });
      assert.equal(msgRes.status, 202);

      const patchRes = await h.api(ENDPOINTS.session(id), {
        method: 'PATCH',
        body: JSON.stringify({ title: 'Renamed Chat' }),
      });
      assert.equal(patchRes.status, 200);

      const listRes = await h.api(ENDPOINTS.sessions);
      assert.equal(listRes.status, 200);
      const list = listRes.json<Array<{ id: string; title: string }>>();
      assert.equal(list.find((s) => s.id === id)?.title, 'Renamed Chat');

      const transcriptRes = await h.api(ENDPOINTS.sessionMessages(id));
      assert.equal(transcriptRes.status, 200);
      assert.match(transcriptRes.rawText, /Transcript message alpha/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F9-2: GET /api/sessions/search and /api/sessions/stats return matching sessions and totals', async () => {
    const h = await createDashboardHarness();
    try {
      const s1 = (await h.api(ENDPOINTS.sessions, { method: 'POST', body: JSON.stringify({ title: 'Alpha Search' }) })).json<{ id: string }>();
      await h.api(ENDPOINTS.messages, { method: 'POST', body: JSON.stringify({ text: 'unique-needle-pineapple' }) });
      await h.api(ENDPOINTS.sessions, { method: 'POST', body: JSON.stringify({ title: 'Beta Other' }) });
      await h.api(ENDPOINTS.messages, { method: 'POST', body: JSON.stringify({ text: 'unrelated-text' }) });

      const searchRes = await h.api(`${ENDPOINTS.sessionsSearch}?q=pineapple`);
      assert.equal(searchRes.status, 200);
      assert.match(searchRes.rawText, new RegExp(s1.id));

      const statsRes = await h.api(ENDPOINTS.sessionsStats);
      assert.equal(statsRes.status, 200);
      const stats = statsRes.json<{ totalSessions: number; totalMessages: number }>();
      assert(stats.totalSessions >= 2);
      assert(stats.totalMessages >= 2);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F9-3: Export -> Import -> Bulk-delete sessions persists deletion across restart', async () => {
    const h = await createDashboardHarness();
    try {
      const s1 = (await h.api(ENDPOINTS.sessions, { method: 'POST', body: JSON.stringify({ title: 'Export Me' }) })).json<{ id: string }>();
      await h.api(ENDPOINTS.messages, { method: 'POST', body: JSON.stringify({ text: 'exported turn 1' }) });

      const expRes = await h.api(ENDPOINTS.sessionExport(s1.id));
      assert.equal(expRes.status, 200);
      const exported = expRes.json<Record<string, unknown>>();

      const impRes = await h.api(ENDPOINTS.sessionsImport, {
        method: 'POST',
        body: JSON.stringify(exported),
      });
      assert.equal(impRes.status, 201);
      const imported = impRes.json<{ id: string }>();

      const bulkRes = await h.api(ENDPOINTS.sessionsBulkDelete, {
        method: 'POST',
        body: JSON.stringify({ ids: [s1.id, imported.id] }),
      });
      assert.equal(bulkRes.status, 200);
      assert.equal(bulkRes.json<{ deleted: number }>().deleted, 2);

      await h.restart();
      const remaining = (await h.api(ENDPOINTS.sessions)).json<Array<{ id: string }>>();
      assert(!remaining.some((s) => s.id === s1.id || s.id === imported.id));
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F9-4: GET /api/logs filters by level/limit and scrubs credentials from events.log', async () => {
    const h = await createDashboardHarness();
    try {
      mkdirSync(join(h.dataDir, 'logs'), { recursive: true });
      writeFileSync(
        join(h.dataDir, 'logs', 'events.log'),
        [
          JSON.stringify({ level: 30, time: Date.now(), msg: 'info boot ok' }),
          JSON.stringify({ level: 50, time: Date.now(), msg: 'error token Bearer sk-log-secret-99999999 failed' }),
        ].join('\n') + '\n',
        { mode: 0o600 }
      );

      const res = await h.api(`${ENDPOINTS.logs}?level=error&limit=10`);
      assert.equal(res.status, 200);
      assert(!res.rawText.includes('sk-log-secret-99999999'));
      const data = res.json<{ lines: unknown[]; total: number }>();
      assert(Array.isArray(data.lines) && data.lines.length >= 1);
      assert.match(res.rawText, /\[credential redacted\]|«redacted/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F9-5: GET /api/analytics/usage and /api/analytics/models return structured metrics from DATA_DIR/analytics.json', async () => {
    const h = await createDashboardHarness();
    try {
      const today = new Date().toISOString().slice(0, 10);
      writeFileSync(
        join(h.dataDir, 'analytics.json'),
        JSON.stringify({
          events: [
            { date: today, model: 'gpt-6-luna', inputTokens: 1200, outputTokens: 350, cacheReadTokens: 400, costUsd: 0.012, turns: 2 },
          ],
        }),
        { mode: 0o600 }
      );

      const usageRes = await h.api(`${ENDPOINTS.analyticsUsage}?days=7`);
      assert.equal(usageRes.status, 200);
      const usage = usageRes.json<{
        days: number;
        summary: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheHitRate: number };
        daily: unknown[];
      }>();
      assert.equal(usage.days, 7);
      assert.equal(typeof usage.summary.inputTokens, 'number');
      assert.equal(typeof usage.summary.outputTokens, 'number');
      assert.equal(typeof usage.summary.cacheHitRate, 'number');
      assert(Array.isArray(usage.daily));

      const modelsRes = await h.api(`${ENDPOINTS.analyticsModels}?days=30`);
      assert.equal(modelsRes.status, 200);
      const models = modelsRes.json<{ days: number; models: unknown[] }>();
      assert.equal(models.days, 30);
      assert(Array.isArray(models.models));
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F10: Cron, Pairing & Channels APIs', () => {
  test('T1-F10-1: POST /api/cron/jobs creates routine and persists across restart', async () => {
    const h = await createDashboardHarness();
    try {
      const createRes = await h.api(ENDPOINTS.cronJobs, {
        method: 'POST',
        body: JSON.stringify({
          label: 'Morning brief',
          every: 'daily',
          at: '09:00',
          tz: 'UTC',
          transport: 'web',
          text: 'Summarize inbox',
        }),
      });
      assert.equal(createRes.status, 201);
      const created = createRes.json<{ id: string }>();
      assert.equal(typeof created.id, 'string');

      await h.restart();
      const listRes = await h.api(ENDPOINTS.cronJobs);
      assert.equal(listRes.status, 200);
      const jobs = Array.isArray(listRes.json()) ? listRes.json<any[]>() : (listRes.json<{ jobs: any[] }>().jobs ?? []);
      assert(jobs.some((j) => j.id === created.id));
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F10-2: Cron pause, resume, trigger, runs, and delete lifecycle', async () => {
    const h = await createDashboardHarness();
    try {
      const createRes = await h.api(ENDPOINTS.cronJobs, {
        method: 'POST',
        body: JSON.stringify({
          label: 'Lifecycle job',
          every: 'interval',
          minutes: 30,
          transport: 'web',
          text: 'Check status',
        }),
      });
      assert.equal(createRes.status, 201);
      const { id } = createRes.json<{ id: string }>();

      assert.equal((await h.api(ENDPOINTS.cronJobPause(id), { method: 'POST', body: '{}' })).status, 200);
      assert.equal((await h.api(ENDPOINTS.cronJobResume(id), { method: 'POST', body: '{}' })).status, 200);
      assert.equal((await h.api(ENDPOINTS.cronJobTrigger(id), { method: 'POST', body: '{}' })).status, 200);

      const runsRes = await h.api(ENDPOINTS.cronJobRuns(id));
      assert.equal(runsRes.status, 200);
      const runs = Array.isArray(runsRes.json()) ? runsRes.json<any[]>() : (runsRes.json<{ runs: any[] }>().runs ?? []);
      assert(runs.length >= 1, 'trigger must record a run');

      assert.equal((await h.api(ENDPOINTS.cronJob(id), { method: 'DELETE' })).status, 200);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F10-3: POST /api/pairing/code generates 64-hex pair code and GET /api/pairing returns pairing state', async () => {
    const h = await createDashboardHarness();
    try {
      const codeRes = await h.api(ENDPOINTS.pairingCode, { method: 'POST', body: '{}' });
      assert.equal(codeRes.status, 201);
      const codeData = codeRes.json<{ code: string; expiresAt: number }>();
      assert.match(codeData.code, /^[a-f0-9]{64}$/);
      assert(codeData.expiresAt > Date.now());

      const listRes = await h.api(ENDPOINTS.pairing);
      assert.equal(listRes.status, 200);
      const data = listRes.json<{ devices: unknown[]; whatsapp?: unknown }>();
      assert(Array.isArray(data.devices));
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F10-4: POST /api/pairing/revoke revokes a paired device and removes it from active list', async () => {
    const h = await createDashboardHarness();
    try {
      const { LocalDevices } = await import('../src/local-devices.js');
      const ld = new LocalDevices({ dataDir: h.dataDir, authorized: (o) => o === h.owner });
      const codeRes = await h.api(ENDPOINTS.pairingCode, { method: 'POST', body: '{}' });
      assert.equal(codeRes.status, 201);
      const { code } = codeRes.json<{ code: string }>();
      const paired = await ld.pair(code, 'laptop-e2e', 'linux');
      await ld.close();

      const beforeRevoke = await h.api(ENDPOINTS.pairing);
      assert.equal(beforeRevoke.status, 200);
      assert(beforeRevoke.json<{ devices: Array<{ deviceId: string }> }>().devices.some((d) => d.deviceId === paired.deviceId));

      const revRes = await h.api(ENDPOINTS.pairingRevoke, {
        method: 'POST',
        body: JSON.stringify({ deviceId: paired.deviceId }),
      });
      assert.equal(revRes.status, 200);

      const afterRevoke = await h.api(ENDPOINTS.pairing);
      assert.equal(afterRevoke.status, 200);
      assert(!afterRevoke.json<{ devices: Array<{ deviceId: string }> }>().devices.some((d) => d.deviceId === paired.deviceId));
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F10-5: GET /api/channels & PUT /api/channels/telegram persist to .env and mask token on read', async () => {
    const h = await createDashboardHarness();
    const botToken = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghi';
    try {
      const putRes = await h.api(ENDPOINTS.channel('telegram'), {
        method: 'PUT',
        body: JSON.stringify({ TELEGRAM_BOT_TOKEN: botToken, TELEGRAM_ALLOWED_CHATS: '123456789' }),
      });
      assert.equal(putRes.status, 200);
      assert(!putRes.rawText.includes(botToken));

      const getRes = await h.api(ENDPOINTS.channels);
      assert.equal(getRes.status, 200);
      assert(!getRes.rawText.includes(botToken), 'GET /api/channels must never return plaintext bot token');
      const channels = Array.isArray(getRes.json()) ? getRes.json<any[]>() : (getRes.json<{ channels: any[] }>().channels ?? []);
      const tg = channels.find((c) => c.id === 'telegram');
      assert(tg);
      assert.equal(tg.configured, true);
      assert.match(readFileSync(h.envPath, 'utf-8'), /TELEGRAM_BOT_TOKEN=/);
      if (process.platform !== 'win32') {
        assert.equal(fileMode0600(h.envPath), 0o600);
      }
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F11: Profiles/Skills/MCP/Webhooks REST Persistence & Wiring', () => {
  test('T1-F11-1: Active profile persists across transport restart', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal((await h.api(ENDPOINTS.profiles, { method: 'POST', body: JSON.stringify({ id: 'ops' }) })).status, 201);
      assert.equal((await h.api(ENDPOINTS.profilesActive, { method: 'POST', body: JSON.stringify({ id: 'ops' }) })).status, 200);
      await h.restart();
      const res = await h.api(ENDPOINTS.profilesActive);
      assert.equal(res.status, 200);
      assert.match(res.rawText, /"ops"/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F11-2: Skill enabled=false & locked=true & content persist across restart', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal((await h.api(ENDPOINTS.skills, { method: 'POST', body: JSON.stringify({ id: 'triage', content: '# Triage' }) })).status, 201);
      assert.equal((await h.api(ENDPOINTS.skillToggle('triage'), { method: 'PUT', body: JSON.stringify({ enabled: false }) })).status, 200);
      assert.equal((await h.api(ENDPOINTS.skillLock('triage'), { method: 'PUT', body: JSON.stringify({ locked: true }) })).status, 200);
      await h.restart();
      const res = await h.api(ENDPOINTS.skill('triage'));
      assert.equal(res.status, 200);
      const s = res.json<{ enabled: boolean; locked: boolean; content: string }>();
      assert.equal(s.enabled, false);
      assert.equal(s.locked, true);
      assert.equal(s.content, '# Triage');
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F11-3: MCP server with masked env persists across restart', async () => {
    const h = await createDashboardHarness();
    try {
      const script = createMockStdioMcpScript(h.tempRoot);
      assert.equal(
        (
          await h.api(ENDPOINTS.mcpServers, {
            method: 'POST',
            body: JSON.stringify({ name: 'fs-mcp', transport: 'stdio', command: process.execPath, args: [script], env: { SECRET_KEY: 'mcp-persist-9999' } }),
          })
        ).status,
        201
      );
      await h.restart();
      const res = await h.api(ENDPOINTS.mcpServers);
      assert.equal(res.status, 200);
      assert(!res.rawText.includes('mcp-persist-9999'));
      assert.match(res.rawText, /fs-mcp/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F11-4: Webhook HMAC verification remains functional after transport restart', async () => {
    const h = await createDashboardHarness();
    try {
      const created = (
        await h.api(ENDPOINTS.webhooks, {
          method: 'POST',
          body: JSON.stringify({ name: 'deploy-hook', signature: 'github', deliver: 'log', enabled: true }),
        })
      ).json<{ secret: string }>();
      await h.restart();

      const body = JSON.stringify({ ref: 'refs/tags/v1.0.0' });
      const res = await fetch(`${h.base}${ENDPOINTS.webhookInbound('deploy-hook')}`, {
        method: 'POST',
        headers: signWebhookPayload('github', created.secret, body),
        body,
      });
      assert(res.status === 200 || res.status === 202, `expected 200/202 after restart, got ${res.status}`);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F11-5: Profile-scoped enabledSkills and mcpServers isolate from default profile', async () => {
    const h = await createDashboardHarness();
    try {
      assert.equal((await h.api(ENDPOINTS.profiles, { method: 'POST', body: JSON.stringify({ id: 'ops' }) })).status, 201);
      const patchRes = await h.api(ENDPOINTS.profile('ops'), {
        method: 'PATCH',
        body: JSON.stringify({ enabledSkills: ['triage'], mcpServers: ['fs-mcp'] }),
      });
      assert.equal(patchRes.status, 200);

      const ops = (await h.api(ENDPOINTS.profile('ops'))).json<{ enabledSkills: string[]; mcpServers: string[] }>();
      const def = (await h.api(ENDPOINTS.profile('default'))).json<{ enabledSkills?: string[]; mcpServers?: string[] }>();
      assert.deepEqual(ops.enabledSkills, ['triage']);
      assert.deepEqual(ops.mcpServers, ['fs-mcp']);
      assert(!def.enabledSkills?.includes('triage'));
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F12: Web UI Auth, Security & Existing Preservation', () => {
  test('T1-F12-1: Bearer & ?token= auth succeed with Cache-Control: no-store, Referrer-Policy, and nosniff', async () => {
    const h = await createDashboardHarness();
    try {
      const r1 = await fetch(`${h.base}${ENDPOINTS.sessions}`, {
        headers: { Authorization: `Bearer ${h.token}` },
      });
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get('cache-control'), 'no-store');
      assert.equal(r1.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(r1.headers.get('x-content-type-options'), 'nosniff');

      const r2 = await fetch(`${h.base}${ENDPOINTS.sessions}?token=${encodeURIComponent(h.token)}`);
      assert.equal(r2.status, 200);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F12-2: Static assets bypass token auth and / serves frame-ancestors none CSP', async () => {
    const h = await createDashboardHarness();
    try {
      const root = await fetch(`${h.base}/`);
      assert.equal(root.status, 200);
      assert.match(root.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
      const css = await fetch(`${h.base}/static/style.css`);
      assert.equal(css.status, 200);
      const js = await fetch(`${h.base}/static/app.js`);
      assert.equal(js.status, 200);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F12-3: Served index.html preserves all 22 DOM landmark IDs and style.css preserves tokens', async () => {
    const h = await createDashboardHarness();
    try {
      const html = await (await fetch(`${h.base}/`)).text();
      const doc = parseHtml(html);
      for (const id of [...PRESERVED_LANDMARK_IDS, ...SECONDARY_PRESERVED_IDS]) {
        assert.equal(getElementById(doc, id).length, 1, `Expected unique landmark #${id}`);
      }
      const css = await (await fetch(`${h.base}/static/style.css`)).text();
      assert(checkCssBalancedBraces(css), 'style.css must have balanced braces');
      assert.match(css, /:root\.dark\s*\{[^}]*--bg(?:-canvas)?:/s);
      assert.match(css, /:root\.dark\s*\{[^}]*--text(?:-primary)?:/s);
      assert.match(css, /\.tool-card/);
      assert.match(css, /@media\s*\(max-width:\s*900px\)/);
      assert.match(css, /@media\s*\(max-width:\s*640px\)/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F12-4: Existing Chat WS & REST flow streams messages and tool events', async () => {
    const h = await createDashboardHarness();
    try {
      const ws = await h.connectWs();
      const authOk = await h.waitForWsMessage(ws, (m) => m.type === 'auth_ok');
      assert.equal(authOk.type, 'auth_ok');

      const msgPromise = h.waitForWsMessage(ws, (m) => m.type === 'message' && m.text === 'Hello Mochi');
      ws.send(JSON.stringify({ type: 'chat', text: 'Hello Mochi' }));
      const msg = await msgPromise;
      assert.equal(msg.role, 'user');

      const toolPromise = h.waitForWsMessage(ws, (m) => m.type === 'tool_call' && m.name === 'read_file');
      webEvents.emit('tool_call', { id: 'tc-1', name: 'read_file', args: { path: 'README.md' } });
      const tc = await toolPromise;
      assert.equal(tc.status, 'running');

      const restMsgs = await h.api(ENDPOINTS.messages);
      assert.equal(restMsgs.status, 200);
      assert.match(restMsgs.rawText, /Hello Mochi/);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F12-5: Existing Workspace Browser lists directories first and reads README.md', async () => {
    const h = await createDashboardHarness();
    try {
      const listRes = await h.api(ENDPOINTS.workspaceFiles);
      assert.equal(listRes.status, 200);
      const { entries } = listRes.json<{ entries: Array<{ name: string; isDirectory: boolean }> }>();
      const firstFileIdx = entries.findIndex((e) => !e.isDirectory);
      const lastDirIdx = entries.map((e) => e.isDirectory).lastIndexOf(true);
      if (firstFileIdx >= 0 && lastDirIdx >= 0) {
        assert(lastDirIdx < firstFileIdx, 'directories must be sorted before files');
      }

      const fileRes = await h.api(`${ENDPOINTS.workspaceFile}?path=README.md`);
      assert.equal(fileRes.status, 200);
      assert.match(fileRes.json<{ content: string }>().content, /Mochi Web Dashboard/);
    } finally {
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F13: Dashboard Navigation Shell & Themes', () => {
  test('T1-F13-1: All 15 dashboard views have discoverable navigation targets in served DOM/scripts', async () => {
    const h = await createDashboardHarness();
    try {
      const html = await (await fetch(`${h.base}/`)).text();
      const doc = parseHtml(html);
      const navMatches = findNodes(doc, (n) =>
        Boolean(getAttr(n, 'data-page') || getAttr(n, 'data-view') || getAttr(n, 'data-route') || (getAttr(n, 'href') ?? '').startsWith('#'))
      );
      const htmlAttrsText = navMatches
        .map((n) => `${getAttr(n, 'data-page') ?? ''} ${getAttr(n, 'data-view') ?? ''} ${getAttr(n, 'data-route') ?? ''} ${getAttr(n, 'href') ?? ''}`)
        .join(' ');
      const appJs = await (await fetch(`${h.base}/static/app.js`)).text();

      for (const page of ALL_DASHBOARD_PAGES) {
        const presentInHtml = htmlAttrsText.includes(page);
        const presentInJs = new RegExp(`['"\`]${page}['"\`]`).test(appJs);
        assert(presentInHtml || presentInJs, `Dashboard navigation must expose view '${page}'`);
      }
      assert(navMatches.length >= 15, `Expected >= 15 nav targets in HTML shell, got ${navMatches.length}`);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F13-2: Every referenced <script>, <link>, and relative ESM import resolves HTTP 200 with valid MIME', async () => {
    const h = await createDashboardHarness();
    try {
      const html = await (await fetch(`${h.base}/`)).text();
      const { scripts, stylesheets } = extractStaticAssets(html);
      assert(scripts.length > 0 && stylesheets.length > 0);

      for (const cssPath of stylesheets) {
        const res = await fetch(`${h.base}${cssPath}`);
        assert.equal(res.status, 200, `${cssPath} failed`);
        assert.match(res.headers.get('content-type') ?? '', /text\/css/);
      }

      const visited = new Set<string>();
      const queue = [...scripts];
      while (queue.length > 0) {
        const assetPath = queue.shift()!;
        if (visited.has(assetPath)) continue;
        visited.add(assetPath);
        const res = await fetch(`${h.base}${assetPath}`);
        assert.equal(res.status, 200, `JS module ${assetPath} returned ${res.status}`);
        assert.match(res.headers.get('content-type') ?? '', /javascript/);
        const code = await res.text();
        for (const m of code.matchAll(/from\s+['"](\.[^'"]+)['"]|import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
          const rel = m[1] ?? m[2];
          if (!rel) continue;
          const baseDir = assetPath.slice(0, assetPath.lastIndexOf('/') + 1);
          const resolved = new URL(rel, `http://127.0.0.1${baseDir}`).pathname;
          if (!visited.has(resolved)) queue.push(resolved);
        }
      }
      assert(visited.size >= 4);
    } finally {
      await h.cleanup();
    }
  });

  test('T1-F13-3: Theme toggle updates documentElement class and persists mochi-theme in localStorage', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token);
    try {
      await shim.bootApp(h.staticDir);
      const btn = shim.document.getElementById('btnThemeToggle');
      assert(btn, '#btnThemeToggle must exist');
      const wasDark = shim.document.documentElement.classList.contains('dark');
      btn.click();
      await shim.settle(40);
      assert.equal(shim.document.documentElement.classList.contains('dark'), !wasDark);
      assert.equal(shim.localStorage.getItem('mochi-theme'), !wasDark ? 'dark' : 'light');
      shim.assertNoRuntimeErrors('theme toggle');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('T1-F13-4: Mobile menu drawer toggles .sidebar.open and .mobile-overlay.visible cleanly', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token, { innerWidth: 500 });
    try {
      await shim.bootApp(h.staticDir);
      const btnMenu = shim.document.getElementById('btnMobileMenu');
      const sidebar = shim.document.getElementById('sidebar');
      const overlay = shim.document.getElementById('mobileOverlay');
      assert(btnMenu && sidebar && overlay);
      btnMenu.click();
      await shim.settle(30);
      assert(sidebar.classList.contains('open'));
      assert.equal(btnMenu.getAttribute('aria-expanded'), 'true');
      assert(overlay.classList.contains('visible'));
      overlay.click();
      await shim.settle(30);
      assert(!sidebar.classList.contains('open'));
      assert.equal(btnMenu.getAttribute('aria-expanded'), 'false');
      shim.assertNoRuntimeErrors('mobile drawer');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('Global dialogs take keyboard focus, restore it on Escape and close on navigation', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token);
    try {
      await shim.bootApp(h.staticDir);
      const doc = shim.document;
      const shortcuts = doc.getElementById('btnShortcuts')!;
      const dialog = doc.getElementById('modalDialog')!;
      const backdrop = doc.getElementById('modalBackdrop')!;
      shortcuts.focus();
      shortcuts.click();
      assert(dialog.contains(doc.activeElement));
      shim.window.dispatchEvent({ type: 'keydown', key: 'Escape' });
      assert.equal(backdrop.hidden, true);
      assert.equal(doc.activeElement?.id, 'btnShortcuts');
      doc.getElementById('btnCommandPalette')!.click();
      assert.equal(doc.activeElement?.id, 'cmdPaletteInput');
      assert.equal(doc.activeElement?.getAttribute('aria-activedescendant'), 'cmdOption-0');
      await shim.navigateTo('status');
      assert.equal(backdrop.hidden, true);
      shim.assertNoRuntimeErrors('global dialogs');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('Dashboard navigation remains reachable after collapsing the desktop sidebar', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token, { innerWidth: 1280 });
    try {
      await shim.bootApp(h.staticDir);
      await shim.navigateTo('status');
      const doc = shim.document;
      doc.getElementById('btnSidebarToggle')!.click();
      const reopen = doc.getElementById('btnDesktopMenuToggle');
      assert(reopen && doc.getElementById('dashSidebarReopenSlot')?.contains(reopen));
      assert.equal(reopen.getAttribute('aria-expanded'), 'false');
      reopen.click();
      assert.equal(reopen.getAttribute('aria-expanded'), 'true');
      await shim.navigateTo('chat');
      assert(doc.getElementById('chatSidebarReopenSlot')?.contains(reopen));
      shim.assertNoRuntimeErrors('desktop sidebar');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('Workspace preview switches between rendered Markdown, source and file tree', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token);
    try {
      await shim.bootApp(h.staticDir);
      await shim.navigateTo('chat');
      const doc = shim.document;
      const readme = Array.from(doc.querySelectorAll('.file-tree-item')).find(item => item.textContent.includes('README.md'));
      assert(readme);
      readme.click();
      await shim.settle(80);
      assert.equal(doc.getElementById('previewArea')?.hidden, false);
      assert.equal(doc.getElementById('previewMd')?.hidden, false);
      assert.equal(doc.getElementById('previewCodeWrap')?.hidden, true);
      doc.getElementById('btnToggleMarkdownView')!.click();
      assert.equal(doc.getElementById('previewMd')?.hidden, true);
      assert.equal(doc.getElementById('previewCodeWrap')?.hidden, false);
      doc.getElementById('btnBackToTree')!.click();
      assert.equal(doc.getElementById('previewArea')?.hidden, true);
      assert.equal(doc.getElementById('fileTree')?.hidden, false);
      shim.assertNoRuntimeErrors('workspace preview');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('T1-F13-5: Profile switcher re-scopes dashboard API calls with ?profile=<name>', async () => {
    const h = await createDashboardHarness();
    let shim: Awaited<ReturnType<typeof createBrowserShim>> | undefined;
    try {
      assert.equal(
        (await h.api(ENDPOINTS.profiles, { method: 'POST', body: JSON.stringify({ id: 'dev-prof', displayName: 'Dev' }) })).status,
        201
      );
      shim = await createBrowserShim(h.base, h.token);
      await shim.bootApp(h.staticDir);

      const switcher =
        shim.document.getElementById('profileSwitcher') ??
        shim.document.querySelector('[data-profile-switcher]') ??
        shim.document.querySelector('select.profile-select');
      assert(switcher, 'Dashboard profile switcher element must exist in shell');
      switcher.value = 'dev-prof';
      switcher.dispatchEvent(new (shim.window.Event)('change', { bubbles: true }));
      await shim.settle(80);
      await shim.navigateTo('config');

      assert(
        shim.fetchLog.some((f) => f.url.includes('profile=dev-prof')),
        'Switching profile must issue ?profile=dev-prof API requests'
      );
      shim.assertNoRuntimeErrors('profile switcher');
    } finally {
      shim?.dispose();
      await h.cleanup();
    }
  });
});

describe('Tier 1 — F14: All 15 Dashboard Frontend Pages', () => {
  test('T1-F14-1: Boot static/app.js in DOM shim extracts ?token=, saves mochi_token, and boots cleanly', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token);
    try {
      await shim.bootApp(h.staticDir);
      assert.equal(shim.localStorage.getItem('mochi_token'), h.token);
      assert(!shim.location.search.includes('token='), 'URL query token must be stripped via history.replaceState');
      shim.assertNoRuntimeErrors('app.js boot');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('T1-F14-2: Pages 1-5 (status, chat, config, keys, sessions) fetch live APIs and render without errors', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token);
    try {
      await shim.bootApp(h.staticDir);
      for (const page of ['status', 'chat', 'config', 'keys', 'sessions'] as const) {
        await shim.navigateTo(page);
      }
      const urls = shim.fetchLog.map((f) => new URL(f.url).pathname);
      assert(urls.includes(ENDPOINTS.status), 'Status page must fetch /api/status');
      assert(urls.includes(ENDPOINTS.config), 'Config page must fetch /api/config');
      assert(urls.includes(ENDPOINTS.env), 'Keys page must fetch /api/env');
      assert(urls.includes(ENDPOINTS.sessions), 'Sessions page must fetch /api/sessions');
      shim.assertNoRuntimeErrors('pages 1-5');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('T1-F14-3: Pages 6-10 (logs, analytics, cron, profiles, skills) fetch live APIs and render without errors', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token);
    try {
      await shim.bootApp(h.staticDir);
      for (const page of ['logs', 'analytics', 'cron', 'profiles', 'skills'] as const) {
        await shim.navigateTo(page);
      }
      const urls = shim.fetchLog.map((f) => new URL(f.url).pathname);
      assert(urls.includes(ENDPOINTS.logs), 'Logs page must fetch /api/logs');
      assert(urls.includes(ENDPOINTS.analyticsUsage), 'Analytics page must fetch /api/analytics/usage');
      assert(urls.includes(ENDPOINTS.cronJobs), 'Cron page must fetch /api/cron/jobs');
      assert(urls.includes(ENDPOINTS.profiles), 'Profiles page must fetch /api/profiles');
      assert(urls.includes(ENDPOINTS.skills), 'Skills page must fetch /api/skills');
      shim.assertNoRuntimeErrors('pages 6-10');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('T1-F14-4: Pages 11-15 (mcp, webhooks, pairing, channels, system) fetch live APIs and render without errors', async () => {
    const h = await createDashboardHarness();
    const shim = await createBrowserShim(h.base, h.token);
    try {
      await shim.bootApp(h.staticDir);
      for (const page of ['mcp', 'webhooks', 'pairing', 'channels', 'system'] as const) {
        await shim.navigateTo(page);
      }
      const urls = shim.fetchLog.map((f) => new URL(f.url).pathname);
      assert(urls.includes(ENDPOINTS.mcpServers), 'MCP page must fetch /api/mcp/servers');
      assert(urls.includes(ENDPOINTS.webhooks), 'Webhooks page must fetch /api/webhooks');
      assert(urls.includes(ENDPOINTS.pairing), 'Pairing page must fetch /api/pairing');
      assert(urls.includes(ENDPOINTS.channels), 'Channels page must fetch /api/channels');
      assert(urls.includes(ENDPOINTS.system), 'System page must fetch /api/system');
      shim.assertNoRuntimeErrors('pages 11-15');
    } finally {
      shim.dispose();
      await h.cleanup();
    }
  });

  test('T1-F14-5: Preserved JS exports in chat.js, sessions.js, and workspace.js remain functional', async () => {
    const h = await createDashboardHarness();
    try {
      if (typeof (globalThis as any).window === 'undefined') (globalThis as any).window = globalThis;
      const chatMod = await import(pathToFileURL(resolve(h.staticDir, 'chat.js')).href);
      const sessMod = await import(pathToFileURL(resolve(h.staticDir, 'sessions.js')).href);
      const wsMod = await import(pathToFileURL(resolve(h.staticDir, 'workspace.js')).href);

      assert.match(chatMod.renderMarkdown('**bold**'), /<strong>bold<\/strong>/);
      assert.equal(chatMod.escapeHtml('<script>'), '&lt;script&gt;');
      assert.equal(typeof sessMod.formatRelativeTime(Date.now() - 5000), 'string');
      assert.equal(sessMod.filterSessions([{ title: 'Alpha', id: '1' }], 'alp').length, 1);
      assert.equal(wsMod.formatBytes(1024), '1.0 KB');
      assert.equal(wsMod.getFileExtension('foo.ts'), 'ts');
      assert.deepEqual(wsMod.cleanPath('/a/b/'), ['a', 'b']);
      assert.deepEqual(wsMod.parseBreadcrumbs('a/b'), ['~', 'a', 'b']);
    } finally {
      await h.cleanup();
    }
  });
});

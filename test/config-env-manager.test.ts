import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import { config as liveConfigSingleton } from '../src/config.js';
import {
  ENV_CATALOG,
  EnvManager,
  EnvManagerError,
  isRedactedPreview,
  isSecretKey,
  maskSecret,
  type EnvAuditEvent,
} from '../src/env-manager.js';
import {
  ConfigManager,
  ConfigManagerError,
} from '../src/config-manager.js';
import { createDashboardHarness } from './e2e-dashboard-harness.js';
import { DebugWebTransport } from '../src/transports/web.js';
import { HistoryStore } from '../src/history.js';
import { SessionsStore } from '../src/sessions.js';

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-m1-test-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

function cloneRuntimeConfig(): typeof liveConfigSingleton {
  const c = liveConfigSingleton;
  return {
    ...c,
    provider: { ...c.provider },
    workerProvider: { ...c.workerProvider },
    summaryProvider: { ...c.summaryProvider },
    learningProvider: { ...c.learningProvider },
    reviewProvider: { ...c.reviewProvider },
    fastProvider: { ...c.fastProvider },
    time: {
      defaultTimeZone: c.time.defaultTimeZone,
      ownerTimeZones: { ...c.time.ownerTimeZones },
    },
    learning: {
      ...c.learning,
      owners: new Set(c.learning.owners),
    },
    plugins: {
      ...c.plugins,
      names: new Set(c.plugins.names),
    },
    profile: { ...c.profile },
    claimCheck: { ...c.claimCheck },
    replyReview: { ...c.replyReview },
    discord: {
      ...c.discord,
      allowed: new Set(c.discord.allowed),
      owners: new Map(c.discord.owners),
    },
    telegramAllowed: new Set(c.telegramAllowed),
    groupMuteProtected: new Set(c.groupMuteProtected),
    webTools: { ...c.webTools },
    localDevices: { ...c.localDevices },
    desktopTrustedProxies: new Set(c.desktopTrustedProxies),
    speech: { ...c.speech },
    sandbox: {
      ...c.sandbox,
      allowed: new Set(c.sandbox.allowed),
    },
  };
}

test('ENV_CATALOG covers .env.example and .env.advanced.example with .env.example precedence', () => {
  const normalKeys = Object.keys(parseDotenv(readFileSync('.env.example', 'utf8')));
  const advKeys = Object.keys(parseDotenv(readFileSync('.env.advanced.example', 'utf8')));
  const catalogMap = new Map(ENV_CATALOG.map((e) => [e.key, e]));

  for (const key of normalKeys) {
    const entry = catalogMap.get(key);
    assert.ok(entry, `Missing .env.example key in ENV_CATALOG: ${key}`);
    assert.equal(entry.advanced, false, `Expected ${key} from .env.example to have advanced=false`);
  }
  for (const key of advKeys) {
    assert.ok(catalogMap.has(key), `Missing .env.advanced.example key in ENV_CATALOG: ${key}`);
  }
  assert.equal(catalogMap.get('LOCAL_DEVICES_PUBLIC_URL')?.advanced, false);
  assert.equal(catalogMap.get('OPENAI_API_KEY')?.isPassword, true);
  assert.equal(catalogMap.get('MONGODB_URI')?.isPassword, true);
  assert.equal(isSecretKey('CUSTOM_UNKNOWN_VAR'), true);
});

test('EnvManager span-preserving .env/.env.advanced editing, duplicates, backslash safety, and 0o600 permissions', async () => {
  await withTempDir((dir) => {
    const envPath = join(dir, '.env');
    const advPath = join(dir, '.env.advanced');
    const dataDir = join(dir, 'data');
    const env: Record<string, string | undefined> = {};

    writeFileSync(
      envPath,
      [
        '# Top comment',
        'OPENAI_MODEL=gpt-old',
        'export OPENAI_API_KEY="sk-old-secret-123456" # keep inline',
        'OPENAI_MODEL=gpt-middle',
        'MULTILINE_CERT="line1',
        'line2"',
        '# Footer comment',
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      advPath,
      ['# Advanced header', 'LOG_LEVEL=info', 'OPENAI_MODEL=gpt-adv-ignored', ''].join('\n'),
      'utf8',
    );

    const mgr = new EnvManager({ envPath, advancedPath: advPath, dataDir, env });

    // Precedence: .env (last duplicate wins) > .env.advanced
    const initial = mgr.listEnv();
    assert.equal(initial.writable, true);
    assert.equal(initial.dotenvWritable, true);
    assert.equal(initial.usingOverlay, false);
    const modelEntry = initial.keys.find((k) => k.key === 'OPENAI_MODEL');
    assert.equal(modelEntry?.value, 'gpt-middle');
    assert.equal(modelEntry?.source, 'env');
    const certEntry = initial.keys.find((k) => k.key === 'MULTILINE_CERT');
    assert.equal(certEntry?.custom, true);
    assert.equal(certEntry?.isPassword, true);
    assert.equal(certEntry?.value, null);
    assert.equal(certEntry?.maskedPreview, '«redacted-secret»');

    // Updating OPENAI_MODEL updates last span in .env, removes earlier duplicate, preserves comments & multiline
    const res1 = mgr.setEnv('OPENAI_MODEL', 'gpt-6-luna');
    assert.equal(res1.target, 'env');
    assert.equal(res1.isSet, true);
    assert.equal(res1.maskedPreview, null);
    assert.equal(env.OPENAI_MODEL, 'gpt-6-luna');
    assert.equal(statSync(envPath).mode & 0o777, 0o600);

    const updatedEnvRaw = readFileSync(envPath, 'utf8');
    assert.match(updatedEnvRaw, /# Top comment/);
    assert.match(updatedEnvRaw, /# Footer comment/);
    assert.match(updatedEnvRaw, /MULTILINE_CERT="line1\nline2"/);
    assert.equal(updatedEnvRaw.match(/OPENAI_MODEL=/g)?.length, 1);
    assert.equal(parseDotenv(updatedEnvRaw).OPENAI_MODEL, 'gpt-6-luna');

    // Updating secret in .env preserves export prefix and inline comment
    const res2 = mgr.setEnv('OPENAI_API_KEY', 'sk-new-secret-9876543210');
    assert.equal(res2.target, 'env');
    assert.equal(res2.maskedPreview, '«redacted:sk-n...3210»');
    const afterSecretRaw = readFileSync(envPath, 'utf8');
    assert.match(afterSecretRaw, /export OPENAI_API_KEY=sk-new-secret-9876543210 # keep inline/);

    // Updating advanced key writes to .env.advanced without polluting .env
    const res3 = mgr.setEnv('LOG_LEVEL', 'debug');
    assert.equal(res3.target, 'advanced');
    assert.equal(statSync(advPath).mode & 0o777, 0o600);
    const advRaw = readFileSync(advPath, 'utf8');
    assert.match(advRaw, /# Advanced header/);
    assert.equal(parseDotenv(advRaw).LOG_LEVEL, 'debug');
    assert.equal(parseDotenv(readFileSync(envPath, 'utf8')).LOG_LEVEL, undefined);

    // Backslash safety (avoiding dotenv "..." backslash bug)
    mgr.setEnv('BOT_PERSONALITY', 'C:\\Users\\mochi\\notes');
    assert.equal(
      parseDotenv(readFileSync(advPath, 'utf8')).BOT_PERSONALITY,
      'C:\\Users\\mochi\\notes',
    );

    // Custom key goes to .env and is masked
    mgr.setEnv('CUSTOM_SERVICE_FLAG', 'custom-secret-value-1234');
    const afterCustom = mgr.listEnv();
    const customEntry = afterCustom.keys.find((k) => k.key === 'CUSTOM_SERVICE_FLAG');
    assert.equal(customEntry?.custom, true);
    assert.equal(customEntry?.isPassword, true);
    assert.equal(customEntry?.value, null);
    assert.equal(customEntry?.maskedPreview, '«redacted:cust...1234»');

    // deleteEnv removes key cleanly while preserving comments and other keys
    const delRes = mgr.deleteEnv('OPENAI_MODEL');
    assert.equal(delRes.deleted, true);
    assert.equal(env.OPENAI_MODEL, undefined);
    const finalEnvRaw = readFileSync(envPath, 'utf8');
    assert.match(finalEnvRaw, /# Top comment/);
    assert.match(finalEnvRaw, /# Footer comment/);
    assert.equal(parseDotenv(finalEnvRaw).OPENAI_MODEL, undefined);
    assert.equal(readdirSync(dir).some((f) => f.includes('.tmp.')), false);

    // Filtering options on listEnv
    const normalOnly = mgr.listEnv({ includeAdvanced: false });
    assert.equal(normalOnly.keys.some((k) => k.key === 'LOG_LEVEL'), false);
    assert.equal(normalOnly.keys.some((k) => k.key === 'CUSTOM_SERVICE_FLAG'), true);
    const loggingOnly = mgr.listEnv({ category: 'logging' });
    assert.ok(loggingOnly.keys.length > 0);
    assert.ok(loggingOnly.keys.every((k) => k.category === 'logging'));
  });
});

test('EnvManager falls back to DATA_DIR/env-overlay.json (0o600) for non-regular, missing, or read-only .env', async () => {
  await withTempDir((dir) => {
    const dataDir = join(dir, 'data');
    const env: Record<string, string | undefined> = {};

    // Case 1: /dev/null and missing parent dir
    const devNullMgr = new EnvManager({
      envPath: '/dev/null',
      advancedPath: '/nonexistent-mochi-dir/.env.advanced',
      dataDir,
      env,
    });
    const info = devNullMgr.listEnv();
    assert.equal(info.dotenvWritable, false);
    assert.equal(info.writable, true);
    assert.equal(info.usingOverlay, true);

    const setRes = devNullMgr.setEnv('OPENAI_API_KEY', 'sk-overlay-secret-9999');
    assert.equal(setRes.target, 'overlay');
    assert.equal(env.OPENAI_API_KEY, 'sk-overlay-secret-9999');
    assert.equal(statSync(devNullMgr.overlayFile).mode & 0o777, 0o600);

    // Apply overlay to a fresh env map
    const hydratedEnv: Record<string, string | undefined> = {};
    const freshMgr = new EnvManager({
      envPath: '/dev/null',
      advancedPath: '/nonexistent-mochi-dir/.env.advanced',
      dataDir,
      env: hydratedEnv,
      syncOverlayOnInit: true,
    });
    assert.equal(hydratedEnv.OPENAI_API_KEY, 'sk-overlay-secret-9999');
    assert.equal(
      freshMgr.listEnv().keys.find((k) => k.key === 'OPENAI_API_KEY')?.source,
      'overlay',
    );
  });

  // Case 2: Read-only directory with existing .env key and tombstone deletion
  if (process.geteuid?.() !== 0) {
    await withTempDir((dir) => {
      const roDir = join(dir, 'ro');
      const dataDir = join(dir, 'data');
      mkdirSync(roDir, { mode: 0o755 });
      const envPath = join(roDir, '.env');
      writeFileSync(envPath, 'OPENAI_MODEL=ro-model\nOPENAI_API_KEY=sk-ro-key-12345678\n', 'utf8');
      chmodSync(envPath, 0o444);
      chmodSync(roDir, 0o555);

      try {
        const env: Record<string, string | undefined> = {};
        const mgr = new EnvManager({ envPath, dataDir, env });
        assert.equal(mgr.listEnv().dotenvWritable, false);
        assert.equal(mgr.listEnv().writable, true);

        const setRes = mgr.setEnv('OPENAI_MODEL', 'overlay-model');
        assert.equal(setRes.target, 'overlay');
        assert.equal(mgr.listEnv().keys.find((k) => k.key === 'OPENAI_MODEL')?.value, 'overlay-model');

        // Delete a key that lives in the read-only .env -> creates tombstone
        const delRes = mgr.deleteEnv('OPENAI_API_KEY');
        assert.equal(delRes.deleted, true);
        assert.equal(env.OPENAI_API_KEY, undefined);
        const keyEntry = mgr.listEnv().keys.find((k) => k.key === 'OPENAI_API_KEY');
        assert.equal(keyEntry?.isSet, false);
        assert.equal(keyEntry?.source, 'unset');

        const overlayJson = JSON.parse(readFileSync(mgr.overlayFile, 'utf8')) as {
          version: number;
          deleted: string[];
        };
        assert.equal(overlayJson.version, 1);
        assert.ok(overlayJson.deleted.includes('OPENAI_API_KEY'));
      } finally {
        chmodSync(roDir, 0o755);
        chmodSync(envPath, 0o644);
      }
    });
  }
});

test('EnvManager masking, redacted preview rejection, OS denylist, key format, and control-char guards', async () => {
  await withTempDir((dir) => {
    const envPath = join(dir, '.env');
    const dataDir = join(dir, 'data');
    const env: Record<string, string | undefined> = {};

    // Masking boundary checks
    assert.equal(maskSecret('short'), '«redacted-secret»');
    assert.equal(maskSecret('123456789012'), '«redacted-secret»');
    assert.equal(maskSecret('1234567890123'), '«redacted:1234...0123»');
    assert.equal(maskSecret('line1\nline2-very-long-secret'), '«redacted-secret»');

    assert.equal(isRedactedPreview('«redacted:sk-t...cdef»'), true);
    assert.equal(isRedactedPreview('«redacted-secret»'), true);
    assert.equal(isRedactedPreview('***'), true);
    assert.equal(isRedactedPreview('abcd...wxyz'), true);
    assert.equal(isRedactedPreview('[credential redacted]'), true);
    assert.equal(isRedactedPreview('[desktop access redacted]'), true);
    assert.equal(isRedactedPreview('[result access redacted]'), true);
    assert.equal(isRedactedPreview('[capability redacted]'), true);
    assert.equal(isRedactedPreview('sk-real-key-1234567890'), false);

    const mgr = new EnvManager({ envPath, dataDir, env });
    mgr.setEnv('OPENAI_API_KEY', 'sk-real-secret-value-9999');

    const redactedInputs = [
      '«redacted:sk-r...9999»',
      '«redacted-secret»',
      '***',
      '****',
      'sk-r...9999',
      '[credential redacted]',
      '[desktop access redacted]',
      '[result access redacted]',
      '[capability redacted]',
    ];
    for (const badVal of redactedInputs) {
      assert.throws(
        () => mgr.setEnv('OPENAI_API_KEY', badVal),
        (err: unknown) =>
          err instanceof EnvManagerError &&
          err.statusCode === 400 &&
          err.code === 'ENV_REDACTED_VALUE' &&
          err.message.includes('Refusing to save a redacted credential preview'),
      );
    }
    // Original secret remains intact
    assert.equal(env.OPENAI_API_KEY, 'sk-real-secret-value-9999');

    // OS denylist rejections
    const denylisted = [
      'LD_PRELOAD',
      'LD_LIBRARY_PATH',
      'DYLD_INSERT_LIBRARIES',
      'BASH_FUNC_MYFN',
      'PATH',
      'HOME',
      'SHELL',
      'USER',
      'LOGNAME',
      'UID',
      'EUID',
      'IFS',
      'ENV',
      'BASH_ENV',
      'ZDOTDIR',
      'TMPDIR',
      'TEMP',
      'TMP',
      'PWD',
      'OLDPWD',
      'NODE_OPTIONS',
      'NODE_PATH',
      'NODE_EXTRA_CA_CERTS',
      'PYTHONPATH',
      'PYTHONHOME',
      'PYTHONSTARTUP',
      'PERL5LIB',
      'PERL5OPT',
      'RUBYLIB',
      'RUBYOPT',
      'JAVA_TOOL_OPTIONS',
      '_JAVA_OPTIONS',
      'OPENSSL_CONF',
      'SSL_CERT_FILE',
      'SSL_CERT_DIR',
      'DOTENV_CONFIG_PATH',
      'DOTENV_KEY',
      'PROVIDER_API_KEY',
    ];
    for (const badKey of denylisted) {
      assert.throws(
        () => mgr.setEnv(badKey, 'some-value'),
        (err: unknown) =>
          err instanceof EnvManagerError &&
          err.statusCode === 400 &&
          err.code === 'ENV_DENYLISTED_KEY',
        `Expected ${badKey} to be denylisted`,
      );
    }

    // TZ is explicitly allowed!
    const tzRes = mgr.setEnv('TZ', 'America/New_York');
    assert.equal(tzRes.key, 'TZ');
    assert.equal(tzRes.isSet, true);

    // Invalid key formats
    for (const badKey of ['', 'lowercase', '1_START', 'BAD-KEY', 'BAD KEY', '_UNDERSCORE']) {
      assert.throws(
        () => mgr.setEnv(badKey, 'val'),
        (err: unknown) =>
          err instanceof EnvManagerError &&
          err.statusCode === 400 &&
          err.code === 'ENV_INVALID_KEY',
      );
    }

    // Control / NUL characters
    for (const badVal of ['abc\ndef', 'abc\rdef', 'abc\x00def', 'abc\x1bdef']) {
      assert.throws(
        () => mgr.setEnv('OPENAI_MODEL', badVal),
        (err: unknown) =>
          err instanceof EnvManagerError &&
          err.statusCode === 400 &&
          err.code === 'ENV_INVALID_VALUE',
      );
    }
  });
});

test('EnvManager revealEnv enforces 5/30s sliding-window rate limit, 404/400 errors, and secret-free audit log', async () => {
  await withTempDir((dir) => {
    const envPath = join(dir, '.env');
    const dataDir = join(dir, 'data');
    const auditLogPath = join(dir, 'logs', 'env-audit.log');
    const env: Record<string, string | undefined> = {};
    let currentNow = 1_700_000_000_000;
    const auditEvents: EnvAuditEvent[] = [];

    const mgr = new EnvManager({
      envPath,
      dataDir,
      auditLogPath,
      env,
      now: () => currentNow,
      onAudit: (ev) => auditEvents.push(ev),
    });

    const secretVal = 'sk-super-secret-reveal-998877';
    mgr.setEnv('OPENAI_API_KEY', secretVal);

    // 404 for unset key
    assert.throws(
      () => mgr.revealEnv('DISCORD_BOT_TOKEN', 'alice'),
      (err: unknown) =>
        err instanceof EnvManagerError &&
        err.statusCode === 404 &&
        err.code === 'ENV_KEY_NOT_FOUND',
    );

    // 400 for invalid key
    assert.throws(
      () => mgr.revealEnv('bad-key', 'alice'),
      (err: unknown) =>
        err instanceof EnvManagerError &&
        err.statusCode === 400 &&
        err.code === 'ENV_INVALID_KEY',
    );

    // Consume remaining 3 attempts of alice's 5/30s budget (2 were used above before lookup!)
    for (let i = 0; i < 3; i++) {
      currentNow += 1000;
      const revealed = mgr.revealEnv('OPENAI_API_KEY', 'alice');
      assert.deepEqual(revealed, { key: 'OPENAI_API_KEY', value: secretVal });
    }

    // 6th call within 30s throws 429 BEFORE key lookup (even for unset key!)
    assert.throws(
      () => mgr.revealEnv('NONEXISTENT_KEY', 'alice'),
      (err: unknown) =>
        err instanceof EnvManagerError &&
        err.statusCode === 429 &&
        err.code === 'ENV_RATE_LIMITED' &&
        (err.retryAfterSeconds ?? 0) > 0,
    );

    // Independent actor has own window
    assert.equal(mgr.revealEnv('OPENAI_API_KEY', 'bob').value, secretVal);

    // Advance clock past 30s window -> alice can reveal again
    currentNow += 30_001;
    assert.equal(mgr.revealEnv('OPENAI_API_KEY', 'alice').value, secretVal);

    // Verify audit log permissions and that secret value is NEVER logged
    assert.equal(existsSync(auditLogPath), true);
    assert.equal(statSync(auditLogPath).mode & 0o777, 0o600);
    const auditRaw = readFileSync(auditLogPath, 'utf8');
    assert.equal(auditRaw.includes(secretVal), false);
    const lines = auditRaw.trim().split('\n').map((l) => JSON.parse(l) as EnvAuditEvent);
    assert.equal(lines.length, 5);
    assert.equal(auditEvents.length, 5);
    assert.equal(lines[0]?.event, 'owner_env_reveal');
    assert.equal(lines[0]?.action, 'env/reveal');
    assert.equal(lines[0]?.key, 'OPENAI_API_KEY');
  });
});

test('EnvManager validateProviderKey supports roles, probes safely, and scrubs secrets from all errors', async () => {
  await withTempDir(async (dir) => {
    const server = createServer((req, res) => {
      if (req.url === '/ok/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-6-luna' }, { id: 'gpt-fast' }] }));
        return;
      }
      if (req.url === '/anth/v1/models') {
        if (req.headers['x-api-key'] === 'anth-key-123' && req.headers['anthropic-version']) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'claude-4' }] }));
          return;
        }
        res.writeHead(401).end();
        return;
      }
      if (req.url === '/unauth/v1/models') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad key' }));
        return;
      }
      if (req.url === '/nomodels/v1/models') {
        res.writeHead(404).end();
        return;
      }
      if (req.url === '/redirect/v1/models') {
        res.writeHead(307, { location: '/ok/v1/models' }).end();
        return;
      }
      res.writeHead(500).end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const mgr = new EnvManager({
        envPath: join(dir, '.env'),
        dataDir: join(dir, 'data'),
        env: {},
      });

      // Redacted preview rejected with 400
      await assert.rejects(
        () => mgr.validateProviderKey('openai', { apiKey: '«redacted:sk-a...1234»', baseUrl: `${base}/ok/v1` }),
        (err: unknown) =>
          err instanceof EnvManagerError && err.statusCode === 400 && err.code === 'ENV_REDACTED_VALUE',
      );

      // Unknown provider rejected with 400
      await assert.rejects(
        () => mgr.validateProviderKey('unknown_role'),
        (err: unknown) =>
          err instanceof EnvManagerError && err.statusCode === 400 && err.code === 'ENV_VALIDATION_ERROR',
      );

      // OpenAI probe 200
      const okRes = await mgr.validateProviderKey('openai', {
        apiKey: 'sk-valid-test-123456',
        baseUrl: `${base}/ok/v1`,
        model: 'gpt-6-luna',
      });
      assert.equal(okRes.valid, true);
      assert.equal(okRes.checked, true);
      assert.equal(okRes.status, 200);
      assert.deepEqual(okRes.models, ['gpt-6-luna', 'gpt-fast']);

      // Anthropic header probe 200
      const anthRes = await mgr.validateProviderKey('anthropic', {
        apiKey: 'anth-key-123',
        baseUrl: `${base}/anth/v1`,
      });
      assert.equal(anthRes.valid, true);
      assert.equal(anthRes.status, 200);

      // 401 unauthorized
      const unauthRes = await mgr.validateProviderKey('worker', {
        apiKey: 'sk-bad-key',
        baseUrl: `${base}/unauth/v1`,
      });
      assert.equal(unauthRes.valid, false);
      assert.equal(unauthRes.status, 401);
      assert.equal(unauthRes.error?.includes('sk-bad-key'), false);

      // 404 on /models treated as reachable
      const noModelsRes = await mgr.validateProviderKey('summary', {
        apiKey: 'sk-gateway-key',
        baseUrl: `${base}/nomodels/v1`,
      });
      assert.equal(noModelsRes.valid, true);
      assert.equal(noModelsRes.status, 404);

      // 307 redirect blocked by redirect: 'error'
      const redirectRes = await mgr.validateProviderKey('openai', {
        apiKey: 'sk-redirect-secret-xyz',
        baseUrl: `${base}/redirect/v1`,
      });
      assert.equal(redirectRes.valid, false);
      assert.equal(redirectRes.error?.includes('sk-redirect-secret-xyz'), false);

      // Network error containing literal short secret (< 8 chars) is scrubbed!
      const leakingMgr = new EnvManager({
        envPath: join(dir, '.env'),
        dataDir: join(dir, 'data'),
        env: {},
        fetchImpl: async () => {
          throw new Error('Upstream failed for key tiny99 and Bearer sk-abcdef123456');
        },
      });
      const leakCheck = await leakingMgr.validateProviderKey('openai', {
        apiKey: 'tiny99',
        baseUrl: `${base}/ok/v1`,
      });
      assert.equal(leakCheck.valid, false);
      assert.equal(leakCheck.error?.includes('tiny99'), false);
      assert.ok(leakCheck.error?.includes('[credential redacted]'));

      // Non-probing / special roles: builder, live, xai_voice, stt, gemini_video (probe: false)
      const builderRes = await mgr.validateProviderKey('builder', {
        apiKey: 'b-key',
        userId: 'user-1',
        privateKey: 'b-priv',
        model: 'builder-model',
      });
      assert.equal(builderRes.valid, true);
      assert.equal(builderRes.checked, false);

      const liveRes = await mgr.validateProviderKey('live', {
        apiKey: 'live-key',
        baseUrl: 'https://api.openai.com/v1',
      });
      assert.equal(liveRes.valid, true);
      assert.equal(liveRes.checked, false);

      const xaiRes = await mgr.validateProviderKey('xai_voice', {
        apiKey: 'xai-key',
      });
      assert.equal(xaiRes.valid, true);

      const sttRes = await mgr.validateProviderKey('stt', {
        apiKey: 'stt-key',
        baseUrl: `${base}/ok/v1`,
        probe: false,
      });
      assert.equal(sttRes.valid, true);
      assert.equal(sttRes.checked, false);

      const geminiInvalidUrl = await mgr.validateProviderKey('gemini_video', {
        apiKey: 'gem-key',
        baseUrl: 'http://insecure.example.com',
        probe: false,
      });
      assert.equal(geminiInvalidUrl.valid, false);

      const webToolsRes = await mgr.validateProviderKey('web_tools', {
        apiKey: 'ds-key',
        baseUrl: `${base}/ok/v1`,
      });
      assert.equal(webToolsRes.valid, true);
      assert.equal(webToolsRes.checked, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('ConfigManager schema, prototype-safe deep merge, secret rejection, validation, scoped reset, raw JSON & sync', async () => {
  const touchedEnv = [
    'MAX_REPLY_CHARS',
    'LOG_LEVEL',
    'OPENAI_MODEL',
    'CHAT_CONTEXT_TOKENS',
    'HISTORY_LIMIT',
  ] as const;
  const savedProcessEnv = Object.fromEntries(touchedEnv.map((k) => [k, process.env[k]]));
  try {
  await withTempDir((dir) => {
    const envPath = join(dir, '.env');
    const advPath = join(dir, '.env.advanced');
    const dataDir = join(dir, 'data');
    const env: Record<string, string | undefined> = {};
    const runtime = cloneRuntimeConfig();
    const loggerLevels: string[] = [];

    const envMgr = new EnvManager({ envPath, advancedPath: advPath, dataDir, env });
    const cfgMgr = new ConfigManager({
      dataDir,
      envManager: envMgr,
      runtimeConfig: runtime,
      loggerLevelSetter: (lvl) => {
        loggerLevels.push(lvl);
      },
      maxBytes: 32768,
    });

    // 1. Schema covers all 11 categories and dashboard.showTokenAnalytics defaults to true
    const schema = cfgMgr.getSchema();
    assert.deepEqual(
      schema.categories.map((c) => c.id),
      [
        'general',
        'chat',
        'models',
        'providers',
        'sandbox',
        'memory',
        'security',
        'voice',
        'logging',
        'channels',
        'dashboard',
      ],
    );
    const defaults = cfgMgr.getDefaults() as Record<string, Record<string, unknown>>;
    assert.equal(defaults.dashboard?.showTokenAnalytics, true);
    assert.equal(defaults.dashboard?.theme, 'default');
    assert.equal(defaults.dashboard?.font, 'system');
    assert.equal(defaults.dashboard?.layout, 'standard');
    assert.equal(defaults.dashboard?.sidebarCollapsed, false);
    assert.equal(defaults.dashboard?.autoRefreshIntervalMs, 5000);
    assert.equal(defaults.dashboard?.customCss, '');
    assert.equal(defaults.dashboard?.publicUrl, '');

    // 2. updateConfig deep-merges, preserves unknown keys, applies hot-reload & mirrors process.env without touching .env
    const update1 = cfgMgr.updateConfig({
      dashboard: { theme: 'midnight', showTokenAnalytics: false },
      chat: { maxReplyChars: 1800, maxOutputTokens: 4096 },
      logging: { logLevel: 'debug' },
      models: { chatModel: 'gpt-6-luna-fast', chatContextTokens: 128000 },
      mcp_servers: { demo: { transport: 'stdio', command: 'echo' } },
    });
    assert.equal(statSync(cfgMgr.filePath).mode & 0o777, 0o600);
    assert.ok(update1.applied.includes('dashboard.theme'));
    assert.ok(update1.applied.includes('chat.maxReplyChars'));
    assert.ok(update1.applied.includes('chat.maxOutputTokens'));
    assert.ok(update1.applied.includes('models.chatContextTokens'));
    assert.ok(update1.applied.includes('logging.logLevel'));
    assert.ok(update1.applied.includes('models.chatModel'));
    assert.deepEqual(update1.restartRequired, ['chat.maxOutputTokens']);
    assert.equal(runtime.maxReplyChars, 1800);
    assert.equal(runtime.chatContextTokens, 128000);
    assert.equal(runtime.logLevel, 'debug');
    assert.equal(runtime.model, 'gpt-6-luna-fast');
    assert.deepEqual(loggerLevels, ['debug']);
    // A live update no longer mirrors into process.env; only a stored boot override does.
    assert.equal(env.MAX_REPLY_CHARS, undefined);
    assert.equal(env.LOG_LEVEL, undefined);
    assert.equal(existsSync(envPath), false);
    assert.equal(existsSync(advPath), false);

    // Reload in a fresh ConfigManager instance
    const reloaded = new ConfigManager({ dataDir, runtimeConfig: undefined }).getConfig() as Record<
      string,
      Record<string, unknown>
    >;
    assert.equal(reloaded.dashboard?.theme, 'midnight');
    assert.equal(reloaded.dashboard?.layout, 'standard');
    assert.deepEqual((reloaded as Record<string, unknown>).mcp_servers, {
      demo: { transport: 'stdio', command: 'echo' },
    });

    // Crossing model family (e.g. deepseek) flags models.chatModel as restartRequired
    const crossFamily = cfgMgr.updateConfig({ models: { chatModel: 'deepseek-chat' } });
    assert.ok(crossFamily.restartRequired.includes('models.chatModel'));

    // Restart-required field is persisted in dashboard-config.json, flagged in restartRequired, and leaves .env untouched
    const restartUpdate = cfgMgr.updateConfig({ chat: { historyLimit: 80 } });
    assert.ok(restartUpdate.applied.includes('chat.historyLimit'));
    assert.ok(restartUpdate.restartRequired.includes('chat.historyLimit'));
    assert.equal(env.HISTORY_LIMIT, undefined);
    assert.equal(existsSync(envPath), false);

    // 3. Prototype pollution keys are ignored safely
    const protoPayload = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"bad":true},"dashboard":{"font":"jetbrains-mono"}}',
    ) as Record<string, unknown>;
    cfgMgr.updateConfig(protoPayload);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal((cfgMgr.getConfig() as Record<string, Record<string, unknown>>).dashboard?.font, 'jetbrains-mono');

    // 4. Secret rejection (400 CONFIG_SECRET_REJECTED)
    assert.throws(
      () => cfgMgr.updateConfig({ providers: { apiKey: 'sk-1234567890' } }),
      (err: unknown) =>
        err instanceof ConfigManagerError &&
        err.statusCode === 400 &&
        err.code === 'CONFIG_SECRET_REJECTED',
    );
    assert.throws(
      () => cfgMgr.updateConfig({ general: { personality: 'password is supersecretvalue' } }),
      (err: unknown) =>
        err instanceof ConfigManagerError &&
        err.statusCode === 400 &&
        err.code === 'CONFIG_SECRET_REJECTED',
    );
    assert.throws(
      () => cfgMgr.updateConfig({ providers: { chatBaseUrl: 'https://user:pass@example.com/v1' } }),
      (err: unknown) =>
        err instanceof ConfigManagerError &&
        err.statusCode === 400 &&
        err.code === 'CONFIG_SECRET_REJECTED',
    );

    // 5. Validation errors (400 CONFIG_VALIDATION_ERROR with field)
    assert.throws(
      () => cfgMgr.updateConfig({ chat: { maxReplyChars: 999999 } }),
      (err: unknown) =>
        err instanceof ConfigManagerError &&
        err.statusCode === 400 &&
        err.code === 'CONFIG_VALIDATION_ERROR' &&
        err.field === 'chat.maxReplyChars',
    );
    assert.throws(
      () => cfgMgr.updateConfig({ models: { reasoningEffort: 'ultra' } }),
      (err: unknown) =>
        err instanceof ConfigManagerError &&
        err.statusCode === 400 &&
        err.field === 'models.reasoningEffort',
    );
    assert.throws(
      () => cfgMgr.updateConfig({ general: { defaultTimeZone: 'Mars/Olympus_Mons' } }),
      (err: unknown) =>
        err instanceof ConfigManagerError &&
        err.statusCode === 400 &&
        err.field === 'general.defaultTimeZone',
    );
    assert.throws(
      () => cfgMgr.updateConfig({ sandbox: { memory: 'invalid-size' } }),
      (err: unknown) =>
        err instanceof ConfigManagerError &&
        err.statusCode === 400 &&
        err.field === 'sandbox.memory',
    );
    assert.throws(
      () => cfgMgr.updateConfig({ chat: { styleMode: 'custom', styleText: '', stylePath: '' } }),
      (err: unknown) =>
        err instanceof ConfigManagerError &&
        err.statusCode === 400 &&
        err.field === 'chat.styleMode',
    );

    // 6. Scoped reset preview & persisted reset
    const preview = cfgMgr.previewReset({ category: 'dashboard' });
    assert.equal(
      (preview.config.dashboard as Record<string, unknown>).theme,
      'default',
    );
    // Disk untouched by previewReset
    assert.equal(
      (cfgMgr.getConfig().dashboard as Record<string, unknown>).theme,
      'midnight',
    );

    const resetRes = cfgMgr.resetConfig({ category: 'dashboard' });
    assert.equal((resetRes.config.dashboard as Record<string, unknown>).theme, 'default');
    // Other categories & extension keys preserved
    assert.equal((resetRes.config.chat as Record<string, unknown>).maxReplyChars, 1800);
    assert.deepEqual(resetRes.config.mcp_servers, { demo: { transport: 'stdio', command: 'echo' } });

    assert.throws(
      () => cfgMgr.resetConfig({ category: 'nonexistent' }),
      (err: unknown) =>
        err instanceof ConfigManagerError &&
        err.statusCode === 404 &&
        err.code === 'CONFIG_NOT_FOUND',
    );

    // 7. Raw JSON editing + 413 payload cap
    const rawInfo = cfgMgr.getRaw();
    assert.equal(rawInfo.format, 'json');
    assert.equal(rawInfo.exists, true);
    const parsedRaw = JSON.parse(rawInfo.raw) as Record<string, Record<string, unknown>>;
    parsedRaw.dashboard!.layout = 'cockpit';
    delete parsedRaw.mcp_servers; // raw mode replaces file contents cleanly
    const rawUpdate = cfgMgr.updateRaw(JSON.stringify(parsedRaw, null, 2));
    assert.equal((rawUpdate.config.dashboard as Record<string, unknown>).layout, 'cockpit');
    assert.equal(rawUpdate.config.mcp_servers, undefined);

    assert.throws(
      () => cfgMgr.updateRaw('{bad json'),
      (err: unknown) => err instanceof ConfigManagerError && err.statusCode === 400,
    );
    assert.throws(
      () => cfgMgr.updateRaw('x'.repeat(40000)),
      (err: unknown) => err instanceof ConfigManagerError && err.statusCode === 413,
    );
  });
  } finally {
    for (const [k, v] of Object.entries(savedProcessEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('ConfigManager resolver precedence: default < env < override, runtime env reads, and reset fallback to env', async () => {
  await withTempDir((dir) => {
    const dataDir = join(dir, 'data');
    const savedEnv = {
      OPENAI_MODEL: process.env.OPENAI_MODEL,
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
      LLM_PROVIDER: process.env.LLM_PROVIDER,
      CHAT_MAX_STEPS: process.env.CHAT_MAX_STEPS,
    };
    const restoreEnv = () => {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };

    try {
      delete process.env.OPENAI_MODEL;
      delete process.env.OPENAI_BASE_URL;
      delete process.env.LLM_PROVIDER;
      delete process.env.CHAT_MAX_STEPS;

      const cfgMgr = new ConfigManager({ dataDir, runtimeConfig: undefined });

      // 1. Default only (no hardcoded vendor model)
      const defModel = cfgMgr.resolveField('models', 'chatModel');
      assert.deepEqual(defModel, { value: '', source: 'default', envVar: 'OPENAI_MODEL' });
      assert.equal((cfgMgr.getConfig().models as Record<string, unknown>).chatModel, '');
      assert.equal(cfgMgr.getConfigWithSources().sources.models?.chatModel, 'default');
      assert.equal(cfgMgr.getConfigWithSources().envVars.models?.chatModel, 'OPENAI_MODEL');

      // Field without envVar has only default/override
      const themeDefault = cfgMgr.resolveField('dashboard', 'theme');
      assert.deepEqual(themeDefault, { value: 'default', source: 'default' });
      assert.equal('envVar' in themeDefault, false);

      // 2. Env set AFTER construction is read dynamically
      process.env.OPENAI_MODEL = 'mimo-v2.6-flash';
      process.env.OPENAI_BASE_URL = 'https://api.xiaomimimo.com/v1';
      process.env.CHAT_MAX_STEPS = '18';

      assert.deepEqual(cfgMgr.resolveField('models', 'chatModel'), {
        value: 'mimo-v2.6-flash',
        source: 'env',
        envVar: 'OPENAI_MODEL',
      });
      assert.deepEqual(cfgMgr.resolveField('providers', 'chatBaseUrl'), {
        value: 'https://api.xiaomimimo.com/v1',
        source: 'env',
        envVar: 'OPENAI_BASE_URL',
      });
      assert.deepEqual(cfgMgr.resolveField('chat', 'maxSteps'), {
        value: 18,
        source: 'env',
        envVar: 'CHAT_MAX_STEPS',
      });
      const effectiveFromEnv = cfgMgr.getConfigWithSources();
      assert.equal((effectiveFromEnv.config.models as Record<string, unknown>).chatModel, 'mimo-v2.6-flash');
      assert.equal(effectiveFromEnv.sources.models?.chatModel, 'env');
      assert.equal((effectiveFromEnv.config.providers as Record<string, unknown>).chatBaseUrl, 'https://api.xiaomimimo.com/v1');
      assert.equal(effectiveFromEnv.sources.providers?.chatBaseUrl, 'env');

      // 3. Persisted override beats env
      cfgMgr.updateConfig({ models: { chatModel: 'override-model' }, dashboard: { theme: 'midnight' } });
      assert.deepEqual(cfgMgr.resolveField('models', 'chatModel'), {
        value: 'override-model',
        source: 'override',
        envVar: 'OPENAI_MODEL',
      });
      assert.deepEqual(cfgMgr.resolveField('dashboard', 'theme'), {
        value: 'midnight',
        source: 'override',
      });

      // 4. Empty string in persisted config is treated as unset and falls back to env
      cfgMgr.updateConfig({ models: { chatModel: '' } });
      assert.deepEqual(cfgMgr.resolveField('models', 'chatModel'), {
        value: 'mimo-v2.6-flash',
        source: 'env',
        envVar: 'OPENAI_MODEL',
      });

      // 5. Deleting override via resetConfig falls back to env
      cfgMgr.updateConfig({ models: { chatModel: 'override-model' } });
      const resetRes = cfgMgr.resetConfig({ keys: ['models.chatModel'] });
      assert.equal((resetRes.config.models as Record<string, unknown>).chatModel, 'mimo-v2.6-flash');
      assert.deepEqual(cfgMgr.resolveField('models', 'chatModel'), {
        value: 'mimo-v2.6-flash',
        source: 'env',
        envVar: 'OPENAI_MODEL',
      });
    } finally {
      restoreEnv();
    }
  });
});

test('GET /api/providers/models reports env values without gpt-6-luna, and PUT /api/providers/model reports reloadRequired accurately', async () => {
  const savedLiveModel = liveConfigSingleton.model;
  const h = await createDashboardHarness();
  try {
    // Seed environment with no dashboard-config.json file
    process.env.OPENAI_BASE_URL = 'https://api.xiaomimimo.com/v1';
    process.env.OPENAI_MODEL = 'mimo-v2.6-flash';
    delete process.env.LLM_PROVIDER;

    const res = await h.api('/api/providers/models');
    assert.equal(res.status, 200);
    assert.equal(res.rawText.includes('gpt-6-luna'), false, 'must not fabricate gpt-6-luna');
    const data = res.json<{
      provider: string;
      providerSource: string;
      baseUrl: string;
      baseUrlSource: string;
      activeModel: string;
      activeModelSource: string;
      models: Array<{ id: string; source: string }>;
    }>();
    assert.equal(data.provider, 'openai');
    assert.equal(data.providerSource, 'default');
    assert.equal(data.baseUrl, 'https://api.xiaomimimo.com/v1');
    assert.equal(data.baseUrlSource, 'env');
    assert.equal(data.activeModel, 'mimo-v2.6-flash');
    assert.equal(data.activeModelSource, 'env');
    assert.ok(data.models.some((m) => m.id === 'mimo-v2.6-flash'));

    // Cross-family switch (other -> deepseek) requires restart; must NOT claim hotReloaded: true
    const crossRes = await h.api('/api/providers/model', {
      method: 'PUT',
      body: JSON.stringify({ model: 'deepseek-chat' }),
    });
    assert.equal(crossRes.status, 200);
    const crossData = crossRes.json<{
      ok: boolean;
      activeModel: string;
      activeModelSource: string;
      reloadRequired: boolean;
      hotReloaded: boolean;
    }>();
    assert.equal(crossData.ok, true);
    assert.equal(crossData.activeModel, 'deepseek-chat');
    assert.equal(crossData.activeModelSource, 'override');
    assert.equal(crossData.reloadRequired, true);
    assert.equal(crossData.hotReloaded, false);

    // Same-family switch (other -> other) updates liveConfigSingleton.model and claims hotReloaded: true
    // First reset back to env (mimo-v2.6-flash, family 'other'), then switch to mimo-v2.6-pro
    await h.api('/api/config/reset', { method: 'POST', body: JSON.stringify({ keys: ['models.chatModel'] }) });
    process.env.OPENAI_MODEL = 'mimo-v2.6-flash';
    const sameRes = await h.api('/api/providers/model', {
      method: 'PUT',
      body: JSON.stringify({ model: 'mimo-v2.6-pro' }),
    });
    assert.equal(sameRes.status, 200);
    const sameData = sameRes.json<{
      ok: boolean;
      activeModel: string;
      activeModelSource: string;
      reloadRequired: boolean;
      hotReloaded: boolean;
    }>();
    assert.equal(sameData.ok, true);
    assert.equal(sameData.activeModel, 'mimo-v2.6-pro');
    assert.equal(sameData.activeModelSource, 'override');
    assert.equal(sameData.reloadRequired, false);
    assert.equal(sameData.hotReloaded, true);
    assert.equal(liveConfigSingleton.model, 'mimo-v2.6-pro');
  } finally {
    liveConfigSingleton.model = savedLiveModel;
    await h.cleanup();
  }

  // Also verify ConfigManager without runtimeConfig reports reloadRequired: true, hotReloaded: false
  await withTempDir(async (dir) => {
    const dataDir = join(dir, 'data');
    const sessionsDir = join(dataDir, 'sessions');
    mkdirSync(sessionsDir, { recursive: true });
    const envPath = join(dir, '.env');
    writeFileSync(envPath, '', 'utf8');
    const sessions = new SessionsStore(sessionsDir);
    const history = new HistoryStore(dataDir, 40, sessions);
    const isolatedEnv = new EnvManager({ envPath, dataDir, env: {} });
    const cfgMgr = new ConfigManager({ dataDir, envManager: isolatedEnv, runtimeConfig: undefined });
    const transport = new DebugWebTransport(
      { host: '127.0.0.1', port: 0, owner: '123', token: 'tok-no-rt' },
      { tunnelEnabled: false, dataDir, envPath, env: isolatedEnv, sessions, history, configManager: cfgMgr },
    );
    await transport.start(async () => {});
    try {
      const r = await fetch(`http://127.0.0.1:${transport.port}/api/providers/model`, {
        method: 'PUT',
        headers: { Authorization: 'Bearer tok-no-rt', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'mimo-v2.6-flash' }),
      });
      assert.equal(r.status, 200);
      const body = (await r.json()) as { ok: boolean; activeModel: string; reloadRequired: boolean; hotReloaded: boolean };
      assert.equal(body.ok, true);
      assert.equal(body.activeModel, 'mimo-v2.6-flash');
      assert.equal(body.reloadRequired, true);
      assert.equal(body.hotReloaded, false);
    } finally {
      await transport.stop();
    }
  });
});

test('ConfigManager.getRaw() returns defaults merged with persisted overrides without freezing env values', async () => {
  await withTempDir((dir) => {
    const dataDir = join(dir, 'data');
    const savedModel = process.env.OPENAI_MODEL;
    try {
      process.env.OPENAI_MODEL = 'env-only-model-xyz';
      const cfgMgr = new ConfigManager({ dataDir, runtimeConfig: undefined });

      // 1. With OPENAI_MODEL set in env and no config file, getRaw().raw has empty schema default, not env value
      const initialRaw = cfgMgr.getRaw();
      assert.equal(initialRaw.exists, false);
      assert.equal(initialRaw.raw.includes('env-only-model-xyz'), false);
      const parsed = JSON.parse(initialRaw.raw) as Record<string, Record<string, unknown>>;
      assert.equal(parsed.models?.chatModel, '');

      // 2. Saving getRaw().raw back via updateRaw() preserves env as the source of truth
      cfgMgr.updateRaw(initialRaw.raw);
      assert.deepEqual(cfgMgr.resolveField('models', 'chatModel'), {
        value: 'env-only-model-xyz',
        source: 'env',
        envVar: 'OPENAI_MODEL',
      });

      // 3. Explicit persisted override still round-trips through raw
      cfgMgr.updateConfig({ models: { chatModel: 'explicit-persisted-model' } });
      const withOverrideRaw = cfgMgr.getRaw();
      assert.equal(withOverrideRaw.exists, true);
      const parsedWithOverride = JSON.parse(withOverrideRaw.raw) as Record<string, Record<string, unknown>>;
      assert.equal(parsedWithOverride.models?.chatModel, 'explicit-persisted-model');

      parsedWithOverride.models!.chatModel = 'edited-via-raw-model';
      cfgMgr.updateRaw(JSON.stringify(parsedWithOverride, null, 2));
      assert.deepEqual(cfgMgr.resolveField('models', 'chatModel'), {
        value: 'edited-via-raw-model',
        source: 'override',
        envVar: 'OPENAI_MODEL',
      });
    } finally {
      if (savedModel === undefined) delete process.env.OPENAI_MODEL;
      else process.env.OPENAI_MODEL = savedModel;
    }
  });
});

test('Wave F: updateConfig and updateRaw leave .env byte-identical, mirror process.env, handle multiline prompts, and reset restores baseline', async () => {
  const touched = [
    'OPENAI_MODEL',
    'MAX_REPLY_CHARS',
    'BOT_PERSONALITY',
    'SYSTEM_PROMPT',
  ] as const;
  const saved = Object.fromEntries(touched.map((k) => [k, process.env[k]]));
  try {
    await withTempDir((dir) => {
      const envPath = join(dir, '.env');
      const advPath = join(dir, '.env.advanced');
      const dataDir = join(dir, 'data');
      const initialDotenv = '# Operator baseline\nOPENAI_MODEL=baseline-env-model\n';
      writeFileSync(envPath, initialDotenv, 'utf8');
      writeFileSync(advPath, '', 'utf8');

      process.env.OPENAI_MODEL = 'baseline-env-model';
      delete process.env.MAX_REPLY_CHARS;
      delete process.env.BOT_PERSONALITY;
      delete process.env.SYSTEM_PROMPT;

      const runtime = cloneRuntimeConfig();
      runtime.model = 'baseline-env-model';

      const envShadow: Record<string, string | undefined> = {};
      const envMgr = new EnvManager({ envPath, advancedPath: advPath, dataDir, env: envShadow });
      const cfgMgr = new ConfigManager({ dataDir, envManager: envMgr, runtimeConfig: runtime });

      // 1. A stored override applied at boot becomes the process baseline for this file.
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(
        join(dataDir, 'dashboard-config.json'),
        JSON.stringify({ models: { chatModel: 'boot-override-model' } }),
        'utf8',
      );
      const bootRes = cfgMgr.applyPersistedOverrides();
      assert.deepEqual(bootRes.applied, ['models.chatModel']);
      assert.equal(process.env.OPENAI_MODEL, 'boot-override-model');
      assert.equal(runtime.model, 'boot-override-model');

      // 2. A live update changes the runtime object, never .env and never process.env.
      const up1 = cfgMgr.updateConfig({
        models: { chatModel: 'ui-selected-model' },
        chat: { maxReplyChars: 1650 },
      });
      assert.equal(readFileSync(envPath, 'utf8'), initialDotenv);
      assert.equal(readFileSync(advPath, 'utf8'), '');
      assert.equal(runtime.model, 'ui-selected-model');
      assert.equal(runtime.maxReplyChars, 1650);
      assert.equal(process.env.OPENAI_MODEL, 'boot-override-model');
      assert.equal(process.env.MAX_REPLY_CHARS, undefined);
      assert.equal(up1.restartRequired.includes('models.chatModel'), false);

      // Multiline prompt fields are not process.env representable (the prompt is assembled
      // once at import time), so a live edit must ask for a restart rather than pretend.
      const upPrompt = cfgMgr.updateConfig({
        general: {
          personality: 'Line one\nLine two',
          systemPrompt: 'Prompt A\nPrompt B',
        },
      });
      assert.equal(upPrompt.restartRequired.includes('general.personality'), true);
      assert.equal(upPrompt.restartRequired.includes('general.systemPrompt'), true);
      assert.equal(runtime.personality, '');
      assert.equal(runtime.systemPrompt, '');
      assert.equal(process.env.BOT_PERSONALITY, undefined);
      assert.equal(process.env.SYSTEM_PROMPT, undefined);
      assert.equal(readFileSync(envPath, 'utf8'), initialDotenv);

      // 3. updateRaw writes only dashboard-config.json, leaves .env byte-identical, and mirrors process.env
      const rawBefore = cfgMgr.getRaw();
      const rawObj = JSON.parse(rawBefore.raw) as Record<string, Record<string, unknown>>;
      rawObj.models!.chatModel = 'raw-edited-model';
      rawObj.chat!.maxReplyChars = 1900;
      cfgMgr.updateRaw(JSON.stringify(rawObj, null, 2));
      assert.equal(readFileSync(envPath, 'utf8'), initialDotenv);
      assert.equal(readFileSync(advPath, 'utf8'), '');
      assert.equal(runtime.model, 'raw-edited-model');
      assert.equal(process.env.OPENAI_MODEL, 'boot-override-model');
      assert.equal(process.env.MAX_REPLY_CHARS, undefined);
      const persistedOnDisk = JSON.parse(readFileSync(cfgMgr.filePath, 'utf8')) as Record<string, Record<string, unknown>>;
      assert.equal(persistedOnDisk.models?.chatModel, 'raw-edited-model');

      // previewReset does not mutate process.env and previews the baseline env value
      const preview = cfgMgr.previewReset({ keys: ['models.chatModel', 'chat.maxReplyChars'] });
      assert.equal((preview.config.models as Record<string, unknown>).chatModel, 'baseline-env-model');
      assert.equal((preview.config.chat as Record<string, unknown>).maxReplyChars, 1200);
      assert.equal(process.env.OPENAI_MODEL, 'boot-override-model');
      assert.equal(process.env.MAX_REPLY_CHARS, undefined);

      // 4. resetConfig restores process.env baselines (including deleting previously unset vars) and leaves .env untouched
      const resetRes = cfgMgr.resetConfig({ keys: ['models.chatModel', 'chat.maxReplyChars'] });
      assert.equal(process.env.OPENAI_MODEL, 'baseline-env-model');
      assert.equal(process.env.MAX_REPLY_CHARS, undefined);
      assert.equal(Object.hasOwn(process.env, 'MAX_REPLY_CHARS'), false);
      assert.equal(runtime.model, 'baseline-env-model');
      assert.equal(runtime.maxReplyChars, 1200);
      assert.equal((resetRes.config.models as Record<string, unknown>).chatModel, 'baseline-env-model');
      assert.equal(readFileSync(envPath, 'utf8'), initialDotenv);
    });
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

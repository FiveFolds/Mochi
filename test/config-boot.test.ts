import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config as liveConfigSingleton } from '../src/config.js';
import {
  bootstrapStoredConfig,
  ConfigManager,
  type ConfigBootLogger,
} from '../src/config-manager.js';

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-boot-test-'));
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
    generation: {
      chat: { ...c.generation.chat },
      fast: { ...c.generation.fast },
      worker: { ...c.generation.worker },
      summary: { ...c.generation.summary },
      learning: { ...c.generation.learning },
      review: { ...c.generation.review },
    },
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

function createCaptureLogger(): {
  logger: ConfigBootLogger;
  infos: Array<{ obj: Record<string, unknown>; msg: string }>;
  warns: Array<{ obj: Record<string, unknown>; msg: string }>;
  debugs: Array<{ obj: Record<string, unknown>; msg: string }>;
} {
  const infos: Array<{ obj: Record<string, unknown>; msg: string }> = [];
  const warns: Array<{ obj: Record<string, unknown>; msg: string }> = [];
  const debugs: Array<{ obj: Record<string, unknown>; msg: string }> = [];
  return {
    infos,
    warns,
    debugs,
    logger: {
      info: (obj, msg) => infos.push({ obj, msg }),
      warn: (obj, msg) => warns.push({ obj, msg }),
      debug: (obj, msg) => debugs.push({ obj, msg }),
    },
  };
}

test('1. stored models.chatModel overrides runtime.model and logs override vs env', async () => {
  await withTempDir((dir) => {
    const savedModel = process.env.OPENAI_MODEL;
    try {
      process.env.OPENAI_MODEL = 'env-model';
      const runtime = cloneRuntimeConfig();
      runtime.model = 'env-model';

      const configPath = join(dir, 'dashboard-config.json');
      const rawContent = JSON.stringify({ models: { chatModel: 'stored-model' } });
      writeFileSync(configPath, rawContent, 'utf8');

      const cap = createCaptureLogger();
      const mgr = new ConfigManager({
        dataDir: dir,
        runtimeConfig: runtime,
        bootLogger: cap.logger,
      });

      const result = mgr.applyPersistedOverrides();
      assert.equal(runtime.model, 'stored-model');
      assert.deepEqual(result.applied, ['models.chatModel']);
      assert.deepEqual(result.skipped, []);
      assert.equal(result.parseError, undefined);

      // Verify per-field log + summary log + no writes to disk
      const fieldLog = cap.infos.find((entry) => entry.obj.field === 'models.chatModel');
      assert.ok(fieldLog);
      assert.deepEqual(fieldLog.obj, {
        field: 'models.chatModel',
        source: 'override',
        envVar: 'OPENAI_MODEL',
      });
      assert.match(fieldLog.msg, /stored-model/);
      assert.match(fieldLog.msg, /env-model/);

      const summaryLog = cap.infos.at(-1);
      assert.deepEqual(summaryLog?.obj, { applied: 1, skipped: 0 });

      assert.equal(readFileSync(configPath, 'utf8'), rawContent);
      assert.equal(existsSync(join(dir, '.env')), false);
    } finally {
      if (savedModel === undefined) delete process.env.OPENAI_MODEL;
      else process.env.OPENAI_MODEL = savedModel;
    }
  });
});

test('2. absent dashboard-config.json is a no-op with empty result and no throw', async () => {
  await withTempDir((dir) => {
    const runtime = cloneRuntimeConfig();
    runtime.model = 'env-model';
    runtime.botName = 'Kamakura';

    const cap = createCaptureLogger();
    const mgr = new ConfigManager({
      dataDir: dir,
      runtimeConfig: runtime,
      bootLogger: cap.logger,
    });

    const result = mgr.applyPersistedOverrides();
    assert.equal(runtime.model, 'env-model');
    assert.equal(runtime.botName, 'Kamakura');
    assert.deepEqual(result.applied, []);
    assert.deepEqual(result.skipped, []);
    assert.equal(result.parseError, undefined);
    assert.equal(cap.warns.length, 0);
    assert.deepEqual(cap.infos.at(-1)?.obj, { applied: 0, skipped: 0 });
  });
});

test('3. malformed JSON leaves runtime untouched, reports parseError once, and does not throw', async () => {
  await withTempDir((dir) => {
    const runtime = cloneRuntimeConfig();
    runtime.model = 'env-model';
    writeFileSync(join(dir, 'dashboard-config.json'), '{not-valid-json', 'utf8');

    const cap = createCaptureLogger();
    const mgr = new ConfigManager({
      dataDir: dir,
      runtimeConfig: runtime,
      bootLogger: cap.logger,
    });

    const result = mgr.applyPersistedOverrides();
    assert.equal(runtime.model, 'env-model');
    assert.deepEqual(result.applied, []);
    assert.deepEqual(result.skipped, []);
    assert.ok(typeof result.parseError === 'string' && result.parseError.length > 0);
    assert.equal(cap.warns.length, 1);
    assert.deepEqual(cap.infos.at(-1)?.obj, { applied: 0, skipped: 0 });
  });
});

test('4. invalid typed field is skipped and logged while valid overrides continue to apply', async () => {
  await withTempDir((dir) => {
    const savedModel = process.env.OPENAI_MODEL;
    try {
      const runtime = cloneRuntimeConfig();
      runtime.chatMaxSteps = 12;
      runtime.model = 'env-model';

      writeFileSync(
        join(dir, 'dashboard-config.json'),
        JSON.stringify({
          chat: { maxSteps: -1, maxReplyChars: 'not-a-number' },
          models: { chatModel: 'valid-model' },
        }),
        'utf8',
      );

      const cap = createCaptureLogger();
      const mgr = new ConfigManager({
        dataDir: dir,
        runtimeConfig: runtime,
        bootLogger: cap.logger,
      });

      const result = mgr.applyPersistedOverrides();
      assert.equal(runtime.chatMaxSteps, 12);
      assert.equal(runtime.model, 'valid-model');
      assert.equal(process.env.OPENAI_MODEL, 'valid-model');
      assert.deepEqual(result.applied, ['models.chatModel']);
      assert.deepEqual(result.skipped, ['chat.maxReplyChars', 'chat.maxSteps']);
      assert.equal(cap.warns.length, 2);
      assert.ok(cap.warns.some((w) => w.obj.field === 'chat.maxSteps'));
      assert.ok(cap.warns.some((w) => w.obj.field === 'chat.maxReplyChars'));
      assert.deepEqual(cap.infos.at(-1)?.obj, { applied: 1, skipped: 2 });
    } finally {
      if (savedModel === undefined) delete process.env.OPENAI_MODEL;
      else process.env.OPENAI_MODEL = savedModel;
    }
  });
});

test('5. dashboard category and unknown fields are not applied to runtime', async () => {
  await withTempDir((dir) => {
    const runtime = cloneRuntimeConfig();
    writeFileSync(
      join(dir, 'dashboard-config.json'),
      JSON.stringify({
        dashboard: { theme: 'midnight', font: 'jetbrains-mono' },
        mcp_servers: { demo: { transport: 'stdio' } },
        unknownSection: { foo: 'bar' },
      }),
      'utf8',
    );

    const cap = createCaptureLogger();
    const mgr = new ConfigManager({
      dataDir: dir,
      runtimeConfig: runtime,
      bootLogger: cap.logger,
    });

    const result = mgr.applyPersistedOverrides();
    assert.deepEqual(result.applied, []);
    assert.deepEqual(result.skipped, []);
    assert.equal('theme' in (runtime as Record<string, unknown>), false);
    assert.equal(cap.warns.length, 0);
  });
});

test('6. applying persisted overrides twice is idempotent and reports no duplicate work', async () => {
  await withTempDir((dir) => {
    const savedModel = process.env.OPENAI_MODEL;
    const savedMem = process.env.SANDBOX_MEMORY;
    try {
      const runtime = cloneRuntimeConfig();
      runtime.model = 'env-model';
      runtime.sandbox.memory = 3 * 1024 ** 3;
      writeFileSync(
        join(dir, 'dashboard-config.json'),
        JSON.stringify({
          models: { chatModel: 'stored-model' },
          sandbox: { memory: '4g' },
        }),
        'utf8',
      );

      const cap = createCaptureLogger();
      const mgr = new ConfigManager({
        dataDir: dir,
        runtimeConfig: runtime,
        bootLogger: cap.logger,
      });

      const first = mgr.applyPersistedOverrides();
      assert.equal(runtime.model, 'stored-model');
      assert.equal(runtime.sandbox.memory, 4 * 1024 ** 3);
      assert.deepEqual(first.applied, ['models.chatModel', 'sandbox.memory']);

      const second = mgr.applyPersistedOverrides();
      assert.equal(runtime.model, 'stored-model');
      assert.equal(runtime.sandbox.memory, 4 * 1024 ** 3);
      assert.deepEqual(second.applied, []);
      assert.deepEqual(second.skipped, []);
    } finally {
      if (savedModel === undefined) delete process.env.OPENAI_MODEL;
      else process.env.OPENAI_MODEL = savedModel;
      if (savedMem === undefined) delete process.env.SANDBOX_MEMORY;
      else process.env.SANDBOX_MEMORY = savedMem;
    }
  });
});

test('7. general category (general.botName) and non-hot-reloadable fields apply via bootstrapStoredConfig', async () => {
  await withTempDir((dir) => {
    const savedEnv = {
      BOT_NAME: process.env.BOT_NAME,
      ENABLE_PLUGINS: process.env.ENABLE_PLUGINS,
      HISTORY_LIMIT: process.env.HISTORY_LIMIT,
      OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    };
    try {
      const runtime = cloneRuntimeConfig();
      runtime.botName = 'Kamakura';
      runtime.historyLimit = 40;
      runtime.model = 'env-model';

      writeFileSync(
        join(dir, 'dashboard-config.json'),
        JSON.stringify({
          general: { botName: 'MochiBoot', pluginsEnabled: true },
          chat: { historyLimit: 80 },
          models: { chatModel: '' }, // empty string must not clobber env-backed runtime.model
          providers: { chatBaseUrl: 'https://api.openai.com/v1' },
        }),
        'utf8',
      );

      const cap = createCaptureLogger();
      const result = bootstrapStoredConfig({
        dataDir: dir,
        runtimeConfig: runtime,
        bootLogger: cap.logger,
      });

      assert.equal(runtime.botName, 'MochiBoot');
      assert.equal(runtime.plugins.enabled, true);
      assert.equal(runtime.historyLimit, 80);
      assert.equal(runtime.model, 'env-model');
      assert.equal(runtime.provider.baseUrl, 'https://api.openai.com/v1');
      assert.ok(result.applied.includes('general.botName'));
      assert.ok(result.applied.includes('general.pluginsEnabled'));
      assert.ok(result.applied.includes('chat.historyLimit'));
      assert.equal(result.applied.includes('models.chatModel'), false);
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

test('8. Wave F: boot mirrors applied overrides to process.env, resetConfig restores baseline, unbound fields are skipped without env mutation, and multiline prompts log debug', async () => {
  await withTempDir((dir) => {
    const saved = {
      OPENAI_MODEL: process.env.OPENAI_MODEL,
      EMBEDDING_BASE_URL: process.env.EMBEDDING_BASE_URL,
      BOT_PERSONALITY: process.env.BOT_PERSONALITY,
    };
    try {
      process.env.OPENAI_MODEL = 'env-model';
      delete process.env.EMBEDDING_BASE_URL;
      delete process.env.BOT_PERSONALITY;

      const runtime = cloneRuntimeConfig();
      runtime.model = 'env-model';
      runtime.personality = '';

      writeFileSync(
        join(dir, 'dashboard-config.json'),
        JSON.stringify({
          models: { chatModel: 'stored-model' },
          providers: { embeddingBaseUrl: 'http://127.0.0.1:11434' },
          general: { personality: 'First line\nSecond line' },
        }),
        'utf8',
      );

      const cap = createCaptureLogger();
      const mgr = new ConfigManager({
        dataDir: dir,
        runtimeConfig: runtime,
        bootLogger: cap.logger,
      });

      const bootRes = mgr.applyPersistedOverrides();
      // Bound field applied & mirrored to process.env
      assert.equal(runtime.model, 'stored-model');
      assert.equal(process.env.OPENAI_MODEL, 'stored-model');
      assert.ok(bootRes.applied.includes('models.chatModel'));

      // Unbound field with envVar (FIND-075) is applied & mirrored to process.env at boot
      assert.ok(bootRes.applied.includes('providers.embeddingBaseUrl'));
      assert.equal(process.env.EMBEDDING_BASE_URL, 'http://127.0.0.1:11434');

      // Multiline prompt applied to runtime object, skipped from env mirror, logged at debug (not warn)
      assert.equal(runtime.personality, 'First line\nSecond line');
      assert.equal(process.env.BOT_PERSONALITY, undefined);
      assert.ok(bootRes.applied.includes('general.personality'));
      assert.equal(cap.warns.length, 0);
      assert.ok(cap.debugs.some((d) => d.obj.field === 'general.personality'));

      // resetConfig restores OPENAI_MODEL to env-model and runtime.model follows
      const resetRes = mgr.resetConfig({ keys: ['models.chatModel'] });
      assert.equal(process.env.OPENAI_MODEL, 'env-model');
      assert.equal(runtime.model, 'env-model');
      assert.equal((resetRes.config.models as Record<string, unknown>).chatModel, 'env-model');
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

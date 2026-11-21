import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_PROFILE_ID,
  MAX_SOUL_BYTES,
  ProfileError,
  ProfilesStore,
  profiles,
  profilesStore,
} from '../src/profiles.js';

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'mochi-profiles-test-'));
}

function assertProfileError(fn: () => unknown, status: 400 | 404 | 409, code?: string): ProfileError {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof ProfileError, `Expected ProfileError, got ${String(caught)}`);
  assert.equal(caught.status, status);
  if (code) assert.equal(caught.code, code);
  return caught;
}

test('built-in default profile is auto-seeded with permissions and persona without mutating ./persona.md', () => {
  const dir = makeTempDir();
  try {
    const repoPersonaBefore = existsSync(resolve('persona.md')) ? readFileSync(resolve('persona.md'), 'utf8') : null;
    const store = new ProfilesStore(dir);

    const active = store.getActive();
    assert.equal(active.id, DEFAULT_PROFILE_ID);
    assert.equal(active.isDefault, true);
    assert.equal(active.displayName, 'Default');
    assert.equal(store.getActiveId(), DEFAULT_PROFILE_ID);

    const list = store.list();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.id, DEFAULT_PROFILE_ID);

    const profilesDir = join(dir, 'profiles');
    const defaultDir = join(profilesDir, 'default');
    const activeJson = join(profilesDir, 'active.json');
    const defaultJson = join(defaultDir, 'profile.json');
    const defaultSoul = join(defaultDir, 'SOUL.md');

    assert.equal(statSync(profilesDir).mode & 0o777, 0o700);
    assert.equal(statSync(defaultDir).mode & 0o777, 0o700);
    assert.equal(statSync(activeJson).mode & 0o777, 0o600);
    assert.equal(statSync(defaultJson).mode & 0o777, 0o600);
    assert.equal(lstatSync(activeJson).isSymbolicLink(), false);

    if (repoPersonaBefore !== null && repoPersonaBefore.trim()) {
      assert.equal(statSync(defaultSoul).mode & 0o777, 0o600);
      assert.equal(active.soul, repoPersonaBefore);
      assert.equal(store.getSoul('default'), repoPersonaBefore);
      assert.equal(readFileSync(resolve('persona.md'), 'utf8'), repoPersonaBefore);
    }

    assert.equal(readdirSync(profilesDir).some((n) => n.endsWith('.tmp')), false);
    assert.equal(readdirSync(defaultDir).some((n) => n.endsWith('.tmp')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ID validation, active.json non-collision, and default profile protection', () => {
  const dir = makeTempDir();
  try {
    const store = new ProfilesStore(dir);

    for (const invalid of ['', 'Default', 'bad space', '../escape', 'a/b', '-lead', '_lead', 'a.b', 'a'.repeat(65)]) {
      assertProfileError(() => store.create({ id: invalid }), 400, 'INVALID_PROFILE_ID');
      assertProfileError(() => store.get(invalid), 400, 'INVALID_PROFILE_ID');
    }

    const maxId = 'a' + 'b0_-'.repeat(15) + 'xyz';
    assert.equal(maxId.length, 64);
    assert.equal(store.create({ id: maxId }).id, maxId);
    assert.equal(store.create({ id: 'a' }).id, 'a');

    // Profile named 'active' does not collide with active.json
    const activeNamed = store.create({ id: 'active', displayName: 'Active Profile' });
    assert.equal(activeNamed.id, 'active');
    assert.equal(store.setActive('active').id, 'active');
    assert.equal(store.getActiveId(), 'active');
    assert.ok(existsSync(join(dir, 'profiles', 'active.json')));
    assert.ok(existsSync(join(dir, 'profiles', 'active', 'profile.json')));

    // Default protections
    assertProfileError(() => store.create({ id: 'default' }), 409, 'PROFILE_ALREADY_EXISTS');
    assertProfileError(() => store.delete('default'), 400, 'RESERVED_PROFILE');
    assertProfileError(() => store.update('default', { id: 'renamed' }), 400, 'RESERVED_PROFILE');
    assertProfileError(() => store.update('default', { newId: 'renamed' }), 400, 'RESERVED_PROFILE');
    assertProfileError(() => store.rename('default', 'renamed'), 400, 'RESERVED_PROFILE');

    // Mutable fields on default can be updated and isDefault remains true
    const updatedDefault = store.update('default', {
      displayName: 'Primary',
      description: 'Updated default',
      model: 'gpt-5',
      reasoningEffort: 'medium',
    });
    assert.equal(updatedDefault.id, 'default');
    assert.equal(updatedDefault.isDefault, true);
    assert.equal(updatedDefault.displayName, 'Primary');
    assert.equal(updatedDefault.model, 'gpt-5');
    assert.equal(updatedDefault.reasoningEffort, 'medium');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CRUD, persistence across reloads, active switching, rename rollback, and deletion fallback', () => {
  const dir = makeTempDir();
  try {
    const store1 = new ProfilesStore(dir);
    const work = store1.create({
      id: 'work',
      displayName: 'Work Mode',
      description: 'Coding focus',
      model: 'gpt-5',
      provider: 'openai',
      systemPrompt: 'Focus on code.',
      soul: 'Concise engineer soul.',
      reasoningEffort: 'high',
      enabledSkills: ['git', 'testing', 'git'],
      disabledSkills: ['memes'],
      mcpServers: ['github'],
      config: { chatMaxSteps: 20, nested: { a: 1 } },
      env: { CUSTOM_MODE: 'strict' },
    });
    assert.equal(work.isDefault, false);
    assert.deepEqual(work.enabledSkills, ['git', 'testing']);
    assert.equal(statSync(join(dir, 'profiles', 'work')).mode & 0o777, 0o700);
    assert.equal(statSync(join(dir, 'profiles', 'work', 'profile.json')).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'profiles', 'work', 'SOUL.md')).mode & 0o777, 0o600);

    assertProfileError(() => store1.create({ id: 'work' }), 409, 'PROFILE_ALREADY_EXISTS');
    assertProfileError(() => store1.setActive('missing'), 404, 'PROFILE_NOT_FOUND');

    store1.setActive('work');
    assert.equal(store1.getActive().id, 'work');

    // Reload from disk in fresh store instance
    const store2 = new ProfilesStore(dir);
    assert.equal(store2.getActive().id, 'work');
    assert.equal(store2.get('work')?.soul, 'Concise engineer soul.');
    const listed = store2.list();
    assert.equal(listed[0]!.id, 'default');
    assert.equal(listed[1]!.id, 'work');

    // Update & clear nullable fields
    const updated = store2.update('work', {
      model: null,
      provider: '',
      soul: null,
      reasoningEffort: null,
      enabledSkills: null,
    });
    assert.equal(updated.createdAt, work.createdAt);
    assert.ok(updated.updatedAt >= work.updatedAt);
    assert.equal(updated.model, undefined);
    assert.equal(updated.provider, undefined);
    assert.equal(updated.soul, undefined);
    assert.equal(updated.reasoningEffort, undefined);
    assert.equal(updated.enabledSkills, undefined);
    assert.equal(existsSync(join(dir, 'profiles', 'work', 'SOUL.md')), false);

    // Rename active profile atomically (including SOUL.md)
    store2.setSoul('work', 'Moved soul');
    assertProfileError(() => store2.update('work', { id: 'a', newId: 'b' }), 400, 'VALIDATION_ERROR');
    store2.create({ id: 'taken' });
    assertProfileError(() => store2.rename('work', 'taken'), 409, 'PROFILE_ALREADY_EXISTS');

    const renamed = store2.rename('work', 'work-v2');
    assert.equal(renamed.id, 'work-v2');
    assert.equal(renamed.soul, 'Moved soul');
    assert.equal(existsSync(join(dir, 'profiles', 'work')), false);
    assert.equal(store2.get('work'), undefined);
    assert.equal(store2.getActiveId(), 'work-v2');
    assert.equal(store2.getSoul('work-v2'), 'Moved soul');

    // Delete active profile falls back to default
    store2.delete('work-v2');
    assert.equal(store2.get('work-v2'), undefined);
    assert.equal(store2.getActiveId(), 'default');
    assert.equal(store2.getActive().id, 'default');
    assertProfileError(() => store2.delete('work-v2'), 404, 'PROFILE_NOT_FOUND');

    // Corrupt active.json falls back cleanly to default
    writeFileSync(join(dir, 'profiles', 'active.json'), '{broken json', { mode: 0o600 });
    assert.equal(store2.getActiveId(), 'default');
    assert.equal(store2.getActive().id, 'default');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SOUL.md size/null validation and missing profile handling', () => {
  const dir = makeTempDir();
  try {
    const store = new ProfilesStore(dir);
    store.create({ id: 'soul-test' });
    assert.equal(store.getSoul('soul-test'), '');

    store.setSoul('soul-test', '# Custom Soul\nCalm and direct.');
    assert.equal(store.getSoul('soul-test'), '# Custom Soul\nCalm and direct.');
    assert.equal(store.get('soul-test')?.soul, '# Custom Soul\nCalm and direct.');

    assertProfileError(() => store.getSoul('nope'), 404, 'PROFILE_NOT_FOUND');
    assertProfileError(() => store.setSoul('nope', 'hi'), 404, 'PROFILE_NOT_FOUND');
    assertProfileError(() => store.setSoul('soul-test', 'bad\0null'), 400, 'VALIDATION_ERROR');
    assertProfileError(
      () => store.setSoul('soul-test', 'x'.repeat(MAX_SOUL_BYTES + 1)),
      400,
      'VALIDATION_ERROR',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cloneFrom / cloneConfig / cloneAll strips channels, allowlists, and credentials', () => {
  const dir = makeTempDir();
  try {
    const store = new ProfilesStore(dir);
    store.create({
      id: 'source',
      displayName: 'Source Profile',
      description: 'Base coding template',
      model: 'gpt-5',
      provider: 'openai',
      systemPrompt: 'Base prompt',
      soul: 'Source SOUL content',
      reasoningEffort: 'high',
      enabledSkills: ['code-review'],
      disabledSkills: ['browser'],
      mcpServers: ['filesystem'],
      config: {
        chatMaxSteps: 16,
        uiTheme: 'dark',
        platforms: { telegram: { token: '12345678:ABCdefGHIjklMNOpqrsTUVwxyz' } },
        channels: { discord: { enabled: true } },
        discord: { botToken: 'secret-discord' },
        whatsapp: { authDir: '/var/lib/wa' },
        gateway: { token: 'gw-token' },
        oauth: { access_token: 'oa-token' },
        auth: { password: 'pw' },
        credentials: { key: 'k' },
        telegramToken: '1234567:ABCDEFGHIJKLMNOPQRSTUVWX',
        allowedUsers: ['user-1'],
        safeNested: {
          keep: 'yes',
          embeddedSecret: 'sk-1234567890abcdef',
        },
      },
      env: {
        DEFAULT_TIMEZONE: 'America/New_York',
        CHAT_STYLE_MODE: 'persona',
        TELEGRAM_BOT_TOKEN: '1234567:ABCDEFGHIJKLMNOPQRSTUVWX',
        DISCORD_BOT_TOKEN: 'discord-secret-val',
        DISCORD_OWNER_IDS: '{"1":"owner"}',
        WHATSAPP_ALLOWED_NUMBERS: '+15551234567',
        SANDBOX_ALLOWED_USERS: 'owner',
        OPENAI_API_KEY: 'sk-live-secret-key-9999',
        CUSTOM_SECRET: 'top-secret',
        SAFE_WITH_CREDENTIAL_VALUE: 'Bearer my-bearer-secret-token',
      },
    });

    // Default cloneFrom -> cloneConfig (no SOUL.md, no env, stripped config)
    const clonedConfig = store.create({
      id: 'cloned-cfg',
      cloneFrom: 'source',
      description: 'Override desc',
    });
    assert.equal(clonedConfig.displayName, 'cloned-cfg');
    assert.equal(clonedConfig.description, 'Override desc');
    assert.equal(clonedConfig.model, 'gpt-5');
    assert.equal(clonedConfig.provider, 'openai');
    assert.equal(clonedConfig.systemPrompt, 'Base prompt');
    assert.equal(clonedConfig.reasoningEffort, 'high');
    assert.deepEqual(clonedConfig.enabledSkills, ['code-review']);
    assert.deepEqual(clonedConfig.disabledSkills, ['browser']);
    assert.deepEqual(clonedConfig.mcpServers, ['filesystem']);
    assert.equal(clonedConfig.soul, undefined);
    assert.equal(clonedConfig.env, undefined);
    assert.deepEqual(clonedConfig.config, {
      chatMaxSteps: 16,
      uiTheme: 'dark',
      safeNested: { keep: 'yes' },
    });

    // cloneAll -> copies SOUL.md + safe non-channel non-secret env, still strips channel/secret keys
    const clonedAll = store.create({
      id: 'cloned-all',
      cloneFrom: 'source',
      cloneAll: true,
      model: 'gpt-5-mini',
    });
    assert.equal(clonedAll.model, 'gpt-5-mini');
    assert.equal(clonedAll.soul, 'Source SOUL content');
    assert.equal(store.getSoul('cloned-all'), 'Source SOUL content');
    assert.deepEqual(clonedAll.env, {
      DEFAULT_TIMEZONE: 'America/New_York',
      CHAT_STYLE_MODE: 'persona',
    });
    assert.deepEqual(clonedAll.config, {
      chatMaxSteps: 16,
      uiTheme: 'dark',
      safeNested: { keep: 'yes' },
    });

    assertProfileError(() => store.create({ id: 'bad-src', cloneFrom: 'missing' }), 404, 'PROFILE_NOT_FOUND');
    assertProfileError(() => store.create({ id: 'bad-id', cloneFrom: '../evil' }), 400, 'INVALID_PROFILE_ID');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('env validation rejects denylist vars, bad keys, and redacted sentinels', () => {
  const dir = makeTempDir();
  try {
    const store = new ProfilesStore(dir);
    for (const badKey of ['lower_key', '1STARTS_NUM', 'BAD-KEY', '']) {
      assertProfileError(() => store.create({ id: 'e1', env: { [badKey]: 'x' } }), 400, 'VALIDATION_ERROR');
    }
    for (const denied of ['LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'PATH', 'PYTHONPATH', 'NODE_OPTIONS', 'HOME', 'SHELL', 'DATA_DIR', 'DOTENV_CONFIG_PATH', 'MONGODB_URI']) {
      assertProfileError(() => store.create({ id: 'e2', env: { [denied]: '/evil' } }), 400, 'VALIDATION_ERROR');
    }
    for (const sentinel of ['«redacted:sk-1...abcd»', '«redacted-secret»', '****', '***', 'abcd...wxyz', '[credential redacted]']) {
      assertProfileError(() => store.create({ id: 'e3', env: { MY_API_KEY: sentinel } }), 400, 'VALIDATION_ERROR');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('symlink and path traversal attacks are rejected with UNSAFE_PATH', () => {
  const dir = makeTempDir();
  const outside = makeTempDir();
  try {
    const store = new ProfilesStore(dir);
    store.create({ id: 'victim', soul: 'secret' });

    // Symlinked SOUL.md
    writeFileSync(join(outside, 'outside.md'), 'hijacked');
    rmSync(join(dir, 'profiles', 'victim', 'SOUL.md'));
    symlinkSync(join(outside, 'outside.md'), join(dir, 'profiles', 'victim', 'SOUL.md'));
    assertProfileError(() => store.get('victim'), 400, 'UNSAFE_PATH');
    assertProfileError(() => store.getSoul('victim'), 400, 'UNSAFE_PATH');
    assertProfileError(() => store.setSoul('victim', 'new'), 400, 'UNSAFE_PATH');

    // Symlinked profile directory
    const evilDir = join(outside, 'evil-profile');
    mkdirSync(evilDir);
    symlinkSync(evilDir, join(dir, 'profiles', 'symdir'));
    assertProfileError(() => store.get('symdir'), 400, 'UNSAFE_PATH');
    assertProfileError(() => store.list(), 400, 'UNSAFE_PATH');

    // Dangling symlink profile directory
    rmSync(join(dir, 'profiles', 'symdir'));
    symlinkSync(join(outside, 'nonexistent-target'), join(dir, 'profiles', 'dangling'));
    assertProfileError(() => store.create({ id: 'dangling' }), 400, 'UNSAFE_PATH');
    rmSync(join(dir, 'profiles', 'dangling'));

    // Symlinked profile.json
    rmSync(join(dir, 'profiles', 'victim', 'SOUL.md'));
    rmSync(join(dir, 'profiles', 'victim', 'profile.json'));
    symlinkSync(join(outside, 'outside.md'), join(dir, 'profiles', 'victim', 'profile.json'));
    assertProfileError(() => store.get('victim'), 400, 'UNSAFE_PATH');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('exportProfile and importProfile enforce bundle validation, secret stripping, and conflict policies', () => {
  const dirA = makeTempDir();
  const dirB = makeTempDir();
  try {
    const storeA = new ProfilesStore(dirA);
    storeA.create({
      id: 'research',
      displayName: 'Researcher',
      description: 'Deep analysis profile',
      model: 'gpt-5',
      provider: 'openai',
      systemPrompt: 'Analyze carefully.',
      soul: 'Methodical researcher soul.',
      reasoningEffort: 'xhigh',
      enabledSkills: ['web-search'],
      disabledSkills: ['exec'],
      mcpServers: ['arxiv'],
      config: {
        temperature: 0.2,
        platforms: { telegram: { token: '1234567:ABCDEFGHIJKLMNOPQRSTUVWX' } },
        auth: { secret: 'nope' },
        inlineCred: 'sk-1234567890abcdef',
      },
      env: {
        OPENAI_API_KEY: 'sk-live-do-not-export',
        DEFAULT_TIMEZONE: 'UTC',
      },
    });

    const bundle = storeA.exportProfile('research');
    assert.equal(bundle.format, 'mochi-profile-bundle');
    assert.equal(bundle.version, 1);
    assert.equal(bundle.profile.id, 'research');
    assert.equal(bundle.profile.soul, 'Methodical researcher soul.');
    assert.equal('env' in bundle.profile, false);
    assert.deepEqual(bundle.profile.config, { temperature: 0.2 });

    assertProfileError(() => storeA.exportProfile('missing'), 404, 'PROFILE_NOT_FOUND');

    const storeB = new ProfilesStore(dirB);
    const imported = storeB.importProfile(bundle);
    assert.equal(imported.id, 'research');
    assert.equal(imported.soul, 'Methodical researcher soul.');
    assert.equal(storeB.getSoul('research'), 'Methodical researcher soul.');
    assert.equal(imported.isDefault, false);

    // Default conflict policy -> 409
    assertProfileError(() => storeB.importProfile(bundle), 409, 'PROFILE_ALREADY_EXISTS');

    // Rename conflict policy -> research-1, research-2
    const r1 = storeB.importProfile(bundle, { onConflict: 'rename' });
    const r2 = storeB.importProfile(bundle, { onConflict: 'rename' });
    assert.equal(r1.id, 'research-1');
    assert.equal(r2.id, 'research-2');

    // Overwrite conflict policy (including protecting default isDefault: true)
    const modifiedBundle = structuredClone(bundle);
    modifiedBundle.profile.displayName = 'Researcher Updated';
    modifiedBundle.profile.soul = 'Updated soul';
    const overwritten = storeB.importProfile(modifiedBundle, { onConflict: 'overwrite' });
    assert.equal(overwritten.displayName, 'Researcher Updated');
    assert.equal(overwritten.createdAt, imported.createdAt);
    assert.equal(storeB.getSoul('research'), 'Updated soul');

    const defaultOverwrite = storeB.importProfile(modifiedBundle, { id: 'default', overwrite: true });
    assert.equal(defaultOverwrite.id, 'default');
    assert.equal(defaultOverwrite.isDefault, true);

    // Malformed bundles -> 400 INVALID_BUNDLE
    for (const badBundle of [
      null,
      'string',
      { format: 'wrong', version: 1, exportedAt: 1, profile: { id: 'a', displayName: 'A' } },
      { format: 'mochi-profile-bundle', version: 2, exportedAt: 1, profile: { id: 'a', displayName: 'A' } },
      { format: 'mochi-profile-bundle', version: 1, exportedAt: 1, extra: true, profile: { id: 'a', displayName: 'A' } },
      { format: 'mochi-profile-bundle', version: 1, exportedAt: 1, profile: { id: 'INVALID', displayName: 'A' } },
      { format: 'mochi-profile-bundle', version: 1, exportedAt: 1, profile: { id: 'a', displayName: '   ' } },
      { format: 'mochi-profile-bundle', version: 1, exportedAt: 1, profile: { id: 'a', displayName: 'A', soul: 'x'.repeat(MAX_SOUL_BYTES + 1) } },
    ]) {
      assertProfileError(() => storeB.importProfile(badBundle), 400, 'INVALID_BUNDLE');
    }

    // Untrusted bundle config with channel tokens is stripped on import
    const dirtyBundle = {
      format: 'mochi-profile-bundle',
      version: 1,
      exportedAt: Date.now(),
      profile: {
        id: 'imported-clean',
        displayName: 'Clean Import',
        description: '',
        config: {
          safeOpt: 42,
          discord: { botToken: 'evil' },
          platforms: { telegram: { token: '1234567:ABCDEFGHIJKLMNOPQRSTUVWX' } },
        },
      },
    };
    const cleanedImport = storeB.importProfile(dirtyBundle);
    assert.deepEqual(cleanedImport.config, { safeOpt: 42 });
  } finally {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test('no .tmp files remain after operations or errors and permissions are enforced', () => {
  const dir = makeTempDir();
  try {
    const store = new ProfilesStore(dir);
    store.create({ id: 'perm-test', soul: 'initial' });
    const profilesDir = join(dir, 'profiles');
    const profileDir = join(profilesDir, 'perm-test');

    // Drifted directory permissions are hardened back to 0o700 on write
    chmodSync(profileDir, 0o755);
    store.setSoul('perm-test', 'updated');
    assert.equal(statSync(profileDir).mode & 0o777, 0o700);
    assert.equal(statSync(join(profileDir, 'SOUL.md')).mode & 0o777, 0o600);

    // Failed operations leave no .tmp artifacts
    assertProfileError(() => store.setSoul('perm-test', 'x'.repeat(MAX_SOUL_BYTES + 1)), 400, 'VALIDATION_ERROR');
    assertProfileError(() => store.update('perm-test', { env: { PATH: '/tmp' } }), 400, 'VALIDATION_ERROR');
    assertProfileError(() => store.rename('perm-test', 'default'), 409, 'PROFILE_ALREADY_EXISTS');

    assert.equal(readdirSync(profilesDir).some((n) => n.endsWith('.tmp')), false);
    assert.equal(readdirSync(profileDir).some((n) => n.endsWith('.tmp')), false);
    assert.equal(store.getSoul('perm-test'), 'updated');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hermetic singleton isolation respects test/bootstrap.ts DATA_DIR and never touches ./data/profiles', () => {
  const store = profilesStore();
  assert.equal(store, profiles);
  assert.equal(store.getActive().id, 'default');
  assert.ok(process.env.DATA_DIR);
  assert.ok(existsSync(join(process.env.DATA_DIR, 'profiles', 'active.json')));
  assert.equal(existsSync(resolve('data', 'profiles')), false);

  // Subprocess isolation with explicit DATA_DIR and zero side effects on import
  const subDir = makeTempDir();
  try {
    const out = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        [
          "import { existsSync } from 'node:fs';",
          "import { join } from 'node:path';",
          "const { profilesStore } = await import('./src/profiles.ts');",
          "const beforeImportAccess = existsSync(join(process.env.DATA_DIR, 'profiles'));",
          "const p = profilesStore().create({ id: 'sub-iso', displayName: 'Sub' });",
          "console.log(JSON.stringify({ beforeImportAccess, id: p.id, existsAfter: existsSync(join(process.env.DATA_DIR, 'profiles', 'sub-iso', 'profile.json')) }));",
        ].join(' '),
      ],
      {
        env: {
          ...process.env,
          DOTENV_CONFIG_PATH: '/nonexistent-kamakura-offline-test',
          DATA_DIR: subDir,
        },
        encoding: 'utf8',
      },
    );
    const parsed = JSON.parse(out.trim());
    assert.deepEqual(parsed, { beforeImportAccess: false, id: 'sub-iso', existsAfter: true });
  } finally {
    rmSync(subDir, { recursive: true, force: true });
  }
});

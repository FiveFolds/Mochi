import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { addVoiceGuest, extraVoiceGuests, onVoiceGuestsChanged } from '../src/voice-guests.js';
import { knownVoiceCallers, matchVoiceCaller, voiceCallerTools } from '../src/voice-caller-tools.js';
import { voiceConfig } from '../src/discord-voice-config.js';
import { config } from '../src/config.js';
import type { IncomingMessage } from '../src/types.js';

test('runtime voice guest additions persist and validate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-guests-'));
  const path = join(dir, 'voice-guests.json');
  try {
    let fired = 0;
    const off = onVoiceGuestsChanged(() => fired++);
    try {
      assert.deepEqual(extraVoiceGuests(path), []);
      assert.deepEqual(addVoiceGuest('333333333333333333', path), { added: true, guests: ['333333333333333333'] });
      assert.deepEqual(addVoiceGuest('333333333333333333', path), { added: false, guests: ['333333333333333333'] });
      assert.equal(fired, 1);
      assert.deepEqual(extraVoiceGuests(path), ['333333333333333333']);
      assert.throws(() => addVoiceGuest('not-an-id', path));
    } finally { off(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('voiceConfig merges runtime guests from the private file without touching owners or self', async () => {
  const { VOICE_GUESTS_FILE } = await import('../src/voice-guests.js');
  const { writeFileSync, rmSync } = await import('node:fs');
  const env = { DISCORD_VOICE_ENABLED: 'true', DISCORD_VOICE_PROVIDER: 'gemini', DISCORD_VOICE_SELF_ID: '222222222222222222', DISCORD_VOICE_USER_TOKEN: 'token', SANDBOX_ALLOWED_USERS: 'discord-111111111111111111', DISCORD_VOICE_ALLOWED_USERS: '111111111111111111', DISCORD_VOICE_OWNER_IDS: '{"111111111111111111":"discord-111111111111111111"}', GEMINI_LIVE_API_KEY: 'k', DISCORD_VOICE_BACKEND_BASE_URL: 'https://backend.example/v1', DISCORD_VOICE_BACKEND_API_KEY: 'b', DISCORD_VOICE_BACKEND_MODEL: 'm' };
  try {
    assert.deepEqual([...voiceConfig(env).guests], []);
    writeFileSync(VOICE_GUESTS_FILE, JSON.stringify({ version: 1, guests: ['333333333333333333', '111111111111111111', '222222222222222222', 'bad'] }), { mode: 0o600 });
    assert.deepEqual([...voiceConfig(env).guests], ['333333333333333333']);
    rmSync(VOICE_GUESTS_FILE, { force: true });
  } finally { rmSync(VOICE_GUESTS_FILE, { force: true }); }
});

test('voiceConfig parses group-call authorizers separately from owners and guests', async () => {
  const env = { DISCORD_VOICE_ENABLED: 'true', DISCORD_VOICE_PROVIDER: 'gemini', DISCORD_VOICE_SELF_ID: '222222222222222222', DISCORD_VOICE_USER_TOKEN: 'token', SANDBOX_ALLOWED_USERS: 'discord-111111111111111111', DISCORD_VOICE_ALLOWED_USERS: '111111111111111111', DISCORD_VOICE_OWNER_IDS: '{"111111111111111111":"discord-111111111111111111"}', GEMINI_LIVE_API_KEY: 'k', DISCORD_VOICE_BACKEND_BASE_URL: 'https://backend.example/v1', DISCORD_VOICE_BACKEND_API_KEY: 'b', DISCORD_VOICE_BACKEND_MODEL: 'm', DISCORD_VOICE_GROUP_CALLERS: '333333333333333333, 444444444444444444' };
  assert.deepEqual([...voiceConfig(env).groupCallers], ['333333333333333333', '444444444444444444']);
  for (const bad of ['111111111111111111', '222222222222222222', 'not-an-id']) {
    assert.throws(() => voiceConfig({ ...env, DISCORD_VOICE_GROUP_CALLERS: bad }), /Invalid voice group caller list/);
  }
  const { groupVoiceInstructions } = await import('../src/discord-voice-service.js');
  assert.match(groupVoiceInstructions(voiceConfig(env)), /GROUP VOICE CALL/);
});

test('caller name resolution finds Discord group members without guessing ambiguous names', () => {
  const people = [
    { id: 'discord-guest:111111111111111111', name: 'lz', nickname: 'home server' },
    { id: 'discord-guest:111111111111111111', name: 'lz', nickname: '' },
    { id: 'discord-guest:222222222222222222', name: 'makeify', nickname: '' },
    { id: 'discord:999999999999999999', name: 'owner', nickname: '' },
  ];
  const candidates = knownVoiceCallers(people, { 'channel:1': [{ senderId: 'discord-guest:333333333333333333', sender: 'Urosh (guest)' }] });
  assert.deepEqual(matchVoiceCaller('lz', candidates).matched, { id: '111111111111111111', names: ['lz', 'home server'] });
  assert.equal(matchVoiceCaller('home server', candidates).matched?.id, '111111111111111111');
  assert.equal(matchVoiceCaller('urosh', candidates).matched?.id, '333333333333333333');
  assert.equal(matchVoiceCaller('444444444444444444', candidates).matched?.id, '444444444444444444');
  const ambiguous = matchVoiceCaller('e', candidates);
  assert.equal(ambiguous.matched, undefined);
  assert.ok((ambiguous.choices?.length ?? 0) >= 2);
});

test('add_voice_caller is owner-only, rejects owners/self and applies new callers', async () => {
  const saved = { self: process.env.DISCORD_VOICE_SELF_ID, allowed: process.env.DISCORD_VOICE_ALLOWED_USERS, guests: process.env.DISCORD_VOICE_GUEST_IDS };
  process.env.DISCORD_VOICE_SELF_ID = '222222222222222222';
  process.env.DISCORD_VOICE_ALLOWED_USERS = '111111111111111111';
  process.env.DISCORD_VOICE_GUEST_IDS = '';
  const added: string[] = [];
  if (!config.sandbox.allowed.has('owner1')) { config.sandbox.allowed.add('owner1'); added.push('owner1'); }
  const owner: IncomingMessage = { transport: 'telegram', chatId: 'owner1', id: 'm1', senderId: 'owner1', sender: 'owner', text: 'let 333333333333333333 call you', isGroup: false, addressed: true, timestamp: 0 };
  const guest: IncomingMessage = { ...owner, id: 'm2', senderId: 'discord-guest:333333333333333333' };
  const tools = voiceCallerTools(owner) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
  assert.equal(Object.hasOwn(voiceCallerTools(guest), 'add_voice_caller'), false, 'guests never see the tool');
  try {
    assert.equal((await tools.add_voice_caller!.execute({ person: '333333333333333333' }, { toolCallId: 't', messages: [] })).added, true);
    assert.equal((await tools.add_voice_caller!.execute({ person: '333333333333333333' }, { toolCallId: 't', messages: [] })).already, true);
    assert.match(String((await tools.add_voice_caller!.execute({ person: '111111111111111111' }, { toolCallId: 't', messages: [] })).reason), /owner/);
    assert.match(String((await tools.add_voice_caller!.execute({ person: '222222222222222222' }, { toolCallId: 't', messages: [] })).reason), /account/);
  } finally {
    const { rmSync } = await import('node:fs');
    const { VOICE_GUESTS_FILE } = await import('../src/voice-guests.js');
    rmSync(VOICE_GUESTS_FILE, { force: true });
    for (const id of added) config.sandbox.allowed.delete(id);
    if (saved.self === undefined) delete process.env.DISCORD_VOICE_SELF_ID; else process.env.DISCORD_VOICE_SELF_ID = saved.self;
    if (saved.allowed === undefined) delete process.env.DISCORD_VOICE_ALLOWED_USERS; else process.env.DISCORD_VOICE_ALLOWED_USERS = saved.allowed;
    if (saved.guests === undefined) delete process.env.DISCORD_VOICE_GUEST_IDS; else process.env.DISCORD_VOICE_GUEST_IDS = saved.guests;
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {parseServices, ServicesConfigError} from '../src/plugins/services/config.js';
import {serviceTools, servicesPlugin} from '../src/plugins/services/index.js';
import {restartService, type ServicesRuntime} from '../src/plugins/services/health.js';
import type {IncomingMessage} from '../src/types.js';

const TRUSTED = 'discord-guest:333333333333333333';
const config = parseServices({
  timeoutMs: 2000, cooldownMs: 60000,
  services: [{id: 'forgejo', label: 'Forgejo', container: 'forgejo', restart: true, trustedGuests: ['333333333333333333']}],
});

const runtime = (): ServicesRuntime => ({
  probe: async () => ({ok: false}),
  state: async () => ({status: 'exited', running: false}),
  restart: async () => {},
  now: () => 1_000_000,
});

function guest(senderId: string): IncomingMessage {
  return {transport: 'discord', chatId: 'channel:1', senderId, sender: 'makieify (guest)', isGroup: true, authenticatedOwner: false, text: 'restart forgejo', id: '1', timestamp: 0};
}

test('a bare Discord id is stored in the form she actually has', () => {
  assert.deepEqual(config.services[0]!.trustedGuests, [TRUSTED]);
});

test('a named trusted guest may restart; any other guest may not', async () => {
  const trusted = await serviceTools(guest(TRUSTED), {config, runtime: runtime()}).restart_service.execute!({service: 'forgejo'}, {} as never) as {restarted: boolean};
  assert.equal(trusted.restarted, true);

  const stranger = await serviceTools(guest('discord-guest:999999999999999999'), {config, runtime: runtime()}).restart_service.execute!({service: 'forgejo'}, {} as never) as {restarted: boolean; reason: string};
  assert.equal(stranger.restarted, false);
  assert.match(stranger.reason, /Only the owner can restart/);
});

test('a display name or an unlisted service is never enough', async () => {
  // A sender id that merely looks like the display name must not match.
  const impostor = await serviceTools(guest('makieify'), {config, runtime: runtime()}).restart_service.execute!({service: 'forgejo'}, {} as never) as {restarted: boolean};
  assert.equal(impostor.restarted, false);
});

test('trustedGuests without restart:true is a config error, not a silent grant', () => {
  assert.throws(() => parseServices({services: [{id: 'x', label: 'X', container: 'c', trustedGuests: ['333333333333333333']}]}), ServicesConfigError);
});

test('a malformed trusted id is rejected', () => {
  for (const bad of [['nonsense'], ['discord-guest:12'], ['user@example.com']])
    assert.throws(() => parseServices({services: [{id: 'x', label: 'X', container: 'c', restart: true, trustedGuests: bad}]}), ServicesConfigError, JSON.stringify(bad));
});

test('the cooldown still applies to a trusted guest', async () => {
  let bounced = 0;
  const down: ServicesRuntime = {...runtime(), restart: async () => { bounced++; }};
  const cooldowns = new Map<string, number>();
  await restartService(config, 'forgejo', down, cooldowns);
  const again = await restartService(config, 'forgejo', down, cooldowns);
  assert.equal(again.ok, false);
  assert.equal(bounced, 1);
});

test('restart_service is exposed to guest turns so a trusted guest can reach it', () => {
  assert.ok(servicesPlugin.guestTools?.includes('services_status'));
  assert.ok(servicesPlugin.guestTools?.includes('restart_service'));
});

test('the restart cooldown is shared across turns, not recreated per turn', async () => {
  const cfg = parseServices({ services: [{ id: 'cooldowntest', label: 'Cooldown', container: 'cd', restart: true, trustedGuests: ['333333333333333333'] }] });
  let bounced = 0; let healthy = false;
  const down: ServicesRuntime = { ...runtime(), probe: async () => healthy ? {ok: true, status: 200} : {ok: false}, restart: async () => { bounced++; healthy = true; } };
  const first = await serviceTools(guest(TRUSTED), { config: cfg, runtime: down }).restart_service.execute!({ service: 'cooldowntest' }, {} as never) as { restarted: boolean };
  assert.equal(first.restarted, true);
  assert.equal(bounced, 1);
  healthy = false;
  const second = await serviceTools(guest(TRUSTED), { config: cfg, runtime: down }).restart_service.execute!({ service: 'cooldowntest' }, {} as never) as { restarted: boolean; reason: string };
  assert.equal(second.restarted, false);
  assert.equal(bounced, 1);
  assert.match(second.reason, /already restarted/);
});

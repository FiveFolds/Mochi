import test from 'node:test';
import assert from 'node:assert/strict';
import {parseServices, ServicesConfigError} from '../src/plugins/services/config.js';
import {probeService, restartService, type ServicesRuntime} from '../src/plugins/services/health.js';

const config = parseServices({
  timeoutMs: 2000, cooldownMs: 60000,
  services: [
    {id: 'forgejo', label: 'Forgejo', url: 'https://git.example.dev/', container: 'forgejo', restart: true},
    {id: 'jellyfin', label: 'Jellyfin', url: 'http://jellyfin:8096/', container: 'jellyfin'},
    {id: 'site', label: 'The site', url: 'https://example.dev/'},
  ],
});

function runtime(overrides: Partial<ServicesRuntime> = {}): ServicesRuntime {
  return {
    probe: async () => ({ok: true, status: 200}),
    state: async () => ({status: 'running', running: true}),
    restart: async () => {},
    now: () => 1_000_000,
    ...overrides,
  };
}

test('only a declared id, container and url is ever used', () => {
  assert.deepEqual(config.services.map(s => s.id), ['forgejo', 'jellyfin', 'site']);
  assert.equal(config.services[0]!.url, 'https://git.example.dev/');
  assert.equal(config.services[0]!.container, 'forgejo');
});

test('a config cannot smuggle in a command, a path or credentials', () => {
  for (const bad of [
    {services: [{id: 'x', label: 'X', container: 'a; rm -rf /'}]},
    {services: [{id: 'x', label: 'X', container: '../../etc'}]},
    {services: [{id: 'x', label: 'X', url: 'file:///etc/passwd'}]},
    {services: [{id: 'x', label: 'X', url: 'https://user:pass@example.dev/'}]},
    {services: [{id: 'x', label: 'X'}]},
    {services: [{id: 'BAD ID', label: 'X', container: 'ok'}]},
    {services: [{id: 'a', label: 'A', container: 'ok'}, {id: 'a', label: 'B', container: 'ok2'}]},
  ]) assert.throws(() => parseServices(bad), ServicesConfigError, JSON.stringify(bad));
});

test('a 4xx still means the service is up; 5xx means it is down', async () => {
  const entry = config.services[1]!;
  const up = await probeService(entry, runtime({probe: async () => ({ok: true, status: 401})}), 2000);
  assert.equal(up.health, 'up');
  const down = await probeService(entry, runtime({probe: async () => ({ok: false, status: 502})}), 2000);
  assert.equal(down.health, 'down');
});

test('a stopped container is down even if the page is cached by something in front of it', async () => {
  const result = await probeService(config.services[1]!, runtime({
    probe: async () => ({ok: true, status: 200}),
    state: async () => ({status: 'exited', running: false}),
  }), 2000);
  assert.equal(result.health, 'down');
  assert.match(result.detail, /not running/);
});

test('a running container with a broken app is down', async () => {
  const result = await probeService(config.services[1]!, runtime({probe: async () => ({ok: false, status: 503})}), 2000);
  assert.equal(result.health, 'down');
});

test('a healthy service is never restarted', async () => {
  let bounced = 0;
  const result = await restartService(config, 'forgejo', runtime({restart: async () => { bounced++; }}), new Map());
  assert.equal(result.ok, false);
  assert.equal(bounced, 0);
  assert.match(result.reason, /up right now/);
});

test('a service without restart:true is never restarted, even when down', async () => {
  let bounced = 0;
  const down = runtime({probe: async () => ({ok: false}), restart: async () => { bounced++; }});
  const result = await restartService(config, 'jellyfin', down, new Map());
  assert.equal(result.ok, false);
  assert.equal(bounced, 0);
  assert.match(result.reason, /not set up to be restarted/);
});

test('an unknown id is refused rather than matching something else', async () => {
  const result = await restartService(config, 'forgejo-dev', runtime(), new Map());
  assert.equal(result.ok, false);
  assert.match(result.reason, /no service called/);
});

test('a down, restartable service is restarted once and then cooled down', async () => {
  let bounced = 0;
  let healthy = false;
  const down: ServicesRuntime = runtime({
    probe: async () => healthy ? {ok: true, status: 200} : {ok: false},
    restart: async () => { bounced++; healthy = true; },
  });
  const cooldowns = new Map<string, number>();
  const first = await restartService(config, 'forgejo', down, cooldowns);
  assert.equal(first.ok, true);
  assert.equal(bounced, 1);
  assert.match(first.reason, /answering again/);

  // Force it down again immediately: the cooldown, not the health check, must stop a second bounce.
  healthy = false;
  const second = await restartService(config, 'forgejo', down, cooldowns);
  assert.equal(second.ok, false);
  assert.equal(bounced, 1);
  assert.match(second.reason, /already restarted/);
});

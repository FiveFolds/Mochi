import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { DebugWebTransport } from '../src/transports/web.js';
import { LocalDevices } from '../src/local-devices.js';
import { FactsStore } from '../src/facts.js';
import { sqlite } from '../src/sqlite.js';
import { hash, namespace } from '../src/keys.js';
import { ConfigManager } from '../src/config-manager.js';

test('FIND-037 & FIND-038: malformed/oversized /api/auth/login, /api/sessions 413, and WS maxPayload', async () => {
  const dir = join(tmpdir(), 'mochi-wave1-sec-' + randomUUID());
  await fs.mkdir(dir, { recursive: true });
  const token = 't'.repeat(32);
  const transport = new DebugWebTransport(
    { host: '127.0.0.1', port: 0, owner: '100001', token, workspaceDir: dir },
    { tunnelEnabled: false, dataDir: dir, workspaceRoot: dir },
  );
  await transport.start(() => {});
  const base = `http://127.0.0.1:${transport.port}`;
  try {
    // 1. text/plain on /api/auth/login -> 415 without crashing server
    const r415 = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'not json',
    });
    assert.equal(r415.status, 415);

    // 2. Malformed JSON on /api/auth/login -> 400
    const r400 = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(r400.status, 400);

    // 3. Oversized (>8KiB) body on /api/auth/login -> 413
    const r413 = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'x'.repeat(10000) }),
    });
    assert.equal(r413.status, 413);

    // 4. Oversized (>32KiB) POST /api/sessions -> 413 (not 400)
    const s413 = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'a'.repeat(40000) }),
    });
    assert.equal(s413.status, 413);

    // 5. Unauthenticated WebSocket frame >1MiB -> closed with 1009 (Message Too Big)
    const closeCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${transport.port}/ws`);
      ws.once('open', () => {
        ws.send('x'.repeat(1200 * 1024));
      });
      ws.once('close', (code) => resolve(code));
      ws.once('error', () => { /* ws emits error after 1009 */ });
      setTimeout(() => reject(new Error('WS close timeout')), 5000);
    });
    assert.equal(closeCode, 1009);
  } finally {
    await transport.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('FIND-009: workspace browser blocks case-varied sensitive paths like DATA/web-auth.json', async () => {
  const dir = join(tmpdir(), 'mochi-wave1-ws-' + randomUUID());
  await fs.mkdir(join(dir, 'data'), { recursive: true });
  await fs.writeFile(join(dir, 'data', 'web-auth.json'), '{"secret":true}', 'utf8');
  await fs.writeFile(join(dir, 'readme.txt'), 'hello', 'utf8');
  const token = 'w'.repeat(32);
  const transport = new DebugWebTransport(
    { host: '127.0.0.1', port: 0, owner: '100002', token, workspaceDir: dir },
    { tunnelEnabled: false, dataDir: join(dir, 'data'), workspaceRoot: dir },
  );
  await transport.start(() => {});
  const base = `http://127.0.0.1:${transport.port}`;
  const headers = { Authorization: `Bearer ${token}` };
  try {
    const okRes = await fetch(`${base}/api/workspace/file?path=readme.txt`, { headers });
    assert.equal(okRes.status, 200);
    const blockedUpper = await fetch(`${base}/api/workspace/file?path=DATA/web-auth.json`, { headers });
    assert.equal(blockedUpper.status, 403);
    const blockedDir = await fetch(`${base}/api/workspace/files?path=DATA`, { headers });
    assert.equal(blockedDir.status, 403);
  } finally {
    await transport.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('FIND-002, FIND-005 & FIND-011: pairing singleton, provider SSRF/key guard, owner-scoped memories & profile env', async () => {
  const dir = join(tmpdir(), 'mochi-wave1-authz-' + randomUUID());
  await fs.mkdir(dir, { recursive: true });
  const token = 'a'.repeat(32);
  const liveDevices = new LocalDevices({ dataDir: dir, authorized: (o) => o === '100003' });
  const transport = new DebugWebTransport(
    { host: '127.0.0.1', port: 0, owner: '100003', token, workspaceDir: dir },
    { tunnelEnabled: false, dataDir: dir, workspaceRoot: dir, localDevices: liveDevices },
  );
  await transport.start(() => {});
  const base = `http://127.0.0.1:${transport.port}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const prevAllowPrivate = process.env.ALLOW_PRIVATE_PROVIDER_URLS;
  delete process.env.ALLOW_PRIVATE_PROVIDER_URLS;
  try {
    // FIND-005: Private/loopback baseUrl blocked by default
    const ssrfRes = await fetch(`${base}/api/providers/validate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ provider: 'chat', baseUrl: 'http://127.0.0.1:8080/v1', apiKey: 'sk-test' }),
    });
    assert.equal(ssrfRes.status, 400);

    // FIND-005: Custom public baseUrl without explicit apiKey blocked so stored key is never exfiltrated
    const exfilRes = await fetch(`${base}/api/providers/validate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ provider: 'chat', baseUrl: 'https://1.1.1.1/v1' }),
    });
    assert.equal(exfilRes.status, 400);

    // FIND-011: Cross-owner facts isolation in /api/memories
    const factsDir = join(dir, 'facts');
    const store = new FactsStore(factsDir);
    await store.ready();
    const ns = namespace(factsDir);
    const otherScope = hash(JSON.stringify(['owner:999999', '999999']));
    const otherKey = `${ns}:${otherScope}`;
    sqlite().prepare(
      'INSERT OR REPLACE INTO facts(key,ns,payload,revision) VALUES(?,?,?,?)',
    ).run(otherKey, ns, JSON.stringify({ _id: otherKey, ns, scope: otherScope, facts: ['OTHER_OWNER_SECRET_FACT'], revision: 1 }), 1);

    const memRes = await fetch(`${base}/api/memories?hindsight=false`, { headers });
    assert.equal(memRes.status, 200);
    const memData = (await memRes.json()) as { facts: Array<{ text: string }> };
    assert.equal(memData.facts.some((f) => f.text === 'OTHER_OWNER_SECRET_FACT'), false);

    // Attempt to delete other owner's fact must not affect it
    await fetch(`${base}/api/memories/facts`, {
      method: 'DELETE',
      headers,
      body: JSON.stringify({ text: 'OTHER_OWNER_SECRET_FACT' }),
    });
    const row = sqlite().prepare('SELECT payload FROM facts WHERE key=?').get(otherKey) as { payload: string } | undefined;
    assert(row && row.payload.includes('OTHER_OWNER_SECRET_FACT'), 'Other owner fact must remain untouched');

    // FIND-011: ?profile= isolates /api/env writes
    const profRes = await fetch(`${base}/api/profiles`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'isolated-test', name: 'Isolated', model: 'test-model' }),
    });
    assert.equal(profRes.status, 201);
    const prof = (await profRes.json()) as { id: string };
    const envPut = await fetch(`${base}/api/env?profile=${encodeURIComponent(prof.id)}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ key: 'OPENAI_MODEL', value: 'profile-only-model' }),
    });
    assert.equal(envPut.status, 200);
    const envGet = await fetch(`${base}/api/env?profile=${encodeURIComponent(prof.id)}`, { headers });
    const envJson = (await envGet.json()) as { profile?: string; keys: Array<{ key: string; value: string | null }> };
    assert.equal(envJson.profile, prof.id);
    assert.equal(envJson.keys.find((k) => k.key === 'OPENAI_MODEL')?.value, 'profile-only-model');
  } finally {
    if (prevAllowPrivate !== undefined) process.env.ALLOW_PRIVATE_PROVIDER_URLS = prevAllowPrivate;
    await transport.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('FIND-075: unbound ConfigManager fields report restartRequired and mirror envVar on update & boot', async () => {
  const dir = join(tmpdir(), 'mochi-find075-' + randomUUID());
  await fs.mkdir(dir, { recursive: true });
  const fakeRt = { discord: { self: false } } as any;
  const mgr = new ConfigManager({ dataDir: dir, runtimeConfig: fakeRt });
  const schema = mgr.getSchema();
  const target = schema.fields.find((f) => f.path === 'channels.discordSelfDmEnabled');
  assert(target && target.envVar, 'Expected channels.discordSelfDmEnabled config field with envVar');
  const envVar = target.envVar;
  const prevEnv = process.env[envVar];
  try {
    const nextVal = !(target.defaultValue === true);
    const [seg0, seg1] = target.path.split('.');
    assert(seg0 && seg1, 'Expected two-segment field path');
    const res = await mgr.updateConfig({ [seg0]: { [seg1]: nextVal } });
    assert.equal(res.applied.includes(target.path), true);
    assert.equal(res.restartRequired.includes(target.path), true);
    assert.equal(process.env[envVar], String(nextVal));

    // Boot-time applyPersistedOverrides must also mirror the persisted value
    delete process.env[envVar];
    const mgr2 = new ConfigManager({ dataDir: dir, runtimeConfig: fakeRt });
    const boot = mgr2.applyPersistedOverrides();
    assert.equal(boot.applied.includes(target.path), true);
    assert.equal(process.env[envVar], String(nextVal));
  } finally {
    if (prevEnv === undefined) delete process.env[envVar];
    else process.env[envVar] = prevEnv;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

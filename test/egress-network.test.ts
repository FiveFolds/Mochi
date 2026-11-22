import test from 'node:test';
import assert from 'node:assert/strict';
import { EgressGuards, networkName } from '../src/egress.js';

/**
 * The guard must fingerprint only core's address on the sandbox network. Including core's
 * other networks locked every owner box whenever an unrelated network re-assigned it
 * (searxng flipped 192.168.155.2/.3 three times, Nov 18-19).
 */
function fakeDocker(networks: Record<string, { IPAddress?: string }>) {
  return {
    getNetwork: () => ({ inspect: async () => ({ Name: networkName('default'), Driver: 'bridge', Internal: false, Labels: { 'kamakura.network-policy': 'guard-v2', 'kamakura.sandbox': 'default' }, Options: {} }), connect: async () => {} }),
  } as never;
}
const coreWith = (networks: Record<string, { IPAddress?: string }>) => ({ inspect: async () => ({ Id: 'core', NetworkSettings: { Networks: networks } }) } as never);

test('the guard fingerprints only the sandbox network address of core', async () => {
  const guards = new EgressGuards(fakeDocker({}), 'default', 'img');
  const core = coreWith({
    'kamakura-default-sandboxes': { IPAddress: '192.168.148.2' },
    mochi_default: { IPAddress: '192.168.117.2' },
    'mochi_search-internal': { IPAddress: '192.168.155.3' },
  });
  assert.deepEqual(await guards.network(core), ['192.168.148.2'], 'only the shared sandbox network counts');
});

test('an unrelated network changing its address does not change the guard identity', async () => {
  const shared = { 'kamakura-default-sandboxes': { IPAddress: '192.168.148.2' }, mochi_default: { IPAddress: '192.168.117.2' } };
  const before = new EgressGuards(fakeDocker({}), 'default', 'img');
  const after = new EgressGuards(fakeDocker({}), 'default', 'img');
  assert.deepEqual(
    await before.network(coreWith({ ...shared, 'mochi_search-internal': { IPAddress: '192.168.155.2' } })),
    await after.network(coreWith({ ...shared, 'mochi_search-internal': { IPAddress: '192.168.155.3' } })),
  );
});

test('a core attached to no sandbox network yields no address rather than another network', async () => {
  const guards = new EgressGuards(fakeDocker({}), 'default', 'img');
  assert.deepEqual(await guards.network(coreWith({ mochi_default: { IPAddress: '192.168.117.2' } })), []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { pickDevice } from '../src/local-device-output.js';

test('a computer is picked by id or as the only connected one; several connected without an id is refused with the list', () => {
  const mac = { deviceId: 'm', name: 'Homes-MacBook-Air.local', connected: true, createdAt: 1 }, air = { deviceId: 'a', name: 'Owners-MacBook-Air.local', connected: true, createdAt: 2 };
  assert.throws(() => pickDevice([air, mac]), /Several computers are connected.*Owners-MacBook-Air = a.*Homes-MacBook-Air = m/, 'no silent default: it once sent "on the Air" actions to the other Mac');
  assert.equal(pickDevice([air, mac], 'a').deviceId, 'a');
  assert.equal(pickDevice([air, { ...mac, connected: false }]).deviceId, 'a', 'the only connected one');
  assert.throws(() => pickDevice([{ ...air, connected: false }, mac], 'a'), /not connected/);
  assert.throws(() => pickDevice([mac], 'zzz'), /Unknown computer/);
  assert.throws(() => pickDevice([]), /No computer is paired/);
});

test('a computer can be named the way the owner says it, and a task stays on the one it already used', () => {
  const mac = { deviceId: 'm', name: 'Homes-MacBook-Air.local', connected: true, createdAt: 1 }, air = { deviceId: 'a', name: 'Owners-MacBook-Air.local', connected: true, createdAt: 2 };
  assert.equal(pickDevice([air, mac], 'Owners-MacBook-Air').deviceId, 'a');
  assert.equal(pickDevice([air, mac], 'homes macbook air').deviceId, 'm');
  assert.equal(pickDevice([air, mac], 'owner').deviceId, 'a', 'a unique part of the name');
  assert.throws(() => pickDevice([air, mac], 'macbook'), /Unknown computer.*Owners-MacBook-Air = a/, 'an ambiguous name is refused with the list');
  assert.equal(pickDevice([air, mac], undefined, 'm').deviceId, 'm', 'no id: the computer this task already used');
  assert.throws(() => pickDevice([air, { ...mac, connected: false }, { ...mac, deviceId: 'x', name: 'Other.local' }], undefined, 'm'), /Several computers/, 'not when that one went offline');
});

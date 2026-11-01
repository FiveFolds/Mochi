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

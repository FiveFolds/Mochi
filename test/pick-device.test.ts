import test from 'node:test';
import assert from 'node:assert/strict';
import { pickDevice } from '../src/local-device-output.js';

test('a computer is picked by id, else the only connected one, else the primary (first paired)', () => {
  const mac = { deviceId: 'm', name: 'Homes-MacBook-Air.local', connected: true, createdAt: 1 }, air = { deviceId: 'a', name: 'Owners-MacBook-Air.local', connected: true, createdAt: 2 };
  assert.equal(pickDevice([air, mac]).deviceId, 'm', 'primary by default');
  assert.equal(pickDevice([air, mac], 'a').deviceId, 'a');
  assert.equal(pickDevice([air, { ...mac, connected: false }]).deviceId, 'a', 'the only connected one');
  assert.throws(() => pickDevice([{ ...air, connected: false }, mac], 'a'), /not connected/);
  assert.throws(() => pickDevice([mac], 'zzz'), /Unknown computer/);
  assert.throws(() => pickDevice([]), /No computer is paired/);
});

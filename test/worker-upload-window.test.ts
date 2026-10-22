import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { bindLocalDM, copyLocalDM, extendLocalUpload } from '../src/local-dm-context.js';
import { currentOriginDestination } from '../src/destination-policy.js';
import type { IncomingMessage } from '../src/types.js';

test("a worker's copy of the owner's message can send files until its deadline; the chat turn keeps two minutes", () => {
  const owner = '7700223344'; config.sandbox.allowed.add(owner);
  const original: IncomingMessage = { id: 'm1', text: 'build it and send a screenshot', transport: 'telegram', chatId: owner, sender: owner, senderId: owner, isGroup: false, authenticatedOwner: true, timestamp: Date.now() - 10 * 60000 };
  bindLocalDM(original, () => true, async () => {}, async () => ({ receipt: 'r' }));
  const worker = copyLocalDM(original, { ...original });
  assert.throws(() => currentOriginDestination(original), /Current origin DM unavailable/, 'ten minutes later the chat turn may not upload');
  assert.throws(() => currentOriginDestination(worker), /Current origin DM unavailable/, 'a copy without a worker deadline may not either');
  extendLocalUpload(worker, Date.now() + 60000);
  assert.ok(currentOriginDestination(worker), 'the running worker may upload to the same DM');
  assert.throws(() => currentOriginDestination(original), /Current origin DM unavailable/, 'extending the worker copy leaves the original alone');
  const expired = copyLocalDM(original, { ...original }); extendLocalUpload(expired, Date.now() - 1);
  assert.throws(() => currentOriginDestination(expired), /Current origin DM unavailable/, 'after the deadline uploads stop');
});

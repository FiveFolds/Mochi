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

test("a worker sends a file it made through send_file long after the owner's message; without its deadline it cannot", async () => {
  const { sendFileTools } = await import('../src/send-file.js');
  const { sandboxes } = await import('../src/sandbox.js');
  const owner = '7700223355'; config.sandbox.allowed.add(owner); config.telegramAllowed.add(owner);
  let uploads = 0;
  const original: IncomingMessage = { id: 'm-old', text: 'build it and send a screenshot', transport: 'telegram', chatId: owner, sender: owner, senderId: owner, isGroup: false, authenticatedOwner: true, timestamp: Date.now() - 10 * 60000 };
  bindLocalDM(original, () => true, async () => {}, async () => { uploads++; return { receipt: 'r' + uploads }; });
  const prior = sandboxes.workspaceBytes;
  sandboxes.workspaceBytes = async (_o, p) => ({ data: Buffer.from('fixture ' + p), sha256: 'sha-' + p, bytes: 9, box: 'box', path: p });
  try {
    const plain = copyLocalDM(original, { ...original });
    await assert.rejects(async () => sendFileTools(plain).send_file!.execute!({ path: 'a.txt' }, { toolCallId: 'a', messages: [] }), /expired|unavailable/, 'control: ten minutes later, no worker deadline, no upload');
    const worker = copyLocalDM(original, { ...original }); extendLocalUpload(worker, Date.now() + 60000);
    const out = await sendFileTools(worker).send_file!.execute!({ path: 'b.txt' }, { toolCallId: 'b', messages: [] }) as { sent: boolean };
    assert.equal(out.sent, true); assert.equal(uploads, 1);
  } finally { sandboxes.workspaceBytes = prior; }
});

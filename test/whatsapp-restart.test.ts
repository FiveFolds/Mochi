import test from 'node:test';
import assert from 'node:assert/strict';
import { WhatsAppTransport } from '../src/transports/whatsapp.js';
import { whatsappConfig } from '../src/whatsapp-config.js';
import { config } from '../src/config.js';

const env = { WHATSAPP_ENABLED: 'true', WHATSAPP_AUTH_DIR: '/run/private/wa', WHATSAPP_OWNER_NUMBERS: JSON.stringify({ '+15551234567': '1000000001' }), WHATSAPP_ALLOWED_NUMBERS: '+15551234567', SANDBOX_ALLOWED_USERS: '1000000001' };

test('after a restart a LID chat is resolved through the session mapping before her messages go out', async () => {
  config.sandbox.allowed.add('1000000001');
  const sent: string[] = [];
  const t: any = new WhatsAppTransport(whatsappConfig(env as never), { claim: async () => true });
  t.connected = true; t.stopped = false; // as after start()
  t.socket = { signalRepository: { lidMapping: { getPNForLID: async (lid: string) => lid === '4242@lid' ? '15551234567@s.whatsapp.net' : lid === '9999@lid' ? '15550000000@s.whatsapp.net' : null } }, sendMessage: async (chat: string, msg: { text?: string }, opts: { messageId: string }) => { sent.push(`${chat}:${msg.text}`); return { key: { id: opts.messageId, remoteJid: chat } }; }, user: { id: '15559999999:1@s.whatsapp.net' } };
  // Before the lookup: reminders are authorized by owner, scheduled turns wait (and start the lookup).
  assert.equal(t.mayOwnChat('4242@lid', '1000000001'), true);
  assert.equal(t.scheduledOwnerMessage('4242@lid', '1000000001', 'routine', 'followup:1'), undefined);
  await new Promise(r => setTimeout(r, 5));
  const minted = t.scheduledOwnerMessage('4242@lid', '1000000001', 'routine', 'followup:1');
  assert.equal(minted?.authenticatedOwner, true); assert.equal(minted?.credentialEligible, false); assert.equal(minted?.learningEligible, false);
  await t.send('4242@lid', 'worker report');
  assert.deepEqual(sent, ['4242@lid:worker report']);
  // A chat that resolves to someone else's number is never sent to.
  await assert.rejects(t.send('9999@lid', 'nope'), /destination unavailable/);
  assert.equal(t.ownerChat('9999@lid', '1000000001'), false);
});

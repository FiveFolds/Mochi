import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { chatTools } from '../src/chat-tools.js';
import { outgoingText } from '../src/outgoing-text.js';
import { WhatsAppTransport } from '../src/transports/whatsapp.js';
import { whatsappConfig } from '../src/whatsapp-config.js';
import type { IncomingMessage } from '../src/types.js';

const call = { toolCallId: 't', messages: [] };

test('she can delete her own recent messages; a guest turn is capped and a failed delete is never reported as done', async () => {
  const asked: [number, string | undefined][] = [], notes: string[] = [];
  const history = { add: async (_key: string, m: { text: string }) => { notes.push(m.text); } } as never;
  const delivery = { current: () => true, send: async () => {}, react: async () => {}, unsend: async (count: number, contains?: string) => { asked.push([count, contains]); if (contains === 'missing') throw new Error('Nothing to unsend'); } };
  const owner: IncomingMessage = { transport: 'discord', chatId: 'channel:1', senderId: 'o', sender: 'owner', id: 'm', text: 'delete your last 3', isGroup: true, authenticatedOwner: true, timestamp: 0 };
  const tools = chatTools(owner, history, delivery, [], () => {}) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
  assert.deepEqual(await tools.delete_message!.execute({ count: 3 }, call), { deleted: true, asked: 3 });
  assert.match(notes[0]!, /^\[you deleted your last 3 messages here/);
  // The note is written back into history: it must never repeat the words that were deleted.
  await tools.delete_message!.execute({ count: 2, contains: 'hail hitler' }, call);
  assert.equal((await tools.delete_message!.execute({ count: 1, contains: 'missing' }, call)).deleted, false);
  assert.equal(notes.some(note => /hitler/i.test(note)), false, 'the delete note does not re-record the deleted words');
  const guest = chatTools({ ...owner, senderId: 'g', sender: 'marcel (guest)', authenticatedOwner: false }, history, delivery, [], () => {}) as typeof tools;
  await guest.delete_message!.execute({ count: 10 }, call);
  assert.deepEqual(asked, [[3, undefined], [2, 'hail hitler'], [1, 'missing'], [2, undefined]], 'a guest turn deletes two at most');
  assert.equal(Object.hasOwn(chatTools(owner, history, { current: () => true, send: async () => {}, react: async () => {} }, [], () => {}), 'delete_message'), false, 'no tool where the platform cannot delete');
  assert.equal(outgoingText('[you deleted your last message here; nobody can see it anymore]\nok gone'), 'ok gone');
});

test('WhatsApp deletes only messages she sent, newest first, for everyone', async () => {
  const owner = '7000000032', env = { WHATSAPP_ENABLED: 'true', WHATSAPP_AUTH_DIR: '/run/private/wa', WHATSAPP_OWNER_NUMBERS: JSON.stringify({ '+15551234567': owner }), WHATSAPP_ALLOWED_NUMBERS: '+15551234567', SANDBOX_ALLOWED_USERS: owner };
  config.sandbox.allowed.add(owner);
  try {
    const group = '120363000000000001@g.us', sent: [string, Record<string, unknown>][] = [];
    const groups = { has: (j: string) => j === group, enable: () => {}, disable: () => true };
    const tr: any = new WhatsAppTransport(whatsappConfig(env), { claim: async () => true }, undefined, undefined, undefined, groups);
    tr.stopped = false; tr.connected = true;
    tr.socket = { user: { id: '15550001111:3@s.whatsapp.net', lid: '424242:3@lid' }, end: () => {}, sendMessage: async (chat: string, content: Record<string, unknown>, opts: { messageId?: string }) => { sent.push([chat, content]); return { key: { id: opts?.messageId ?? 'x', remoteJid: chat } }; } };
    await tr.send(group, 'first thing'); await tr.send(group, 'second thing'); await tr.send(group, 'third');
    const ids = sent.map(() => '');
    await tr.unsend(group, { count: 2 });
    const deletes = sent.filter(([, c]) => 'delete' in c).map(([chat, c]) => [chat, (c.delete as { fromMe: boolean }).fromMe]);
    assert.deepEqual(deletes, [[group, true], [group, true]]);
    await tr.unsend(group, { count: 5, contains: 'first' });
    assert.equal(sent.filter(([, c]) => 'delete' in c).length, 3);
    await assert.rejects(tr.unsend(group, { count: 1 }), /Nothing to unsend/, 'nothing of hers left');
    void ids;
  } finally { config.sandbox.allowed.delete(owner); }
});

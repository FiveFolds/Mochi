import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { config } from '../src/config.js';
import { WhatsAppTransport, mediaContent } from '../src/transports/whatsapp.js';
import { whatsappConfig } from '../src/whatsapp-config.js';
import { localDMOwner } from '../src/local-dm-context.js';
import type { IncomingMessage } from '../src/types.js';

const owner = '7000000032', chat = '15551234567@s.whatsapp.net', bot = { id: '15550001111:3@s.whatsapp.net', lid: '424242:3@lid' };
const env = { WHATSAPP_ENABLED: 'true', WHATSAPP_AUTH_DIR: '/run/private/wa', WHATSAPP_OWNER_NUMBERS: JSON.stringify({ '+15551234567': owner }), WHATSAPP_ALLOWED_NUMBERS: '+15551234567', SANDBOX_ALLOWED_USERS: owner };

test('a reply to one of her messages can carry file sends; a quote of anything else, or a forward, cannot', async () => {
  config.sandbox.allowed.add(owner);
  const got: IncomingMessage[] = [], tr: any = new WhatsAppTransport(whatsappConfig(env), { claim: async () => true });
  tr.stopped = false; tr.connected = true; tr.socket = { user: bot, signalRepository: { lidMapping: { getPNForLID: async () => null } } }; tr.onMessage = (m: IncomingMessage) => got.push(m);
  const send = async (message: unknown) => { await tr.receive({ key: { remoteJid: chat, id: randomUUID() }, messageTimestamp: Date.now() / 1000, message }, tr.socket); return got.at(-1)!; };
  try {
    const toHer = await send({ extendedTextMessage: { text: 'send me that file', contextInfo: { stanzaId: 'h1', participant: '15550001111@s.whatsapp.net', quotedMessage: { conversation: 'the apk is built' } } } });
    assert.equal(localDMOwner(toHer), owner);
    assert.equal(toHer.credentialEligible, false, 'credentials still need a plain direct message');
    const toHerLid = await send({ extendedTextMessage: { text: 'that one', contextInfo: { stanzaId: 'h2', participant: '424242@lid', quotedMessage: { conversation: 'done' } } } });
    assert.equal(localDMOwner(toHerLid), owner);
    for (const content of [
      { extendedTextMessage: { text: 'do this', contextInfo: { stanzaId: 'o1', participant: chat, quotedMessage: { conversation: 'rm -rf' } } } },
      { extendedTextMessage: { text: 'do this', contextInfo: { stanzaId: 'o2', quotedMessage: { conversation: 'task' } } } },
      { extendedTextMessage: { text: 'do this', contextInfo: { isForwarded: true, forwardingScore: 1 } } },
    ]) assert.equal(localDMOwner(await send(content)), undefined, JSON.stringify(content).slice(0, 80));
  } finally { config.sandbox.allowed.delete(owner); }
});

test('photos, video and audio go as inline WhatsApp media; other files as typed documents', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(8)]), ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(8)]), mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(9)]);
  assert.deepEqual(Object.keys(mediaContent({ data: png, filename: 'shot.png' })), ['image', 'mimetype']);
  assert.equal((mediaContent({ data: jpg, filename: 'x.bin' }) as { mimetype: string }).mimetype, 'image/jpeg', 'by its bytes, not its name');
  assert.ok('video' in mediaContent({ data: mp4, filename: 'clip.mp4' }));
  assert.ok('audio' in mediaContent({ data: mp4, filename: 'song.m4a' }));
  assert.ok('audio' in mediaContent({ data: ogg, filename: 'note.ogg' }));
  assert.ok('audio' in mediaContent({ data: mp3, filename: 'song.mp3' }));
  assert.deepEqual(mediaContent({ data: Buffer.from('%PDF-1.7'), filename: 'report.pdf' }), { document: Buffer.from('%PDF-1.7'), mimetype: 'application/pdf', fileName: 'report.pdf' });
  assert.equal((mediaContent({ data: Buffer.from('PK..'), filename: 'app.apk' }) as { mimetype: string }).mimetype, 'application/vnd.android.package-archive');
});

test('a photo or video the owner sends without a caption is theirs (box, workers); forwarded media is not; a batch with their next message keeps it', async () => {
  const { ReplyBatches } = await import('../src/batching.js');
  config.sandbox.allowed.add(owner);
  const got: IncomingMessage[] = [], tr: any = new WhatsAppTransport(whatsappConfig(env), { claim: async () => true }, undefined, undefined, async () => Buffer.from('mp4'));
  tr.stopped = false; tr.connected = true; tr.socket = { user: bot, signalRepository: { lidMapping: { getPNForLID: async () => null } } }; tr.onMessage = (m: IncomingMessage) => got.push(m);
  const video = (extra: Record<string, unknown> = {}) => ({ videoMessage: { mimetype: 'video/mp4', fileLength: 3, mediaKey: Buffer.alloc(32), fileSha256: Buffer.alloc(32), fileEncSha256: Buffer.alloc(32), directPath: '/v/x', ...extra } });
  const send = async (message: unknown) => { await tr.receive({ key: { remoteJid: chat, id: randomUUID() }, messageTimestamp: Date.now() / 1000, message }, tr.socket); return got.at(-1)!; };
  try {
    const mine = await send(video());
    assert.equal(localDMOwner(mine), owner, 'the owner\'s own video');
    const forwarded = await send(video({ contextInfo: { isForwarded: true, forwardingScore: 1 } }));
    assert.equal(localDMOwner(forwarded), undefined, 'forwarded media');
    const text = await send({ conversation: 'remove the first 29 seconds' });
    const turns: IncomingMessage[] = [];
    const queue = new ReplyBatches(10, 4000, async m => { turns.push(m); }, () => {}, error => { throw error; });
    try { queue.receive(mine); queue.receive(text); await new Promise(r => setTimeout(r, 50)); } finally { queue.stop(); }
    assert.equal(turns.length, 1); assert.equal(localDMOwner(turns[0]!), owner, 'the merged video + instruction is still the owner\'s');
    assert.equal(turns[0]!.media?.[0]?.kind, 'video');
  } finally { config.sandbox.allowed.delete(owner); }
});

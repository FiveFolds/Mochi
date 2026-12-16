import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { WhatsAppTransport } from '../src/transports/whatsapp.js';
import { whatsappConfig } from '../src/whatsapp-config.js';
import { localDMOwner } from '../src/local-dm-context.js';
import type { IncomingMessage } from '../src/types.js';

const owner = '1000001', chat = '15551234567@s.whatsapp.net';
const env = { WHATSAPP_ENABLED: 'true', WHATSAPP_AUTH_DIR: '/run/private/wa', WHATSAPP_OWNER_NUMBERS: JSON.stringify({ '+15551234567': owner }), WHATSAPP_ALLOWED_NUMBERS: '+15551234567', SANDBOX_ALLOWED_USERS: owner };
const mediaFields = { fileLength: 4, mediaKey: Buffer.alloc(32), fileSha256: Buffer.alloc(32), fileEncSha256: Buffer.alloc(32), directPath: '/d/x' };

function transport(mediaDownload: (item: unknown, kind: string) => Promise<Buffer>, onMessage: (m: IncomingMessage) => void) {
  const tr: any = new WhatsAppTransport(whatsappConfig(env), { claim: async () => true }, undefined, undefined, mediaDownload);
  tr.stopped = false; tr.connected = true;
  tr.socket = { user: { id: '15550009999:3@s.whatsapp.net' }, signalRepository: { lidMapping: { getPNForLID: async () => null } } };
  tr.onMessage = onMessage;
  return tr;
}

test('a forwarded documentMessage carries its contextInfo and never mints DM authority', async () => {
  config.sandbox.allowed.add(owner);
  const got: IncomingMessage[] = [];
  const tr = transport(async (_item, kind) => { assert.equal(kind, 'document'); return Buffer.from('%PDF'); }, m => got.push(m));
  try {
    await tr.receive({ key: { remoteJid: chat, id: 'forwarded-doc' }, messageTimestamp: Math.floor(Date.now() / 1000), message: { documentMessage: { ...mediaFields, mimetype: 'application/pdf', fileName: 'a.pdf', contextInfo: { isForwarded: true, forwardingScore: 1 } } } }, tr.socket);
    const m = got.at(-1)!;
    assert.equal(localDMOwner(m), undefined, 'a forwarded document must not grant direct-owner authority');
    assert.equal(m.credentialEligible, false);
  } finally { config.sandbox.allowed.delete(owner); await tr.stop(); }
});

test('a document is decrypted with the document media key regardless of its inner MIME', async () => {
  config.sandbox.allowed.add(owner);
  const kinds: string[] = [];
  const got: IncomingMessage[] = [];
  const tr = transport(async (_item, kind) => { kinds.push(kind); return Buffer.from('%PDF'); }, m => got.push(m));
  try {
    await tr.receive({ key: { remoteJid: chat, id: 'img-doc' }, messageTimestamp: Math.floor(Date.now() / 1000), message: { documentMessage: { ...mediaFields, mimetype: 'image/png', fileName: 'p.png' } } }, tr.socket);
    assert.deepEqual(kinds, ['document'], 'an image MIME inside a document still decrypts with the document key');
    assert.equal(got.at(-1)!.media[0].kind, 'image', 'it is still classified as an image for the model');
  } finally { config.sandbox.allowed.delete(owner); await tr.stop(); }
});

test('a document with an audio MIME honours the STT gate like a voice note', async () => {
  config.sandbox.allowed.add(owner);
  let downloads = 0;
  const got: IncomingMessage[] = [];
  const tr = transport(async () => { downloads++; return Buffer.from('OggS'); }, m => got.push(m));
  try {
    await tr.receive({ key: { remoteJid: chat, id: 'audio-doc' }, messageTimestamp: Math.floor(Date.now() / 1000), message: { documentMessage: { ...mediaFields, mimetype: 'audio/ogg', fileName: 'a.ogg' } } }, tr.socket);
    assert.equal(downloads, 0, 'an audio document is not downloaded when transcription is disabled');
    assert.equal(got.at(-1)!.media.length, 0);
    assert.match(got.at(-1)!.text, /Audio inspection remains disabled/);
  } finally { config.sandbox.allowed.delete(owner); await tr.stop(); }
});

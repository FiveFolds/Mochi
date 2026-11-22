import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { imageFrames, prepareIncomingMedia } from '../src/media.js';
import { withSticker } from '../src/transports/whatsapp.js';
import { attachmentUrl } from '../src/attachment-download.js';

const frames = () => Promise.all([0, 1, 2, 3, 4].map(i => sharp({ create: { width: 40, height: 30, channels: 3, background: { r: i * 50, g: 0, b: 0 } } }).png().toBuffer()));

test('an animated GIF or WebP is seen as its first, middle and last frames; a still GIF as one image', async () => {
  const raw = await frames();
  const gif = await sharp(raw, { join: { animated: true } }).gif().toBuffer();
  const webp = await sharp(raw, { join: { animated: true } }).webp().toBuffer();
  for (const [data, mime] of [[gif, 'image/gif'], [webp, 'image/webp']] as const) {
    const out = await imageFrames({ kind: 'image', mime, data });
    assert.equal(out.images.length, 3, mime); assert.match(out.note, /Animated image, 5 frames/);
  }
  const still = await imageFrames({ kind: 'image', mime: 'image/gif', data: await sharp(raw[0]).gif().toBuffer() });
  assert.deepEqual([still.images.length, still.note], [1, '']);
  const prepared = await prepareIncomingMedia([{ kind: 'image', mime: 'image/gif', data: gif }]);
  assert.equal(prepared.images.length, 3); assert.doesNotMatch(prepared.text, /unsupported/i, 'no longer declined');
});

test('a WhatsApp sticker is read as an image labelled [sticker]; Discord GIF previews come only from its media proxy', () => {
  const sticker = { stickerMessage: { mimetype: 'image/webp', directPath: '/x' } };
  assert.deepEqual((withSticker(sticker) as { imageMessage: { caption: string; mimetype: string } }).imageMessage, { mimetype: 'image/webp', directPath: '/x', caption: '[sticker]' });
  const photo = { imageMessage: { caption: 'hi' } };
  assert.equal(withSticker(photo), photo);
  assert.ok(attachmentUrl('https://media.discordapp.net/external/abc/https/media.tenor.com/x.png', 'discord'));
  for (const url of ['https://cdn.discordapp.com/external/abc', 'https://media.discordapp.net/avatars/1/2.png', 'https://media.tenor.com/x.gif']) assert.throws(() => attachmentUrl(url, 'discord'), url);
});

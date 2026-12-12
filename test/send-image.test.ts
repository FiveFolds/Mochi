import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
  imageResults,
  imageFile,
  findImage,
  imageFinder,
  isBlockedImageBytes,
  isBlockedImageMime,
} from '../src/image-search.js';
import { chatTools } from '../src/chat-tools.js';
import { outgoingText } from '../src/outgoing-text.js';
import { gifToMp4 } from '../src/media.js';
import type { IncomingMessage } from '../src/types.js';

const png = () => sharp({ create: { width: 120, height: 90, channels: 3, background: { r: 40, g: 160, b: 40 } } }).png().toBuffer();
const gifAnim = async () => sharp(await Promise.all([0, 1, 2].map(i => sharp({ create: { width: 64, height: 64, channels: 3, background: { r: i * 80, g: 0, b: 0 } } }).png().toBuffer())), { join: { animated: true } }).gif().toBuffer();

test('image search asks SearXNG for safe images and puts real GIFs first when a GIF is wanted', async () => {
  let asked = '';
  const fetcher = (async (url: URL) => { asked = String(url); return new Response(JSON.stringify({ results: [{ img_src: 'https://x.example/a.jpg' }, { img_src: 'https://media2.giphy.com/media/abc/giphy.gif' }, { img_src: 'javascript:alert(1)' }, {}] })); }) as typeof fetch;
  assert.deepEqual(await imageResults('facepalm', true, AbortSignal.timeout(1000), fetcher), ['https://media2.giphy.com/media/abc/giphy.gif', 'https://x.example/a.jpg']);
  assert.match(asked, /safesearch=2/); assert.match(asked, /categories=images/); assert.match(asked, /q=facepalm\+gif/);
  assert.deepEqual(await imageResults('grass', false, AbortSignal.timeout(1000), fetcher), ['https://x.example/a.jpg', 'https://media2.giphy.com/media/abc/giphy.gif'], 'stills first for a picture');
});

test('AVIF/HEIC/HEIF containers and MIME types are refused before sharp()', async () => {
  const container = (major: string) => {
    const data = Buffer.alloc(24);
    data.writeUInt32BE(data.length, 0);
    data.write('ftyp', 4);
    data.write(major, 8);
    return data;
  };
  for (const data of [container('avif'), container('heic'), container('heix'), container('mif1'), Buffer.from('\x00\x00\x00\x00ftyp')]) {
    assert.equal(isBlockedImageBytes(data), true);
    await assert.rejects(
      imageFile('https://x.example/a.avif', 'x', AbortSignal.timeout(1000), (async () => ({ data })) as never),
      /AVIF\/HEIC images are not supported/,
    );
  }
  for (const mime of ['image/avif', 'image/heic', 'image/heif', 'image/heic-sequence', 'IMAGE/HEIF;foo=bar']) {
    assert.equal(isBlockedImageMime(mime), true, mime);
  }
  assert.equal(isBlockedImageMime('image/webp'), false);
  assert.equal(isBlockedImageMime(undefined), false);
  assert.equal(isBlockedImageBytes(await png()), false);
});

test('only bytes that decode as a real image of sane size are sent, after bounded redirects', async () => {
  const data = await png();
  let hops = 0;
  const fetchImage = async (url: URL) => { hops++; return url.pathname === '/r' ? { location: '/img' } : { data }; };
  const found = await imageFile('https://x.example/r', 'Green grass!', AbortSignal.timeout(1000), fetchImage as never);
  assert.deepEqual([found.filename, found.gif, hops], ['green-grass.png', false, 2]);
  await assert.rejects(imageFile('https://x.example/a', 'x', AbortSignal.timeout(1000), (async () => ({ data: Buffer.from('<html>not an image</html>') })) as never));
  await assert.rejects(imageFile('https://x.example/a', 'x', AbortSignal.timeout(1000), (async () => ({ location: '/a' })) as never), /redirects/);
  await assert.rejects(imageFile('ftp://x.example/a', 'x', AbortSignal.timeout(1000)), 'only http(s)');
  const animated = await imageFile('https://x.example/g', 'lol', AbortSignal.timeout(1000), (async () => ({ data: await gifAnim() })) as never);
  assert.deepEqual([animated.filename, animated.gif], ['lol.gif', true]);
  const first = await findImage('lol', true, undefined, async () => ['https://a/1', 'https://a/2'], async (url, label) => { if (url.endsWith('1')) throw new Error('404'); return { data, filename: label + '.png', gif: false, source: 'a' }; }, async () => []);
  assert.equal(first.filename, 'lol.png');
});

test('send_image sends one picture as the reply bubble, remembered by what it shows, never echoed as text', async () => {
  const original = imageFinder.find, data = await png();
  imageFinder.find = async () => ({ data, filename: 'green-grass.png', gif: false, source: 'x.example' });
  try {
    const incoming: IncomingMessage = { transport: 'whatsapp', chatId: '1203@g.us', id: 'm', sender: 'Bob (guest)', senderId: 'wa-guest:1', text: 'kamakura send a pic of grass then', isGroup: true, timestamp: 0 };
    const images: [string, string][] = [], done: [string, string | undefined, boolean | undefined][] = [];
    const tools = chatTools(incoming, {} as never, { current: () => true, send: async () => {}, react: async () => {}, image: async (file, label) => { images.push([file.filename, label]); } }, [], (text, purpose, finish) => done.push([text, purpose, finish])) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
    assert.equal((await tools.send_image!.execute({ query: 'green grass field', gif: false, finish_turn: true }, { toolCallId: 't', messages: [] })).sent, true);
    assert.deepEqual(images, [['green-grass.png', '[sent a picture: green grass field]']]);
    assert.deepEqual(done, [['[sent a picture: green grass field]', 'chat', true]], 'it ends the turn like a final bubble');
    assert.equal((await tools.send_image!.execute({ query: 'more grass', gif: false, finish_turn: true }, { toolCallId: 't', messages: [] })).sent, true, 'a second picture is allowed when asked for more');
    for (let n = 0; n < 3; n++) await tools.send_image!.execute({ query: 'grass again', gif: false, finish_turn: true }, { toolCallId: 't', messages: [] });
    assert.equal((await tools.send_image!.execute({ query: 'grass once more', gif: false, finish_turn: true }, { toolCallId: 't', messages: [] })).sent, false, 'the per-turn cap holds');
    imageFinder.find = async () => { throw new Error('No images found'); };
    const fresh = chatTools(incoming, {} as never, { current: () => true, send: async () => {}, react: async () => {}, image: async () => {} }, [], () => {}) as typeof tools;
    assert.match(String((await fresh.send_image!.execute({ query: 'zzz', gif: true, finish_turn: true }, { toolCallId: 't', messages: [] })).reason), /words instead/);
    assert.equal(outgoingText('[sent a GIF: facepalm] lol'), 'lol', 'the history label is never sent as text');
  } finally { imageFinder.find = original; }
});

test('a GIF becomes a short MP4 for WhatsApp', async () => {
  const mp4 = await gifToMp4(await gifAnim());
  assert.equal(mp4.subarray(4, 8).toString('latin1'), 'ftyp');
});

test('a GIF comes from Tenor in its own ranking, with what it shows; pictures nobody asked for are not sent', async () => {
  const { tenorHits, gifLinks, openGifLink, linkedMedia } = await import('../src/image-search.js');
  const { imageNotAsked } = await import('../src/chat-tools.js');
  const page = '{"mediumgif":{"url":"https:\\u002F\\u002Fmedia1.tenor.com\\u002Fm\\u002FAAA\\u002Fside-eye.gif","dims":[1,1]},"x":1,"content_description":"a cat giving side eye"} {"mediumgif":{"url":"https:\\u002F\\u002Fevil.example\\u002Fx.gif"},"content_description":"nope"} {"mediumgif":{"url":"https:\\u002F\\u002Fmedia.tenor.com\\u002FBBB\\u002Fstare.gif"},"content_description":"a dog staring"}';
  assert.deepEqual(tenorHits(page), [{ url: 'https://media1.tenor.com/m/AAA/side-eye.gif', description: 'a cat giving side eye' }, { url: 'https://media.tenor.com/BBB/stare.gif', description: 'a dog staring' }]);
  const anim = await gifAnim();
  const found = await findImage('side eye', true, undefined, async () => { throw new Error('general search not needed'); }, async (url, label) => ({ data: anim, filename: label + '.gif', gif: true, source: new URL(url).hostname }), async () => tenorHits(page));
  assert.deepEqual([found.source, found.description], ['media1.tenor.com', 'a cat giving side eye']);

  assert.deepEqual(gifLinks('lol https://tenor.com/view/black-cat-stare-gif-69189 and https://example.com/x.gif https://klipy.com/gifs/trump-china-5 https://cdn.discordapp.com/attachments/1/2/caption.gif'), ['https://tenor.com/view/black-cat-stare-gif-69189', 'https://klipy.com/gifs/trump-china-5'], 'only GIF sites and Discord media, two at most');
  const opened = await openGifLink('https://tenor.com/view/black-cat-stare-gif-69189', AbortSignal.timeout(1000), { page: async () => '<meta property="og:title" content="Black Cat Stare GIF"><meta class="dynamic" property="og:image" content="https://media1.tenor.com/m/Y/black-cat-stare.gif">', download: async (url, label) => ({ data: anim, filename: label + '.gif', gif: true, source: new URL(url).hostname }) });
  assert.match(opened.note, /A GIF posted as a link, titled "Black Cat Stare GIF": its frames are attached/); assert.ok(opened.image);
  const blocked = await openGifLink('https://klipy.com/gifs/trump-china-5', AbortSignal.timeout(1000), { page: async () => { throw new Error('Not a page (403)'); } });
  assert.match(blocked.note, /could not open \(its link says "trump china"\)\. You have not seen it/); assert.equal(blocked.image, undefined);
  assert.deepEqual(await linkedMedia('no links here'), { inputs: [], note: '' });

  const sent = [{ role: 'assistant' as const, text: '[sent a picture: white mansion]', at: 1 }];
  assert.match(imageNotAsked('bro wtf is this', false, sent)!, /asking about the picture you already sent/);
  assert.match(imageNotAsked('i meant the pic you sent of donald collecting mcdonalds', false, sent)!, /asking about the picture/);
  assert.match(imageNotAsked('tqq retro girl cafe', false, [])!, /nobody asked for a picture/);
  assert.equal(imageNotAsked('pic of his house especially', false, []), undefined);
  assert.equal(imageNotAsked('send another one thats wrong', false, sent), undefined, 'asked for a different one');
  assert.equal(imageNotAsked('you are so dumb', true, []), undefined, 'a reaction GIF now and then');
  assert.match(imageNotAsked('you are so dumb', true, sent)!, /a moment ago/);
  assert.equal(outgoingText('<｜DSML｜ invoke name="end_turn" />'), '', 'leaked tool markup is never sent');
});

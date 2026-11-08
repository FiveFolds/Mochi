import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { imageResults, imageFile, findImage, imageFinder } from '../src/image-search.js';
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
  const first = await findImage('lol', true, undefined, async () => ['https://a/1', 'https://a/2'], async (url, label) => { if (url.endsWith('1')) throw new Error('404'); return { data, filename: label + '.png', gif: false, source: 'a' }; });
  assert.equal(first.filename, 'lol.png');
});

test('send_image sends one picture as the reply bubble, remembered by what it shows, never echoed as text', async () => {
  const original = imageFinder.find, data = await png();
  imageFinder.find = async () => ({ data, filename: 'green-grass.png', gif: false, source: 'x.example' });
  try {
    const incoming: IncomingMessage = { transport: 'whatsapp', chatId: '1203@g.us', id: 'm', sender: 'Kai (guest)', senderId: 'wa-guest:1', text: 'nino you never touched grass', isGroup: true, timestamp: 0 };
    const images: [string, string][] = [], done: [string, string | undefined, boolean | undefined][] = [];
    const tools = chatTools(incoming, {} as never, { current: () => true, send: async () => {}, react: async () => {}, image: async (file, label) => { images.push([file.filename, label]); } }, [], (text, purpose, finish) => done.push([text, purpose, finish])) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
    assert.equal((await tools.send_image!.execute({ query: 'green grass field', gif: false, finish_turn: true }, { toolCallId: 't', messages: [] })).sent, true);
    assert.deepEqual(images, [['green-grass.png', '[sent a picture: green grass field]']]);
    assert.deepEqual(done, [['[sent a picture: green grass field]', 'chat', true]], 'it ends the turn like a final bubble');
    assert.equal((await tools.send_image!.execute({ query: 'more grass', gif: false, finish_turn: true }, { toolCallId: 't', messages: [] })).sent, false, 'one per turn');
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

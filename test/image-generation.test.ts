import test from 'node:test';
import assert from 'node:assert/strict';
import { imageGenerationSettings, generateImage } from '../src/image-generation.js';
import { chatTools } from '../src/chat-tools.js';
import { config } from '../src/config.js';
import type { IncomingMessage } from '../src/types.js';

const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const pngB64 = pngBytes.toString('base64');

test('image generation settings reuse the Gemini key chain and honor the toggle', () => {
  assert.equal(imageGenerationSettings({}), undefined, 'no key means disabled');
  const s = imageGenerationSettings({ GEMINI_IMAGE_API_KEY: 'k-img' });
  assert.deepEqual(s, { baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'k-img', model: 'gemini-nano-banana-3', size: '1K', timeoutMs: 120000 });
  assert.equal(imageGenerationSettings({ GEMINI_VIDEO_KEY: 'k-video' })?.apiKey, 'k-video');
  assert.equal(imageGenerationSettings({ GEMINI_IMAGE_API_KEY: 'k', GEMINI_IMAGE_ENABLED: 'false' }), undefined);
  assert.equal(imageGenerationSettings({ GEMINI_IMAGE_API_KEY: 'k', GEMINI_IMAGE_MODEL: '../bad' }), undefined);
  assert.equal(imageGenerationSettings({ GEMINI_IMAGE_API_KEY: 'k', GEMINI_IMAGE_SIZE: '9K' })?.size, '1K');
  assert.equal(imageGenerationSettings({ GEMINI_IMAGE_API_KEY: 'k', GEMINI_IMAGE_BASE_URL: 'http://evil.example' }), undefined);
  assert.equal(imageGenerationSettings({ GEMINI_IMAGE_API_KEY: 'k', GEMINI_IMAGE_BASE_URL: 'http://127.0.0.1:9999' })?.baseUrl, 'http://127.0.0.1:9999');
});

test('generateImage posts the interactions request and parses the model_output image', async () => {
  const settings = { baseUrl: 'https://gemini.example', apiKey: 'secret-key', model: 'gemini-nano-banana-3', size: '1K' as const, timeoutMs: 5000 };
  let seen: { url: string; init?: RequestInit } | undefined;
  const fetcher = (async (url: string, init?: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify({
      id: 'interaction_1',
      steps: [
        { type: 'thought', content: [{ type: 'text', text: 'hmm' }] },
        { type: 'model_output', content: [{ type: 'text', text: 'Here you go' }, { type: 'image', mime_type: 'image/png', data: pngB64 }] },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const made = await generateImage({ prompt: 'draw a red apple', aspectRatio: '16:9', imageSize: '2K', settings, fetchImpl: fetcher });
  assert.equal(made.mimeType, 'image/png');
  assert.deepEqual(made.data, pngBytes);
  assert.equal(made.aspectRatio, '16:9');
  assert.equal(made.imageSize, '2K');
  assert.equal(made.interactionId, 'interaction_1');
  assert.equal(seen?.url, 'https://gemini.example/v1beta/interactions');
  const headers = new Headers(seen?.init?.headers);
  assert.equal(headers.get('x-goog-api-key'), 'secret-key');
  assert.equal(headers.get('api-revision'), '2026-05-20');
  const body = JSON.parse(String(seen?.init?.body));
  assert.deepEqual(body, { model: 'gemini-nano-banana-3', input: [{ type: 'text', text: 'draw a red apple' }], response_format: { type: 'image', mime_type: 'image/png', aspect_ratio: '16:9', image_size: '2K' }, generation_config: { thinking_level: 'minimal' } });
});

test('generateImage rejects wrong magic bytes, malformed image data and HTTP errors', async () => {
  const settings = { baseUrl: 'https://gemini.example', apiKey: 'k', model: 'gemini-nano-banana-3', size: '1K' as const, timeoutMs: 5000 };
  for (const body of [
    { id: 'x', steps: [] },
    { id: 'x', steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: 'not-base64!' }] }] },
    { id: 'x', steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: Buffer.from('<html>').toString('base64') }] }] },
    { id: 'x', steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/jpeg', data: pngB64 }] }] },
  ]) {
    const fetcher = (async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    await assert.rejects(generateImage({ prompt: 'x', settings, fetchImpl: fetcher }));
  }
  const fail = (async () => new Response('{"error":{"message":"bad"}}', { status: 400 })) as typeof fetch;
  await assert.rejects(generateImage({ prompt: 'x', settings, fetchImpl: fail }), /HTTP 400/);
});

test('generate_image is owner-only and sends the generated image as a picture bubble', async () => {
  const savedKey = process.env.GEMINI_IMAGE_API_KEY, savedFetch = globalThis.fetch;
  process.env.GEMINI_IMAGE_API_KEY = 'test-image-key';
  const added: string[] = [];
  const allow = (id: string) => { if (!config.sandbox.allowed.has(id)) { config.sandbox.allowed.add(id); added.push(id); } };
  allow('owner1');
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.match(String(url), /\/v1beta\/interactions$/);
    const body = JSON.parse(String(init?.body));
    assert.match(body.input[0].text, /red apple/);
    return new Response(JSON.stringify({ id: 'int_1', steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: pngB64 }] }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const images: [string, string][] = [], done: [string, string | undefined, boolean | undefined][] = [];
    const delivery = { current: () => true, send: async () => {}, react: async () => {}, image: async (file: { filename: string }, label: string) => { images.push([file.filename, label]); } };
    const owner: IncomingMessage = { transport: 'telegram', chatId: 'owner1', id: 'm1', senderId: 'owner1', sender: 'owner', text: 'draw a red apple', isGroup: false, addressed: true, timestamp: 0 };
    const tools = chatTools(owner, {} as never, delivery, [], (text, purpose, finish) => done.push([text, purpose, finish])) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
    const result = await tools.generate_image!.execute({ prompt: 'a red apple with a leaf', aspect_ratio: '1:1', finish_turn: true }, { toolCallId: 't', messages: [] });
    assert.equal(result.sent, true);
    assert.equal(images.length, 1);
    assert.match(images[0]![0], /^generated-[\w]+\.png$/);
    assert.equal(images[0]![1], '[sent a picture: a red apple with a leaf (generated)]');
    assert.deepEqual(done, [['[sent a picture: a red apple with a leaf (generated)]', 'chat', true]]);
    const guest: IncomingMessage = { ...owner, id: 'm2', senderId: 'guest1', sender: 'Bob', text: 'draw a red apple', isGroup: true, authenticatedOwner: false };
    const guestTools = chatTools(guest, {} as never, delivery, [], () => {}) as typeof tools;
    assert.equal((await guestTools.generate_image!.execute({ prompt: 'red apple', finish_turn: true }, { toolCallId: 't', messages: [] })).sent, false);
    const unsolicited: IncomingMessage = { ...owner, id: 'm3', text: 'hey what are you up to' };
    const unsolicitedTools = chatTools(unsolicited, {} as never, delivery, [], () => {}) as typeof tools;
    assert.equal((await unsolicitedTools.generate_image!.execute({ prompt: 'red apple', finish_turn: true }, { toolCallId: 't', messages: [] })).sent, false, 'unsolicited generation is refused');
  } finally {
    globalThis.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.GEMINI_IMAGE_API_KEY; else process.env.GEMINI_IMAGE_API_KEY = savedKey;
    for (const id of added) config.sandbox.allowed.delete(id);
  }
});

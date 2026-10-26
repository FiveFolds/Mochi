import test from 'node:test';
import assert from 'node:assert/strict';
import { keepEmbeddingWarm } from '../src/embeddings.js';

test('the Ollama embedding model is pinned through the native API when EMBEDDING_KEEP_ALIVE is set', async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const send = (async (url: URL, init: RequestInit) => { calls.push({ url: String(url), body: JSON.parse(String(init.body)) }); return new Response('{}'); }) as unknown as typeof fetch;
  const env = { ...process.env, EMBEDDING_BASE_URL: 'http://host.docker.internal:11434/v1', EMBEDDING_API_KEY: 'ollama', EMBEDDING_MODEL: 'qwen3-embedding:0.6b' };
  const stop = keepEmbeddingWarm({ ...env, EMBEDDING_KEEP_ALIVE: '2h' }, send);
  const saved = { ...process.env };
  try {
    assert.ok(stop);
    await new Promise(r => setImmediate(r));
    // The suite points embeddings at a local fixture; the /v1 base becomes the native /api/embed.
    assert.match(String(calls[0]?.url), /\/api\/embed$/);
    assert.equal(calls[0]?.body.keep_alive, '2h');
    assert.equal(calls[0]?.body.input, 'warm');
  } finally { stop?.(); Object.assign(process.env, saved); }
  assert.equal(keepEmbeddingWarm({ ...env }, send), undefined, 'off unless configured');
  assert.equal(keepEmbeddingWarm({ ...env, EMBEDDING_KEEP_ALIVE: 'forever; rm -rf' }, send), undefined, 'only Ollama durations');
});

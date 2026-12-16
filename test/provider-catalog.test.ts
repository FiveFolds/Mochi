import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { PROVIDER_CATALOG, detectCatalogProvider } from '../src/provider-catalog.js';
import { DebugWebTransport } from '../src/transports/web.js';

test('PROVIDER_CATALOG has 30+ unique providers with valid URLs and protocol styles', () => {
  assert(PROVIDER_CATALOG.length >= 30, `expected >=30 providers, got ${PROVIDER_CATALOG.length}`);
  const ids = new Set<string>();
  for (const p of PROVIDER_CATALOG) {
    assert(!ids.has(p.id), `duplicate provider id: ${p.id}`);
    ids.add(p.id);
    assert(['', 'chat', 'anthropic'].includes(p.apiStyle), `invalid apiStyle for ${p.id}: ${p.apiStyle}`);
    if (p.category !== 'custom') {
      assert(p.baseUrl.startsWith('http://') || p.baseUrl.startsWith('https://'), `invalid baseUrl for ${p.id}`);
    }
    for (const ep of p.endpoints ?? []) {
      assert(ep.baseUrl.startsWith('http://') || ep.baseUrl.startsWith('https://'), `invalid endpoint url for ${p.id}:${ep.id}`);
    }
  }
  assert.equal(detectCatalogProvider('https://api.openai.com/v1')?.id, 'openai');
  assert.equal(detectCatalogProvider('https://api.anthropic.com/v1', 'anthropic')?.id, 'anthropic');
  assert.equal(detectCatalogProvider('https://api.deepseek.com/v1', 'chat')?.id, 'deepseek');
  assert.equal(detectCatalogProvider('https://api.moonshot.cn/v1', 'chat')?.id, 'kimi-moonshot');
  assert.equal(detectCatalogProvider('https://api.minimax.io/anthropic/v1', 'anthropic')?.id, 'minimax');
  assert.equal(detectCatalogProvider('https://api.commandcode.ai/v1', 'chat')?.id, 'commandcode-openai');
  assert.equal(detectCatalogProvider('https://api.commandcode.ai/v1', 'anthropic')?.id, 'commandcode-anthropic');
  assert.equal(detectCatalogProvider('http://127.0.0.1:11434/v1', 'chat')?.id, 'ollama-local');
});

test('GET /api/providers/catalog returns catalog and CSP drops unsafe-inline from script-src', async () => {
  const dir = join(tmpdir(), 'mochi-catalog-test-' + randomUUID());
  await fs.mkdir(dir, { recursive: true });
  const token = 'c'.repeat(32);
  const transport = new DebugWebTransport(
    { host: '127.0.0.1', port: 0, owner: '100009', token, workspaceDir: dir },
    { tunnelEnabled: false, dataDir: dir, workspaceRoot: dir },
  );
  await transport.start(() => {});
  const base = `http://127.0.0.1:${transport.port}`;
  try {
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') || '';
    assert(csp.includes("script-src 'self';"), `expected strict script-src without unsafe-inline, got: ${csp}`);
    assert(!csp.includes("script-src 'self' 'unsafe-inline'"), 'script-src must not allow unsafe-inline');

    const initJs = await fetch(`${base}/static/theme-init.js`);
    assert.equal(initJs.status, 200);

    const catRes = await fetch(`${base}/api/providers/catalog`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(catRes.status, 200);
    const body = (await catRes.json()) as { providers: Array<{ id: string }>; configured: boolean };
    assert(body.providers.length >= 30);
    assert(body.providers.some((p) => p.id === 'deepseek'));
    assert(body.providers.some((p) => p.id === 'zai-glm'));
    assert(body.providers.some((p) => p.id === 'kimi-moonshot'));
    assert(body.providers.some((p) => p.id === 'minimax'));
    assert(body.providers.some((p) => p.id === 'commandcode-openai'));
  } finally {
    await transport.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

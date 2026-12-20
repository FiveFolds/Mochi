import test from 'node:test';
import assert from 'node:assert/strict';
import { providerFetch, commandcodeHeaders } from '../src/provider-settings.js';
import { commandcodeSessionId, withProviderSession } from '../src/provider-session.js';

const header = (input: HeadersInit | undefined, name: string): string | null => new Headers(input).get(name);

test('commandcode provider requests carry one session id per conversation', async () => {
  const original = globalThis.fetch;
  const seen: Headers[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  try {
    const url = 'https://api.commandcode.ai/provider/v1/chat/completions';
    await withProviderSession('owner\0chat-a', async () => {
      await providerFetch(url, { method: 'POST', headers: { authorization: 'Bearer k' } });
      await providerFetch(url, { method: 'POST', headers: { authorization: 'Bearer k' } });
    });
    await withProviderSession('owner\0chat-b', async () => {
      await providerFetch(url, { method: 'POST', headers: { authorization: 'Bearer k' } });
    });
    await providerFetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { authorization: 'Bearer k' } });

    const a = header(seen[0], 'CommandCode-Session-Id');
    assert.ok(a && /^[\x21-\x7e]{1,256}$/.test(a), 'printable session id');
    assert.equal(header(seen[1], 'CommandCode-Session-Id'), a, 'reused within the conversation');
    const b = header(seen[2], 'CommandCode-Session-Id');
    assert.ok(b && b !== a, 'new conversation gets a new session id');
    assert.equal(header(seen[3], 'CommandCode-Session-Id'), null, 'other hosts get no session header');
  } finally {
    globalThis.fetch = original;
  }
});

test('an explicit session header is kept and no-scope calls still get one', () => {
  const explicit = new Headers({ 'CommandCode-Session-Id': 'mine' });
  assert.equal(header(commandcodeHeaders('https://api.commandcode.ai/provider/v1/responses', explicit), 'CommandCode-Session-Id'), 'mine');
  const fallback = commandcodeHeaders('https://api.commandcode.ai/provider/v1/messages', undefined);
  assert.ok(header(fallback, 'CommandCode-Session-Id'));
  assert.equal(commandcodeSessionId(), commandcodeSessionId());
});

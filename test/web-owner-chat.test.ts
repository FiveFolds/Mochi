import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { think } from '../src/brain.js';
import { config } from '../src/config.js';
import { FactsStore, canRememberFacts, factConfirmation } from '../src/facts.js';
import type { HistoryStore } from '../src/history.js';
import { chatKey, type IncomingMessage } from '../src/types.js';

const owner = '1000101';
function web(text: string, extra: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    transport: 'web', chatId: owner, senderId: owner, sender: 'Debug owner', authenticatedOwner: true,
    credentialEligible: false, learningEligible: false, isGroup: false, addressed: true,
    text, id: randomUUID(), timestamp: Date.now(), ...extra,
  };
}
const delivery = { current: () => true, send: async () => {}, react: async () => {} };

test('an authenticated Web UI owner DM can save and confirm facts like any direct owner DM', async () => {
  config.sandbox.allowed.add(owner);
  const dir = mkdtempSync(join(tmpdir(), 'web-facts-'));
  try {
    const store = new FactsStore(dir);
    const incoming = web('I prefer green tea');
    assert.equal(canRememberFacts(incoming), true);
    assert.equal(factConfirmation(chatKey(incoming), undefined, 'I prefer green tea', incoming).message, incoming.id);
    await store.update(chatKey(incoming), undefined, 'I prefer green tea', false, incoming);
    assert.deepEqual(await store.read(chatKey(incoming)), ['I prefer green tea']);

    assert.equal(canRememberFacts(web('I prefer green tea', { authenticatedOwner: false })), false, 'an unverified web message is never a fact source');
    assert.equal(canRememberFacts(web('I prefer green tea', { replyContext: { id: 'q', text: 'old' } })), false, 'a quoted web message is never a fact source');
    assert.throws(() => factConfirmation(chatKey(incoming), undefined, 'I prefer green tea', web('I prefer green tea', { authenticatedOwner: false })), /direct sender confirmation/);
  } finally {
    config.sandbox.allowed.delete(owner);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the brain mounts remember_fact and reminder tools for the authenticated Web UI owner DM', async (t) => {
  const maxSteps = config.chatMaxSteps;
  config.chatMaxSteps = 1;
  config.sandbox.allowed.add(owner);
  t.after(() => { config.chatMaxSteps = maxSteps; config.sandbox.allowed.delete(owner); });
  const bodies: { tools: { name: string }[] }[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({
      id: 'r', created_at: 1, model: config.model, status: 'completed',
      output: [{ type: 'function_call', id: 'fc', call_id: 'c', name: 'end_turn', arguments: '{}', status: 'completed' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });
  const conversation = { history: {} as HistoryStore, delivery };
  await think([], web('Please remember that I prefer green tea'), undefined, undefined, conversation);
  const names = bodies.at(-1)!.tools.map(tool => tool.name);
  for (const name of ['remember_fact', 'schedule_reminder', 'list_reminders', 'cancel_reminder']) assert.ok(names.includes(name), name);

  await think([], web('Please remember that I prefer green tea', { authenticatedOwner: false }), undefined, undefined, conversation);
  const guestNames = bodies.at(-1)!.tools.map(tool => tool.name);
  assert.ok(!guestNames.includes('remember_fact'), 'an unverified web message is not offered fact saving');
  assert.ok(!guestNames.includes('schedule_reminder'), 'an unverified web message is not offered reminders');
});

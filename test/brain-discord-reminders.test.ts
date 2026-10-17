import test from 'node:test';
import assert from 'node:assert/strict';
import { think, reminders } from '../src/brain.js';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { closeMongo } from '../src/mongo.js';
import { bindDiscordDM } from '../src/discord-dm-context.js';
import type { HistoryStore } from '../src/history.js';
import type { IncomingMessage } from '../src/types.js';

test('authenticated Discord owner DMs can schedule, list and cancel reminders', async () => {
 const original = globalThis.fetch; const auth = sandboxes.authorized; const key = process.env.OPENAI_API_KEY;
 process.env.OPENAI_API_KEY = 'test-key'; sandboxes.authorized = () => true;
 const account = '111111111111111111', owner = '91';
 const message: IncomingMessage = { transport: 'discord', chatId: 'dm:' + account, senderId: owner, sender: 'owner', id: '555555555555555555', text: 'remind me at 6pm to stretch', isGroup: false, authenticatedOwner: true, authenticatedAccountId: account, credentialEligible: true, timestamp: 0, learningEligible: false };
 bindDiscordDM(message, account, owner, () => true);
 let names: string[] = [];
 try {
  globalThis.fetch = async (_url, init) => {
   names = JSON.parse(String(init?.body)).tools.map((t: { name: string }) => t.name);
   return new Response(JSON.stringify({ id: 'r', created_at: 1, model: config.model, status: 'completed', output: [{ type: 'function_call', id: 'fc', call_id: 'c', name: 'end_turn', arguments: '{}', status: 'completed' }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await think([], message, undefined, undefined, { history: {} as HistoryStore, delivery: { current: () => true, send: async () => {}, react: async () => {} } });
  for (const name of ['schedule_reminder', 'list_reminders', 'cancel_reminder']) assert.ok(names.includes(name), name);
 } finally { globalThis.fetch = original; sandboxes.authorized = auth; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; await reminders.close(); sandboxes.stop(); await closeMongo(); }
});

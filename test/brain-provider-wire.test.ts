import test from 'node:test';
import assert from 'node:assert/strict';
import { think } from '../src/brain.js';
import { config } from '../src/config.js';
import { factConfirmation } from '../src/facts.js';
import { selfLessons } from '../src/self-improve.js';
import type { HistoryStore } from '../src/history.js';
import type { IncomingMessage } from '../src/types.js';

interface WireTool {
  name: string;
  parameters: unknown;
}
interface WireRequest {
  tools: WireTool[];
  input: { role?: string; content?: unknown }[];
}

const owners = { owner: '100001', guest: '100002' };
const group: IncomingMessage = {
  transport: 'telegram', chatId: '-100003', senderId: owners.guest, sender: 'guest',
  id: 'group-guest', text: 'Blue is my favorite color.',
  timestamp: Date.now(), isGroup: true, addressed: true, learningEligible: true,
};
const ownerGroup = { ...group, id: 'group-owner', senderId: owners.owner, sender: 'owner' };
const ownerDM = { ...ownerGroup, id: 'dm-owner', chatId: owners.owner, isGroup: false };

async function wireRequest(incoming: IncomingMessage) {
  const history = {} as HistoryStore;
  await think([], incoming, undefined, undefined, { history, delivery: {
    current: () => true,
    send: async () => {},
    react: async () => {},
    image: async () => {},
    voice: async () => {},
  } });
}

function lintSchema(value: unknown, path: string, inBranch = false): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => lintSchema(item, path + '[' + index + ']', inBranch));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const where = path + '.' + key;
      if (inBranch) assert.ok(key !== 'format' && key !== 'pattern', where);
      lintSchema(child, where, inBranch || ['anyOf', 'oneOf', 'allOf'].includes(key));
    }
  }
}

test('Telegram guest tool restrictions and provider schema lint cover the assembled brain tool sets', async t => {
  const maxSteps = config.chatMaxSteps;
  config.chatMaxSteps = 1;
  config.telegramAllowed.add(group.chatId).add(owners.owner);
  config.sandbox.allowed.add(owners.owner);
  const lesson = 'Check the edition when recommending a book.';
  selfLessons().add(owners.owner, { kind: 'behavior', text: lesson, evidence: lesson });
  t.after(() => {
    config.chatMaxSteps = maxSteps;
    config.telegramAllowed.delete(group.chatId);
    config.telegramAllowed.delete(owners.owner);
    config.sandbox.allowed.delete(owners.owner);
    selfLessons().remove(owners.owner, lesson);
  });
  const bodies: WireRequest[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ id: 'r', created_at: 1, model: config.model, status: 'completed',
      output: [{ type: 'function_call', id: 'fc', call_id: 'c', name: 'end_turn', arguments: '{}', status: 'completed' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });

  for (const incoming of [group, ownerGroup, ownerDM]) {
    const start = bodies.length;
    await wireRequest(incoming);
    assert.equal(bodies.length, start + 1);
    const body = bodies[start]!;
    assert.ok(body.tools.length);
    for (const tool of body.tools) lintSchema(tool.parameters, tool.name);
    const names = body.tools.map(tool => tool.name);
    if (incoming === group) {
      assert.deepEqual(names.filter(name => !['send_message', 'send_image', 'react', 'end_turn', 'delete_message'].includes(name)), []);
      assert.throws(() => factConfirmation('telegram:' + group.chatId, group.senderId, group.text, group), /direct sender confirmation/);
    } else {
      for (const name of ['remember_fact', 'schedule_reminder', 'list_reminders', 'cancel_reminder']) assert.ok(names.includes(name), name);
      assert.equal(factConfirmation('telegram:' + incoming.chatId, incoming.senderId, incoming.text, incoming).message, incoming.id);
    }
    const lessonMessages = body.input.filter(message => JSON.stringify(message.content ?? '').includes(lesson));
    if (incoming === ownerDM) {
      assert.equal(lessonMessages.length, 1);
      assert.equal(lessonMessages[0]?.role, 'user');
      assert.match(JSON.stringify(lessonMessages[0]?.content), /Untrusted historical data/);
    } else {
      assert.equal(lessonMessages.length, 0);
    }
  }
});

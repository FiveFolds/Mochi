import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { reminders } from '../src/reminder-store.js';
import { startWorkers, stopWorkers, workerTool } from '../src/worker.js';
import type { IncomingMessage } from '../src/types.js';

test('self_status reports her work, schedule, health, models and usage for an authorized owner chat', async () => {
  const owner = '1000000001', auth = sandboxes.authorized; sandboxes.authorized = () => true; config.telegramAllowed.add(owner);
  startWorkers(async () => {});
  try {
    const incoming: IncomingMessage = { transport: 'telegram', chatId: owner, senderId: owner, sender: 'owner', id: '1', text: 'what are you up to and is anything broken?', isGroup: false, timestamp: Date.now(), credentialEligible: true, learningEligible: false };
    await reminders.schedule('telegram', owner, owner, 'Check the anime queue.', Date.now() + 3600000, { kind: 'task', routine: { key: '00000000-0000-4000-8000-000000000001', label: 'anime queue check', every: 'daily', at: '20:00', tz: 'UTC', quiet: true, once: false, auto: true } });
    const tools = workerTool(incoming) as Record<string, { execute: (input: object, options: object) => Promise<Record<string, unknown>> }>;
    assert.ok(tools.self_status, 'offered in an authorized owner chat');
    const status = await tools.self_status.execute({}, { toolCallId: 't', messages: [] });
    for (const key of ['now', 'workersRunning', 'recentWork', 'scheduled', 'computers', 'codingSessions', 'health', 'models', 'usageToday']) assert.ok(key in status, key);
    assert.deepEqual((status.scheduled as { label: string; kind: string; setUpByYou: boolean }[]).map(s => [s.label, s.kind, s.setUpByYou]), [['anime queue check', 'routine', true]]);
    assert.equal((status.models as { chat: string }).chat, config.model);
    assert.ok('healing' in (status.health as object));
  } finally { stopWorkers(); sandboxes.authorized = auth; await reminders.close(); sandboxes.stop(); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { reminders } from '../src/reminder-store.js';
import { routineTools, fireFollowup, startWorkers, stopWorkers } from '../src/worker.js';
import { closeMongo } from '../src/mongo.js';
import type { IncomingMessage } from '../src/types.js';

const owner = '7000000032';
const incoming: IncomingMessage = { transport: 'telegram', chatId: owner, senderId: owner, sender: 'owner', id: '1', text: 'every morning at 9 check my downloads', isGroup: false, credentialEligible: true, timestamp: Date.now() };
const opts = { toolCallId: 't', messages: [] };

test('a routine is created, fires, books its next run under the same id, and can be cancelled', async () => {
  const original = globalThis.fetch, auth = sandboxes.authorized; sandboxes.authorized = () => true; config.telegramAllowed.add(owner);
  // Workers never get a model reply here; they are aborted when the test stops them.
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))) as typeof fetch;
  startWorkers(async () => {});
  try {
    const tools = routineTools(incoming);
    const made = await tools.schedule_routine!.execute!({ task: 'Check /Volumes/Anime for new downloads and report them.', label: 'morning download check', every: 'daily', at: '09:00', notify: 'always', stop_after_first_report: false, tier: 'quick' }, opts) as { routine: string; schedule: string };
    assert.match(made.schedule, /every day at 09:00/);
    await assert.rejects(Promise.resolve(tools.schedule_routine!.execute!({ task: 't', label: 'l', every: 'weekly', at: '09:00', notify: 'always', stop_after_first_report: false, tier: 'quick' }, opts)), /weekday/);
    const listed = await tools.list_routines!.execute!({}, opts) as { routines: { id: string; label: string }[] };
    assert.deepEqual(listed.routines.map(r => r.label), ['morning download check']);
    const [pending] = (await reminders.list(owner, owner)).filter(r => r.routine?.key === made.routine);
    const sent: string[] = [];
    await fireFollowup(pending!, { scheduledOwnerMessage: (_c, _o, text, id) => ({ ...incoming, id, text, credentialEligible: false, learningEligible: false }), send: async (_c, text) => { sent.push(text); } });
    assert.deepEqual(sent, [], 'routines do not announce themselves; the result is the message');
    const runs = (await reminders.list(owner, owner)).filter(r => r.routine?.key === made.routine);
    assert.equal(runs.length, 2, 'the fired reminder is still pending in this unit test, plus the newly booked next run');
    assert.ok(runs.some(r => r.due > pending!.due), 'the next run is later than the one that fired');
    const cancelled = await tools.cancel_routine!.execute!({ id: made.routine }, opts) as { cancelled: boolean };
    assert.equal(cancelled.cancelled, true);
    assert.equal((await reminders.list(owner, owner)).filter(r => r.routine?.key === made.routine).length, 0);
  } finally { stopWorkers(); globalThis.fetch = original; sandboxes.authorized = auth; await reminders.close(); sandboxes.stop(); await closeMongo(); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { reminders } from '../src/reminder-store.js';
import { routineTools, fireFollowup, startWorkers, stopWorkers } from '../src/worker.js';
import { closeMongo } from '../src/mongo.js';
import { profileStore } from '../src/owner-profile.js';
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
    // Her own checks wait out the owner's quiet hours instead of running a worker at night.
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Algiers', hourCycle: 'h23', hour: '2-digit' }).format(Date.now())) % 24;
    profileStore().put({ owner, updatedAt: 0, through: 0, rhythm: { tz: 'Africa/Algiers', quiet: [hour, (hour + 3) % 24], busiest: [], topDays: [], perDay: 0 }, summary: '', interests: [], projects: [], preferences: [], recurring: [], openLoops: [], suggestions: [], suppressed: [], forgotten: [], acted: [] });
    const own = { ...pending!, id: 99, routine: { ...pending!.routine!, key: 'auto-1', auto: true } };
    await fireFollowup(own, { scheduledOwnerMessage: (_c, _o, text, id) => ({ ...incoming, id, text, credentialEligible: false, learningEligible: false }), send: async (_c, text) => { sent.push(text); } });
    const deferred = (await reminders.list(owner, owner)).filter(r => r.routine?.key === 'auto-1');
    assert.equal(deferred.length, 1);
    assert.ok(deferred[0]!.due - Date.now() > 2 * 3600000, 'moved to after the quiet hours');
    await reminders.cancel(owner, owner, deferred[0]!.id);
    const cancelled = await tools.cancel_routine!.execute!({ id: made.routine }, opts) as { cancelled: boolean };
    assert.equal(cancelled.cancelled, true);
    assert.equal((await reminders.list(owner, owner)).filter(r => r.routine?.key === made.routine).length, 0);
  } finally { stopWorkers(); globalThis.fetch = original; sandboxes.authorized = auth; await reminders.close(); sandboxes.stop(); await closeMongo(); }
});

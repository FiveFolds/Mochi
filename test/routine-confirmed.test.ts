import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { reminders } from '../src/reminder-store.js';
import { routineTools, fireFollowup, runningWorkers, startWorkers, stopWorkers } from '../src/worker.js';
import type { IncomingMessage } from '../src/types.js';

const incoming: IncomingMessage = { transport: 'telegram', chatId: '1000002', senderId: '1000002', sender: 'owner', id: '2', text: 'check at 22:20 if i took my pills', isGroup: false, credentialEligible: true, timestamp: Date.now() };
const opts = { toolCallId: 't', messages: [] };

// Nov 27: the owner answered the 22:00 pills reminder with "done" at 22:02; the 22:20 second nudge asked anyway.
test('a second nudge the owner already answered sends nothing and still books tomorrow', async () => {
  const me = '1000002', dm: IncomingMessage = { ...incoming, chatId: me, senderId: me, id: '2' };
  const original = globalThis.fetch, auth = sandboxes.authorized; sandboxes.authorized = () => true; config.telegramAllowed.add(me);
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))) as typeof fetch;
  startWorkers(async () => {});
  try {
    const made = await routineTools(dm).schedule_routine!.execute!({ task: 'Second nudge about his night pills: ask whether he actually took them.', label: 'pill double check', every: 'daily', at: '22:20', notify: 'always', stop_after_first_report: false, only_if_not_confirmed: true, tier: 'quick' }, opts) as { routine: string };
    const [pending] = (await reminders.list(me, me)).filter(r => r.routine?.key === made.routine);
    assert.equal(pending!.routine!.unlessConfirmed, true);
    const asked: string[] = [];
    const lines = async (chat: string) => { asked.push(chat); return [{ role: 'assistant' as const, text: 'pills reminder: take your night meds, cutoff is 10:30', at: Date.now() - 20 * 60000 }, { role: 'user' as const, text: 'done', at: Date.now() - 18 * 60000 }]; };
    const transport = { scheduledOwnerMessage: (_c: string, _o: string, text: string, id: string) => ({ ...dm, id, text, credentialEligible: false, learningEligible: false }) };
    await fireFollowup(pending!, transport, lines);
    assert.deepEqual(asked, [`telegram:${me}`]);
    assert.equal(runningWorkers(dm).length, 0, 'no worker, no message');
    assert.ok((await reminders.list(me, me)).some(r => r.routine?.key === made.routine && r.due > pending!.due), 'tomorrow is still booked');
    await fireFollowup({ ...pending!, id: pending!.id + 1000 }, transport, async () => []);
    assert.equal(runningWorkers(dm).length, 1, 'unanswered, the nudge runs');
  } finally { stopWorkers(); globalThis.fetch = original; sandboxes.authorized = auth; await reminders.close(); sandboxes.stop(); }
});

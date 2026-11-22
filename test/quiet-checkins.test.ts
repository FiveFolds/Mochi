import test from 'node:test';
import assert from 'node:assert/strict';

// Nov 19, 04:13: a 12-hourly retry she had set up texted the owner "Discord in the sandbox browser is logged out (only
// Cloudflare cookies...)" in the middle of the night.
test('her check-backs and interval routines wait out the owner\'s quiet hours; a routine he timed does not', async () => {
  const { fireFollowup } = await import('../src/worker.js');
  const { profileStore } = await import('../src/owner-profile.js');
  const { reminders } = await import('../src/reminder-store.js');
  const { DeferDelivery } = await import('../src/reminders.js');
  const owner = '6612253949', chat = owner, tz = 'Africa/Algiers';
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit' }).format(Date.now())) % 24;
  profileStore().put({ owner, updatedAt: 1, through: 1, rhythm: { tz, quiet: [hour, (hour + 2) % 24], busiest: [], topDays: [], perDay: 0 } } as never);
  const base = { id: 'r1', chat, owner, text: 'retry sending good-song.mp3', depth: 1, tier: 'quick' as const, transport: 'telegram' };
  const routine = (over: object) => ({ key: 'k-interval', label: 'retry', tz, quiet: false, once: false, ...over });
  const message = { scheduledOwnerMessage: (_c: string, _o: string, text: string, id: string) => ({ transport: 'telegram', chatId: chat, senderId: owner, sender: 'owner', id, text, isGroup: false, credentialEligible: false, learningEligible: false, timestamp: Date.now() }) };
  const held = await fireFollowup(base as never, message as never).then(() => undefined, e => e);
  assert.ok(held instanceof DeferDelivery && !held.counted && held.delayMs >= 15 * 60000 && held.delayMs <= 3 * 3600000, 'a check-back waits');
  await fireFollowup({ ...base, routine: routine({ every: 'interval', minutes: 720 }) } as never, message as never);
  const booked = (await reminders.list(chat, owner)).filter(r => r.routine?.key === 'k-interval');
  assert.equal(booked.length, 1); assert.ok(booked[0]!.due > Date.now() + 15 * 60000, 'an interval routine is moved to after the quiet hours');
  // His own daily routine at a time he chose goes ahead (here it stops only because the test transport has no chat).
  const timed = await fireFollowup({ ...base, routine: routine({ key: 'k-timed', every: 'daily', at: '03:00' }) } as never, { scheduledOwnerMessage: () => undefined } as never).then(() => undefined, e => e);
  assert.ok(timed instanceof DeferDelivery && timed.counted, 'not held for quiet hours');
});

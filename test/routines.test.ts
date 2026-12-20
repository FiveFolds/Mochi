import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRun, wallClock, describeRoutine, isQuietReply, routineTask, QUIET_REPLY, type Routine } from '../src/routines.js';
import { BackgroundJobs } from '../src/jobs.js';
import type { IncomingMessage } from '../src/types.js';

const base = (over: Partial<Routine>): Routine => ({ key: 'k', label: 'morning check', every: 'daily', at: '09:00', tz: 'Africa/Algiers', quiet: false, once: false, ...over });
const iso = (t: number, tz: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(t);

test('daily, weekly and interval runs land on the right local time', () => {
  const now = wallClock(2026, 10, 30, 8, 0, 'Africa/Algiers');
  assert.equal(iso(nextRun(base({}), now), 'Africa/Algiers'), '2026-10-30 09:00', 'later today');
  assert.equal(iso(nextRun(base({}), wallClock(2026, 10, 30, 9, 0, 'Africa/Algiers')), 'Africa/Algiers'), '2026-10-31 09:00', 'a run never books itself again');
  // 2026-10-30 is a Friday; next Monday is Nov 2.
  assert.equal(iso(nextRun(base({ every: 'weekly', weekday: 1, at: '08:30' }), now), 'Africa/Algiers'), '2026-11-02 08:30');
  assert.equal(nextRun(base({ every: 'interval', minutes: 60 }), now), now + 3600000);
  assert.equal(nextRun(base({ every: 'interval', minutes: 1 }), now), now + 15 * 60000, 'intervals are at least 15 minutes');
});

test('local times survive a daylight-saving change', () => {
  // US clocks go back at 02:00 on 2026-11-01, so 09:00 that morning is EST (UTC-5), not EDT (UTC-4).
  const ny = base({ tz: 'America/New_York' });
  const before = nextRun(ny, wallClock(2026, 10, 31, 10, 0, 'America/New_York'));
  assert.equal(iso(before, 'America/New_York'), '2026-11-01 09:00');
  assert.equal(new Date(before).getUTCHours(), 14, 'EST is UTC-5 once the clocks have gone back');
});

test('descriptions and quiet replies', () => {
  assert.match(describeRoutine(base({ every: 'weekly', weekday: 0, quiet: true, once: true })), /every Sunday at 09:00 \(Africa\/Algiers\), only messages you when something needs attention, ends after its first report/);
  assert.match(routineTask('check the disk', base({ quiet: true })), new RegExp(`exactly ${QUIET_REPLY}`));
  assert.doesNotMatch(routineTask('check the disk', base({})), new RegExp(QUIET_REPLY));
  for (const text of [QUIET_REPLY, `${QUIET_REPLY}.`, ` ${QUIET_REPLY}\n`]) assert.equal(isQuietReply(text), true, text);
  for (const text of ['Disk is 92% full.', `${QUIET_REPLY} but also the disk is 92% full and downloads are failing, you should clear space soon`]) assert.equal(isQuietReply(text), false, text);
});

const incoming = (): IncomingMessage => ({ transport: 'telegram', chatId: '1', senderId: '1', sender: 'owner', id: '1', text: 'x', isGroup: false, timestamp: 0 });
const settle = async (jobs: BackgroundJobs) => { for (let i = 0; i < 5; i++) { await jobs.drain(); await new Promise(r => setTimeout(r, 5)); } };

test('a quiet run with nothing to say sends nothing; a real result is sent and ends a one-time watch once', async () => {
  for (const [reply, delivered, ended] of [[QUIET_REPLY, 0, 0], ['The download finished: 12 episodes.', 1, 1]] as const) {
    const sent: string[] = []; let reported = 0; let outcome = '';
    const jobs = new BackgroundJobs(async () => reply, async (_job, text) => { sent.push(text); }, () => true, { concurrency: 1, timeoutMs: 60000, activity: { record: entry => { outcome = entry.outcome; } } });
    jobs.start(incoming(), 'watch', { quiet: true, onReported: () => { reported++; } }); await settle(jobs);
    assert.equal(sent.length, delivered, reply); assert.equal(reported, ended, reply);
    assert.equal(outcome, delivered ? 'done' : 'quiet');
  }
  // A non-quiet job is always delivered, even if a model happened to write the marker.
  const sent: string[] = [];
  const jobs = new BackgroundJobs(async () => QUIET_REPLY, async (_job, text) => { sent.push(text); }, () => true, { concurrency: 1, timeoutMs: 60000 });
  jobs.start(incoming(), 'normal'); await settle(jobs);
  assert.deepEqual(sent, [QUIET_REPLY]);
});

// Nov 27: the 22:00 pills reminder got "done" at 22:02, and the 22:20 second nudge asked anyway.
test('a second nudge knows when the owner already confirmed, and goes out whenever that is unclear', async () => {
  const { alreadyConfirmed } = await import('../src/routines.js');
  const subject = 'pill double check Send the owner one short, casual message: the second nudge about his night pills. Ask whether he actually took them.';
  const at = (minute: number) => Date.UTC(2026, 10, 27, 21, minute);
  const line = (role: string, text: string, minute: number) => ({ role, text, at: at(minute) });
  const reminder = line('assistant', "pills reminder: go take your night meds rn, cutoff is 10:30 and it's already 10 💀", 0);
  assert.ok(alreadyConfirmed([reminder, line('user', 'done', 2), line('assistant', 'night', 2)], subject, at(-40)));
  assert.ok(alreadyConfirmed([reminder, line('user', 'Done took it Ty', 5)], subject, at(-40)));
  assert.ok(!alreadyConfirmed([reminder, line('user', 'fym night its 10pm', 3)], subject, at(-40)), 'talking is not confirming');
  assert.ok(!alreadyConfirmed([reminder, line('user', 'not yet', 3)], subject, at(-40)));
  assert.ok(!alreadyConfirmed([reminder], subject, at(-40)), 'no answer: nudge');
  assert.ok(!alreadyConfirmed([line('user', 'done', -10), reminder], subject, at(-40)), 'a "done" before the reminder is about something else');
  assert.ok(!alreadyConfirmed([line('assistant', 'the download finished', -5), line('user', 'done', -4)], subject, at(-40)), 'a "done" after another topic does not count');
});

test('a routine in a spring-forward DST gap resolves forward, not an hour early', () => {
  // US clocks spring forward at 02:00 on 2026-03-08, so 02:30 that morning does not exist.
  const gap = wallClock(2026, 3, 8, 2, 30, 'America/New_York');
  assert.equal(iso(gap, 'America/New_York'), '2026-03-08 03:30', 'moved forward past the gap');
  assert.equal(new Date(gap).getUTCHours(), 7, '03:30 EDT is UTC-4');
  const normal = wallClock(2026, 3, 8, 9, 0, 'America/New_York');
  assert.equal(iso(normal, 'America/New_York'), '2026-03-08 09:00', 'a normal time on the same day is unaffected');
  assert.equal(new Date(normal).getUTCHours(), 13, '09:00 EDT is UTC-4');
});

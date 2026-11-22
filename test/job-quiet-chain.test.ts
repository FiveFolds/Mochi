import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { BackgroundJobs, type SuperviseDecision } from '../src/jobs.js';
import { resetFailureNotices } from '../src/notice-throttle.js';
import type { IncomingMessage } from '../src/types.js';
const incoming = (id = '123'): IncomingMessage => ({ transport: 'telegram', chatId: id, senderId: id, sender: 'owner', id: '1', text: 'check oregairu and clean that up, and the dub', isGroup: false, timestamp: 0 });
const authorize = (m: IncomingMessage) => !m.isGroup && m.chatId === m.senderId;
const settle = async (jobs: BackgroundJobs) => { for (let i = 0; i < 8; i++) { await jobs.drain(); await delay(5); } };

// Nov 6, 05:46-06:26: one request became ten bubbles. A cut-off run, its continuation, a "failed" retry
// triggered by "I can't actually listen", progress notes from every worker and the supervisor's own notes.
test('the Nov 6 oregairu chain reaches the owner as one early note and the result', async () => {
  resetFailureNotices();
  const sent: string[] = []; const tasks: string[] = []; let retries = 0;
  const jobs = new BackgroundJobs(async job => {
    tasks.push(job.task);
    if (!job.continuation) {
      assert.deepEqual(await job.sendMessage!('on it, one sec'), { sent: false, reason: 'not sent: the owner already knows this is underway and gets your result when you finish. Keep working.' });
      await delay(30);
      assert.equal((await job.sendMessage!('Quick report: pick 3 was the wrong season, re-downloading into a temp folder.')).sent, true);
      assert.equal((await job.sendMessage!('7/12 eps of S3 re-downloaded so far.')).sent, false, 'too soon after the last note');
      job.setOutcome!('step-limited');
      return 'S3 dub re-downloaded, S1/S2 still going.\n\nI stopped at the 80-step limit before finishing; some steps may have completed.';
    }
    assert.equal((await job.sendMessage!('both jobs finished clean, swapping into the library.')).sent, false, 'the continuation shares the budget and spacing');
    return "S3 dubs are in with old subs removed, but S1/S2 dubs are still downloading. I can't actually listen to confirm the audio sounds English.";
  }, async (_job, text) => { sent.push(text); }, authorize, {
    concurrency: 2, timeoutMs: 60000, perOwner: 3, autoContinue: 2, progressHoldMs: 0, progressAfterMs: 20, progressGapMs: 60000, progressLimit: 2,
    supervise: async (): Promise<SuperviseDecision> => ({ continue: true, tier: 'deep', task: 'continue: check the S1/S2 downloads first', note: 'hit its 80-step limit; continued automatically' }),
    recover: async () => { retries++; return { continue: true, tier: 'deep', task: 'retry', note: 'retried' }; },
  });
  jobs.start(incoming(), 'Oregairu cleanup and dub', { tier: 'quick' }); await settle(jobs);
  assert.equal(tasks.length, 2, 'the cut-off run was continued once');
  assert.equal(retries, 0, 'a caveat on finished work is not a failed approach');
  assert.deepEqual(sent, ['Quick report: pick 3 was the wrong season, re-downloading into a temp folder.', "S3 dubs are in with old subs removed, but S1/S2 dubs are still downloading. I can't actually listen to confirm the audio sounds English."]);
});

test('a held progress note is dropped once the worker has written its final text, even while a check still runs', async () => {
  const sent: string[] = [];
  const jobs = new BackgroundJobs(async job => {
    await job.sendMessage!('both jobs finished clean, swapping now');
    job.settling!();
    await delay(60); // the supervisor check outlasts the hold
    return 'Done, both seasons swapped to dubs.';
  }, async (_job, text) => { sent.push(text); }, authorize, { concurrency: 2, timeoutMs: 60000, progressHoldMs: 20 });
  jobs.start(incoming('124'), 'swap the dubs in'); await settle(jobs); await delay(40);
  assert.deepEqual(sent, ['Done, both seasons swapped to dubs.']);
});

test('a quiet routine report goes out only when the judge finds it worth telling; a failing judge lets it through', async () => {
  for (const [judge, expected, quiet] of [
    [async () => false, [], 1],
    [async () => true, ['Three folders need a Jellyfin scan.'], 0],
    [async () => { throw new Error('judge down'); }, ['Three folders need a Jellyfin scan.'], 0],
  ] as const) {
    const sent: string[] = []; let quietRuns = 0;
    const jobs = new BackgroundJobs(async () => 'Three folders need a Jellyfin scan.', async (_job, text) => { sent.push(text); }, authorize, { concurrency: 2, timeoutMs: 60000 });
    jobs.start(incoming('125'), 'anime queue check', { quiet: true, worthTelling: judge, onQuiet: () => { quietRuns++; } }); await settle(jobs);
    assert.deepEqual(sent, expected); assert.equal(quietRuns, quiet);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundJobs, reportsFailure, type ReportedFailure, type SuperviseDecision } from '../src/jobs.js';
import type { IncomingMessage } from '../src/types.js';
const incoming = (id = '123'): IncomingMessage => ({ transport: 'telegram', chatId: id, senderId: id, sender: 'owner', id: '1', text: 'download the OVA', isGroup: false, timestamp: 0 });
const authorize = (m: IncomingMessage) => !m.isGroup && m.chatId === m.senderId;
const settle = async (jobs: BackgroundJobs) => { for (let i = 0; i < 6; i++) { await jobs.drain(); await new Promise(resolve => setTimeout(resolve, 5)); } };

test('reportsFailure picks up failed reports, not successes', () => {
  for (const text of ['No sources found for sub, so nothing was downloaded.', "I couldn't download it: HTTP 403.", 'The search failed twice.']) assert.equal(reportsFailure(text), true, text);
  for (const text of ['Done: 12 episodes downloaded.', "yep, I'm in: it's Homes-MacBook-Air."]) assert.equal(reportsFailure(text), false, text);
  // A caveat on finished work or a failure word after the lead is not a failed approach (Nov 6: this retried a finished job).
  for (const text of ["S3 dubs are in with old subs removed, but S1/S2 dubs are still downloading. I can't actually listen to confirm the audio sounds English.", "Done, both seasons swapped to dubs. ffprobe confirms aac but I can't verify they're actually English.", 'Got all 12 episodes. One mirror was not found, so I used another.']) assert.equal(reportsFailure(text), false, text);
});

test('a finished run that reports a failed approach is retried differently, silently, before the owner hears of it', async () => {
  const tasks: string[] = []; const sent: string[] = []; const failures: ReportedFailure[] = [];
  const jobs = new BackgroundJobs(async job => { tasks.push(job.task); return job.continuation ? 'Got it: the special is in Season 0 now.' : 'No sources found for sub, so nothing was downloaded.'; }, async (_job, text) => { sent.push(text); }, authorize, {
    concurrency: 2, timeoutMs: 60000, perOwner: 1, autoContinue: 1,
    recover: async (_job, failure): Promise<SuperviseDecision> => { failures.push(failure); return { continue: true, tier: 'deep', task: 'retry: search the alternate title', note: "first try didn't work (no sources on that title), so I'm trying a different way." }; },
  });
  jobs.start(incoming(), 'download the OVA'); await settle(jobs);
  assert.deepEqual(tasks, ['download the OVA', 'retry: search the alternate title']);
  assert.equal(failures.length, 1, 'the retry is at the cap and is not retried again');
  assert.match(failures[0]!.report, /No sources found/);
  assert.deepEqual(sent, ['Got it: the special is in Season 0 now.'], 'the retry is silent; the owner hears how it ended');
});

test('successes, a "no retry" decision and an exhausted budget deliver the report as written', async () => {
  for (const [result, decision, budget] of [
    ['Done: 12 episodes downloaded.', { continue: true, tier: 'deep', task: 'x', note: 'x' }, 2],
    ["I couldn't find it anywhere.", undefined, 2],
    ["I couldn't find it anywhere.", { continue: true, tier: 'deep', task: 'x', note: 'x' }, 0],
  ] as const) {
    let runs = 0, asked = 0; const sent: string[] = [];
    const jobs = new BackgroundJobs(async () => { runs++; return result; }, async (_job, text) => { sent.push(text); }, authorize, { concurrency: 2, timeoutMs: 60000, autoContinue: budget, recover: async () => { asked++; return decision as SuperviseDecision | undefined; } });
    jobs.start(incoming(), 'task'); await settle(jobs);
    assert.equal(runs, 1, result); assert.deepEqual(sent, [result]);
    if (result.startsWith('Done')) assert.equal(asked, 0, 'successful reports are never sent to the supervisor');
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundJobs, type EarlyStop, type SuperviseDecision, type WorkJob } from '../src/jobs.js';
import type { IncomingMessage } from '../src/types.js';
import { resetFailureNotices } from '../src/notice-throttle.js';
const incoming = (id = '123'): IncomingMessage => ({ transport: 'telegram', chatId: id, senderId: id, sender: 'owner', id: '1', text: 'build the app', isGroup: false, timestamp: 0 });
const authorize = (m: IncomingMessage) => !m.isGroup && m.chatId === m.senderId;
const stepLimited = async (job: WorkJob) => { job.report!({ tools: ['run_command'], note: 'gradle still running' }); job.setOutcome!('step-limited'); return 'built half of it\n\n[stopped at the 80-step limit]'; };
const settle = async (jobs: BackgroundJobs) => { for (let i = 0; i < 5; i++) { await jobs.drain(); await new Promise(resolve => setTimeout(resolve, 5)); } };

test('a cut-off run is continued by the supervisor a bounded number of times, silently: the owner hears the result', async () => {
  resetFailureNotices();
  const tasks: { task: string; continuation?: number; tier?: string }[] = []; const sent: string[] = []; const stops: EarlyStop[] = [];
  const jobs = new BackgroundJobs(async job => { tasks.push({ task: job.task, continuation: job.continuation, tier: job.tier }); return stepLimited(job); }, async (_job, text) => { sent.push(text); }, authorize, {
    concurrency: 2, timeoutMs: 60000, perOwner: 1, autoContinue: 1,
    supervise: async (_job, stop): Promise<SuperviseDecision> => { stops.push(stop); return { continue: true, tier: 'deep', task: 'continue: check gradle first', note: '[continuing it (1 of 1)]' }; },
  });
  jobs.start(incoming(), 'build the app', { tier: 'quick' }); await settle(jobs);
  assert.deepEqual(tasks.map(t => [t.task, t.continuation, t.tier]), [['build the app', 0, 'quick'], ['continue: check gradle first', 1, 'deep']], 'the continuation starts after the first job left the per-owner slot');
  assert.equal(stops.length, 1, 'the continuation itself is at the cap and is not supervised again');
  assert.equal(stops[0]!.outcome, 'step-limited'); assert.deepEqual(stops[0]!.tools, ['run_command']); assert.deepEqual(stops[0]!.notes, ['gradle still running']);
  assert.deepEqual(sent, ['built half of it\n\n[stopped at the 80-step limit]'], 'no supervisor bookkeeping in the chat');
});

test('a supervisor that says stop explains why, and a failing supervisor leaves the normal notice', async () => {
  for (const [supervise, expected] of [
    [async (): Promise<SuperviseDecision> => ({ continue: false, note: "i didn't keep going on my own: it needs a login" }), "built half of it\n\n[stopped at the 80-step limit]\n\ni didn't keep going on my own: it needs a login"],
    [async (): Promise<SuperviseDecision> => { throw new Error('provider down'); }, 'built half of it\n\n[stopped at the 80-step limit]'],
  ] as const) {
    resetFailureNotices(); let runs = 0; const sent: string[] = [];
    const jobs = new BackgroundJobs(async job => { runs++; return stepLimited(job); }, async (_job, text) => { sent.push(text); }, authorize, { concurrency: 2, timeoutMs: 60000, autoContinue: 2, supervise });
    jobs.start(incoming(), 'task'); await settle(jobs);
    assert.equal(runs, 1); assert.deepEqual(sent, [expected]);
  }
});

test('finished runs never reach the supervisor, and an owner cancel during its decision blocks the continuation', async () => {
  resetFailureNotices();
  let supervised = 0;
  const done = new BackgroundJobs(async () => 'all done', async () => {}, authorize, { concurrency: 2, timeoutMs: 60000, autoContinue: 2, supervise: async () => { supervised++; return undefined; } });
  done.start(incoming(), 'task'); await settle(done);
  assert.equal(supervised, 0);
  let runs = 0, id = ''; const sent: string[] = [];
  const jobs: BackgroundJobs = new BackgroundJobs(async job => { runs++; return stepLimited(job); }, async (_job, text) => { sent.push(text); }, authorize, { concurrency: 2, timeoutMs: 60000, autoContinue: 2,
    supervise: async (): Promise<SuperviseDecision> => { jobs.cancel(incoming(), id); return { continue: true, tier: 'deep', task: 'go on', note: '[continuing]' }; } });
  id = jobs.start(incoming(), 'task').id; await settle(jobs);
  assert.equal(runs, 1, 'no continuation after the owner cancelled');
  assert.deepEqual(sent, ['built half of it\n\n[stopped at the 80-step limit]']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundJobs, type WorkJob } from '../src/jobs.js';
import type { IncomingMessage } from '../src/types.js';
const incoming = (id = '123'): IncomingMessage => ({ transport: 'telegram', chatId: id, senderId: id, sender: 'owner', id: '1', text: 'do the task', isGroup: false, timestamp: 0 });
const authorize = (m: IncomingMessage) => !m.isGroup && m.chatId === m.senderId;

test('owner-scoped two-way messages have bounded inbox, progress and cancellation', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let jobRef: WorkJob | undefined;
  const sent: string[] = [];
  const jobs = new BackgroundJobs(async job => { jobRef = job; await gate; return 'done'; }, async (_job, text) => { sent.push(text); }, authorize);
  const started = jobs.start(incoming(), 'task');
  assert.equal(jobs.status(incoming()).workers[0]?.id, started.id);
  assert.equal(jobs.status(incoming()).workers[0]?.task, 'task');
  assert.deepEqual(jobs.status(incoming('456')).workers, []);
  assert.throws(() => jobs.message(incoming('456'), started.id, 'cross-user'), /not found/);
  jobs.message(incoming(), started.id, 'follow up');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(jobRef!.takeMessages!(), ['follow up']);
  assert.deepEqual(jobRef!.takeMessages!(), []);
  for (let i = 0; i < 8; i++) jobs.message(incoming(), started.id, 'bounded');
  assert.throws(() => jobs.message(incoming(), started.id, 'overflow'), /limit/);
  assert.equal(jobRef!.takeMessages!().length, 8);
  for (let i = 0; i < 4; i++) await jobRef!.sendMessage!('progress');
  assert.equal(jobs.status(incoming()).workers[0]?.lastUpdate, 'progress');
  await assert.rejects(jobRef!.sendMessage!('spam'), /limit/);
  assert.throws(() => jobs.cancel(incoming('456'), started.id), /not found/);
  jobs.cancel(incoming(), started.id);
  assert.equal(jobs.status(incoming()).workers[0]?.status, 'stopping');
  assert.throws(() => jobs.message(incoming(), started.id, 'too late'));
  release(); await jobs.drain();
  assert.deepEqual(jobs.status(incoming()).workers, []);
  assert.equal(sent.length, 4, 'four progress notes and no cancel notice: the owner asked for the cancel and was already told');
});

test('a finished worker refuses follow-up messages instead of accepting and dropping them', async () => {
  let release!: () => void;
  const delivering = new Promise<void>(resolve => { release = resolve; });
  const jobs = new BackgroundJobs(async () => 'done', async () => { await delivering; }, authorize);
  const started = jobs.start(incoming(), 'task');
  for (let i = 0; i < 20 && jobs.status(incoming()).workers[0]?.status !== 'finished, delivering its result'; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(jobs.status(incoming()).workers[0]?.status, 'finished, delivering its result');
  const result = jobs.message(incoming(), started.id, 'one more thing');
  assert.equal(result.queued, false);
  assert.match(result.reason ?? '', /finished/);
  release(); await jobs.drain();
});

test('a worker whose run ended is reported as delivering its result, not still running', async () => {
  let release!: () => void;
  const delivering = new Promise<void>(resolve => { release = resolve; });
  const jobs = new BackgroundJobs(async () => 'done', async () => { await delivering; }, authorize);
  jobs.start(incoming(), 'task');
  for (let i = 0; i < 20 && jobs.status(incoming()).workers[0]?.status === 'running'; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(jobs.status(incoming()).workers[0]?.status, 'finished, delivering its result');
  release(); await jobs.drain();
  assert.deepEqual(jobs.status(incoming()).workers, []);
});

test('worker status carries the worker\'s own latest note, not a guess from tool names', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const jobs = new BackgroundJobs(async job => { job.report!({ tools: ['exec_py'], note: 'opened the portal in chromium, waiting for the login form' }); await gate; return 'done'; }, async () => {}, authorize);
  jobs.start(incoming(), 'task'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(jobs.status(incoming()).workers[0]?.latestNote, 'opened the portal in chromium, waiting for the login form');
  release(); await jobs.drain();
});

test('held progress notes are dropped when the result arrives first and sent when the job keeps working', async () => {
  let finish!: () => void; const gate = new Promise<void>(resolve => { finish = resolve; });
  let jobRef: WorkJob | undefined; const sent: string[] = [];
  const jobs = new BackgroundJobs(async job => { jobRef = job; await gate; return 'the result'; }, async (_job, text) => { sent.push(text); }, authorize, { concurrency: 2, timeoutMs: 60000, progressHoldMs: 40 });
  jobs.start(incoming(), 'task'); await new Promise(resolve => setImmediate(resolve));
  await jobRef!.sendMessage!('still building');
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.deepEqual(sent, ['still building'], 'a note is delivered once the hold passes and the job is still running');
  await jobRef!.sendMessage!('done: sent the file');
  finish(); await jobs.drain();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.deepEqual(sent, ['still building', 'the result'], 'a note right before the result is dropped, not repeated');
});

test('a timed-out worker texts where it got instead of only that it stopped', async () => {
  let jobRef: WorkJob | undefined; const sent: string[] = [];
  const jobs = new BackgroundJobs(async (job, signal) => {
    jobRef = job;
    job.report!({ tools: ['run_command'], note: 'installed the SDK' });
    job.report!({ tools: ['run_command', 'local_shell'], note: 'emulator booting on the Mac' });
    await job.sendMessage!('booting the emulator now');
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    return 'unreachable';
  }, async (_job, text) => { sent.push(text); }, authorize, { concurrency: 2, timeoutMs: 30, progressHoldMs: 60000 });
  jobs.start(incoming(), 'task'); await jobs.drain();
  assert.ok(jobRef);
  assert.equal(sent.length, 1, 'the held note is folded into the notice, not sent separately');
  assert.match(sent[0], /^ran out of time after 1 min before it finished/);
  assert.match(sent[0], /last i got was: booting the emulator now/, 'where it got, from the newest note');
  assert.doesNotMatch(sent[0], /run_command|local_shell|last tools/, 'never tool names');
  assert.match(sent[0], /say continue/);
});

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundJobs } from '../src/jobs.js';
import { resetFailureNotices } from '../src/notice-throttle.js';
import type { IncomingMessage } from '../src/types.js';

// Failure notices are throttled per chat; each case below starts from a clean record.
beforeEach(resetFailureNotices);

const incoming = (id = '123'): IncomingMessage => ({ transport: 'telegram', chatId: id, senderId: id, sender: 'owner', id: '1', text: 'do the task', isGroup: false, timestamp: 0 });
const authorize = (m: IncomingMessage) => !m.isGroup && m.chatId === m.senderId;

test('handoff returns before runner, snapshots owner, sends result and releases slot', async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let ran = false;
  const sent: string[] = [];
  const jobs = new BackgroundJobs(async job => { ran = true; await wait; assert.equal(job.incoming.chatId, '123'); return 'done'; }, async (job, text) => { sent.push(`${job.incoming.chatId} ${text}`); }, authorize, { concurrency: 2, timeoutMs: 600000, perOwner: 1 });
  const source = incoming();
  assert.equal(jobs.start(source, 'task').status, 'started');
  source.chatId = '999';
  assert.equal(ran, false);
  assert.throws(() => jobs.start(incoming(), 'task'), /already/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ran, true);
  release();
  await jobs.drain();
  assert.deepEqual(sent, ['123 done']);
  jobs.start(incoming(), 'another');
  await jobs.drain();
});

test('bounded concurrency, authorization and task validation', async () => {
  const jobs = new BackgroundJobs(async () => 'ok', async () => {}, authorize, { concurrency: 1, timeoutMs: 100 });
  assert.throws(() => jobs.start({ ...incoming(), isGroup: true }, 'task'), /authorized/);
  assert.throws(() => jobs.start(incoming(), ''), /characters/);
  assert.throws(() => jobs.start(incoming(), 'x'.repeat(8001)), /characters/);
  jobs.start(incoming(), 'task');
  assert.throws(() => jobs.start(incoming('456'), 'task'), /busy/);
  await jobs.drain();
});

test('failed runner hides error bodies; delivery failure releases slot', async () => {
  const sent: string[] = [];
  const errors: unknown[] = [];
  const jobs = new BackgroundJobs(async () => { throw new Error('secret'); }, async (_job, text) => { sent.push(text); throw new Error('delivery'); }, authorize, { concurrency: 1, timeoutMs: 100 }, error => errors.push(error));
  jobs.start(incoming(), 'task'); await jobs.drain();
  assert.match(sent[0]!, /broke/); assert.ok(!sent[0]!.includes('secret'));
  assert.equal(errors.length, 1);
  jobs.start(incoming(), 'task'); await jobs.drain();
});

test('timeout aborts and notifies; shutdown rejects new work and does not send', async () => {
  const sent: string[] = [];
  const jobs = new BackgroundJobs(async (_job, signal) => new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })), async (_job, text) => { sent.push(text); }, authorize, { concurrency: 1, timeoutMs: 10 });
  jobs.start(incoming(), 'task'); await jobs.drain();
  assert.match(sent[0]!, /ran out of time/);
  jobs.start(incoming(), 'task'); jobs.stop(); await jobs.drain();
  assert.equal(sent.length, 1);
  assert.throws(() => jobs.start(incoming(), 'task'), /shutting down/);
});

test('authorization revoked after start prevents execution and delivery', async () => {
  let permitted = true;
  let ran = false;
  const jobs = new BackgroundJobs(async () => { ran = true; return 'ok'; }, async () => assert.fail('must not deliver'), () => permitted);
  jobs.start(incoming(), 'task'); permitted = false; await jobs.drain();
  assert.equal(ran, false);
});

test('worker activity lease starts synchronously before queued runner and releases on failure',async()=>{
 let held=0,ran=false;
 const jobs=new BackgroundJobs(async()=>{ran=true;assert.equal(held,1);throw Error('fixture');},async()=>{},authorize,{concurrency:1,timeoutMs:100},()=>{},()=>{
  held++;return()=>{held--;};
 });
 jobs.start(incoming(),'task');assert.equal(held,1);assert.equal(ran,false);
 await jobs.drain();assert.equal(held,0);
});

test('an owner can run several workers up to the per-owner cap, each with its own status and cancel', async () => {
  const gates: Array<() => void> = [];
  const jobs = new BackgroundJobs(async (job, signal) => { job.report!({ tools: ['run_command'] }); await new Promise<void>(resolve => { gates.push(resolve); signal.addEventListener('abort', () => resolve(), { once: true }); }); return `done ${job.task}`; }, async () => {}, authorize, { concurrency: 5, timeoutMs: 600000, perOwner: 2 });
  const a = jobs.start(incoming(), 'first'); const b = jobs.start(incoming(), 'second');
  assert.throws(() => jobs.start(incoming(), 'third'), /already have 2 workers running/);
  jobs.start(incoming('456'), 'other owner');
  await new Promise(resolve => setImmediate(resolve));
  const mine = jobs.status(incoming()).workers;
  assert.deepEqual(mine.map(w => w.task).sort(), ['first', 'second']);
  assert.ok(mine.every(w => w.status === 'running' && w.steps === 1 && w.recentTools[0] === 'run_command' && w.elapsedSeconds >= 0));
  jobs.cancel(incoming(), a.id);
  assert.equal(jobs.status(incoming()).workers.find(w => w.id === a.id)?.status, 'stopping');
  assert.throws(() => jobs.cancel(incoming('456'), b.id), /not found/);
  for (const release of gates) release();
  await jobs.drain();
  assert.deepEqual(jobs.status(incoming()).workers, []);
});

test('a run that crashes partway is picked up again on its own, and the owner hears only the result', async () => {
  const sent: string[] = [], tasks: string[] = [];
  let runs = 0;
  const jobs = new BackgroundJobs(async job => { tasks.push(job.task); if (runs++ === 0) { job.report?.({ tools: ['run_command'], note: 'downloaded the form' }); throw new Error('Authorization revoked'); } return 'done, the form is filled'; }, async (_job, text) => { sent.push(text); }, authorize, { concurrency: 1, timeoutMs: 1000, autoContinue: 2 });
  jobs.start(incoming(), 'fill the form'); await jobs.drain();
  for (let i = 0; i < 20 && sent.length === 0; i++) { await new Promise(resolve => setTimeout(resolve, 10)); await jobs.drain(); }
  assert.deepEqual(sent, ['done, the form is filled']);
  assert.match(tasks[1]!, /crashed after 1 step[\s\S]*check the current state first[\s\S]*fill the form[\s\S]*downloaded the form/);
});

test('a crash with no continuations configured still tells the owner', async () => {
  const sent: string[] = [];
  const jobs = new BackgroundJobs(async () => { throw new Error('boom'); }, async (_job, text) => { sent.push(text); }, authorize, { concurrency: 1, timeoutMs: 1000 });
  jobs.start(incoming(), 'task'); await jobs.drain();
  assert.equal(sent.length, 1);
});

test('worker status surfaces the latest tool errors so chat can report blockers', async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const jobs = new BackgroundJobs(async job => {
    job.report?.({ tools: ['run_command'], errors: ['run_command: first error', 'run_command: timeout 1', 'run_command: timeout 2'] });
    await wait;
    return 'done';
  }, async () => {}, authorize, { concurrency: 1, timeoutMs: 60000 });
  jobs.start(incoming(), 'download video');
  await new Promise(resolve => setImmediate(resolve));
  const [worker] = jobs.status(incoming()).workers;
  assert.deepEqual(worker?.recentErrors, ['run_command: timeout 1', 'run_command: timeout 2']);
  release();
  await jobs.drain();
});

test('a synchronous activity() throw releases the slot and records the failure', async () => {
  let throws = true; const outcomes: string[] = [];
  const jobs = new BackgroundJobs(async () => 'ok', async () => {}, authorize, { concurrency: 1, timeoutMs: 100, activity: { record: entry => outcomes.push(entry.outcome) } }, () => {}, () => { if (throws) throw new Error('boom'); return () => {}; });
  assert.throws(() => jobs.start(incoming(), 'task'), /boom/);
  throws = false;
  assert.equal(jobs.start(incoming(), 'next').status, 'started');
  await jobs.drain();
  assert.deepEqual(outcomes, ['failed', 'done']);
});

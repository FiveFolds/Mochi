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
  assert.equal(sent.length, 5);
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

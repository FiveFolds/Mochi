import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorker } from '../src/worker.js';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { closeMongo } from '../src/mongo.js';

const usage = { input_tokens: 10, output_tokens: 5 };
const json = (output: unknown[]) => new Response(JSON.stringify({ id: 'resp_test', created_at: 1, model: config.workerModel, status: 'completed', output, usage }), { status: 200, headers: { 'content-type': 'application/json' } });
const text = (value: string) => json([{ type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: value, annotations: [] }] }]);
const call = () => json([{ type: 'function_call', id: 'fc1', call_id: 'c1', name: 'run_command', arguments: JSON.stringify({ command: 'ls /work', risk: 'normal', purpose: 'fixture' }), status: 'completed' }]);
const incoming = { transport: 'telegram' as const, chatId: '7000000032', senderId: '7000000032', sender: 'owner', id: '1', text: 'launch the app and tell me if it works', isGroup: false, credentialEligible: true, timestamp: 0, learningEligible: false };
const unsupported = (claim: string, why: string) => JSON.stringify({ verdict: 'unsupported', problems: [{ claim, why }] });

async function scenario(verdicts: string[], firstReply: 'tools' | 'text' = 'tools', rewrite?: string) {
  const original = globalThis.fetch, run = sandboxes.run, auth = sandboxes.authorized;
  sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032');
  sandboxes.run = async () => ({ exitCode: 0, output: 'app-debug.apk', timedOut: false, truncated: false });
  const reviews: string[] = [], revisions: string[] = [], rewrites: string[] = [];
  try {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.stringify(JSON.parse(String(init?.body)));
      if (body.includes('final REPORT against the EVIDENCE')) { reviews.push(body); return text(verdicts[reviews.length - 1] ?? '{"verdict":"supported","problems":[]}'); }
      if (body.includes('found these claims unsupported')) { rewrites.push(body); if (rewrite) return text(rewrite); throw new Error('rewrite unavailable'); }
      if (body.includes('Supervisor review (not the owner)')) { revisions.push(body); return text('Corrected: I only listed /work; the app was not launched, so I cannot say it works.'); }
      if (firstReply === 'text' || body.includes('function_call_output')) return text('App is healthy, no crash dialog.');
      return call();
    };
    const result = await runWorker({ id: 'job-sup', task: 'Launch the app and report.', incoming }, new AbortController().signal);
    return { result, reviews, revisions, rewrites };
  } finally { globalThis.fetch = original; sandboxes.run = run; sandboxes.authorized = auth; sandboxes.stop(); await closeMongo(); }
}

test('an unsupported report goes back to the worker once and the corrected report is delivered', async () => {
  const { result, reviews, revisions } = await scenario([unsupported('App is healthy', 'nothing ran the app'), '{"verdict":"supported","problems":[]}']);
  assert.equal(result, 'Corrected: I only listed /work; the app was not launched, so I cannot say it works.');
  assert.equal(reviews.length, 2); assert.equal(revisions.length, 1);
  assert.match(revisions[0]!, /App is healthy \(nothing ran the app\)/);
  assert.match(reviews[0]!, /call run_command/); assert.match(reviews[0]!, /app-debug\.apk/, 'the evidence is the raw tool output');
});

test('claims still unsupported after the correction are rewritten out in her voice, never sent as an audit note', async () => {
  const verdicts = [unsupported('App is healthy', 'nothing ran the app'), unsupported('cannot say it works', 'fine, but no screenshot either')];
  const { result, rewrites } = await scenario(verdicts, 'tools', "the app never launched, so i can't say it works.");
  assert.equal(result, "the app never launched, so i can't say it works.");
  assert.match(rewrites[0]!, /cannot say it works \(fine, but no screenshot either\)/);
  // Without the rewrite the claim is still not stated as fact, and still no bracketed plumbing.
  const fallback = await scenario(verdicts);
  assert.match(fallback.result, /^Corrected: [^[]*\n\nnot confirmed: cannot say it works\.$/);
});

test('an unreadable review fails open, and runs without tools or with the supervisor off are not reviewed', async () => {
  const garbled = await scenario(['I think it is fine']);
  assert.equal(garbled.result, 'App is healthy, no crash dialog.'); assert.equal(garbled.revisions.length, 0);
  const noTools = await scenario([unsupported('x', 'y')], 'text');
  assert.equal(noTools.reviews.length, 0); assert.equal(noTools.result, 'App is healthy, no crash dialog.');
  config.workerSupervisor = false;
  try { const off = await scenario([unsupported('x', 'y')]); assert.equal(off.reviews.length, 0); } finally { config.workerSupervisor = true; }
});

test('three identical tool errors end the run with a written report instead of burning the step budget', async () => {
  const original = globalThis.fetch, run = sandboxes.run, auth = sandboxes.authorized;
  sandboxes.authorized = () => true; config.telegramAllowed.add('7000000032');
  sandboxes.run = async () => { throw new Error('Existing owner box retained; security change needs operator reconciliation'); };
  const work: Record<string, unknown>[] = [];
  try {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)), raw = JSON.stringify(body);
      if (raw.includes('final REPORT against the EVIDENCE')) return text('{"verdict":"supported","problems":[]}');
      work.push(body);
      if (raw.includes('STOP: your last three steps failed with the same tool error')) return text('Blocked: the sandbox is locked and needs operator reconciliation; nothing was downloaded.');
      return call();
    };
    const result = await runWorker({ id: 'job-stuck', task: 'Download the PDF.', incoming }, new AbortController().signal);
    assert.equal(work.length, 4, 'three failing steps, then the forced final step');
    assert.ok(!(work[3]!.tools as unknown[] | undefined)?.length, 'the final step has no tools');
    assert.match(result, /^Blocked: the sandbox is locked/);
    assert.doesNotMatch(result, /step limit/, 'not reported as hitting the step cap');
  } finally { globalThis.fetch = original; sandboxes.run = run; sandboxes.authorized = auth; sandboxes.stop(); await closeMongo(); }
});

test('a review with a long claim, extra problems or a capitalized verdict still counts', async () => {
  const long = 'Dame Hombro is the original song '.repeat(20);
  const many = JSON.stringify({ verdict: 'Unsupported', problems: Array.from({ length: 7 }, (_, i) => ({ claim: i ? `claim ${i}` : long, why: 'only a chart listing, no fingerprint match' })) });
  const { reviews, revisions } = await scenario([many, '{"verdict":"supported","problems":[]}']);
  assert.equal(reviews.length, 2, 'the report was re-checked after revision');
  assert.equal(revisions.length, 1, 'the clipped review still sent the worker back once');
});

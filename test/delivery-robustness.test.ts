import test from 'node:test';
import assert from 'node:assert/strict';
import { splitMessage } from '../src/outgoing-text.js';
import { videoRequestGate } from '../src/video-url.js';
import { repeatedToolError, superviseEarlyStop } from '../src/worker.js';

const norm = (text: string) => text.replace(/\s+/g, ' ').trim();

test('long messages split at natural boundaries, never mid-word or inside a code block, and lose nothing', () => {
  const report = `${'Done / verified: one PDF is saved in /work. '.repeat(20)}\n\n**Next step:** ask the owner to either log in himself or re-send the password. ${'More detail follows here. '.repeat(30)}`;
  const parts = splitMessage(report, 1200);
  assert.ok(parts.length >= 2 && parts.every(part => part.length <= 1200));
  assert.equal(norm(parts.join(' ')), norm(report), 'rejoined parts are the original text');
  for (const part of parts.slice(0, -1)) assert.match(part, /[.!?:)*]$|\n$/, `cut at a boundary, not mid-word: …${part.slice(-20)}`);
  assert.ok(!parts.some(part => /\bask A$/.test(part)), 'no "ask A" / "adit" split');
  const code = `intro line\n\n\`\`\`\n${'const x = 1;\n'.repeat(60)}\`\`\`\n\noutro`;
  for (const part of splitMessage(code, 1200)) assert.equal((part.match(/```/g)?.length ?? 0) % 2, 0, 'a fenced block is never opened in one part and closed in another');
  const token = 'x'.repeat(3000);
  assert.deepEqual(splitMessage(token, 1200).map(part => part.length), [1200, 1200, 600], 'a single run longer than the limit is hard-cut');
  assert.deepEqual(splitMessage('short', 1200), ['short']);
});

test('a new video link no longer blocks delegating: start_worker is offered and settles the gate', () => {
  const plain = videoRequestGate(['https://www.instagram.com/reel/abc/'], 'watch_video');
  assert.deepEqual(plain.step(), { activeTools: ['watch_video'], toolChoice: { type: 'tool', toolName: 'watch_video' } }, 'unchanged without workers');
  const gate = videoRequestGate(['https://www.instagram.com/reel/abc/'], 'watch_video', ['start_worker']);
  assert.deepEqual(gate.step(), { activeTools: ['watch_video', 'start_worker'], toolChoice: 'required' });
  assert.match(gate.instructions(), /downloaded, saved, converted.*call start_worker/);
  gate.satisfy();
  assert.equal(gate.pending, false); assert.deepEqual(gate.step(), {});
});

test('three identical tool errors in a row are detected; different or interrupted errors are not', () => {
  const step = (error?: string) => ({ content: error ? [{ type: 'tool-error', toolName: 'exec_py', error: new Error(error) }] : [{ type: 'text', text: 'ok' }] });
  const box = 'Existing owner box retained; security change needs operator reconciliation';
  assert.match(repeatedToolError([step(box), step(box), step(box)] as never)!, /operator reconciliation/);
  assert.ok(repeatedToolError([step('timeout after 120s'), step('timeout after 121s'), step('timeout after 119s')] as never), 'numbers do not make errors different');
  assert.equal(repeatedToolError([step(box), step(), step(box)] as never), undefined);
  assert.equal(repeatedToolError([step('a failed'), step('b failed'), step('c failed')] as never), undefined);
  assert.equal(repeatedToolError([step(box), step(box)] as never), undefined);
});

test('a run stopped by a locked sandbox is not continued, and no model is asked', async () => {
  const original = globalThis.fetch; let called = 0;
  globalThis.fetch = async () => { called++; throw new Error('no model call expected'); };
  try {
    const job = { id: 'j', task: 'download the PDF', incoming: { transport: 'telegram', chatId: '1', senderId: '1', sender: 'o', id: '1', text: 'get it', isGroup: false, timestamp: 0 }, continuation: 0, tier: 'deep' } as never;
    const decision = await superviseEarlyStop(job, { outcome: 'step-limited', steps: 80, minutes: 20, notes: [], tools: ['exec_py'], errors: ['exec_py: Existing owner box retained; security change needs operator reconciliation'], report: 'blocked' });
    assert.deepEqual(decision && { continue: decision.continue }, { continue: false });
    assert.match((decision as { note: string }).note, /my sandbox got locked after a security change, the core log says what changed/);
    assert.equal(called, 0);
  } finally { globalThis.fetch = original; }
});

// Nov 19: "needs operator reconciliation" came back as "blocked until my box is reconciled". The lock is said plainly now,
// and the old wording still counts as the same lock.
test('the sandbox lock is said plainly, and both wordings stop a worker the same way', async () => {
  const { BOX_LOCKED, BOX_LOCKED_MESSAGE } = await import('../src/sandbox.js');
  assert.doesNotMatch(BOX_LOCKED_MESSAGE, /reconcil|operator/i);
  assert.match(BOX_LOCKED_MESSAGE, /egress_guard_changed/);
  for (const error of [BOX_LOCKED_MESSAGE, 'Existing owner box retained; security change needs operator reconciliation']) assert.match(error, BOX_LOCKED);
});

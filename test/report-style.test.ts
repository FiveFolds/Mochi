import test from 'node:test';
import assert from 'node:assert/strict';
import { MockLanguageModelV4 } from 'ai/test';
import { needsCondense, splitNotes, condenseReport } from '../src/report-style.js';

const model = (reply: string | Error, seen: string[] = []) => new MockLanguageModelV4({
  doGenerate: async options => {
    seen.push(JSON.stringify(options.prompt));
    if (reply instanceof Error) throw reply;
    return { content: [{ type: 'text', text: reply }], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } }, warnings: [] };
  },
});

// The 2026-10-30 14:18 report, shortened.
const report = `SSH works now. Both answers:\n\n**1. Kaguya dub queue: finished, nothing running.** The last job (pid 77512, Season 4 episodes 1-4 dub, best quality) exited cleanly on Oct 28 at 08:36 with \`ANIME_DONE exit=0 files=4\`.\n\n- Season 1: 16 mp4\n- Season 2: 12 mp4\n\n**2. tmux:** sessions main and build.`;

test('report-style results are condensed, chat-sized ones are left alone', () => {
  assert.equal(needsCondense(report), true);
  assert.equal(needsCondense("yep, I'm in: it's Homes-MacBook-Air."), false);
  assert.equal(needsCondense('x'.repeat(701)), true);
});

test('bracketed supervisor notes are split off and kept verbatim', () => {
  const { body, notes } = splitNotes(`done, all 12 episodes are there.\n\n[checked against what the worker actually did; not supported: the tmux count]`);
  assert.equal(body, 'done, all 12 episodes are there.');
  assert.match(notes, /^\[checked against/);
});

test('a long report is rewritten through the model and notes are re-attached', async () => {
  const seen: string[] = [];
  const out = await condenseReport(`${report}\n\n[checked against what the worker actually did; not supported: tmux]`, 'check the kaguya queue and tmux', { model: model("queue's done, nothing running: seasons 1 and 2 are there. tmux has main and build.", seen) });
  assert.equal(out, "queue's done, nothing running: seasons 1 and 2 are there. tmux has main and build.\n\n[checked against what the worker actually did; not supported: tmux]");
  assert.match(seen[0]!, /pid 77512/, 'the model sees the full report');
  assert.doesNotMatch(seen[0]!, /checked against what the worker/, 'notes are never sent for rewriting');
});

test('model errors, empty or longer rewrites fall back to the original', async () => {
  assert.equal(await condenseReport(report, 'q', { model: model(new Error('down')) }), report);
  assert.equal(await condenseReport(report, 'q', { model: model('') }), report);
  assert.equal(await condenseReport(report, 'q', { model: model(report + ' and more') }), report);
  const short = 'done: 4 episodes added.';
  assert.equal(await condenseReport(short, 'q', { model: model('should not be called') }), short);
});

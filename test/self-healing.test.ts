import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { withUsage } from '../src/model-usage.js';
import { fallbackFor, healOnce, healingState, noteSearch, resetHealing, searchPaused } from '../src/self-healing.js';
import { recentProblems } from '../src/self-status.js';

const refusing = (status: number, body: string) => new MockLanguageModelV4({ doGenerate: async () => { throw Object.assign(new Error(body), { statusCode: status, responseBody: body }); } });
const call = (model: MockLanguageModelV4, role: string) => generateText({ model: withUsage(model, role, 'm'), prompt: 'x', maxRetries: 0 }).catch(() => undefined);

test('a role its provider keeps refusing moves to the chat model, and back once the hourly probe succeeds', async () => {
  resetHealing();
  const model = refusing(400, '{"error":{"message":"Model does not support reasoning_effort off"}}');
  for (let i = 0; i < 4; i++) await call(model, 'summary');
  let probeWorks = false; const probes: string[] = [];
  const deps = { probe: async (role: string) => { probes.push(role); if (!probeWorks) throw new Error('still refused'); }, tell: async () => {}, now: () => now };
  let now = Date.now();
  await healOnce(deps);
  assert.equal(fallbackFor('summary'), 'chat');
  assert.match(healingState(now).fallbacks[0]!.reason, /reasoning_effort/);
  now += 30 * 60000; await healOnce(deps); assert.equal(probes.length, 0, 'no probe before the hour');
  now += 31 * 60000; await healOnce(deps); assert.equal(fallbackFor('summary'), 'chat', 'a failed probe keeps the fallback');
  probeWorks = true; now += 61 * 60000; await healOnce(deps);
  assert.equal(fallbackFor('summary'), undefined); assert.deepEqual(probes, ['summary', 'summary']);
});

test('the deep worker and chat never fall back, and a few failures or a 429 are not a refusal', async () => {
  resetHealing();
  for (let i = 0; i < 6; i++) { await call(refusing(400, 'bad'), 'worker'); await call(refusing(429, 'slow down'), 'learning'); }
  for (let i = 0; i < 2; i++) await call(refusing(400, 'bad'), 'review');
  await healOnce({ probe: async () => {}, tell: async () => {} });
  assert.equal(fallbackFor('worker'), undefined); assert.equal(fallbackFor('learning'), undefined); assert.equal(fallbackFor('review'), undefined);
});

test('an empty provider balance is told once a day, never routed to a fallback', async () => {
  resetHealing();
  for (let i = 0; i < 5; i++) await call(refusing(400, 'You have insufficient credits to make this request. Please purchase more credits'), 'review:z-ai/glm-5.3-flash');
  const told: string[] = []; let now = Date.now();
  const deps = { probe: async () => {}, tell: async (_k: string, text: string) => { told.push(text); }, now: () => now };
  await healOnce(deps); now += 3600000; await healOnce(deps);
  assert.equal(told.length, 1); assert.match(told[0]!, /out of credits/);
  assert.equal(fallbackFor('review:z-ai/glm-5.3-flash'), undefined);
  assert.match(healingState(now).providerCredits, /empty since/);
});

test('web search that keeps failing is paused for an hour; a success lifts it', () => {
  resetHealing(); const t = Date.now();
  noteSearch(false, t); noteSearch(false, t + 1000); assert.equal(searchPaused(t + 2000), false);
  noteSearch(false, t + 2000); assert.equal(searchPaused(t + 3000), true); assert.equal(searchPaused(t + 3600000 + 3000), false);
  noteSearch(false, t); noteSearch(false, t); noteSearch(false, t); noteSearch(true, t); assert.equal(searchPaused(t), false);
});

test('recent problems group the last day of warnings by kind, newest detail first, older lines ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'events-')), now = Date.now(), line = (minutesAgo: number, event: string, detail: string, level = 40) => JSON.stringify({ level, time: now - minutesAgo * 60000, event, detail });
  writeFileSync(join(dir, 'events.log'), [line(2000, 'web_search_failed', 'old'), line(30, 'web_search_failed', 'first'), line(5, 'web_search_failed', 'latest'), line(10, 'worker_failed', 'credits', 50), JSON.stringify({ level: 30, time: now, event: 'model_usage' })].join('\n'));
  const problems = recentProblems(join(dir, 'events.log'), now);
  assert.deepEqual(problems.map(p => [p.kind, p.count, p.lastDetail]), [['web_search_failed', 2, 'latest'], ['worker_failed', 1, 'credits']]);
});

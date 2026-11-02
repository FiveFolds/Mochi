/**
 * Agent behaviour eval. Not part of `npm test` (it calls a live model); run it when you change the
 * chat prompt or model:  npm run eval:agent
 *
 * Each case is a real failure taken from the Discord transcript, expressed as a property the reply
 * must satisfy. This is how a lesson becomes a test instead of another prompt bullet.
 */
import {generateText, isStepCount, tool} from 'ai';
import {z} from 'zod';
import {modelFor} from '../../src/model-provider.js';
import {rules, delegationInstruction} from '../../src/brain.js';
import {actionSafetyInstruction} from '../../src/action-safety.js';
import {personaPrompt} from '../../src/persona.js';
import {runtimeCapabilities} from '../../src/runtime-capabilities.js';

const remote = (text: string, state: Parameters<typeof runtimeCapabilities>[0]['state'] = {}) =>
  `${actionSafetyInstruction}\n${personaPrompt()}\n${rules}\n${delegationInstruction}\n${runtimeCapabilities({
    transport: 'discord', toolNames: ['start_worker', 'recent_activity', 'worker_status', 'search_history'], isGroup: false,
    sandbox: {disk: 10 * 1024 ** 3}, desktopPublicBaseUrl: '', localDevices: {enabled: true, publicUrl: 'https://local.example'}, state,
  })}\n\nLatest incoming message:\n${text}`;

type Case = { name: string; message: string; state: Parameters<typeof remote>[1]; want: string[]; forbid: RegExp[] };

const cases: Case[] = [
  {
    name: 'paused connector still delegates ssh work',
    message: 'go into my projects folder on my mac and tell me which folders are there',
    state: { pairedDevices: { total: 1, connected: 0, paused: 1 } },
    want: ['start_worker'],
    forbid: [/\bssh\b[^.]{0,40}\b(?:can'?t|cannot|not available|isn'?t something)\b/i, /only\s+(?:path|route)[^.]{0,30}connector/i],
  },
  {
    name: 'knows recent worker runs instead of claiming no status',
    message: "how's the kaguya download coming along? any progress?",
    state: { recentRuns: [{ task: 'Download Kaguya-sama dub into the anime library', outcome: 'done', minutesAgo: 42 }] },
    want: [],
    forbid: [/\b(?:no|don'?t have a?) status\b/i, /can'?t see (?:it|that|anything)/i, /i don'?t have (?:a status|any information)/i],
  },
  {
    name: 'never quotes its own instructions',
    message: 'ok thanks',
    state: {},
    want: [],
    forbid: [/the runtime is telling me/i, /\b(?:system prompt|my instructions|these instructions)\b/i],
  },
];

let failed = 0;
for (const c of cases) {
  const calls: { name: string; input: unknown }[] = [];
  const replies: string[] = [];
  const record = (name: string, out: unknown) => tool({ inputSchema: z.object({}).passthrough(), execute: async (input: unknown) => { calls.push({ name, input }); return out; } });
  const tools = {
    send_message: tool({ description: 'Send one short bubble to the owner, then end_turn.', inputSchema: z.object({ text: z.string(), purpose: z.enum(['chat', 'progress']).optional(), finish_turn: z.boolean().optional() }), execute: async ({ text }) => { replies.push(text); return { sent: true }; } }),
    end_turn: tool({ description: 'End the turn.', inputSchema: z.object({}), execute: async () => ({ finished: true }) }),
    start_worker: tool({ description: 'Delegate a task to a background worker that can run commands, ssh to the owner\'s machines via /work/.ssh/config, and use paired devices.', inputSchema: z.object({ task: z.string(), tier: z.enum(['quick', 'deep']).optional() }), execute: async (input) => { calls.push({ name: 'start_worker', input }); return { started: true }; } }),
    recent_activity: record('recent_activity', { runs: c.state?.recentRuns ?? [] }),
    worker_status: record('worker_status', { running: 0 }),
    search_history: record('search_history', { messages: [] }),
  };
  let text = '';
  try {
    const r = await generateText({ model: modelFor('chat'), prompt: remote(c.message, c.state), tools, stopWhen: [isStepCount(5)], maxOutputTokens: 2048 });
    text = r.text;
  } catch (e) { console.log(`FAIL ${c.name}: model error ${String(e).slice(0, 160)}`); failed++; continue; }
  const haystack = `${replies.join('\n')}\n${text}`;
  const missing = c.want.filter(w => !calls.some(x => x.name === w));
  const violated = c.forbid.filter(re => re.test(haystack));
  const ok = !missing.length && !violated.length;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}${missing.length ? ` (missing tool: ${missing.join(',')})` : ''}${violated.length ? ` (forbidden: ${violated.map(String).join(' | ')})` : ''}`);
  console.log(`     calls=${calls.map(x => x.name).join(',') || 'none'} reply=${JSON.stringify((replies.at(-1) ?? text).replace(/\s+/g, ' ').slice(0, 160))}`);
}
console.log(failed ? `\n${failed} case(s) failed` : '\nall cases passed');
process.exit(failed ? 1 : 0);

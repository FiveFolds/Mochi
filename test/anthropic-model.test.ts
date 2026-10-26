import test from 'node:test';
import assert from 'node:assert/strict';
import { anthropicPrompt, anthropicMiddleware } from '../src/anthropic-model.js';
import { validateProvider } from '../src/provider-settings.js';

type Prompt = Parameters<typeof anthropicPrompt>[0];
const cache = (m: { providerOptions?: Record<string, unknown> }) => (m.providerOptions?.anthropic as { cacheControl?: unknown } | undefined)?.cacheControl;

test('later system messages become a runtime note, and the shared prefix is cache-marked', () => {
  const prompt: Prompt = [
    { role: 'system', content: 'persona and rules' },
    { role: 'user', content: [{ type: 'text', text: 'whats up' }] },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'calc', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'calc', output: { type: 'json', value: { r: 1 } } }] },
    { role: 'system', content: 'Current time: 10:00' },
  ];
  const out = anthropicPrompt(prompt);
  assert.equal(out.filter(m => m.role === 'system').length, 1, 'only the leading system prompt stays a system prompt');
  const note = out.at(-1)!;
  assert.equal(note.role, 'user');
  assert.match((note.content as { text: string }[])[0]!.text, /^<runtime_instructions>\nCurrent time: 10:00\n<\/runtime_instructions>$/);
  assert.deepEqual(cache(out[0]!), { type: 'ephemeral' }, 'system prompt (and the tools before it) cached');
  assert.deepEqual(cache(out[3]!), { type: 'ephemeral' }, 'the last real message is the second breakpoint');
  assert.equal(cache(out[1]!), undefined);
  assert.equal(cache(note), undefined, 'the per-step note stays outside the cached prefix');
});

test('non-image files become a note, images pass, also inside tool results', () => {
  const out = anthropicPrompt([
    { role: 'user', content: [{ type: 'file', mediaType: 'application/pdf', data: { type: 'data', data: 'JVBE' } }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'iVBO' } }] },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'shot', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'shot', output: { type: 'content', value: [{ type: 'file', mediaType: 'audio/mpeg', data: { type: 'data', data: 'SUQz' } }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'iVBO' } }] } }] },
  ] as Prompt);
  const user = out[0]!.content as { type: string; text?: string; mediaType?: string }[];
  assert.match(user[0]!.text!, /application\/pdf attachment was omitted/);
  assert.equal(user[1]!.mediaType, 'image/png');
  const result = (out[2]!.content as { output: { value: { type: string; text?: string; mediaType?: string }[] } }[])[0]!.output.value;
  assert.match(result[0]!.text!, /audio\/mpeg attachment was omitted/);
  assert.equal(result[1]!.mediaType, 'image/png');
});

test('the per-role OpenAI reasoning effort becomes Anthropic effort', async () => {
  const params = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], providerOptions: { openai: { reasoningEffort: 'high', store: false } } } as never;
  const out = await anthropicMiddleware.transformParams!({ params, type: 'generate', model: {} as never });
  assert.equal((out.providerOptions?.anthropic as { effort?: string }).effort, 'high');
  const minimal = await anthropicMiddleware.transformParams!({ params: { prompt: [], providerOptions: { openai: { reasoningEffort: 'minimal' } } } as never, type: 'generate', model: {} as never });
  assert.equal((minimal.providerOptions?.anthropic as { effort?: string }).effort, 'low');
  const none = await anthropicMiddleware.transformParams!({ params: { prompt: [] } as never, type: 'generate', model: {} as never });
  assert.equal(none.providerOptions, undefined, 'no effort set means none sent');
});

test('anthropic is an accepted wire API, other values still fail', () => {
  const base = { baseUrl: 'https://api.commandcode.ai/provider/v1', apiKey: 'k', model: 'claude-haiku-5-5' };
  assert.equal(validateProvider('chat', { ...base, apiStyle: 'anthropic' }).apiStyle, 'anthropic');
  assert.throws(() => validateProvider('chat', { ...base, apiStyle: 'messages' }), /OPENAI_API_STYLE/);
});

test('earlier thinking blocks are left out, since the changing step note would break their signatures', () => {
  // 2026-10-26: every worker that had thought once died on its next step with "Invalid `signature` in `thinking` block".
  const out = anthropicPrompt([
    { role: 'system', content: 'rules' },
    { role: 'user', content: [{ type: 'text', text: 'task' }] },
    { role: 'assistant', content: [{ type: 'reasoning', text: '', providerOptions: { anthropic: { signature: 'sig' } } }, { type: 'tool-call', toolCallId: 'c1', toolName: 'run', input: {} }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'run', output: { type: 'text', value: 'ok' } }] },
    { role: 'system', content: 'Current time: 10:01' },
  ] as Prompt);
  const assistant = out.find(m => m.role === 'assistant')!;
  assert.deepEqual((assistant.content as { type: string }[]).map(p => p.type), ['tool-call']);
});

test('the fixed part of the chat instructions is cached on its own, ahead of the per-turn part', async () => {
  const { TURN_CONTEXT_MARKER } = await import('../src/anthropic-model.js');
  const out = anthropicPrompt([
    { role: 'system', content: `safety, persona, rules${TURN_CONTEXT_MARKER}recent style: lowercase. reply length: short` },
    { role: 'user', content: [{ type: 'text', text: 'hey' }] },
  ] as Prompt);
  assert.equal(out[0]!.role, 'system'); assert.equal(out[1]!.role, 'system');
  assert.equal((out[0] as { content: string }).content, 'safety, persona, rules');
  assert.deepEqual(cache(out[0]!), { type: 'ephemeral' }, 'fixed block cached across turns');
  assert.equal(cache(out[1]!), undefined);
  assert.ok((out[1] as { content: string }).content.startsWith(TURN_CONTEXT_MARKER), 'nothing is lost at the split');
  assert.deepEqual(cache(out[2]!), { type: 'ephemeral' }, 'the last message is still a breakpoint');
});

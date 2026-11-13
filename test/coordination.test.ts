import test from 'node:test';
import assert from 'node:assert/strict';
import { sameJob } from '../src/worker.js';
import { repairToolCalls } from '../src/model-provider.js';

test('an update to a running job is recognised as the same job, a different task is not', () => {
  const first = 'On the owner\'s Mac (ssh alias "mac" per /work/.ssh/config), open the commandcode coding agent inside the Ancord projects folder and have it fix the voice connection problem, then open a PR.';
  const update = 'Ongoing: on the owner\'s Mac (ssh alias "mac"), a commandcode agent session is already open inside the Ancord project folder and working on the voice problem. Owner update: skip the notarization step and also fix the UI sizing.';
  assert.equal(sameJob(first, update), true);
  assert.equal(sameJob(first, 'Download the English dub of Frieren season 1 into the anime library on the server Mac and report the episode count.'), false);
  assert.equal(sameJob('check disk space', 'check disk space'), false, 'too little to tell: left to the model');
});

test('a tool call that arrives without its arguments field is completed instead of failing the reply', async () => {
  const reply = (message: object) => async () => new Response(JSON.stringify({ id: 'x', choices: [{ index: 0, message }] }), { headers: { 'content-type': 'application/json', 'content-length': '999' } });
  const broken = await repairToolCalls(reply({ role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'end_turn' } }] }) as never)('https://api.example/v1/chat/completions');
  assert.equal((await broken.json()).choices[0].message.tool_calls[0].function.arguments, '{}');
  assert.equal(broken.headers.get('content-length'), null);
  const fine = { role: 'assistant', tool_calls: [{ id: 'c', type: 'function', function: { name: 'send_message', arguments: '{"text":"hi"}' } }] };
  assert.equal((await (await repairToolCalls(reply(fine) as never)('https://api.example/v1/chat/completions')).json()).choices[0].message.tool_calls[0].function.arguments, '{"text":"hi"}');
  const other = await repairToolCalls((async () => new Response('not json', { headers: { 'content-type': 'text/plain' } })) as never)('https://api.example/v1/chat/completions');
  assert.equal(await other.text(), 'not json');
});

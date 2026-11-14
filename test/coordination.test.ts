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

test('from a group, a task in her own box starts without asking; one on the owner\'s computers still asks', async () => {
  const { touchesOwnerMachines } = await import('../src/brain.js');
  const { boxOnlyTools } = await import('../src/worker.js');
  for (const task of ['Download the YouTube video at https://www.youtube.com/watch?v=UqU-EXvRUgA as an mp4 in the sandbox and send the file to the owner in this Discord chat.', 'Get the CBSE Class 12 board sample papers (official CBSE sample question papers) along with their solved answer keys, zip them, and send the zip to the owner in this chat', 'Run fastfetch in the owner\'s sandbox box and report the plain output back'])
    assert.equal(touchesOwnerMachines(task), false, task);
  for (const task of ['On the owner\'s Mac (ssh alias "mac" in /work/.ssh/config, or use the paired local computer), open Gmail in the browser', 'The owner wants the CBSE board sample papers. They are on his own Mac (paired device "Owners-MacBook-Air")', 'check the anime queue on the server mac'])
    assert.equal(touchesOwnerMachines(task), true, task);
  const ran: string[] = [];
  const tools: Record<string, any> = { run_command: { execute: async (input: { command: string }) => { ran.push(input.command); return { output: 'ok' }; } }, exec_py: { execute: async (input: { code: string }) => { ran.push(input.code); return { text: 'ok' }; } } };
  boxOnlyTools(tools as never);
  await tools.run_command.execute({ command: 'yt-dlp -o /work/a.mp4 https://youtu.be/x && ls -la /work' }, {});
  await assert.rejects(tools.run_command.execute({ command: 'ssh -F /work/.ssh/config mac "ls ~/Downloads"' }, {}), /his OK from his private chat/);
  await assert.rejects(tools.run_command.execute({ command: 'rsync -a /work/x mac:/tmp/' }, {}), /his OK/);
  await assert.rejects(tools.exec_py.execute({ code: 'import subprocess; subprocess.run(["scp","f","mac:/tmp"])' }, {}), /his OK/);
  assert.deepEqual(ran, ['yt-dlp -o /work/a.mp4 https://youtu.be/x && ls -la /work']);
});

test('a box-only job stays box-only when it is continued or retried', async () => {
  const { BackgroundJobs } = await import('../src/jobs.js');
  const seen: (boolean | undefined)[] = [];
  let runs = 0;
  const jobs = new BackgroundJobs(async job => { seen.push(job.boxOnly); if (runs++ === 0) throw new Error('socket hang up'); return 'done'; }, async () => {}, () => true, { concurrency: 1, timeoutMs: 1000, autoContinue: 2 });
  jobs.start({ transport: 'telegram', chatId: '-100', senderId: '1', sender: 'owner', id: 'm', text: 'download it', isGroup: true, timestamp: 0 }, 'download it', { boxOnly: true });
  for (let i = 0; i < 30 && seen.length < 2; i++) { await new Promise(resolve => setTimeout(resolve, 10)); await jobs.drain(); }
  assert.deepEqual(seen, [true, true]);
});

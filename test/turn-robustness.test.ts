import test from 'node:test';
import assert from 'node:assert/strict';
import { unsentFinalText } from '../src/brain.js';
import { noteWorkerDelivery, workerNewsNote, workerDeliveriesSince, clearWorkerNews } from '../src/worker-news.js';
import { workerTool, startWorkers, stopWorkers } from '../src/worker.js';
import { config } from '../src/config.js';
import { sandboxes } from '../src/sandbox.js';
import { closeMongo } from '../src/mongo.js';
import type { IncomingMessage } from '../src/types.js';

const owner = '7000000032';
const incoming = (chatId = owner): IncomingMessage => ({ transport: 'telegram', chatId, senderId: owner, sender: 'owner', id: '1', text: 'ya know the original song?', isGroup: false, credentialEligible: true, timestamp: Date.now() });
const step = (...tools: string[]) => ({ toolCalls: tools.map(toolName => ({ toolName })) });

test('final prose is delivered when nothing was sent, or when more work followed an early note', () => {
  assert.equal(unsentFinalText([step('watch_video'), step()]), true, 'no delivery at all');
  // The 09:54 turn: "pulling up the reel itself now", then three lookups, then the answer as prose.
  assert.equal(unsentFinalText([step('send_message'), step('watch_video'), step('inspect_video_url'), step('web_search', 'worker_status'), step()]), true);
  assert.equal(unsentFinalText([step('web_search'), step('send_message'), step()]), false, 'prose straight after the reply restates it');
  assert.equal(unsentFinalText([step('send_message'), step('end_turn')]), false, 'an ended turn stays ended');
  assert.equal(unsentFinalText([step('send_message')]), false);
  assert.equal(unsentFinalText([step('send_message'), step('start_worker'), step('worker_status'), step()]), false, 'narration after a handoff stays internal');
});

test('a worker message that lands mid-reply reaches that reply only', () => {
  clearWorkerNews();
  const since = Date.now() - 1000;
  assert.equal(workerNewsNote(incoming(), since), '');
  noteWorkerDelivery(incoming(), 'Best-supported answer: Hatsukoi.', since - 60000);
  assert.equal(workerNewsNote(incoming(), since), '', 'deliveries before the reply started are already in its history');
  noteWorkerDelivery(incoming(), 'Hatsukoi by Nakanoke no Itsutsugo.');
  noteWorkerDelivery(incoming('other-chat'), 'unrelated');
  const note = workerNewsNote(incoming(), since);
  assert.match(note, /WORKER MESSAGES DURING THIS REPLY/);
  assert.match(note, /Hatsukoi by Nakanoke/);
  assert.doesNotMatch(note, /unrelated/);
  assert.deepEqual(workerDeliveriesSince({ ...incoming(), senderId: 'someone-else' }, since), []);
});

test('worker_status answers twice per reply, then tells the model to stop polling', async () => {
  const auth = sandboxes.authorized; sandboxes.authorized = () => true; config.telegramAllowed.add(owner);
  startWorkers(async () => {});
  try {
    const tools = workerTool(incoming());
    const status = tools.worker_status!.execute!;
    const opts = { toolCallId: 's', messages: [] };
    assert.deepEqual(await status({}, opts), { workers: [] });
    assert.deepEqual(await status({}, opts), { workers: [] });
    await assert.rejects(Promise.resolve(status({}, opts)), /already checked in this reply.*do not poll/);
    assert.deepEqual(await workerTool(incoming()).worker_status!.execute!({}, opts), { workers: [] }, 'a new reply gets a fresh allowance');
  } finally { stopWorkers(); sandboxes.authorized = auth; sandboxes.stop(); await closeMongo(); }
});

test('song questions are recognised, plain links are not', async () => {
  const { asksAboutMusic } = await import('../src/brain.js');
  for (const text of ['ya know the original song?', 'what sound is this https://www.instagram.com/reel/x/', 'whats the music in this', 'shazam this'])
    assert.equal(asksAboutMusic(text), true, text);
  for (const text of ['https://youtu.be/dQw4w9WgXcQ', 'watch this', 'is she sounding sick']) assert.equal(asksAboutMusic(text), false, text);
});

test('an Instagram shortcode passed off as a YouTube video is turned back into the reel link', async () => {
  const { misattributedYouTubeId, guardVideoSources } = await import('../src/video-url.js');
  const context = ['Identify the original song in /work/reel_audio.mp3 (audio downloaded from Instagram reel https://www.instagram.com/reel/DbPGObmx8bA/ by itsuki.18.oficial)', 'Video by itsuki.18.oficial [DbPGObmx8bA].mp3'];
  // The 2026-10-24 09:54 call.
  assert.equal(misattributedYouTubeId('https://www.youtube.com/watch?v=DbPGObmx8bA', context), 'https://www.instagram.com/reel/DbPGObmx8bA/');
  assert.equal(misattributedYouTubeId('https://youtu.be/DbPGObmx8bA', context), 'https://www.instagram.com/reel/DbPGObmx8bA/');
  assert.equal(misattributedYouTubeId('https://www.youtube.com/watch?v=DbPGObmx8bA', [...context, 'also https://youtu.be/DbPGObmx8bA']), undefined, 'a real YouTube link in context wins');
  assert.equal(misattributedYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ', context), undefined, 'unrelated videos pass');
  assert.equal(misattributedYouTubeId('https://www.instagram.com/reel/DbPGObmx8bA/', context), undefined, 'the reel itself passes');
  assert.equal(misattributedYouTubeId('https://www.youtube.com/watch?v=DbPGObmx8bAx', context), undefined, 'not a valid YouTube ID');
  let calls = 0;
  const tools = guardVideoSources({ watch_video: { execute: async () => { calls++; return 'watched'; } }, other: { execute: async () => 'x' } }, () => context);
  const watch = (tools.watch_video as { execute: (input: { url: string }, options: unknown) => Promise<unknown> }).execute;
  await assert.rejects(watch({ url: 'https://www.youtube.com/watch?v=DbPGObmx8bA' }, {}), /not a YouTube video: DbPGObmx8bA is the ID of the Instagram post https:\/\/www\.instagram\.com\/reel\/DbPGObmx8bA\//);
  assert.equal(calls, 0);
  assert.equal(await watch({ url: 'https://www.instagram.com/reel/DbPGObmx8bA/' }, {}), 'watched');
});

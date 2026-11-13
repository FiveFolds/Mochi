import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imageNotAsked } from '../src/chat-tools.js';
import { HistoryStore } from '../src/history.js';
import { gifLinks } from '../src/image-search.js';
import { jobOverlap } from '../src/worker.js';
import { workspaceReadRefusal } from '../src/workspace-bytes.js';
import type { StoredMessage } from '../src/history.js';

const her = (text: string): StoredMessage => ({ role: 'assistant', text, at: 1 });
const sentGif = [her('ching chong thighs'), her('[sent a GIF: nino nakano smug (it shows a girl with pink hair blowing a kiss)]')];
const noGif = [her('obviously'), her('its a banger'), her('good boy')];
const link = 'https://tenor.com/view/nino-nakano-nino-face-check-nakano-nino-hykaika-anime-girl-gif-9895794386332135410';

test('the owner\'s picture and GIF requests from Nov 12-13 get the right verdict', () => {
  const allowed: [string, StoredMessage[], boolean][] = [
    ['heh best time to use the nino gif here', noGif, true],
    ['not that one, the hykaika nino one', sentGif, true],
    ['no that\'s the gif i\'m saying you should send', sentGif, true],
    ['i\'m talking about the one i sent in the other chat before bruh', sentGif, true],
    [`oh fuck it just use this ${link}`, sentGif, true],
    ['nino throw rose gif', noGif, true],
    ['nino throw rose gid', noGif, true],
    ['nah i meant the one with you throwing rose gif', sentGif, true],
    ['send nino rose throw gif', sentGif, true],
    ['pic of his house especially', noGif, false],
  ];
  for (const [text, recent, gif] of allowed) assert.equal(imageNotAsked(text, gif, recent), undefined, text);
  const refused: [string, StoredMessage[], boolean, RegExp][] = [
    ['trump time', sentGif, true, /a moment ago/],
    ['bro wtf is this', sentGif, false, /asking about the picture you already sent/],
    ['i meant the pic you sent of donald collecting mcdonalds', sentGif, false, /asking about the picture you already sent/],
    ['this is so random what\'s this even about', sentGif, false, /asking about the picture you already sent/],
    ['tqq retro girl cafe', noGif, false, /nobody asked/],
  ];
  for (const [text, recent, gif, why] of refused) assert.match(imageNotAsked(text, gif, recent) ?? '', why, text);
  for (const [text, recent, gif] of refused) assert.match(imageNotAsked(text, gif, recent)!, /never (?:tell|mention)/i, 'every refusal says not to explain it');
});

test('a GIF link the owner posted in a private chat is never offered in a group', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'posted-links-'));
  try {
    const h = new HistoryStore(dir, 40), owner = 'discord-1', now = Date.now();
    await h.add('discord:channel:111', { role: 'user', sender: 'owner', senderId: owner, id: 'g1', text: `nino this gif ${link}`, at: now - 60000 });
    await h.add('discord:dm:1', { role: 'user', sender: 'owner', senderId: owner, id: 'd1', text: 'private one https://tenor.com/view/private-gif-1', at: now - 30000 });
    await h.add('discord:channel:111', { role: 'user', sender: 'marcel (guest)', senderId: 'discord-guest:9', id: 'g2', text: 'https://tenor.com/view/guest-gif-2', at: now - 20000 });
    const inGroup = await h.ownerPostedLinks(owner, now - 3600000, gifLinks, true);
    assert.deepEqual(inGroup.map(p => p.link), [link]);
    assert.equal(inGroup[0]!.said, 'nino this gif');
    const inDM = await h.ownerPostedLinks(owner, now - 3600000, gifLinks, false);
    assert.deepEqual(inDM.map(p => p.link), [link, 'https://tenor.com/view/private-gif-1'], 'a DM sees both; a guest\'s link is never his');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('worker tasks from Nov 12-13: an update is the same job, a new request is a different one', () => {
  const gmail = 'On the owner\'s Mac (ssh alias "mac" in /work/.ssh/config, or use the paired local computer), open Gmail in the browser and send the owner an email containing a draft complaint letter he needs, address';
  const cbse = 'The owner wants the CBSE board sample papers, with their solved answers / marking schemes, sent to this chat. They are on his own Mac (paired device "Owners-MacBook-Air", ssh alias "mac" in /work/.ssh';
  const ancord = 'On the owner\'s Mac (ssh alias "mac" per /work/.ssh/config; other aliases exist so pick the mac one), open the "commandcode" coding agent/TUI inside the Ancord projects folder (the owner\'s Discord client) and have it fix the voice connection problem';
  const ancordUpdate = 'Ongoing: on the owner\'s Mac (ssh alias "mac"), a commandcode agent session is already open inside the Ancord project folder and working on the voice problem. Owner update: skip the notarization/gatekeeper step and also fix the UI sizing.';
  const video = 'Download the YouTube video at https://www.youtube.com/watch?v=Ezc8Q9Q0fzc at the best available quality (video+audio, mp4 if possible) and then send the finished video file to this chat as an attachme';
  const song = 'Download the audio from this YouTube video and send the audio file to this chat: https://www.youtube.com/watch?v=8jppMQSi_rE, the ending song from the anime Pseudo Harem';
  assert.equal(jobOverlap(gmail, cbse), 'different', 'the CBSE papers were pushed into the Gmail job');
  assert.equal(jobOverlap(ancord, ancordUpdate), 'same', 'the update started a second worker');
  assert.equal(jobOverlap(video, song), 'different', 'two different links');
});

test('a file over the send limit says how big it is and what to do', () => {
  assert.match(workspaceReadRefusal('{"error":"too_large","bytes":9122611}', 8 * 1024 * 1024)!, /8\.7 MB and chat uploads are limited to 8\.0 MB\. Make a smaller copy/);
  assert.equal(workspaceReadRefusal('{"error":"Workspace file read denied or unavailable"}', 8388608), undefined);
  assert.equal(workspaceReadRefusal('garbage', 8388608), undefined);
});

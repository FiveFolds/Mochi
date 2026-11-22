import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { chatTools, MAX_IMAGES_PER_TURN } from '../src/chat-tools.js';
import { imageFinder } from '../src/image-search.js';
import type { IncomingMessage } from '../src/types.js';

const call = { toolCallId: 't', messages: [] };
const png = () => sharp({ create: { width: 120, height: 90, channels: 3, background: { r: 40, g: 160, b: 40 } } }).png().toBuffer();

function toolsFor(text: string, images: string[]) {
  const incoming: IncomingMessage = { transport: 'discord', chatId: 'channel:9', senderId: 'o', sender: 'owner', id: 'm', text, isGroup: true, authenticatedOwner: true, timestamp: 0 };
  const history = { add: async (_k: string, m: { text: string }) => { images.push(m.text); } } as never;
  return chatTools(incoming, history, { current: () => true, send: async () => {}, react: async () => {}, image: async (file, label) => { images.push(`${file.filename}|${label}`); } }, [], () => {}) as Record<string, { execute: (i: object, o: object) => Promise<Record<string, unknown>> }>;
}

test('a few pictures can go in one turn, and repeats fetch different ones', async () => {
  const original = imageFinder.find;
  const data = await png();
  const seen: string[] = [];
  imageFinder.find = async (query, gif, _signal, skip) => {
    seen.push(query);
    // The finder is handed the addresses already sent this chat, so a repeat is a different image.
    const skipped = skip?.size ?? 0;
    return { data, filename: `pic-${skipped + 1}.png`, gif: false, source: 'example', url: `https://img.example/${skipped + 1}` };
  };
  try {
    const sent: string[] = [];
    const tools = toolsFor('send pics of to you in the beyond', sent);
    for (let n = 1; n <= MAX_IMAGES_PER_TURN; n++) {
      const out = await tools.send_image!.execute({ query: 'to you in the beyond', gif: false, finish_turn: n === MAX_IMAGES_PER_TURN }, call);
      assert.equal(out.sent, true, `picture ${n} sends`);
    }
    assert.equal(sent.length, MAX_IMAGES_PER_TURN);
    assert.equal(new Set(sent.map(entry => entry.split('|')[0])).size, MAX_IMAGES_PER_TURN, 'every picture is a different file');
    assert.deepEqual(seen, Array(MAX_IMAGES_PER_TURN).fill('to you in the beyond'), 'the exact name is kept, never swapped');
    const over = await tools.send_image!.execute({ query: 'to you in the beyond', gif: false, finish_turn: true }, call);
    assert.equal(over.sent, false);
    assert.match(String(over.reason), /cap for one turn/);
  } finally { imageFinder.find = original; }
});

test('a second picture in the turn is allowed even though one already went out', async () => {
  const original = imageFinder.find;
  const data = await png();
  imageFinder.find = async () => ({ data, filename: 'x.png', gif: false, source: 'example', url: 'https://img.example/x' });
  try {
    const sent: string[] = [];
    const tools = toolsFor('send a pic of grass', sent);
    assert.equal((await tools.send_image!.execute({ query: 'grass', gif: false, finish_turn: false }, call)).sent, true);
    const more = await tools.send_image!.execute({ query: 'grass', gif: false, finish_turn: true }, call);
    assert.equal(more.sent, true, 'the turn can carry a second picture');
  } finally { imageFinder.find = original; }
});

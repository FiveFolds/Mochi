import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { groupRouter } from '../src/group-routing.js';
import type { IncomingMessage } from '../src/types.js';

const msg = (over: Partial<IncomingMessage>): IncomingMessage => ({ transport: 'whatsapp', chatId: '120363000000000001@g.us', id: 'x', sender: 'Tunde (guest)', senderId: 'wa-guest:1', text: 'hi', isGroup: true, addressed: false, timestamp: 0, ...over });

test('unaddressed group messages are only recorded, guests get a bounded number of turns, the owner is never limited', async () => {
  const turns: string[] = [], recorded: string[] = []; let t = 0;
  const route = groupRouter(m => turns.push(m.text), m => recorded.push(m.text), 2, () => t);
  assert.equal(route(msg({ text: 'just chatting' })), true);
  for (const text of ['nino a', 'nino b', 'nino c']) route(msg({ text, addressed: true }));
  for (const text of ['nino d', 'nino e', 'nino f']) route(msg({ text, addressed: true, senderId: '7000000032', sender: 'owner', authenticatedOwner: true }));
  t += 3600001; route(msg({ text: 'nino later', addressed: true }));
  await delay(5);
  assert.deepEqual(turns, ['nino a', 'nino b', 'nino d', 'nino e', 'nino f', 'nino later']);
  assert.deepEqual(recorded, ['just chatting', 'nino c'], 'over the limit is kept as context');
  turns.length = 0; route(msg({ text: 'fr? mine is mushy', followUp: true, senderId: 'wa-guest:9' })); assert.deepEqual(turns, ['fr? mine is mushy'], 'a follow-up right after her message is a turn');
  assert.equal(route({ ...msg({}), isGroup: false }), false, 'DMs take the normal path');
  assert.equal(route({ ...msg({}), transport: 'telegram' }), false);
});

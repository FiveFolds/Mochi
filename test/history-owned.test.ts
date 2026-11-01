import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoryStore } from '../src/history.js';
import { SessionsStore } from '../src/sessions.js';
import { config } from '../src/config.js';
import { closeMongo } from '../src/mongo.js';
import type { IncomingMessage } from '../src/types.js';

test('her scheduled messages join the owner\'s shared history across channels', async () => {
  const owner = 'discord-900000000000000001'; config.sandbox.allowed.add(owner);
  const sessions = new SessionsStore(config.dataDir + '/owned-sessions'), history = new HistoryStore(config.dataDir + '/owned-history', 40, sessions);
  const wa: IncomingMessage = { transport: 'whatsapp', chatId: '4242@lid', senderId: owner, sender: 'owner', id: 'w1', text: 'yes do it', isGroup: false, authenticatedOwner: true, timestamp: Date.now() };
  try {
    const key = 'discord:dm:900000000000000001';
    await history.add(key, { role: 'assistant', senderId: owner, text: 'want me to set up a library audit?', at: Date.now() - 1000 }, undefined, { version: 1, owner, channel: 'discord', chat: key, author: owner });
    await history.add(key, { role: 'assistant', senderId: owner, text: 'untagged reminder', at: Date.now() - 900 });
    await history.add('whatsapp:4242@lid', { role: 'user', senderId: owner, id: 'w1', text: 'yes do it', at: Date.now() }, wa);
    await history.recover();
    const seen = (await history.ownerRecent(wa)).map(m => m.text);
    assert.ok(seen.includes('want me to set up a library audit?'), `a WhatsApp turn sees her Discord offer: ${JSON.stringify(seen)}`);
    assert.ok(seen.includes('yes do it'));
    assert.ok(!seen.includes('untagged reminder'), 'untagged rows stay out of the shared view');
    // A forged tag for someone else is not accepted.
    await history.add(key, { role: 'assistant', senderId: 'someone-else', text: 'forged', at: Date.now() }, undefined, { version: 1, owner, channel: 'discord', chat: key, author: owner });
    await history.recover();
    assert.ok(!(await history.ownerRecent(wa)).some(m => m.text === 'forged'));
  } finally { await closeMongo(); }
});

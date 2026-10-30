import test from 'node:test';
import assert from 'node:assert/strict';
import { facts } from '../src/brain.js';
import { ownerPreferences } from '../src/worker.js';
import { config } from '../src/config.js';
import { closeMongo } from '../src/mongo.js';
import type { IncomingMessage } from '../src/types.js';

test('a preference the owner stated reaches every worker for that owner', async () => {
  const owner = '7000000032'; config.telegramAllowed.add(owner);
  const said = 'from now on always file anime like the rest of my library';
  const incoming: IncomingMessage = { transport: 'telegram', chatId: owner, senderId: owner, sender: 'owner', id: '1', text: said, isGroup: false, credentialEligible: true, learningEligible: true, timestamp: Date.now() };
  try {
    assert.equal(await ownerPreferences(incoming), '', 'nothing stored yet');
    await assert.rejects(facts.update(`telegram:${owner}`, owner, 'From now on, always file anime like the rest of the library.', false, incoming), /exact excerpt/, 'changed words are still refused');
    // Models add a capital, a comma and a full stop; the words are the owner's own, so it is saved.
    await facts.update(`telegram:${owner}`, owner, 'From now on, always file anime like the rest of my library.', false, incoming);
    const later = { ...incoming, id: '2', text: 'download kaguya season 2' };
    assert.match(await ownerPreferences(later), /always file anime like the rest of my library/);
  } finally { await closeMongo(); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { outgoingText } from '../src/outgoing-text.js';

/**
 * The clock/history stamp leaked into a chat bubble on Nov 22:
 * "[2026-11-22T13:11:41.103Z | Sunday November 22 2026 14:11:41 GMT+01:00 (Africa/Algiers)] unfortunately yea".
 * Every shape of that stamp is stripped; ordinary mentions of a time are not.
 */
test('a copied clock or history stamp never reaches the chat', () => {
  const stamps = [
    '[2026-11-22T13:11:41.103Z | Sunday November 22 2026 14:11:41 GMT+01:00 (Africa/Algiers)] unfortunately yea',
    '2026-11-22T13:11:41.103Z | Sunday November 22 2026 14:11:41 GMT+01:00 (Africa/Algiers) unfortunately yea',
    '2026-11-22T13:11:41.103Z unfortunately yea',
    'unfortunately yea [message sent Sunday, November 22, 2026 at 2:11:41 PM GMT+01:00 (Africa/Algiers)]',
    'unfortunately yea [message sent',
    'Sunday, November 22, 2026 at 2:11:41 PM GMT+01:00 (Africa/Algiers) yeah',
    '[TRUSTED CURRENT CLOCK. 2026-11-22T13:11:41.103Z] yeah',
  ];
  for (const text of stamps) assert.equal(outgoingText(text).trim(), text.startsWith('Sunday') || text.includes('TRUSTED') ? 'yeah' : 'unfortunately yea', text);
});

test('an ordinary mention of a time or day survives', () => {
  for (const text of ['its 14:11 and im still here', 'we meet on Sunday at 3 in the afternoon', 'back in 20 mins', 'the logs from 2026-11-22 are gone'])
    assert.equal(outgoingText(text).trim(), text);
});

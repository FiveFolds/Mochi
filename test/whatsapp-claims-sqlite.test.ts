import test from 'node:test';
import assert from 'node:assert/strict';
import { StoredWhatsAppClaims } from '../src/transports/whatsapp.js';
import { StoredDiscordClaims } from '../src/discord-claims.js';

test('WhatsApp claims work on SQLite: once per id, separate from Discord claims', async () => {
  const wa = new StoredWhatsAppClaims('/run/kamakura-whatsapp'), discord = new StoredDiscordClaims();
  assert.equal(await wa.claim('15551234567@s.whatsapp.net:ABC'), true);
  assert.equal(await wa.claim('15551234567@s.whatsapp.net:ABC'), false, 'a duplicate delivery is suppressed');
  assert.equal(await wa.claim('15551234567@s.whatsapp.net:DEF'), true);
  assert.equal(await discord.claim('dm:1', 'ABC'), true, 'Discord claims are a separate namespace');
});

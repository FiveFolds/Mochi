import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseReminderDestination} from '../src/reminder-routing.js';

test('reminders prefer WhatsApp and only use Discord while the owner was recently active there', () => {
 const original = {transport: 'discord', chat: 'dm:owner'};
 assert.deepEqual(
  chooseReminderDestination({original, discordActive: false, whatsappChat: '15551234567@s.whatsapp.net', discordChat: 'dm:owner'}),
  {transport: 'whatsapp', chat: '15551234567@s.whatsapp.net'},
 );
 assert.deepEqual(
  chooseReminderDestination({original, discordActive: true, whatsappChat: '15551234567@s.whatsapp.net', discordChat: 'dm:owner'}),
  {transport: 'discord', chat: 'dm:owner'},
 );
 assert.deepEqual(
  chooseReminderDestination({original, discordActive: true, whatsappChat: '15551234567@s.whatsapp.net'}),
  {transport: 'whatsapp', chat: '15551234567@s.whatsapp.net'},
 );
 assert.deepEqual(
  chooseReminderDestination({original, discordActive: false, discordChat: 'dm:owner'}),
  {transport: 'discord', chat: 'dm:owner'},
 );
 assert.deepEqual(
  chooseReminderDestination({original: {transport: 'telegram', chat: 'owner'}, discordActive: false}),
  {transport: 'telegram', chat: 'owner'},
 );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Configure a WhatsApp owner before config/desktop-service read the environment.
process.env.WHATSAPP_ENABLED = 'true';
process.env.WHATSAPP_AUTH_DIR = join(tmpdir(), 'kamakura-wa-auth-test');
process.env.WHATSAPP_OWNER_NUMBERS = JSON.stringify({ '+15551234567': '1000003' });
process.env.WHATSAPP_ALLOWED_NUMBERS = '+15551234567';
process.env.SANDBOX_ALLOWED_USERS = '1000001,1000002,1000003';

const { config } = await import('../src/config.js');
const { desktopAuthorized } = await import('../src/desktop-service.js');

test('desktop access authorizes owners across transports, not only Telegram', () => {
  config.telegramAllowed.add('1000001');
  assert.equal(desktopAuthorized('1000001'), true, 'Telegram numeric owner');

  config.discord.owners.set('111111111111111111', '1000002');
  assert.equal(desktopAuthorized('1000002'), true, 'Discord numeric owner');

  assert.equal(desktopAuthorized('1000003'), true, 'WhatsApp numeric owner');

  config.sandbox.allowed.add('1000004');
  assert.equal(desktopAuthorized('1000004'), false, 'allowed in the sandbox but not on any transport');
});

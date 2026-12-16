import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { config } from '../src/config.js';
import { CronError, CronStore } from '../src/cron.js';
import { Reminders } from '../src/reminders.js';

test('one-time reminders and cron report why a resolved due time is invalid', async t => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const reminders = new Reminders(join(config.dataDir, 'reminders.json'));
  const cron = new CronStore(config.dataDir, () => now);
  const seconds = Math.floor(now / 1000);
  for (const [due, reason, hint] of [
    [now - 1000, 'Due time is in the past', false],
    [now + 200, 'at least one second in the future', false],
    [now + 367 * 86400000, 'Due time must be within the next year', false],
    [seconds, 'Due time is in the past', true],
  ] as const) {
    const matches = (error: Error) => {
      assert.ok(error.message.includes(reason), error.message);
      assert.ok(error.message.includes(new Date(due).toISOString()), error.message);
      assert.equal(error.message.includes('milliseconds instead of seconds'), hint);
      return true;
    };
    await assert.rejects(reminders.schedule('telegram', '1', '1', 'stretch', due), matches);
    assert.throws(() => cron.create({ text: 'stretch', due }), (error: unknown) =>
      error instanceof CronError && error.status === 400 && matches(error));
  }
  await assert.rejects(reminders.schedule('telegram', '1', '1', 'stretch', NaN), /Invalid due time/);
  assert.throws(() => cron.create({ text: 'stretch', due: Number.MAX_SAFE_INTEGER }), /Invalid due time/);
});

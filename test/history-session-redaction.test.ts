import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HistoryStore } from '../src/history.js';
import { SessionsStore } from '../src/sessions.js';

const secret = 'sk-live-owner-secret-1234567890';

test('session titles never persist raw credentials, whether written by history or directly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'history-session-redaction-'));
  try {
    const sessions = new SessionsStore(join(dir, 'sessions'));
    const history = new HistoryStore(dir, 40, sessions);
    const key = 'telegram:555';

    await history.add(key, { role: 'user', senderId: '555', id: 'm1', text: `my api key is ${secret} keep it`, at: 1 });
    const fromHistory = await sessions.list(key);
    assert.equal(fromHistory.length, 1);
    assert.ok(!fromHistory[0]!.title.includes(secret), fromHistory[0]!.title);
    assert.match(fromHistory[0]!.title, /\[credential redacted\]/);

    const direct = await sessions.start('owner:555', 2, `token=${secret}`);
    assert.ok(!(await sessions.list('owner:555')).find(s => s.id === direct)!.title.includes(secret));
    await sessions.rename('owner:555', direct, `password=${secret}`);
    assert.ok(!(await sessions.list('owner:555')).find(s => s.id === direct)!.title.includes(secret));
    await sessions.touch('owner:555', 'newer', 3, `secret: ${secret}`);
    const touched = (await sessions.list('owner:555')).find(s => s.id === 'newer')!;
    assert.ok(!touched.title.includes(secret), touched.title);
    assert.match(touched.title, /\[credential redacted\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

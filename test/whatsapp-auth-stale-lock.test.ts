import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, unlink, rm, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireWhatsAppLock } from '../src/whatsapp-auth.js';

test('WhatsApp lock reclaims dead owners and preserves live or replaced locks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wa-lock-'));
  try {
    const lock = join(dir, 'process.lock');
    const old = new Date(Date.now() - 120000);
    await writeFile(lock, String(process.pid), { mode: 0o600 });
    await utimes(lock, old, old);
    const second = await acquireWhatsAppLock(dir);
    await second();
    await writeFile(lock, '2147483647');
    const started = performance.now();
    const reclaimed = await acquireWhatsAppLock(dir);
    assert.ok(performance.now() - started < 1000);
    await assert.rejects(acquireWhatsAppLock(dir), /already in use/);
    const metadata = JSON.parse(await readFile(lock, 'utf8'));
    assert.equal(metadata.pid, process.pid);
    await unlink(lock);
    await writeFile(lock, JSON.stringify({...metadata, token: 'replacement'}));
    await reclaimed();
    assert.equal(JSON.parse(await readFile(lock, 'utf8')).token, 'replacement');
    if (process.platform === 'linux') {
      for (const field of ['startTicks', 'bootId']) {
        assert.ok(metadata[field]);
        await writeFile(lock, JSON.stringify({pid: process.ppid, [field]: 'previous-instance'}));
        await (await acquireWhatsAppLock(dir))();
      }
    }
    await writeFile(lock, String(process.ppid), { mode: 0o600 });
    await utimes(lock, old, old);
    await assert.rejects(acquireWhatsAppLock(dir), /already in use/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

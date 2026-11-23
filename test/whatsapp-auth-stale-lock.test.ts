import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateAuth } from '../src/whatsapp-auth.js';

// Nov 18: a core crash left process.lock naming pid 6, and every container start runs as pid 6 again, so the stale
// lock looked alive and core crash-looped on "WhatsApp auth is already in use". Probe both the checkout cache
// (when tmpdir sits under a symlinked or world-writable ancestor, e.g. macOS/sandboxes) and tmpdir() (when the
// checkout itself sits under an untrusted workspace mount, e.g. Linux CI containers where /tmp is explicitly trusted).
test('a stale lock naming our own pid is taken over; a lock held by another live process is not', async () => {
  let root: string | undefined;
  let dir = '';
  let first: Awaited<ReturnType<typeof privateAuth>> | undefined;
  for (const base of [join(process.cwd(), 'node_modules', '.cache'), tmpdir()]) {
    await mkdir(base, { recursive: true });
    const candidateRoot = await mkdtemp(join(base, 'wa-lock-'));
    const candidateDir = join(candidateRoot, 'auth');
    try {
      first = await privateAuth(candidateDir, true);
      root = candidateRoot;
      dir = candidateDir;
      break;
    } catch (err) {
      await rm(candidateRoot, { recursive: true, force: true });
      if (
        !(err instanceof Error) ||
        !/^(Untrusted auth ancestor|Untrusted root|Unsafe auth directory)$/.test(err.message)
      ) {
        throw err;
      }
    }
  }
  assert.ok(first && root, 'Expected a trusted directory for privateAuth');
  try {
    await first.saveCreds();
    await first.close();
    const lock = join(dir, 'process.lock');
    const old = new Date(Date.now() - 120000);
    await writeFile(lock, String(process.pid), { mode: 0o600 });
    await utimes(lock, old, old);
    const second = await privateAuth(dir);
    await second.close();
    await writeFile(lock, String(process.ppid), { mode: 0o600 });
    await utimes(lock, old, old);
    await assert.rejects(privateAuth(dir), /already in use/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

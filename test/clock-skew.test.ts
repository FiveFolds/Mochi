import test from 'node:test';
import assert from 'node:assert/strict';
import { FUTURE_SKEW_MS, measureSkew } from '../src/clock-skew.js';
import { readFileSync } from 'node:fs';

test('the clock check reads a server Date header; live messages up to hours "ahead" are accepted everywhere', async () => {
  const behind = new Date(Date.now() + 16 * 60000).toUTCString();
  const skew = await measureSkew('https://x.example/', (async () => new Response(null, { headers: { date: behind } })) as never);
  assert.ok(skew! < -15 * 60000 && skew! > -17 * 60000, `measured ${skew}`);
  assert.equal(await measureSkew('https://x.example/', (async () => { throw new Error('offline'); }) as never), undefined);
  assert.ok(FUTURE_SKEW_MS >= 3600000);
  for (const file of ['src/transports/discord-self.ts', 'src/transports/discord.ts', 'src/transports/whatsapp.ts', 'src/local-dm-context.ts']) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /Date\.now\(\) ?\+ ?30000\)?(?:\s*\|\||\)return| *$)/m, `${file} still drops messages dated 30 s ahead`);
    assert.match(src, /FUTURE_SKEW_MS/, file);
  }
});

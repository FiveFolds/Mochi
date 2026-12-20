import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import sharp from 'sharp';
import {StickerPack, toSticker, STICKER_SIZE, STICKER_MAX_BYTES} from '../src/stickers.js';

const png = (width: number, height: number, color = {r: 200, g: 120, b: 40}) =>
  sharp({create: {width, height, channels: 4, background: {...color, alpha: 255}}}).png().toBuffer();

/**
 * WhatsApp only accepts WebP on a 512 canvas, under 100 KB still. Everything is normalised on the way in so a send
 * can never fail on format.
 */
test('an incoming picture is converted to a sendable sticker', async () => {
  const sticker = await toSticker(await png(800, 800));
  assert.ok(sticker, 'converted');
  assert.equal(sticker!.subarray(0, 4).toString('latin1'), 'RIFF');
  assert.equal(sticker!.subarray(8, 12).toString('latin1'), 'WEBP');
  const meta = await sharp(sticker!).metadata();
  assert.equal(meta.width, STICKER_SIZE);
  assert.equal(meta.height, STICKER_SIZE);
  assert.ok(sticker!.length <= STICKER_MAX_BYTES, `size ${sticker!.length} within cap`);
});

test('a non-square picture is padded, not cropped', async () => {
  const sticker = await toSticker(await png(900, 300));
  const meta = await sharp(sticker!).metadata();
  assert.equal(meta.width, STICKER_SIZE);
  assert.equal(meta.height, STICKER_SIZE);
});

test('undecodable bytes are refused rather than stored', async () => {
  assert.equal(await toSticker(Buffer.from('not an image at all')), undefined);
  assert.equal(await toSticker(Buffer.alloc(0)), undefined);
});

test('AVIF/HEIC/HEIF are refused by their ftyp major brand before sharp decodes them', async () => {
  // An ISO-BMFF container: box size (4) + 'ftyp' + major brand + minor version + compatible brand.
  const ftyp = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from(`ftyp${brand}mif1`), Buffer.alloc(4)]);
  for (const brand of ['avif', 'avis', 'heic', 'heix', 'hevc', 'hevx', 'heif', 'mif1']) {
    assert.equal(await toSticker(ftyp(brand)), undefined, `${brand} must not reach sharp`);
  }
  // An ordinary non-ftyp buffer still goes through the normal (failing) decode path.
  assert.equal(await toSticker(Buffer.from('RIFFxxxxWEBP')), undefined);
});

test('the pack dedupes, sends a different one each time, and stays bounded', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stickers-'));
  try {
    const pack = new StickerPack(dir, 3);
    const a = await pack.add(await png(300, 300, {r: 10, g: 10, b: 10}));
    const b = await pack.add(await png(300, 300, {r: 200, g: 10, b: 10}));
    assert.ok(a && b);
    // Same picture again: same content hash, no second file.
    assert.equal(await pack.add(await png(300, 300, {r: 10, g: 10, b: 10})), a);
    assert.equal(pack.count(), 2);

    const first = pack.pick()!;
    const second = pack.pick()!;
    assert.notEqual(first.name, second.name, 'two in a row are different');

    // Filling past the limit is refused, not silently truncated.
    await pack.add(await png(300, 300, {r: 10, g: 200, b: 10}));
    assert.equal(await pack.add(await png(300, 300, {r: 10, g: 10, b: 200})), undefined);
    assert.equal(pack.count(), 3);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('an empty pack returns nothing rather than throwing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stickers-empty-'));
  try {
    const pack = new StickerPack(dir);
    assert.equal(pack.count(), 0);
    assert.equal(pack.pick(), undefined);
    assert.deepEqual(readdirSync(dir), []);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

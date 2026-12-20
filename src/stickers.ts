import {createHash} from 'node:crypto';
import {mkdirSync, readdirSync, readFileSync, writeFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {logger} from './logger.js';
import {config} from './config.js';

/**
 * Her sticker collection: WebP files in DATA_DIR/stickers, collected from stickers people send her in chats.
 *
 * People reuse the stickers they receive, so the pack is built from what actually lands in her chats rather than from
 * a downloaded pack. Every file is normalised to what WhatsApp accepts before it is stored, so sending one can never
 * fail on format. A sticker she has not sent recently is preferred, the way a person does not post the same one twice
 * in a row.
 */

/** WhatsApp refuses anything else: 512px canvas, 100 KB still or 500 KB animated. */
export const STICKER_SIZE = 512;
export const STICKER_MAX_BYTES = 100 * 1024;
export const STICKER_ANIMATED_MAX_BYTES = 500 * 1024;
/** Keep the pack bounded so a group of sticker-spammers cannot fill the disk. */
export const STICKER_PACK_LIMIT = 300;

const WEBP = (data: Buffer) => data.length > 12 && data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP';

export interface Sticker { name: string; data: Buffer }

/**
 * Turn whatever arrived into a sticker WhatsApp will accept: WebP, 512px, under the byte cap. Animated WebP keeps its
 * frames; anything else is flattened to one still. Undefined when the image cannot be used at all.
 */
export async function toSticker(data: Buffer, animated = false): Promise<Buffer | undefined> {
  try {
    // AVIF/HEIC/HEIF are ISO-BMFF containers (`ftyp` box) that libheif can decompress to far more pixels than
    // sharp's own limitInputPixels guards against. Refuse them by their major brand before sharp ever sees them.
    const major = data.length > 12 && data.subarray(4, 8).toString('latin1') === 'ftyp' ? data.subarray(8, 12).toString('latin1') : '';
    if (/^(avif|avis|heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1|heif)$/.test(major)) return undefined;
    const sharp = (await import('sharp')).default;
    const capped = animated ? STICKER_ANIMATED_MAX_BYTES : STICKER_MAX_BYTES;
    const make = async (target: number) => sharp(data, {animated, limitInputPixels: 20000000, failOn: 'error'})
      .timeout({seconds: 5})
      .resize({width: target, height: target, fit: 'contain', background: {r: 0, g: 0, b: 0, alpha: 0}})
      .webp({quality: 80, effort: 4, ...(animated ? {loop: 0} : {})})
      .toBuffer();
    const full = await make(STICKER_SIZE);
    if (full.length <= capped) return full;
    // Too heavy for WhatsApp: shrink the canvas, pad it back to the required 512 canvas, and only keep it when it
    // then fits. The previous loop returned the shrunken (non-512) frame on the first size and never tried the rest.
    for (const target of [448, 384, 320]) {
      const smaller = await make(target);
      const padded = await sharp(smaller, {animated}).resize({width: STICKER_SIZE, height: STICKER_SIZE, fit: 'contain', background: {r: 0, g: 0, b: 0, alpha: 0}}).webp({quality: 70, ...(animated ? {loop: 0} : {})}).toBuffer();
      if (padded.length <= capped) return padded;
    }
    return undefined;
  } catch { return undefined; }
}

export class StickerPack {
  private sent: string[] = [];
  constructor(private readonly dir: string, private readonly limit = STICKER_PACK_LIMIT) {}

  private ensure() { try { mkdirSync(this.dir, {recursive: true, mode: 0o700}); } catch {} }

  /** Store an incoming sticker. Deduped by content, so re-receiving the same one costs nothing. */
  async add(raw: Buffer, options: {animated?: boolean} = {}): Promise<string | undefined> {
    if (!raw.length) return undefined;
    const sticker = await toSticker(raw, options.animated === true);
    if (!sticker) return undefined;
    const name = createHash('sha256').update(sticker).digest('hex').slice(0, 24) + '.webp';
    const path = join(this.dir, name);
    this.ensure();
    try { if (statSync(path).size === sticker.length) return name; } catch {}
    try {
      if (this.list().length >= this.limit) return undefined;
      writeFileSync(path, sticker, {mode: 0o600});
      logger.info({event: 'sticker_collected', name, bytes: sticker.length, animated: options.animated === true}, 'Collected a sticker');
      return name;
    } catch { return undefined; }
  }

  list(): string[] {
    try { return readdirSync(this.dir).filter(name => name.endsWith('.webp')).sort(); } catch { return []; }
  }

  count(): number { return this.list().length; }

  /** One she has not sent recently, so the same sticker does not come back to back. Undefined when the pack is empty. */
  pick(): Sticker | undefined {
    const names = this.list();
    if (!names.length) return undefined;
    const recent = new Set(this.sent.slice(-Math.min(8, Math.max(1, names.length - 1))));
    const fresh = names.filter(name => !recent.has(name));
    const pool = fresh.length ? fresh : names;
    const name = pool[Math.floor(Math.random() * pool.length)]!;
    try {
      const data = readFileSync(join(this.dir, name));
      this.sent.push(name);
      if (this.sent.length > 24) this.sent.shift();
      return {name, data};
    } catch { return undefined; }
  }

  /** A specific sticker by content hash prefix, when someone refers to one she sent before. */
  find(prefix: string): Sticker | undefined {
    const match = this.list().find(name => name.startsWith(prefix.replace(/\.webp$/i, '')));
    if (!match) return undefined;
    try { return {name: match, data: readFileSync(join(this.dir, match))}; } catch { return undefined; }
  }
}

let pack: StickerPack | undefined;
export function stickerPack(dir?: string): StickerPack {
  if (!pack || dir) pack = new StickerPack(dir ?? join(config.dataDir, 'stickers'));
  return pack;
}
/** Validate a buffer as a sendable sticker without storing it. */
export const isWebP = WEBP;

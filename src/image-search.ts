import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns';
import sharp from 'sharp';
import { config } from './config.js';
import { publicAttachmentAddress } from './attachment-download.js';
import { readableUrl } from './web-read.js';

// send_image: a picture or GIF from the web as her reply ("you haven't seen grass" gets a photo of grass). Found through
// the private SearXNG with strict safe search; the picture is fetched like web_read fetches a page (public IPv4 only,
// pinned and re-checked on every redirect, bounded), and only bytes that decode as a real image are sent.

const MAX_BYTES = 8 * 1024 * 1024, MAX_REDIRECTS = 3;
export type FoundImage = { data: Buffer; filename: string; gif: boolean; source: string };

/** Image result URLs for a query: GIFs first from giphy when one is wanted. */
export async function imageResults(query: string, gif: boolean, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<string[]> {
  const url = new URL('/search', config.searxngUrl);
  url.search = new URLSearchParams({ q: gif ? `${query} gif` : query, format: 'json', categories: 'images', safesearch: '2', engines: gif ? 'giphy,brave.images' : 'brave.images,bing images' }).toString();
  const response = await fetcher(url, { signal, headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Image search answered ${response.status}`);
  const body = await response.json() as { results?: { img_src?: unknown }[] };
  const urls = (body.results ?? []).map(r => typeof r.img_src === 'string' ? r.img_src : '').filter(u => /^https?:\/\//.test(u) && u.length < 2000);
  const isGif = (u: string) => { try { return /\.gif(?:$|[?#])/i.test(u) || /(?:^|\.)giphy\.com$/i.test(new URL(u).hostname); } catch { return false; } };
  // GIFs first when one is wanted, stills first otherwise (giphy answers every image search).
  return [...new Set(gif ? [...urls.filter(isGif), ...urls.filter(u => !isGif(u))] : [...urls.filter(u => !isGif(u)), ...urls.filter(isGif)])].slice(0, 8);
}

function fetchOnce(url: URL, signal: AbortSignal): Promise<{ location?: string; data?: Buffer }> {
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(url, {
      method: 'GET', family: 4, agent: false, signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', Accept: 'image/avif,image/webp,image/png,image/gif,image/jpeg,*/*;q=0.5', 'Accept-Encoding': 'identity' },
      lookup: (hostname, _options, cb) => lookup(hostname, { family: 4 }, (error, address, family) => {
        if (error || !publicAttachmentAddress(address)) return cb(new Error('Not a public address'), '', 4);
        cb(null, address, family);
      }),
    }, res => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) { res.resume(); resolve({ location: res.headers.location }); return; }
      if (status !== 200 || !/^image\//i.test(String(res.headers['content-type'] ?? ''))) { res.resume(); reject(new Error(`Not an image (${status})`)); return; }
      const declared = Number(res.headers['content-length'] ?? 0);
      if (declared > MAX_BYTES) { res.resume(); reject(new Error('Image too large')); return; }
      const chunks: Buffer[] = []; let bytes = 0;
      res.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > MAX_BYTES) { res.destroy(); reject(new Error('Image too large')); } else chunks.push(chunk); });
      res.on('end', () => resolve({ data: Buffer.concat(chunks) }));
      res.on('error', () => reject(new Error('Image download failed')));
    });
    req.on('error', () => reject(new Error('Image download failed')));
    req.end();
  });
}

/** A web image's bytes when they decode as a JPEG, PNG, WebP or GIF of sane size, with a filename for its kind. */
export async function imageFile(raw: string, label: string, signal: AbortSignal, fetchImage: typeof fetchOnce = fetchOnce): Promise<FoundImage> {
  let url = readableUrl(raw), data: Buffer | undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS && !data; hop++) {
    const got = await fetchImage(url, signal);
    if (got.location) url = readableUrl(new URL(got.location, url).href); else data = got.data;
  }
  if (!data?.length) throw new Error('Too many redirects');
  const meta = await sharp(data, { limitInputPixels: 20000000, failOn: 'error' }).metadata();
  const ext = ({ jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' } as Record<string, string>)[meta.format ?? ''];
  if (!ext || !meta.width || !meta.height || meta.width < 48 || meta.height < 48) throw new Error('Not a usable image');
  const name = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'image';
  return { data, filename: `${name}.${ext}`, gif: ext === 'gif' && (meta.pages ?? 1) > 1, source: url.hostname };
}

/** The first result that downloads and decodes, within a time budget. */
export async function findImage(query: string, gif: boolean, signal?: AbortSignal, search = imageResults, download = imageFile): Promise<FoundImage> {
  const abort = signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000);
  const candidates = await search(query, gif, abort);
  // The first of the kind asked for (animated or still); else the first that loaded.
  let other: FoundImage | undefined;
  for (const url of candidates) {
    try { const found = await download(url, query, abort); if (found.gif === gif) return found; other ??= found; } catch { abort.throwIfAborted(); }
  }
  if (other) return other;
  throw new Error(candidates.length ? 'None of the images could be fetched' : 'No images found');
}

/** The finder send_image uses; swapped in tests. */
export const imageFinder = { find: findImage };

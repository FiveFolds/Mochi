import { request as httpRequest, type IncomingMessage as HttpResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns';
import { brotliDecompress, gunzip, inflate } from 'node:zlib';
import { parse } from 'parse5';
import { publicAttachmentAddress } from './attachment-download.js';
import { cleanText } from './incoming-text.js';

// web_read for the SearXNG backend: the search engine gives titles and snippets only, so pages the answer lives on
// (fixtures, prices, release notes, docs) are read here. The URL comes from a model, so the fetch never reaches a
// private, LAN or special-use address: IPv4 only, the resolved address is pinned and checked, and every redirect is
// checked again. Bounded in time and size; the page is untrusted data.

const MAX_BYTES = 2 * 1024 * 1024, MAX_REDIRECTS = 4, PAGE_CHARS = 6000;
const TEXT_TYPES = /^(?:text\/html|application\/xhtml\+xml|text\/plain|application\/json|text\/markdown)\b/i;
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'nav', 'footer', 'header', 'form', 'aside', 'button', 'select', 'canvas', 'video', 'audio']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'li', 'ul', 'ol', 'tr', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br', 'pre', 'blockquote', 'dd', 'dt', 'figcaption', 'td', 'th']);

export class WebReadError extends Error {}

/** A URL a model may ask to read: public http(s) on the standard ports, no credentials. */
export function readableUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new WebReadError('Not a valid URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new WebReadError('Only public http(s) URLs without credentials can be read');
  if (url.port && url.port !== '80' && url.port !== '443') throw new WebReadError('Only the standard web ports can be read');
  url.hash = '';
  return url;
}

type Node = { nodeName: string; tagName?: string; value?: string; childNodes?: Node[]; attrs?: { name: string; value: string }[] };

// Text a visitor never sees, a common place for instructions aimed at whoever reads the page for them.
const INLINE_HIDDEN_RE = /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![\d.])|font-size\s*:\s*0(?![\d.])|(?:left|top|text-indent)\s*:\s*-\s*\d{3,}(?:\.\d+)?(?:px|em|rem|%)?|clip\s*:\s*rect\(\s*0\s*[,)]|clip-path\s*:\s*inset\(\s*100%/i;
function styleHides(style: string): boolean {
  if (INLINE_HIDDEN_RE.test(style)) return true;
  const zero = (prop: string) => new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*0(?:\\.0+)?(?:px)?\\s*(?:;|$)`, 'i').test(style);
  return /overflow\s*:\s*hidden/i.test(style) && zero('width') && zero('height');
}
/** Class names a stylesheet hides, so elements styled by class are dropped like inline-hidden ones. */
function hiddenClasses(doc: Node): Set<string> {
  const classes = new Set<string>();
  const collect = (node: Node) => {
    if (node.tagName === 'style') {
      const css = (node.childNodes ?? []).map(c => c.value ?? '').join('');
      for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!styleHides(rule[2] ?? '')) continue;
        for (const match of (rule[1] ?? '').matchAll(/\.([A-Za-z0-9_-]+)/g)) classes.add(match[1]!);
      }
      return;
    }
    for (const child of node.childNodes ?? []) collect(child);
  };
  collect(doc);
  return classes;
}
function hidden(node: Node, classes: Set<string>): boolean {
  for (const a of node.attrs ?? []) {
    if (a.name === 'hidden') return true;
    if (a.name === 'aria-hidden' && (a.value ?? '').trim().toLowerCase() === 'true') return true;
    if (a.name === 'style' && styleHides(a.value ?? '')) return true;
    if (a.name === 'class' && (a.value ?? '').split(/\s+/).some(c => classes.has(c))) return true;
  }
  return false;
}
/** Readable text of an HTML document: its title and the main content (article or main when present), without scripts, menus and footers. */
export function htmlText(html: string): { title: string; text: string } {
  const doc = parse(html) as unknown as Node;
  let title = '', main: Node | undefined;
  const find = (node: Node) => {
    if (node.tagName === 'title' && !title) title = (node.childNodes ?? []).map(c => c.value ?? '').join('').trim();
    if (!main && (node.tagName === 'article' || node.tagName === 'main')) main = node;
    for (const child of node.childNodes ?? []) find(child);
  };
  find(doc);
  const classes = hiddenClasses(doc);
  const out: string[] = [];
  const walk = (node: Node) => {
    if (node.tagName && (SKIP.has(node.tagName) || hidden(node, classes))) return;
    if (node.nodeName === '#text') { out.push(node.value ?? ''); return; }
    if (node.tagName && BLOCK.has(node.tagName)) out.push('\n');
    for (const child of node.childNodes ?? []) walk(child);
    if (node.tagName && BLOCK.has(node.tagName)) out.push('\n');
  };
  walk(main ?? doc);
  const text = out.join('').replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title: cleanText(title).replace(/\s+/g, ' ').slice(0, 300), text: cleanText(text) };
}

// The compressed input is bounded too, so a huge body cannot be buffered before
// decompression. A legitimately readable page compresses well below this.
const MAX_COMPRESSED_BYTES = MAX_BYTES;

type Decoder = (
  input: Buffer,
  options: { maxOutputLength: number },
  callback: (error: Error | null, result?: Buffer) => void,
) => void;

function decompress(decoder: Decoder, input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    decoder(input, { maxOutputLength: MAX_BYTES + 1 }, (error, result) => {
      if (error) reject(error);
      else resolve(result ?? Buffer.alloc(0));
    });
  });
}

function readRawBody(res: HttpResponse, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const fail = (error: WebReadError) => {
      if (settled) return;
      settled = true;
      res.destroy();
      reject(error);
    };
    res.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        fail(new WebReadError('The page is too large to read'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    res.on('error', () => fail(new WebReadError('The page could not be read')));
  });
}

/**
 * Read and decompress a response body with a hard output cap. zlib's streaming
 * transforms ignore `maxOutputLength`, so the bounded body is passed to the
 * async convenience decoders, which stop at MAX_BYTES + 1 and throw instead of
 * letting a gzip/deflate/brotli bomb expand unbounded.
 */
export async function decodeResponseBody(res: HttpResponse): Promise<Buffer> {
  const encoding = String(res.headers['content-encoding'] ?? 'identity').toLowerCase();
  if (encoding !== 'identity' && encoding !== 'gzip' && encoding !== 'x-gzip' && encoding !== 'deflate' && encoding !== 'br') {
    throw new WebReadError(`Unsupported content encoding ${encoding}`);
  }

  const raw = await readRawBody(res, encoding === 'identity' ? MAX_BYTES : MAX_COMPRESSED_BYTES);
  if (encoding === 'identity') return raw;

  try {
    if (encoding === 'gzip' || encoding === 'x-gzip') return await decompress(gunzip, raw);
    if (encoding === 'deflate') return await decompress(inflate, raw);
    return await decompress(brotliDecompress, raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new WebReadError('The page is too large to read');
    }
    throw new WebReadError('The page could not be read');
  }
}

type Fetched = { status: number; location?: string; type: string; body: string };
function fetchOnce(url: URL, signal: AbortSignal): Promise<Fetched> {
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(url, {
      method: 'GET', family: 4, agent: false, signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'Accept-Encoding': 'gzip, deflate, br', 'Accept-Language': 'en' },
      lookup: (hostname, _options, cb) => lookup(hostname, { family: 4 }, (error, address, family) => {
        if (error) return cb(new WebReadError('That site could not be found'), '', 4);
        if (!publicAttachmentAddress(address)) return cb(new WebReadError('That address is not a public website'), '', 4);
        cb(null, address, family);
      }),
    }, res => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) { res.resume(); resolve({ status, location: res.headers.location, type: '', body: '' }); return; }
      const type = String(res.headers['content-type'] ?? '');
      if (status !== 200) { res.resume(); reject(new WebReadError(`The site answered ${status}${status === 403 || status === 429 ? ' (it blocks automated reading)' : ''}`)); return; }
      if (!TEXT_TYPES.test(type)) { res.resume(); reject(new WebReadError(`Not a readable page (${type.split(';')[0] || 'unknown type'})`)); return; }
      decodeResponseBody(res).then(
        (body) => resolve({ status, type, body: body.toString('utf8') }),
        (error) => { res.resume(); reject(error); },
      );
    });
    req.on('error', error => reject(error instanceof WebReadError ? error : new WebReadError(signal.aborted ? 'Reading the page timed out' : 'The site could not be reached')));
    req.end();
  });
}

const pages = new Map<string, { title: string; text: string }>();
/** A public page as plain text, paged by `offset` characters. Recent pages are kept so paging does not refetch. */
export async function readPage(raw: string, offset = 0, signal?: AbortSignal, timeoutMs = 20000, fetchPage: typeof fetchOnce = fetchOnce) {
  let url = readableUrl(raw);
  const key = url.href;
  let page = pages.get(key);
  if (!page) {
    const timeout = AbortSignal.timeout(timeoutMs), abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Fetched | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      response = await fetchPage(url, abort);
      if (!response.location) break;
      url = readableUrl(new URL(response.location, url).href);
      response = undefined;
    }
    if (!response) throw new WebReadError('Too many redirects');
    page = /html|xml/i.test(response.type) ? htmlText(response.body) : { title: '', text: cleanText(response.body).trim() };
    // A JavaScript app serves a shell ("loading", a cookie notice): too little text to be the page.
    if (page.text.length < 200) throw new WebReadError('The page has no readable text (it needs JavaScript)');
    pages.set(key, page); while (pages.size > 32) pages.delete(pages.keys().next().value!);
  }
  const start = Math.min(Math.max(0, offset), page.text.length), end = Math.min(page.text.length, start + PAGE_CHARS);
  return { url: url.href, title: page.title, text: page.text.slice(start, end), offset: start, nextOffset: end < page.text.length ? end : null, totalChars: page.text.length };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { decodeResponseBody, htmlText, readableUrl, readPage, WebReadError } from '../src/web-read.js';
import { publicAttachmentAddress } from '../src/attachment-download.js';

test('page text keeps the article and title, drops scripts, menus and footers', () => {
  const html = `<html><head><title> Arsenal  fixtures </title><script>var x=1</script><style>p{}</style></head><body><nav>Home Shop</nav><main><h1>Next match</h1><p>Arsenal v Chelsea,&nbsp;Sat 14 Nov, 17:30.</p><ul><li>Venue: Emirates</li></ul></main><footer>Cookies</footer></body></html>`;
  const page = htmlText(html);
  assert.equal(page.title, 'Arsenal fixtures');
  assert.equal(page.text, 'Next match\n\nArsenal v Chelsea, Sat 14 Nov, 17:30.\n\nVenue: Emirates');
});

test('hidden text is dropped for inline styles and stylesheet class rules', () => {
  const html = `<html><head><style>
    .style-none { display: none; }
    .style-invis { visibility: hidden }
    .style-fade { opacity: 0 }
    .shown { color: red }
  </style></head><body><main>
    <p>Visible intro.</p>
    <p style="opacity: 0">opacity zero</p>
    <p style="opacity:0">opacity compact</p>
    <p style="position:absolute;left: -9999px">offscreen left</p>
    <p style="text-indent:-9999px">offscreen indent</p>
    <p style="position:absolute;clip: rect(0, 0, 0, 0)">clipped</p>
    <p style="clip-path: inset(100%)">clip path</p>
    <p style="font-size: 0">zero font</p>
    <p style="width: 0; height: 0; overflow: hidden">collapsed</p>
    <p aria-hidden="TRUE">aria hidden</p>
    <p class="style-none">class none</p>
    <p class="style-invis">class hidden</p>
    <p class="style-fade">class fade</p>
    <p class="shown">Visible tail.</p>
  </main></body></html>`;
  const page = htmlText(html);
  assert.equal(page.text, 'Visible intro.\n\nVisible tail.');
});

test('only public http(s) URLs on standard ports, without credentials, can be read', () => {
  for (const bad of ['ftp://example.com', 'file:///etc/passwd', 'https://user:pw@example.com', 'http://example.com:8080/x', 'not a url']) assert.throws(() => readableUrl(bad), WebReadError, bad);
  assert.equal(readableUrl('https://example.com/a#frag').href, 'https://example.com/a');
  for (const address of ['127.0.0.1', '10.0.0.5', '192.168.10.10', '172.20.0.1', '169.254.169.254', '100.64.0.11', '0.0.0.0']) assert.equal(publicAttachmentAddress(address), false, address);
  assert.equal(publicAttachmentAddress('104.18.0.1'), true);
});

test('high-ratio compressed bodies are capped near MAX_BYTES instead of expanding unbounded', async () => {
  const payload = Buffer.alloc(8 * 1024 * 1024, 0);
  const encoders: Array<[string, (b: Buffer) => Buffer]> = [
    ['gzip', gzipSync],
    ['deflate', deflateSync],
    ['br', brotliCompressSync],
  ];
  for (const [encoding, compress] of encoders) {
    const bomb = compress(payload);
    const fake = Object.assign(Readable.from([bomb]), {
      headers: { 'content-encoding': encoding },
    });
    await assert.rejects(decodeResponseBody(fake as never), /too large/i, encoding);
  }
});

test('every redirect is checked again, and long pages are read in pages', async () => {
  const hops: string[] = [];
  const toLan = async (url: URL) => { hops.push(url.href); return hops.length === 1 ? { status: 302, location: 'http://192.168.10.10:8080/admin', type: '', body: '' } : { status: 200, type: 'text/html', body: '<p>secret</p>' }; };
  await assert.rejects(readPage('https://short.example/x', 0, undefined, 5000, toLan), /standard web ports/);
  assert.deepEqual(hops, ['https://short.example/x'], 'the redirect target is never fetched');
  const long = `<article>${Array.from({ length: 400 }, (_, i) => `<p>line ${i} ${'word '.repeat(5)}</p>`).join('')}</article>`;
  const first = await readPage('https://long.example/p', 0, undefined, 5000, async () => ({ status: 200, type: 'text/html; charset=utf-8', body: long }));
  assert.ok(first.nextOffset && first.text.length === first.nextOffset);
  const second = await readPage('https://long.example/p', first.nextOffset!, undefined, 5000, async () => { throw new Error('cached pages are not fetched again'); });
  assert.equal(second.offset, first.nextOffset); assert.ok(second.text.startsWith('line') || second.text.length > 0);
  await assert.rejects(readPage('https://empty.example/', 0, undefined, 5000, async () => ({ status: 200, type: 'text/html', body: '<div id="app"></div><script>render()</script>' })), /no readable text/);
  await assert.rejects(readPage('https://spa.example/', 0, undefined, 5000, async () => ({ status: 200, type: 'text/html', body: '<main><p>loading</p></main>' })), /needs JavaScript/, 'a JavaScript shell is not the page');
});

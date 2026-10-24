import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { shazamSignature, signaturePeaks, encodeSignature, changeSpeed, parseShazamMatch, identifySong } from '../src/song-id.js';
import { parseSongAudio, songAudioPython } from '../src/song-audio.js';

// Integer-only chord + sweep + pulses, so the reference implementation sees the same samples.
function synth(seconds = 6): Int16Array {
  const n = 16000 * seconds, out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / 16000;
    const v = 6000 * Math.sin(2 * Math.PI * 440 * t) + 4000 * Math.sin(2 * Math.PI * (600 + 300 * t) * t) + 3000 * Math.sin(2 * Math.PI * 1800 * t) * (Math.floor(t * 4) % 2) + 2500 * Math.sin(2 * Math.PI * 4200 * t) * (Math.floor(t * 3) % 2);
    out[i] = Math.trunc(v);
  }
  return out;
}

test('the signature is byte-identical to the shazamio/SongRec reference for the same samples', () => {
  const samples = synth();
  const bytes = encodeSignature(signaturePeaks(samples), samples.length);
  // sha256 of the reference SignatureGenerator output (numpy rfft) for synth(), with its 3500-5500 Hz band fixed as in SongRec.
  assert.equal(createHash('sha256').update(bytes).digest('hex'), '0214d117f8690a7db9b05e67363a0c096befa51387e01888e9d6bfec214b9277');
});

test('the signature header carries magic numbers, sizes, sample count and a valid CRC', () => {
  const samples = synth(4);
  const sig = shazamSignature(samples);
  const bytes = Buffer.from(sig.uri.replace('data:audio/vnd.shazam.sig;base64,', ''), 'base64');
  assert.equal(bytes.readUInt32LE(0), 0xcafe2580);
  assert.equal(bytes.readUInt32LE(12), 0x94119c00);
  assert.equal(bytes.readUInt32LE(8), bytes.length - 48);
  assert.equal(bytes.readUInt32LE(4), crc32(bytes.subarray(8)) >>> 0);
  assert.equal(bytes.readUInt32LE(40), samples.length + 3840);
  assert.equal(sig.samplems, 4000);
  assert.ok(sig.peaks > 20);
});

test('changeSpeed shortens a sped-up copy and keeps the waveform', () => {
  const samples = synth(2);
  const fast = changeSpeed(samples, 1.25);
  assert.equal(fast.length, Math.floor(samples.length / 1.25));
  assert.equal(fast[0], samples[0]);
  assert.equal(changeSpeed(samples, 1).length, samples.length);
});

const body = {
  matches: [{ id: '1', offset: 70.27 }],
  track: {
    title: 'Hatsukoi', subtitle: 'Nakanoke no Itsutsugo', url: 'https://www.shazam.com/track/549343247/x',
    genres: { primary: 'Anime' },
    sections: [{ type: 'SONG', metadata: [{ title: 'Album', text: 'Gotoubun no Katachi / Hatsukoi - EP' }, { title: 'Released', text: '2021' }, { title: 'Label', text: 'Pony Canyon' }] }],
    hub: { options: [{ actions: [{ uri: 'https://music.apple.com/us/album/x/1544427159?i=1544427161&mttnagencyid=s2n&itscg=30201' }] }] },
  },
};

test('a Shazam answer becomes a clean match without tracking parameters', () => {
  const match = parseShazamMatch(body)!;
  assert.equal(match.title, 'Hatsukoi');
  assert.equal(match.artist, 'Nakanoke no Itsutsugo');
  assert.equal(match.album, 'Gotoubun no Katachi / Hatsukoi - EP');
  assert.equal(match.released, '2021');
  assert.equal(match.matchedAt, 70);
  assert.equal(match.appleMusic, 'https://music.apple.com/us/album/x/1544427159?i=1544427161');
  assert.match(match.youtubeSearch, /^https:\/\/music\.youtube\.com\/search\?q=Hatsukoi%20Nakanoke/);
  assert.equal(parseShazamMatch({ matches: [], tagid: 'x' }), undefined, 'no matches is no match');
  assert.equal(parseShazamMatch({ matches: [{}], track: { title: 'x' } }), undefined, 'a match needs title and artist');
});

test('identifySong tries every window, then speed variants of the first, and stops at a match', async () => {
  const calls: { samplems: number }[] = [];
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    const sent = JSON.parse(String(init.body)) as { signature: { uri: string; samplems: number } };
    calls.push({ samplems: sent.signature.samplems });
    assert.match(sent.signature.uri, /^data:audio\/vnd\.shazam\.sig;base64,/);
    return new Response(JSON.stringify(calls.length === 4 ? body : { matches: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const windows = [{ start: 24, samples: synth(6) }, { start: 7, samples: synth(6) }];
  const { match, tried } = await identifySong(windows, { fetch: fakeFetch, speeds: [1.25, 1.15] });
  assert.equal(calls.length, 4);
  assert.deepEqual(tried.map(t => [t.start, t.speed]), [[24, 1], [7, 1], [24, 1.25], [24, 1.15]]);
  assert.equal(match?.title, 'Hatsukoi');
  assert.equal(match?.speed, 1.15);
  assert.equal(match?.clipAt, 24);
  assert.ok(calls[3]!.samplems > calls[0]!.samplems, 'a sped-up clip is slowed back down, so it gets longer');
});

test('identifySong reports what it tried when nothing matches, and surfaces HTTP failures', async () => {
  const none = (async () => new Response(JSON.stringify({ matches: [] }), { status: 200 })) as unknown as typeof fetch;
  const result = await identifySong([{ start: 0, samples: synth(4) }], { fetch: none, speeds: [1.2] });
  assert.equal(result.match, undefined);
  assert.equal(result.tried.length, 2);
  const limited = (async () => new Response('slow down', { status: 429 })) as unknown as typeof fetch;
  await assert.rejects(identifySong([{ start: 0, samples: synth(4) }], { fetch: limited, speeds: [] }), /HTTP 429/, 'every lookup failing is an error');
  let n = 0;
  const flaky = (async () => { if (n++ === 0) throw new DOMException('timed out', 'TimeoutError'); return new Response(JSON.stringify(body), { status: 200 }); }) as unknown as typeof fetch;
  const recovered = await identifySong([{ start: 3, samples: synth(4) }, { start: 9, samples: synth(4) }], { fetch: flaky, speeds: [] });
  assert.equal(recovered.match?.clipAt, 9, 'a timed-out lookup moves on to the next window');
  assert.equal(recovered.tried[0]!.failed, true);
});

test('the box helper output is parsed strictly', () => {
  const pcm = Buffer.alloc(16000 * 2 * 6);
  const ok = parseSongAudio(`some yt-dlp noise\n${JSON.stringify({ ok: true, duration: 59.2, meta: { title: 'Video by itsuki', n: 3 }, windows: [{ start: 23.6, pcm: pcm.toString('base64') }] })}\n`);
  assert.equal(ok.windows[0]!.start, 23.6);
  assert.equal(ok.windows[0]!.samples.length, 16000 * 6);
  assert.deepEqual(ok.meta, { title: 'Video by itsuki' });
  assert.throws(() => parseSongAudio(JSON.stringify({ ok: false, error: 'download_failed', detail: 'ERROR: login required' })), /Could not download that link's audio: ERROR: login required/);
  assert.throws(() => parseSongAudio(JSON.stringify({ ok: false, error: 'path_unavailable' })), /not a regular file inside \/work/);
  assert.throws(() => parseSongAudio('Traceback'), /no result/);
  assert.throws(() => parseSongAudio(JSON.stringify({ ok: true, windows: [{ start: 0, pcm: Buffer.alloc(16000 * 2 * 13).toString('base64') }] })), /Invalid song audio window/, 'over-long windows are rejected');
});

test('the box helper is valid Python', { skip: (() => { try { execFileSync('python3', ['--version']); return false; } catch { return 'python3 unavailable'; } })() }, () => {
  execFileSync('python3', ['-c', 'import ast,sys; ast.parse(sys.stdin.read())'], { input: songAudioPython });
});

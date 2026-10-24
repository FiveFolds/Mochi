import { crc32 } from 'node:zlib';
import { randomUUID } from 'node:crypto';

// Shazam audio fingerprinting, ported from SongRec's algorithm (also used by shazamio): 16 kHz mono
// PCM -> Hann-windowed 2048-point FFT every 128 samples -> spectral peaks in four bands -> the binary
// signature Shazam's tag endpoint matches against its catalogue. Only these peaks leave the machine.

const RATE = 16000, FFT = 2048, BINS = 1025, HOP = 128, RING = 256;
const hann = Float64Array.from({ length: FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (FFT + 1)));
const bitReversed = (() => {
  const out = new Uint16Array(FFT);
  for (let i = 0, j = 0; i < FFT; i++) {
    out[i] = j;
    let bit = FFT >> 1;
    while (j & bit) { j ^= bit; bit >>= 1; }
    j |= bit;
  }
  return out;
})();
const cosTable = Float64Array.from({ length: FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT));
const sinTable = Float64Array.from({ length: FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / FFT));

/** |X[k]|^2 / 2^17 for k = 0..1024 of a real 2048-sample frame, floored at 1e-10. */
function powerSpectrum(frame: Float64Array, out: Float64Array): void {
  const re = new Float64Array(FFT), im = new Float64Array(FFT);
  for (let i = 0; i < FFT; i++) re[bitReversed[i]!] = frame[i]!;
  for (let size = 2; size <= FFT; size <<= 1) {
    const half = size >> 1, step = FFT / size;
    for (let start = 0; start < FFT; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k, b = a + half, c = cosTable[k * step]!, s = sinTable[k * step]!;
        const tr = re[b]! * c - im[b]! * s, ti = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti;
        re[a] = re[a]! + tr; im[a] = im[a]! + ti;
      }
    }
  }
  for (let k = 0; k < BINS; k++) out[k] = Math.max((re[k]! ** 2 + im[k]! ** 2) / (1 << 17), 1e-10);
}

export interface Peak { pass: number; magnitude: number; bin: number }
export interface Signature { uri: string; samplems: number; peaks: number }

const mod = (n: number) => ((n % RING) + RING) % RING;
const NEIGHBOURS = [-10, -7, -4, -3, 1, 2, 5, 8];
const OTHERS = [-53, -45, 165, 172, 179, 186, 193, 200, 214, 221, 228, 235, 242, 249];

/** Peaks per frequency band (0: 250-520 Hz, 1: 520-1450, 2: 1450-3500, 3: 3500-5500). */
export function signaturePeaks(samples: Int16Array): Map<number, Peak[]> {
  const ring = new Float64Array(FFT);
  let ringPos = 0;
  const ffts = Array.from({ length: RING }, () => new Float64Array(BINS));
  const spread = Array.from({ length: RING }, () => new Float64Array(BINS));
  let fftPos = 0, spreadPos = 0, spreadWritten = 0;
  const frame = new Float64Array(FFT);
  const bands = new Map<number, Peak[]>();
  const level = (value: number) => Math.log(Math.max(1 / 64, value)) * 1477.3 + 6144;

  for (let chunk = 0; chunk + HOP <= samples.length; chunk += HOP) {
    for (let i = 0; i < HOP; i++) ring[ringPos + i] = samples[chunk + i]!;
    ringPos = (ringPos + HOP) % FFT;
    for (let i = 0; i < FFT; i++) frame[i] = hann[i]! * ring[(ringPos + i) % FFT]!;
    const latest = ffts[fftPos]!;
    powerSpectrum(frame, latest);
    fftPos = (fftPos + 1) % RING;

    // Spread each peak across neighbouring bins, then into the three earlier spread frames.
    const next = spread[spreadPos]!;
    next.set(latest);
    for (let p = 0; p < BINS; p++) {
      if (p < BINS - 2) next[p] = Math.max(next[p]!, next[p + 1]!, next[p + 2]!);
      let max = next[p]!;
      for (const back of [-1, -3, -6]) {
        const former = spread[mod(spreadPos + back)]!;
        max = former[p] = Math.max(former[p]!, max);
      }
    }
    spreadPos = (spreadPos + 1) % RING;
    spreadWritten++;
    if (spreadWritten < 46) continue;

    const f46 = ffts[mod(fftPos - 46)]!, s49 = spread[mod(spreadPos - 49)]!;
    for (let bin = 10; bin < 1015; bin++) {
      const value = f46[bin]!;
      if (value < 1 / 64 || value < s49[bin - 1]!) continue;
      let around = 0;
      for (const offset of NEIGHBOURS) around = Math.max(around, s49[bin + offset]!);
      if (value <= around) continue;
      for (const offset of OTHERS) around = Math.max(around, spread[mod(spreadPos + offset)]![bin - 1]!);
      if (value <= around) continue;
      const magnitude = level(value), before = level(f46[bin - 1]!), after = level(f46[bin + 1]!);
      const curvature = magnitude * 2 - before - after;
      if (curvature <= 0) continue;
      const corrected = bin * 64 + ((after - before) * 32) / curvature;
      const hz = corrected * (RATE / 2 / 1024 / 64);
      const band = hz > 250 && hz < 520 ? 0 : hz > 520 && hz < 1450 ? 1 : hz > 1450 && hz < 3500 ? 2 : hz > 3500 && hz <= 5500 ? 3 : -1;
      if (band < 0) continue;
      const list = bands.get(band) ?? [];
      list.push({ pass: spreadWritten - 46, magnitude: Math.trunc(magnitude), bin: Math.trunc(corrected) });
      bands.set(band, list);
    }
  }
  return bands;
}

/** Encodes peaks as Shazam's binary signature (48-byte header, CRC-32, one TLV per band). */
export function encodeSignature(bands: Map<number, Peak[]>, sampleCount: number): Buffer {
  const parts: Buffer[] = [];
  for (const band of [...bands.keys()].sort((a, b) => a - b)) {
    const bytes: number[] = [];
    let last = 0;
    for (const peak of bands.get(band)!) {
      if (peak.pass - last >= 255) {
        bytes.push(0xff, peak.pass & 0xff, (peak.pass >> 8) & 0xff, (peak.pass >> 16) & 0xff, (peak.pass >>> 24) & 0xff);
        last = peak.pass;
      }
      bytes.push(peak.pass - last, peak.magnitude & 0xff, peak.magnitude >> 8 & 0xff, peak.bin & 0xff, peak.bin >> 8 & 0xff);
      last = peak.pass;
    }
    const head = Buffer.alloc(8);
    head.writeUInt32LE(0x60030040 + band, 0);
    head.writeUInt32LE(bytes.length, 4);
    parts.push(head, Buffer.from(bytes), Buffer.alloc((4 - (bytes.length % 4)) % 4));
  }
  const contents = Buffer.concat(parts);
  const out = Buffer.alloc(56 + contents.length);
  out.writeUInt32LE(0xcafe2580, 0);
  out.writeUInt32LE(contents.length + 8, 8);
  out.writeUInt32LE(0x94119c00, 12);
  out.writeUInt32LE(3 << 27, 28); // sample rate id 3 = 16000 Hz
  out.writeUInt32LE(Math.trunc(sampleCount + RATE * 0.24), 40);
  out.writeUInt32LE((15 << 19) + 0x40000, 44);
  out.writeUInt32LE(0x40000000, 48);
  out.writeUInt32LE(contents.length + 8, 52);
  contents.copy(out, 56);
  out.writeUInt32LE(crc32(out.subarray(8)) >>> 0, 4);
  return out;
}

export function shazamSignature(samples: Int16Array): Signature {
  const used = samples.length - (samples.length % HOP);
  const bands = signaturePeaks(samples.subarray(0, used));
  return {
    uri: 'data:audio/vnd.shazam.sig;base64,' + encodeSignature(bands, used).toString('base64'),
    samplems: Math.trunc((used / RATE) * 1000),
    peaks: [...bands.values()].reduce((sum, list) => sum + list.length, 0),
  };
}

/** Linear resample by `factor` (>1 plays faster and higher), to undo sped-up or slowed edits. */
export function changeSpeed(samples: Int16Array, factor: number): Int16Array {
  const length = Math.floor(samples.length / factor), out = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    const at = i * factor, base = Math.floor(at), frac = at - base;
    const a = samples[base] ?? 0, b = samples[base + 1] ?? a;
    out[i] = Math.round(a + (b - a) * frac);
  }
  return out;
}

export interface SongMatch {
  title: string;
  artist: string;
  album?: string;
  released?: string;
  label?: string;
  genre?: string;
  /** Seconds into the original recording where the clip's audio lines up. */
  matchedAt?: number;
  /** Speed/pitch change in the clip relative to the original (1.15 = sped up 15%). */
  speed?: number;
  shazam?: string;
  appleMusic?: string;
  youtubeSearch: string;
}

const text = (value: unknown, max = 200) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;

export function parseShazamMatch(body: unknown): SongMatch | undefined {
  const value = body as { matches?: { offset?: unknown }[]; track?: Record<string, unknown> } | undefined;
  const track = value?.track;
  if (!value?.matches?.length || !track) return undefined;
  const title = text(track.title), artist = text(track.subtitle);
  if (!title || !artist) return undefined;
  const meta = new Map<string, string>();
  for (const section of Array.isArray(track.sections) ? track.sections as { type?: unknown; metadata?: unknown }[] : []) {
    if (section.type !== 'SONG' || !Array.isArray(section.metadata)) continue;
    for (const item of section.metadata as { title?: unknown; text?: unknown }[]) {
      const key = text(item.title, 40), val = text(item.text);
      if (key && val) meta.set(key.toLowerCase(), val);
    }
  }
  const hub = track.hub as { options?: { actions?: { uri?: unknown }[] }[]; actions?: { uri?: unknown }[] } | undefined;
  const uris = [...(hub?.actions ?? []), ...(hub?.options ?? []).flatMap(option => option.actions ?? [])].map(action => text(action.uri, 500)).filter((uri): uri is string => Boolean(uri));
  const offset = Number(value.matches[0]?.offset);
  const genres = track.genres as { primary?: unknown } | undefined;
  return {
    title, artist,
    ...(meta.get('album') ? { album: meta.get('album') } : {}),
    ...(meta.get('released') ? { released: meta.get('released') } : {}),
    ...(meta.get('label') ? { label: meta.get('label') } : {}),
    ...(text(genres?.primary) ? { genre: text(genres?.primary) } : {}),
    ...(Number.isFinite(offset) && offset >= 0 ? { matchedAt: Math.round(offset) } : {}),
    ...(text(track.url, 500)?.startsWith('https://') ? { shazam: text(track.url, 500) } : {}),
    ...(appleMusic(uris) ? { appleMusic: appleMusic(uris) } : {}),
    youtubeSearch: 'https://music.youtube.com/search?q=' + encodeURIComponent(`${title} ${artist}`),
  };
}

/** First Apple Music link, without Shazam's tracking parameters (only the track id `i` is kept). */
function appleMusic(uris: string[]): string | undefined {
  for (const uri of uris) {
    try {
      const url = new URL(uri);
      if (url.protocol !== 'https:' || !['music.apple.com', 'itunes.apple.com'].includes(url.hostname)) continue;
      const track = url.searchParams.get('i');
      url.search = track ? `?i=${encodeURIComponent(track)}` : '';
      return url.toString();
    } catch { continue; }
  }
  return undefined;
}

const USER_AGENT = 'Shazam/3685 CFNetwork/1197 Darwin/20.0.0';

/** One Shazam lookup. Undefined means Shazam answered with no match; network or HTTP failures throw. */
export async function recognizeSignature(signature: Signature, options: { fetch?: typeof fetch; signal?: AbortSignal; timeZone?: string } = {}): Promise<SongMatch | undefined> {
  const url = `https://amp.shazam.com/discovery/v5/en-US/US/iphone/-/tag/${randomUUID().toUpperCase()}/${randomUUID().toUpperCase()}?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&hubv5minorversion=v5.1&hidelb=true&video=v3`;
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000);
  const response = await (options.fetch ?? fetch)(url, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Accept: '*/*', 'Accept-Language': 'en-US', 'X-Shazam-Platform': 'IPHONE', 'X-Shazam-AppVersion': '14.1.0', 'User-Agent': USER_AGENT },
    body: JSON.stringify({ timezone: options.timeZone ?? 'UTC', signature: { uri: signature.uri, samplems: signature.samplems }, timestamp: Date.now(), context: {}, geolocation: {} }),
  });
  if (!response.ok) throw new Error(`Shazam lookup failed (HTTP ${response.status})`);
  return parseShazamMatch(await response.json());
}

export interface AudioWindow { start: number; samples: Int16Array }
export interface SongAttempt { start: number; speed: number; peaks: number; failed?: boolean }

/**
 * Tries each window as recorded, then the middle one at common edit speeds (sped-up and slowed
 * reels defeat a plain match). Stops at the first match.
 */
export async function identifySong(windows: AudioWindow[], options: { fetch?: typeof fetch; signal?: AbortSignal; timeZone?: string; speeds?: number[] } = {}): Promise<{ match?: SongMatch & { clipAt: number }; tried: SongAttempt[] }> {
  const tried: SongAttempt[] = [];
  let lastError: unknown;
  const middle = windows[0];
  const plan: { window: AudioWindow; speed: number }[] = [
    ...windows.map(window => ({ window, speed: 1 })),
    ...(middle ? (options.speeds ?? [1.25, 1.15, 0.85]).map(speed => ({ window: middle, speed })) : []),
  ];
  for (const { window, speed } of plan) {
    options.signal?.throwIfAborted();
    // A clip sped up by s is undone by playing it at 1/s.
    const samples = speed === 1 ? window.samples : changeSpeed(window.samples, 1 / speed);
    if (samples.length < RATE * 3) continue;
    const signature = shazamSignature(samples);
    const attempt: SongAttempt = { start: window.start, speed, peaks: signature.peaks };
    tried.push(attempt);
    if (signature.peaks < 20) continue;
    let match: SongMatch | undefined;
    // One slow or failed lookup must not sink the rest; only all of them failing is an error.
    try { match = await recognizeSignature(signature, options); }
    catch (error) { options.signal?.throwIfAborted(); attempt.failed = true; lastError = error; continue; }
    if (match) return { match: { ...match, ...(speed !== 1 ? { speed } : {}), clipAt: window.start }, tried };
  }
  if (lastError && tried.every(attempt => attempt.failed || attempt.peaks < 20)) throw lastError;
  return { tried };
}

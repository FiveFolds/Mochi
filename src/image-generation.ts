import { redactCredentials } from './credentials.js';
import { providerFetch } from './provider-settings.js';
import { errorType, logger } from './logger.js';

/**
 * Gemini Nano Banana 3 image generation through the v1beta Interactions REST API.
 * Reuses the configured Gemini credential chain when GEMINI_IMAGE_API_KEY is blank.
 */
export interface ImageGenerationSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  size: ImageSize;
  timeoutMs: number;
}

export type ImageSize = '1K' | '2K' | '4K';
export type ImageAspectRatio = '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '4:5' | '5:4' | '9:16' | '16:9' | '21:9' | '1:4' | '4:1' | '1:8' | '8:1';

export interface GeneratedImage {
  data: Buffer;
  mimeType: string;
  model: string;
  aspectRatio: string;
  imageSize: ImageSize;
  interactionId: string;
}

const DEFAULT_BASE = 'https://generativelanguage.googleapis.com';
const DEFAULT_MODEL = 'gemini-nano-banana-3';
const DEFAULT_SIZE: ImageSize = '1K';
const DEFAULT_TIMEOUT_SECONDS = 120;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const SIZES = new Set<ImageSize>(['1K', '2K', '4K']);
const ASPECT_RATIOS = new Set<string>(['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1']);

export function imageGenerationSettings(env: NodeJS.ProcessEnv = process.env): ImageGenerationSettings | undefined {
  const toggle = env.GEMINI_IMAGE_ENABLED?.trim().toLowerCase();
  if (toggle === 'false' || toggle === 'off' || toggle === '0') return undefined;
  const apiKey = (
    env.GEMINI_IMAGE_API_KEY
    || env.GEMINI_API_KEY
    || env.GEMINI_VIDEO_KEY
    || env.GEMINI_LIVE_API_KEY
    || ''
  ).trim();
  if (!apiKey || /[\r\n]/.test(apiKey)) return undefined;
  const rawBase = (env.GEMINI_IMAGE_BASE_URL || env.GEMINI_VIDEO_BASE_URL || DEFAULT_BASE).trim().replace(/\/+$/, '');
  let url: URL;
  try { url = new URL(rawBase); } catch { return undefined; }
  const isLoopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if ((url.protocol !== 'https:' && !(isLoopback && env.GEMINI_IMAGE_BASE_URL)) || url.username || url.password || url.search || url.hash) return undefined;
  const model = (env.GEMINI_IMAGE_MODEL || DEFAULT_MODEL).trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model)) return undefined;
  const configuredSize = (env.GEMINI_IMAGE_SIZE || DEFAULT_SIZE).trim() as ImageSize;
  const size = SIZES.has(configuredSize) ? configuredSize : DEFAULT_SIZE;
  const parsedTimeout = Number(env.GEMINI_IMAGE_TIMEOUT_SECONDS ?? DEFAULT_TIMEOUT_SECONDS);
  const timeoutMs = (Number.isFinite(parsedTimeout) && parsedTimeout >= 10 && parsedTimeout <= 300 ? Math.round(parsedTimeout) : DEFAULT_TIMEOUT_SECONDS) * 1000;
  return { baseUrl: url.origin, apiKey, model, size, timeoutMs };
}

function sniffImageMime(data: Buffer): string | undefined {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47 && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) return 'image/png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 12 && data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
}

function parseImage(result: unknown): { data: string; mimeType: string } {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Image generation returned an invalid response');
  const steps = (result as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) throw new Error('Image generation returned no image');
  let found: { data: string; mimeType?: string } | undefined;
  for (const step of steps) {
    if (!step || typeof step !== 'object' || (step as { type?: unknown }).type !== 'model_output') continue;
    const content = (step as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== 'object' || (block as { type?: unknown }).type !== 'image') continue;
      const data = (block as { data?: unknown }).data;
      const mime = (block as { mime_type?: unknown }).mime_type;
      if (typeof data !== 'string' || !data.length || data.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('Image generation returned invalid image data');
      if (mime !== undefined && (typeof mime !== 'string' || !/^image\/(?:png|jpeg|webp)$/.test(mime))) throw new Error('Image generation returned an unsupported image type');
      found = { data, ...(mime !== undefined ? { mimeType: mime } : {}) };
    }
  }
  if (!found) throw new Error('Image generation returned no image');
  const bytes = Buffer.from(found.data, 'base64');
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== found.data) throw new Error('Image generation returned invalid image data');
  const sniffed = sniffImageMime(bytes);
  if (!sniffed) throw new Error('Image generation returned an unsupported image type');
  if (found.mimeType && found.mimeType !== sniffed) throw new Error('Image generation returned a mismatched image type');
  return { data: found.data, mimeType: sniffed };
}

export async function generateImage(input: {
  prompt: string;
  aspectRatio?: string;
  imageSize?: string;
  signal?: AbortSignal;
  settings?: ImageGenerationSettings;
  fetchImpl?: typeof fetch;
}): Promise<GeneratedImage> {
  const settings = input.settings ?? imageGenerationSettings();
  if (!settings) throw new Error('Image generation is not configured');
  const prompt = input.prompt.trim();
  if (!prompt || prompt.length > 4000) throw new Error('Image prompt must be 1-4000 characters');
  const aspectRatio = input.aspectRatio ?? '1:1';
  if (!ASPECT_RATIOS.has(aspectRatio)) throw new Error('Unsupported image aspect ratio');
  const imageSize = (input.imageSize ?? settings.size) as ImageSize;
  if (!SIZES.has(imageSize)) throw new Error('Unsupported image size');
  const body = JSON.stringify({
    model: settings.model,
    input: [{ type: 'text', text: prompt }],
    response_format: { type: 'image', mime_type: 'image/png', aspect_ratio: aspectRatio, image_size: imageSize },
    generation_config: { thinking_level: 'minimal' },
  });
  if (Buffer.byteLength(body) > 256 * 1024) throw new Error('Image prompt is too large');
  const timeout = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(settings.timeoutMs)]) : AbortSignal.timeout(settings.timeoutMs);
  const started = Date.now();
  let response: Response;
  try {
    response = await (input.fetchImpl ?? providerFetch)(`${settings.baseUrl}/v1beta/interactions`, {
      method: 'POST', redirect: 'error',
      headers: { 'x-goog-api-key': settings.apiKey, 'content-type': 'application/json', 'Api-Revision': '2026-05-20' },
      body, signal: timeout,
    });
  } catch (error) {
    logger.warn({ event: 'image_generation_failed', model: settings.model, err: errorType(error) }, 'Image generation request failed');
    throw new Error('Image generation request failed');
  }
  if (!response.ok) {
    const detail = await response.text().then(text => redactCredentials(text).replace(/\s+/g, ' ').slice(0, 200)).catch(() => '');
    logger.warn({ event: 'image_generation_failed', model: settings.model, status: response.status, ...(detail ? { detail } : {}) }, 'Image generation request refused');
    throw new Error(`Image generation failed (HTTP ${response.status})`);
  }
  const result = await response.json().catch(() => undefined);
  const image = parseImage(result);
  const parsed = result as { id?: unknown };
  logger.info({ event: 'image_generated', model: settings.model, ms: Date.now() - started, bytes: Buffer.from(image.data, 'base64').length, aspectRatio, imageSize }, 'Generated an image');
  return {
    data: Buffer.from(image.data, 'base64'),
    mimeType: image.mimeType,
    model: settings.model,
    aspectRatio,
    imageSize,
    interactionId: typeof parsed.id === 'string' ? parsed.id : '',
  };
}

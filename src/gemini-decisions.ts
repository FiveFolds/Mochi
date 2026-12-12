import { providerFetch } from './provider-settings.js';
import { errorDetail, logger } from './logger.js';

/**
 * Client for Google's non-generative Gemini Decisions API (`gemini-decision-1` on `v1beta/decisions`).
 * Evaluates closed-set binary (`noul`) questions over text + multimodal images in one fast forward pass
 * (~150-250ms, zero output tokens), returning calibrated probabilities and confidence scores.
 * Always fails open (`undefined`) on any network, config, or schema error so callers fall back cleanly.
 */
export interface GeminiDecisionsSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

export interface DecisionImage {
  mediaType: string;
  data: string; // raw base64 (no data: prefix)
}

export interface NoulQuestion {
  instructions: string;
}

export interface NoulAnswer {
  noul: number;
  confidence: number;
}

export interface DecisionsResponse {
  answers: Record<string, NoulAnswer>;
  inputTokens: number;
  ms: number;
}

const DEFAULT_BASE = 'https://generativelanguage.googleapis.com';
const DEFAULT_MODEL = 'gemini-decision-1';
const DEFAULT_TIMEOUT_MS = 8000;

export function geminiDecisionsSettings(env: NodeJS.ProcessEnv = process.env): GeminiDecisionsSettings | undefined {
  const toggle = env.GEMINI_DECISIONS_ENABLED?.trim().toLowerCase();
  if (toggle === 'false' || toggle === 'off' || toggle === '0') return undefined;
  const apiKey = (
    env.GEMINI_DECISIONS_API_KEY
    || env.GEMINI_API_KEY
    || env.GEMINI_VIDEO_KEY
    || env.GEMINI_LIVE_API_KEY
    || ''
  ).trim();
  if (!apiKey || /[\r\n]/.test(apiKey)) return undefined;
  const rawBase = (env.GEMINI_DECISIONS_BASE_URL || env.GEMINI_VIDEO_BASE_URL || DEFAULT_BASE).trim().replace(/\/$/, '');
  let url: URL;
  try { url = new URL(rawBase); } catch { return undefined; }
  const isLoopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if ((url.protocol !== 'https:' && !(isLoopback && env.GEMINI_DECISIONS_BASE_URL)) || url.username || url.password || url.search || url.hash) return undefined;
  const model = (env.GEMINI_DECISIONS_MODEL || DEFAULT_MODEL).trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model)) return undefined;
  const parsedTimeout = Number(env.GEMINI_DECISIONS_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout >= 1000 && parsedTimeout <= 30000
    ? Math.round(parsedTimeout)
    : DEFAULT_TIMEOUT_MS;
  return { baseUrl: url.origin, apiKey, model, timeoutMs };
}

function parseNoulAnswers(raw: unknown, expectedKeys: readonly string[]): Record<string, NoulAnswer> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const answersObj = (raw as { answers?: unknown }).answers;
  if (!answersObj || typeof answersObj !== 'object' || Array.isArray(answersObj)) return undefined;
  const out: Record<string, NoulAnswer> = {};
  for (const key of expectedKeys) {
    const entry = (answersObj as Record<string, unknown>)[key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
    const noul = (entry as { noul?: unknown }).noul;
    const confidence = (entry as { confidence?: unknown }).confidence;
    if (typeof noul !== 'number' || !Number.isFinite(noul) || noul < 0 || noul > 1) return undefined;
    const conf = typeof confidence === 'number' && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1
      ? confidence
      : Math.abs(noul - 0.5) * 2;
    out[key] = { noul, confidence: conf };
  }
  return out;
}

export async function decideNoul(input: {
  purpose: string;
  text: string;
  images?: readonly DecisionImage[];
  questions: Record<string, NoulQuestion>;
  timeoutMs?: number;
  signal?: AbortSignal;
  settings?: GeminiDecisionsSettings;
  fetchImpl?: typeof fetch;
}): Promise<DecisionsResponse | undefined> {
  const settings = input.settings ?? geminiDecisionsSettings();
  if (!settings) return undefined;
  const keys = Object.keys(input.questions);
  if (!keys.length) return undefined;

  const questions: Record<string, { type: 'noul'; instructions: string }> = {};
  for (const key of keys) {
    questions[key] = { type: 'noul', instructions: input.questions[key]!.instructions };
  }
  const images = (input.images ?? []).filter(img => Boolean(img.data && img.mediaType));
  const payloadInput = images.length
    ? [
        { type: 'text', text: input.text },
        ...images.map(img => ({
          type: 'image',
          data: img.data,
          mime_type: img.mediaType,
        })),
      ]
    : input.text;

  const started = Date.now();
  const timeout = Math.min(30000, Math.max(1000, input.timeoutMs ?? settings.timeoutMs));
  const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
  const send = input.fetchImpl ?? providerFetch;

  try {
    const res = await send(`${settings.baseUrl}/v1beta/decisions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': settings.apiKey,
      },
      body: JSON.stringify({
        model: settings.model,
        input: payloadInput,
        questions,
      }),
      signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      logger.warn({ event: 'gemini_decision_http_error', purpose: input.purpose, status: res.status, detail: detail.slice(0, 160) }, 'Gemini Decisions API returned non-OK status; falling back');
      return undefined;
    }
    const json = await res.json();
    const answers = parseNoulAnswers(json, keys);
    if (!answers) {
      logger.warn({ event: 'gemini_decision_unreadable', purpose: input.purpose }, 'Gemini Decisions API answer unreadable; falling back');
      return undefined;
    }
    const usage = (json as { usageMetadata?: { totalInputTokens?: unknown }; usage?: { total_input_tokens?: unknown } });
    const rawTokens = usage.usageMetadata?.totalInputTokens ?? usage.usage?.total_input_tokens;
    const inputTokens = typeof rawTokens === 'number' && Number.isFinite(rawTokens) ? rawTokens : 0;
    const ms = Date.now() - started;
    logger.info({ event: 'gemini_decision', purpose: input.purpose, model: settings.model, questions: keys.length, images: images.length, inputTokens, ms }, 'Gemini Decisions evaluated');
    return { answers, inputTokens, ms };
  } catch (error) {
    if (input.signal?.aborted) throw error;
    logger.warn({ event: 'gemini_decision_failed', purpose: input.purpose, ...errorDetail(error) }, 'Gemini Decisions call failed; falling back');
    return undefined;
  }
}

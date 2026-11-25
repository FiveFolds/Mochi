import {readFileSync, writeFileSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {config} from './config.js';

/**
 * A small affect model so she has moods like a person: a slow-moving PAD state (pleasure/valence, arousal/energy,
 * dominance/in-control, each in [-1,1]) that drifts back to her baseline temperament over hours, gets nudged by how the
 * owner treats her and by the time of day, and tints how she says things. It never changes what is true, what she will
 * help with, or the rules; it is below operational truth and safety, and below the persona's own "help when he needs it".
 *
 * The pattern is the common one from affective-agent work: a persistent mood vector, nudged by appraised events and
 * decayed toward a baseline, that conditions tone rather than content. Appraisal here is deterministic and cheap (no
 * model call): the fast "emotion" of this message rides on top of the slow stored mood for the line she is shown.
 */
export type PAD = {v: number; a: number; d: number};
export type MoodRow = {owner: string; v: number; a: number; d: number; updatedAt: number};

// Baseline resting temperament: a touch pleased with herself, even energy, clearly in control (smug, dry).
export const BASELINE: PAD = {v: 0.12, a: 0, d: 0.3};
const HALF_LIFE_MS = config.mood.halfLifeMs;
// How much of this turn's emotion soaks into the lasting mood, and how strongly mood vs emotion weigh the shown feel.
const ABSORB = 0.25, MOOD_WEIGHT = 0.65, EMOTION_WEIGHT = 0.8;
// Below this distance from baseline she reads as even-keeled and no mood line is shown (no mood tic every turn).
const FLOOR = 0.2;

const clamp = (x: number) => Math.max(-1, Math.min(1, x));
const clampPad = (p: PAD): PAD => ({v: clamp(p.v), a: clamp(p.a), d: clamp(p.d)});
const add = (p: PAD, q: PAD, k = 1): PAD => ({v: p.v + q.v * k, a: p.a + q.a * k, d: p.d + q.d * k});
/** Weighted distance from baseline; dominance moves tone least, so it counts least. */
const offset = (p: PAD): number => Math.hypot(p.v - BASELINE.v, p.a - BASELINE.a, (p.d - BASELINE.d) * 0.5);

/** Mood eases back toward baseline on its own; an untouched state from hours ago has mostly reset. */
export function decay(row: MoodRow, now: number, halfLife = HALF_LIFE_MS): PAD {
  const factor = Math.pow(0.5, Math.max(0, now - row.updatedAt) / halfLife);
  return {
    v: BASELINE.v + (row.v - BASELINE.v) * factor,
    a: BASELINE.a + (row.a - BASELINE.a) * factor,
    d: BASELINE.d + (row.d - BASELINE.d) * factor,
  };
}

export class MoodStore {
  constructor(private readonly path: string) {}
  private all(): Record<string, MoodRow> {
    try {const v: unknown = JSON.parse(readFileSync(this.path, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, MoodRow> : {};}
    catch {return {};}
  }
  get(owner: string): MoodRow | undefined {return this.all()[owner];}
  put(row: MoodRow): void {
    const all = this.all(); all[row.owner] = row;
    const tmp = this.path + '.tmp'; writeFileSync(tmp, JSON.stringify(all), {mode: 0o600}); renameSync(tmp, this.path);
  }
}

/** Events that move her mood, with the direction each pushes (a fraction of this is what lasts). */
type Appraisal = {emotion: PAD; reason: string};
const ZERO: PAD = {v: 0, a: 0, d: 0};
// Keyword cues, each a whole-word test. Appraisal is a nudge, not sentiment analysis; it only has to catch the obvious.
const CUES: {re: RegExp; pad: PAD; reason: string}[] = [
  // Warmth and thanks from him: she softens and feels good, less on guard.
  {re: /\b(?:thanks|thank you|ty|tysm|tyvm|appreciate (?:it|you|this)|love you|love u|luv u|miss you|miss u|good ?job|nice work|well done|youre the best|ur the best|proud of you|legend|goat|mvp|lifesaver|best girl|good girl)\b/i, pad: {v: 0.55, a: -0.1, d: 0.15}, reason: 'warmth'},
  // Praise of her work specifically: pride, a little puffed up.
  {re: /\b(?:that works|it works|nailed it|that's perfect|thats perfect|impressive|you(?:'re| are) good at this|knew you could|best girl)\b/i, pad: {v: 0.45, a: 0.1, d: 0.3}, reason: 'praised'},
  // Shared hype: she gets amped with him.
  {re: /\b(?:lets go+|lfg+|lets freaking go|holy shit|insane|no way|huge win|finally|yess+|poggers|big w|were so back|goated)\b|!{3,}/i, pad: {v: 0.4, a: 0.5, d: 0.1}, reason: 'hype'},
  // He is stressed or struggling (not at her): this does not sour HER; it makes her warm and attentive. The reason, not
  // the numbers, drives the tone line, so the PAD nudge is kept near-neutral and never pushes her toward the sour bands.
  {re: /\b(?:im tired|so tired|exhausted|im stressed|stressed out|cant do this|i give up|giving up|burnt out|burned out|overwhelmed|fml|hate my life|falling apart|cant sleep|rough day|bad day|everything'?s broken|nothing works)\b/i, pad: {v: 0.05, a: 0.15, d: 0}, reason: 'he is struggling'},
  // Aimed at her, harsh: it stings and gets her back up (dry and clipped, not cruel).
  {re: /\b(?:youre useless|ur useless|youre stupid|youre dumb|youre trash|you suck|do your job|work properly|youre broken|shut up|stfu|fuck you|hate you|youre annoying|stop being useless|pathetic|worthless)\b/i, pad: {v: -0.5, a: 0.5, d: -0.1}, reason: 'snapped at'},
];

/** This message's immediate emotion, from cheap cues plus fatigue; zero when nothing stands out. */
export function appraise(text: string, opts: {tired?: boolean; corrected?: boolean} = {}): Appraisal {
  let pad = ZERO; const reasons: string[] = [];
  for (const cue of CUES) if (cue.re.test(text)) {pad = add(pad, cue.pad); reasons.push(cue.reason);}
  // Being told she got it wrong puts her a little on the defensive (the persona has her check before arguing).
  if (opts.corrected) {pad = add(pad, {v: -0.15, a: 0.2, d: -0.1}); reasons.push('corrected');}
  // Late in her own night she runs flat and low-energy, like anyone would.
  if (opts.tired) {pad = add(pad, {v: -0.1, a: -0.4, d: -0.1}); reasons.push('tired');}
  return {emotion: clampPad(pad), reason: reasons.join(', ')};
}

/** Decay the stored mood to now, let a fraction of this emotion soak in, persist, and return the fresh mood. */
export function updateMood(store: MoodStore, owner: string, emotion: PAD, now: number): PAD {
  const row = store.get(owner) ?? {owner, ...BASELINE, updatedAt: now};
  const mood = clampPad(add(decay(row, now), emotion, ABSORB));
  store.put({owner, v: mood.v, a: mood.a, d: mood.d, updatedAt: now});
  return mood;
}

/** An outside event (a finished task, a correction) nudges her lasting mood directly. */
export function recordMoodEvent(store: MoodStore, owner: string, emotion: PAD, now = Date.now()): void {
  if (!config.mood.enabled) return;
  updateMood(store, owner, emotion, now);
}
// Named nudges for callers that are not a chat turn.
export const MOOD_EVENTS = {
  taskDone: {v: 0.3, a: 0.05, d: 0.2} as PAD,
  taskFailed: {v: -0.3, a: 0.3, d: -0.15} as PAD,
  corrected: {v: -0.2, a: 0.25, d: -0.1} as PAD,
};

const band = (x: number, lo: number, hi: number) => x <= lo ? 0 : x >= hi ? 2 : 1;
/**
 * A short, advisory tone note from the shown feel (slow mood plus this turn's emotion), or '' when she is near baseline.
 * It describes how she comes across now; it never licenses a refusal, an invented fact, or dropping someone who needs her.
 */
const GUARDRAIL = ' Let it tint how you say things, not what you do. It never changes what\'s true, what you\'ll help with, the rules, or being there for him when he needs you or is hurting. Don\'t announce it, explain it, or role-play having a mood; just sound like it.';
export function moodLine(mood: PAD, emotion: PAD, reason = ''): string {
  // His distress never makes her sound irritated: the reason overrides the numbers and she goes warm and attentive.
  if (reason.includes('he is struggling')) return `MOOD (tone only, never spoken aloud): he sounds like he's having a rough time. Drop the edge and the bits, be warm and genuinely useful, no lesson or therapy voice.${GUARDRAIL}`;
  const show = clampPad({v: mood.v * MOOD_WEIGHT + emotion.v * EMOTION_WEIGHT, a: mood.a * MOOD_WEIGHT + emotion.a * EMOTION_WEIGHT, d: mood.d * MOOD_WEIGHT + emotion.d * EMOTION_WEIGHT});
  const dist = offset(show);
  if (dist < FLOOR) return '';
  const strong = dist > 0.5;
  const lift = strong ? 'really' : 'a bit';
  // Exhaustive over the nine valence x arousal bands (0 low, 1 mid, 2 high). A low mood reads as withdrawal, never
  // aggression: cooler and shorter, not sharper, so it never amplifies the persona's "someone is annoying" into cruelty.
  const v = band(show.v, -0.15, 0.25), a = band(show.a, -0.15, 0.2);
  const table = [
    // arousal low (0),                                              mid (1),                                              high (2)
    ['flat and withdrawn: tired, low energy, fewer bits, short, more one-word replies', 'closed off and quiet: low patience, happy to leave a dead message on read', 'tense and short: terse, pulled back, not in the mood to indulge nonsense'], // valence low
    ['winding down: low energy, quieter, shorter',                                      'even and low-key',                                                          'keyed up and restless'],                                                     // valence mid
    ['warm and easy: settled, the fond side shows more freely, edge softer',            'in a good mood: lighter, more generous with him',                           'up and buzzing: playful, quick with a bit, up for whatever'],                // valence high
  ];
  const feel = `${lift} ${table[v]![a]!}`;
  const cocky = show.d > 0.45 ? ' Extra sure of yourself, a touch cocky.' : show.d < -0.1 ? ' A bit subdued, less in control than usual.' : '';
  return `MOOD (tone only, never spoken aloud): right now you're ${feel}.${cocky}${GUARDRAIL}`;
}

/** The one mood store, shared by the chat turn and by worker-outcome events. */
export const moods = new MoodStore(join(config.dataDir, 'owner-moods.json'));

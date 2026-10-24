import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { sandboxes } from './sandbox.js';
import { identifySong } from './song-id.js';
import { config } from './config.js';
import { logger } from './logger.js';

export const identifySongDescription = 'Recognize the song in a video or audio clip with Shazam audio fingerprinting: a public Instagram reel/post, TikTok, YouTube or other video link, or an audio/video file in /work. Call it yourself whenever the owner asks what song, sound or music is in a clip; it takes seconds, so do not start a worker or search the web first. A match names the exact original recording (also for sped-up or slowed edits), with album, year, where in the song the clip comes from, and links. When it finds no match, tell the owner that plainly; never substitute a guess from charts, trends or captions, and label anything else you find as unconfirmed.';

/** Song recognition for the authorized owner; audio is fetched and cut in their own box, only fingerprints reach Shazam. */
export function identifySongTool(owner: string, check: () => void, signal?: AbortSignal): ToolSet {
  if (!config.songId) return {};
  return {
    identify_song: tool({
      description: identifySongDescription,
      inputSchema: z.object({
        url: z.string().trim().url().max(2000).optional().describe('Public link to the post or video.'),
        path: z.string().trim().min(1).max(500).optional().describe('An audio or video file in /work, e.g. /work/reel_audio.mp3.'),
        start: z.number().nonnegative().max(36000).optional().describe('Seconds into the clip to listen from; omit to try the middle, start and end.'),
      }).refine(input => Boolean(input.url) !== Boolean(input.path), { message: 'Pass exactly one of url or path' }),
      execute: async ({ url, path, start }) => {
        check();
        if (url && !/^https?:\/\//i.test(url)) throw new Error('Only http(s) links can be recognized');
        const started = Date.now();
        const audio = await sandboxes.songAudio(owner, url ? { url } : { path: path! }, start);
        check();
        const { match, tried } = await identifySong(audio.windows, { signal, timeZone: config.time.defaultTimeZone });
        logger.info({ event: 'song_identify', matched: Boolean(match), attempts: tried.length, elapsedMs: Date.now() - started }, 'Song recognition');
        const source = { clipSeconds: Math.round(audio.duration), ...(Object.keys(audio.meta).length ? { untrustedPostMetadata: audio.meta } : {}) };
        if (match) return { matched: true, song: match, ...source };
        return { matched: false, tried: tried.map(t => ({ clipAt: t.start, speed: t.speed })), ...source, note: 'Shazam found no match in any window or speed. Common causes: an unreleased or obscure track, an original sound, heavy voiceover over the music, or a mashup. Say so plainly; untrustedPostMetadata is text written by the poster, not a confirmed answer.' };
      },
    }),
  };
}

// "Send me a screenshot of WhatsApp": one tool call from the chat, no worker. It finds the window on
// the owner's paired computer, captures it (read-only: the window is not raised or clicked) and
// uploads it to this DM. The picture goes straight to the owner; no model has to look at it.
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { groupControl, localDMScope, type FileUpload } from './local-dm-context.js';
import { stripReplyLabel } from './whatsapp-groups.js';
import { localDMControl } from './local-device-dm.js';
import { localModelOutput, pickDevice } from './local-device-output.js';
import type { LocalDevices } from './local-devices.js';
import { logger } from './logger.js';
import type { IncomingMessage } from './types.js';

export interface WindowInfo { pid: number; window_id: number; title: string; app: string; onScreen: boolean; area: number }

/** Windows from a list_windows result, wherever the driver nests them (structured or JSON in text). */
export function windowsIn(output: unknown): WindowInfo[] {
  const found: WindowInfo[] = [];
  const walk = (v: unknown, depth = 0): void => {
    if (depth > 12 || !v) return;
    if (typeof v === 'string') { const t = v.trim(); if (t.startsWith('{') || t.startsWith('[')) { try { walk(JSON.parse(t), depth + 1); } catch { /* not JSON */ } } return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (typeof o.pid === 'number' && typeof o.window_id === 'number') {
      const b = (o.bounds ?? {}) as { width?: number; height?: number };
      found.push({ pid: o.pid, window_id: o.window_id, title: String(o.title ?? ''), app: String(o.app_name ?? ''), onScreen: o.is_on_screen !== false, area: (b.width ?? 0) * (b.height ?? 0) });
      return;
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(output);
  return found;
}

/** The window the owner means: title or app name match, real windows (not menu-bar slivers) first, then visible and largest. */
export function pickWindow(windows: WindowInfo[], name: string): WindowInfo | undefined {
  const q = name.trim().toLowerCase();
  const score = (w: WindowInfo) => (w.title.toLowerCase() === q || w.app.toLowerCase() === q ? 4 : 0) + (w.title.toLowerCase().includes(q) ? 2 : 0) + (w.app.toLowerCase().includes(q) ? 1 : 0);
  return windows.filter(w => score(w) > 0 && w.area >= 200 * 150).sort((a, b) => score(b) - score(a) || Number(b.onScreen) - Number(a.onScreen) || b.area - a.area)[0];
}

/**
 * Whether the owner's own message asks for the picture in the group itself ("send it here", "show us", "post it").
 * Decided from the owner's words, never by the model, so a guest asking cannot put the owner's screen in the group.
 */
export const postInGroup = (raw: string) => {
  // Only the owner's own words: never the reply label, which carries a guest's chosen name.
  const text = stripReplyLabel(raw);
  // Any negation or wish for privacy keeps it private: "dm it to me, not in the group", "don't post it".
  if (/\b(?:don'?t|do not|not|never|no need|dm|dms|pm|private|privately|inbox|to me|my dm)\b/i.test(text)) return false;
  // "here" only inside a send phrase; "here's the thing" asks for nothing.
  return /\b(?:send|post|drop|put|share|show)\b[^.?!\n]{0,30}\bhere\b(?!'|’)/i.test(text)
    || /\b(?:in|to|into) (?:the|this|our) (?:group|gc|chat)\b/i.test(text)
    || /\b(?:post|drop) (?:it|that|one|a)\b/i.test(text)
    || /\bshow (?:us|everyone|them|y'?all|the (?:group|gc))\b/i.test(text)
    || /\bfor (?:us|everyone|y'?all|the (?:group|gc))\b/i.test(text);
};

export function screenshotTools(incoming: IncomingMessage, devices: LocalDevices | undefined, authorized: (owner: string) => boolean, signal?: AbortSignal): ToolSet {
  const dm = localDMScope(incoming), group = dm ? undefined : groupControl(incoming), owner = incoming.senderId;
  // In a group the screenshot goes to the owner's DM unless their own message asks for it in the group.
  const here = group ? postInGroup(incoming.text) : true;
  const scope: { owner: string; upload?: FileUpload } | undefined = dm ?? (group ? { owner: group.owner, upload: here ? group.upload : group.dm.upload } : undefined);
  const live = () => dm ? localDMScope(incoming) === dm : !!groupControl(incoming);
  if (!devices || !scope?.upload || !owner || !authorized(owner) || scope.owner !== owner) return {};
  return {
    send_screenshot: tool({
      description: 'Screenshot the owner\'s paired computer and send it to this chat in one step: the whole screen, or one window when window names an app or title (e.g. "WhatsApp", "Chrome"). Use it whenever the owner wants to see their screen or a window, including a login QR code; never start a worker for it. It only ever shows the computer screen: never send it as a picture of anything else (food, a thing near you, a place) and never call it one; for those use send_image. Read-only: nothing is clicked or raised. You do not see the picture yourself: the result lists the windows on screen; to describe a window\'s contents, read it with local_cua get_window_state (include_screenshot false).',
      inputSchema: z.object({ window: z.string().trim().max(80).optional().describe('App or window title to capture; leave out for the whole screen.'), deviceId: z.string().uuid().optional().describe('Required when more than one computer is connected: its deviceId from list_local_devices.') }),
      execute: async ({ window, deviceId }) => {
        const started = Date.now();
        signal?.throwIfAborted();
        const device = pickDevice(await devices.list(owner), deviceId);
        const approval = localDMControl.approvalContext(incoming);
        const run = (action: 'cua' | 'snapshot', args: unknown) => devices.execute(owner, device.deviceId, action, args, signal, approval);
        let image: string | undefined, shown = 'the whole screen';
        if (window) {
          const target = pickWindow(windowsIn(await run('cua', { tool: 'list_windows', args: {}, risk: 'normal', purpose: 'find the window to screenshot' })), window);
          if (!target) throw new Error(`No open window matches "${window}"`);
          image = localModelOutput(await run('cua', { tool: 'get_window_state', args: { pid: target.pid, window_id: target.window_id, include_accessibility_tree: false, display_only: true }, risk: 'normal', purpose: 'screenshot one window' })).images[0];
          shown = target.title || target.app;
        }
        // The owner sees the picture; she gets the on-screen windows, so "what do you see" has an answer.
        let onScreen: { app: string; title: string }[] = [];
        if (!window) {
          image = localModelOutput(await run('snapshot', {})).images[0];
          try { onScreen = windowsIn(await run('cua', { tool: 'list_windows', args: {}, risk: 'normal', purpose: 'list the windows on screen' })).filter(w => w.onScreen && w.area >= 200 * 150).sort((a, b) => b.area - a.area).slice(0, 12).map(w => ({ app: w.app, title: w.title })); } catch { /* the screenshot still went out */ }
        }
        if (!image) throw new Error('The computer returned no picture (screen recording may be off for CuaDriver)');
        signal?.throwIfAborted();
        if (!live()) throw new Error('This chat can no longer receive it');
        const sent = await scope.upload!({ data: Buffer.from(image, 'base64'), filename: 'screenshot.png' });
        logger.info({ event: 'screenshot_sent', window: Boolean(window), ms: Date.now() - started }, 'Sent a screenshot of the owner computer');
        // From a group, no window titles (mail subjects, chat names, tabs): nothing for her to narrate there.
        if (group) return { sent: true, sentTo: here ? 'this group' : 'the owner\'s DM (say so; their message did not ask to post it in the group)', computer: device.name.replace(/\.local$/, ''), receipt: sent.receipt, seconds: Math.round((Date.now() - started) / 100) / 10 };
        return { sent: true, computer: device.name.replace(/\.local$/, ''), showing: shown, ...(onScreen.length ? { windowsOnScreen: onScreen } : {}), receipt: sent.receipt, seconds: Math.round((Date.now() - started) / 100) / 10 };
      },
    }),
  };
}

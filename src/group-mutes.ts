import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { config } from './config.js';
import { chatKey, type IncomingMessage } from './types.js';

// "ok i'm muting you" in a group meant nothing: she kept answering him (Nov 8). A mute is real: until it ends, that
// person's messages in that group are only kept as context and never start a turn. The owner and anyone listed in
// GROUP_MUTE_PROTECTED can never be muted.

type Mute = { until: number; label: string };
const MAX_MINUTES = 7 * 24 * 60;

/** Normalize one GROUP_MUTE_PROTECTED entry to the canonical senderId(s) it protects (never matches display names or '*'). */
export function expandMuteProtectedEntry(raw: string): string[] {
  const s = raw.trim().toLowerCase();
  if (!s || s === '*') return [];
  if (s.startsWith('discord-guest:') || s.startsWith('wa-guest:')) return [s];
  if (/^\+[1-9][0-9]{7,14}$/.test(s)) return [`wa-guest:${s.slice(1)}@s.whatsapp.net`];
  if (/^[0-9]+@(?:s\.whatsapp\.net|lid)$/.test(s)) return [`wa-guest:${s}`];
  if (/^[0-9]{17,20}$/.test(s)) return [`discord-guest:${s}`, s];
  return [s];
}

/** Whether a senderId is on the mute-protected list. */
export function isMuteProtected(senderId: string | undefined, entries: Iterable<string>): boolean {
  if (!senderId) return false;
  const target = senderId.trim().toLowerCase();
  if (!target) return false;
  for (const entry of entries) {
    if (expandMuteProtectedEntry(entry).includes(target)) return true;
  }
  return false;
}

export class GroupMutes {
  private senders = new Map<string, Map<string, string>>();
  constructor(
    private readonly path: string,
    private readonly now = () => Date.now(),
    private readonly protectedEntries: () => Iterable<string> = () => config.groupMuteProtected,
  ) {}
  isProtected(senderId?: string): boolean {
    return isMuteProtected(senderId, this.protectedEntries());
  }
  private all(): Record<string, Mute> {
    try { const value: unknown = JSON.parse(readFileSync(this.path, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, Mute> : {}; } catch { return {}; }
  }
  private save(all: Record<string, Mute>): void {
    const now = this.now();
    for (const [key, mute] of Object.entries(all)) if (!(mute.until > now)) delete all[key];
    const tmp = this.path + '.tmp'; writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 }); renameSync(tmp, this.path);
  }
  /** Who has spoken in this group lately, by label, so "mute <name>" can find them. */
  noteSender(message: IncomingMessage): void {
    if (!message.isGroup || !message.senderId) return;
    const chat = chatKey(message), seen = this.senders.get(chat) ?? new Map<string, string>();
    seen.delete(message.senderId); seen.set(message.senderId, message.sender);
    while (seen.size > 50) seen.delete(seen.keys().next().value!);
    this.senders.set(chat, seen);
    while (this.senders.size > 200) this.senders.delete(this.senders.keys().next().value!);
  }
  muted(message: IncomingMessage): boolean {
    if (!message.isGroup || !message.senderId || message.authenticatedOwner === true || this.isProtected(message.senderId)) return false;
    return (this.all()[`${chatKey(message)}|${message.senderId}`]?.until ?? 0) > this.now();
  }
  mute(chat: string, senderId: string, label: string, minutes: number): number {
    if (this.isProtected(senderId)) return 0;
    const until = this.now() + Math.min(MAX_MINUTES, Math.max(1, Math.round(minutes))) * 60000, all = this.all();
    all[`${chat}|${senderId}`] = { until, label: label.slice(0, 60) }; this.save(all);
    return until;
  }
  unmute(chat: string, who?: string): string[] {
    const all = this.all(), q = who?.trim().toLowerCase(), freed: string[] = [];
    for (const [key, mute] of Object.entries(all)) {
      if (!key.startsWith(chat + '|') || (q && !mute.label.toLowerCase().includes(q))) continue;
      freed.push(mute.label); delete all[key];
    }
    this.save(all);
    return freed;
  }
  list(chat: string): { who: string; minutesLeft: number }[] {
    const now = this.now();
    return Object.entries(this.all()).filter(([key, mute]) => key.startsWith(chat + '|') && mute.until > now).map(([, mute]) => ({ who: mute.label, minutesLeft: Math.ceil((mute.until - now) / 60000) }));
  }
  /** A guest in this group whose label matches `who`: the only match, never the owner. */
  find(chat: string, who: string): { id: string; label: string }[] {
    const q = who.trim().toLowerCase().replace(/\s*\(guest\)$/, '');
    return [...(this.senders.get(chat) ?? [])].filter(([, label]) => label !== 'owner' && label.toLowerCase().replace(/\s*\(guest\)$/, '').includes(q)).map(([id, label]) => ({ id, label }));
  }
}

let shared: GroupMutes | undefined;
export const groupMutes = () => shared ??= new GroupMutes(join(config.dataDir, 'group-mutes.json'));

/** In a group: mute someone she says she is ignoring; the owner can also have her unmute them. */
export function muteTools(incoming: IncomingMessage, mutes: GroupMutes = groupMutes()): ToolSet {
  if (!incoming.isGroup) return {};
  const chat = chatKey(incoming), owner = incoming.authenticatedOwner === true;
  const tools: ToolSet = {
    mute_person: tool({
      description: 'Actually ignore someone in this group for a while: until it ends you do not get their messages at all. Call it in the same turn whenever you tell someone you are muting, ignoring or blocking them, or done talking to them; saying so without this does nothing. Leave who out for the person who sent the current message; never the owner or protected people.',
      inputSchema: z.object({
        who: z.string().trim().min(1).max(60).optional().describe('Their name as shown in this chat, when it is not the sender of the current message.'),
        minutes: z.number().int().min(5).max(MAX_MINUTES).default(60).describe('How long: 60 for a while, 1440 for a day.'),
      }),
      execute: async ({ who, minutes }) => {
        let target: { id: string; label: string } | undefined;
        if (!who) {
          if (owner || !incoming.senderId) return { muted: false, reason: 'The owner cannot be muted.' };
          if (mutes.isProtected(incoming.senderId)) return { muted: false, reason: `${incoming.sender} is protected and cannot be muted.` };
          target = { id: incoming.senderId, label: incoming.sender };
        } else {
          const found = mutes.find(chat, who);
          if (found.length !== 1) return { muted: false, reason: found.length ? `Several people match: ${found.map(f => f.label).join(', ')}` : 'Nobody by that name has spoken here lately (and the owner cannot be muted).' };
          target = found[0]!;
          if (mutes.isProtected(target.id)) return { muted: false, reason: `${target.label} is protected and cannot be muted.` };
        }
        const until = mutes.mute(chat, target.id, target.label, minutes);
        return { muted: true, who: target.label, until: new Date(until).toISOString() };
      },
    }),
  };
  if (owner) tools.unmute_person = tool({
    description: 'The owner wants you to stop ignoring someone in this group: unmute them by name, or everyone you muted here when who is left out.',
    inputSchema: z.object({ who: z.string().trim().min(1).max(60).optional() }),
    execute: async ({ who }) => ({ unmuted: mutes.unmute(chat, who), stillMuted: mutes.list(chat) }),
  });
  return tools;
}

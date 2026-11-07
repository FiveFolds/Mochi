import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';

// WhatsApp groups and Discord group DMs or channels she takes part in. A group is hers only once an owner sends /join in
// it; /leave ends that. Nothing in a group that was never joined reaches her, and everything else about groups (who may
// use tools, what she may say) builds on these lists.

export const GROUP_JID = /^[0-9]+(?:-[0-9]+)?@g[.]us$/;
/** A Discord group DM or server channel, as her chat id. */
export const DISCORD_GROUP = /^channel:[0-9]{17,20}$/;
type Entry = { enabledBy: string; at: number };

/** Chats an owner joined her to, kept in a small private JSON file. */
export class GroupStore {
  constructor(private readonly path: string, private readonly pattern: RegExp) {}
  private all(): Record<string, Entry> {
    try { const value: unknown = JSON.parse(readFileSync(this.path, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, Entry> : {}; } catch { return {}; }
  }
  private save(all: Record<string, Entry>): void { const tmp = this.path + '.tmp'; writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 }); renameSync(tmp, this.path); }
  has(id: string): boolean { return this.pattern.test(id) && Object.hasOwn(this.all(), id); }
  enable(id: string, owner: string, now = Date.now()): void { if (!this.pattern.test(id)) throw new Error('Not a group chat'); const all = this.all(); all[id] = { enabledBy: owner, at: now }; this.save(all); }
  disable(id: string): boolean { const all = this.all(); if (!Object.hasOwn(all, id)) return false; delete all[id]; this.save(all); return true; }
  list(): string[] { return Object.keys(this.all()); }
}
export class WhatsAppGroups extends GroupStore { constructor(path: string) { super(path, GROUP_JID); } }

let whatsapp: WhatsAppGroups | undefined, discord: GroupStore | undefined;
export const whatsappGroups = () => whatsapp ??= new WhatsAppGroups(join(config.dataDir, 'whatsapp-groups.json'));
export const discordGroups = () => discord ??= new GroupStore(join(config.dataDir, 'discord-groups.json'), DISCORD_GROUP);
/** A WhatsApp group chat she was asked to join. */
export const joinedGroup = (chat: string) => GROUP_JID.test(chat) && whatsappGroups().has(chat);
/** A Discord group DM or channel she was asked to join. */
export const joinedDiscordGroup = (chat: string) => DISCORD_GROUP.test(chat) && discordGroups().has(chat);
/** A group chat on a transport where she joins groups on an owner's /join: guests chat, only the owner gets work done. */
export const ownedGroup = (m: { transport: string; isGroup: boolean }) => m.isGroup && (m.transport === 'whatsapp' || m.transport === 'discord');
/** How long after her last group message a plain message may still be meant for her. */
export const FOLLOW_UP_MS = 3 * 60000;
/** Whether a message names her: her first name as a whole word, any case. */
export function namesHer(text: string, botName: string): boolean {
  const name = botName.split(/\s+/)[0]?.toLowerCase();
  return Boolean(name && new RegExp(`(^|[^\\p{L}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'iu').test(text));
}
/**
 * Who a group message replies to, kept on the message text (and so in history): without it every reply between two
 * friends read as if it were said to her (Nov 8). "you" is her; anyone else by the label their messages carry.
 */
export const replyLabel = (to: string) => `[replying to ${to.replace(/[\u0000-\u001f\[\]]/g, '').slice(0, 60)}] `;
export const stripReplyLabel = (text: string) => text.replace(/\[replying to [^\]\n]*\]\s*/g, '');

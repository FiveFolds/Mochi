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
  /** Which owner joined her to this chat, for owner-scoped reads of everything learned there. */
  ownerOf(id: string): string | undefined { return this.pattern.test(id) ? this.all()[id]?.enabledBy : undefined; }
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
/** How long after her last group message a plain message from an active partner may still be meant for her. */
export const FOLLOW_UP_MS = 3 * 60000;
/** How long after her last group message a bystander (not already in an exchange with her) can jump in unaddressed. */
export const BYSTANDER_FOLLOW_UP_MS = 45000;

/**
 * A line about her rather than to her: "she" with no "you". The owner explaining her to someone else ("she still retains
 * memories and notes on everyone tho") got her commentary on it (Nov 20). Naming or replying to her still reaches her.
 */
export const talksAboutHer = (text: string) => /\b(?:she|her|hers|she's|shes|herself)\b/i.test(text) && !/\b(?:you|u|ur|your|youre|you're)\b/i.test(text);

/** Whether a text names someone: their display name, or its first word when that is a real name (four letters or more). */
export function mentionsName(text: string, name: string): boolean {
  const full = name.trim(), first = full.split(/[^\p{L}\p{N}]+/u)[0] ?? '';
  return [full, first.length >= 4 ? first : ''].some(n => n.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}\\p{N}]|$)`, 'iu').test(text));
}

/**
 * Whether an unaddressed message is calling out another member of the group by name/nickname
 * (e.g. "what reasoning level is yours tray" -> talking to tray, not Nino).
 */
export function namesOtherMember(text: string, otherNames: readonly string[], botName: string): boolean {
  const clean = stripReplyLabel(text).trim();
  if (!clean) return false;
  const botFirst = botName.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return otherNames.some(raw => {
    const n = raw.trim();
    if (n.length < 3 || n.toLowerCase() === botFirst) return false;
    return mentionsName(clean, n);
  });
}

/** A plain group line with real substance (not a 1-2 word bystander filler like "dawg", "lol", "oh", "ok"). */
const BYSTANDER_FILLER = /^(?:oh+|ok(?:ay|k+)?|k+|lol+|lmao+|lmfao+|bruh+|bro+|dawg|fr+|nah+|yeah+|yep|yup|bet|fine|same|nice|true|real|word|rip|oof|nvm|brb|gtg|well|eh+|hm+|uh+|alr|aight|ight|wtf|wth|mb|np|ty|thx|gg|wp|deadass|crazy|wild|insane|valid|fair|facts|fax|cap|mood|based|goat|mid|cooked|gg|yup|nope)[.!?…]*$/i;
export function substantiveGroupFollowUp(text: string): boolean {
  const clean = stripReplyLabel(text).trim();
  if (!clean) return false;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 3) return true;
  if (/\?$/.test(clean) && /[\p{L}\p{N}]/u.test(clean)) return true;
  return words.length === 2 && !words.every(w => BYSTANDER_FILLER.test(w));
}

/** How long a past exchange partner is refreshed when she speaks again (e.g. a worker finishing 5-10 min later). */
const PARTNER_REFRESH_MS = 15 * 60000;

/**
 * Who a plain message right after hers can be from: someone in an exchange with her, someone her last message named,
 * or a bystander jumping into what she JUST said (within BYSTANDER_FOLLOW_UP_MS) with a substantive line.
 */
export class Exchanges {
  private said = new Map<string, { text: string; at: number }>();
  private partners = new Map<string, Map<string, number>>();
  spoke(chat: string, text: string, now = Date.now()): void {
    this.said.delete(chat); this.said.set(chat, { text, at: now }); while (this.said.size > 256) this.said.delete(this.said.keys().next().value!);
    const people = this.partners.get(chat);
    if (people) {
      for (const [who, at] of people) {
        if (now - at < PARTNER_REFRESH_MS) people.set(who, now);
        else people.delete(who);
      }
    }
  }
  joined(chat: string, author: string, now = Date.now()): void {
    const people = this.partners.get(chat) ?? new Map<string, number>();
    people.set(author, now); for (const [who, at] of people) if (now - at >= PARTNER_REFRESH_MS) people.delete(who);
    this.partners.delete(chat); this.partners.set(chat, people); while (this.partners.size > 256) this.partners.delete(this.partners.keys().next().value!);
  }
  continues(chat: string, author: string, names: string[], text = '', now = Date.now()): boolean {
    const at = this.partners.get(chat)?.get(author);
    const last = this.said.get(chat);
    const recentBystander = Boolean(last && now - last.at < BYSTANDER_FOLLOW_UP_MS && substantiveGroupFollowUp(text));
    return (at !== undefined && now - at < FOLLOW_UP_MS) || names.some(n => n && mentionsName(last?.text ?? '', n)) || recentBystander;
  }
}
/** Whether a message names her: her first name as a whole word, any case. */
export function namesHer(text: string, botName: string): boolean {
  const name = botName.split(/\s+/)[0]?.toLowerCase();
  return Boolean(name && new RegExp(`(^|[^\\p{L}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'iu').test(text));
}
/**
 * When a message explicitly replies to or @mentions SOMEONE ELSE, mentioning her name in the middle ("what reasoning
 * are you using on nino?", "what are your thoughts on nino", "nino would do it") is talking ABOUT her, not TO her.
 * Only a vocative call-out ("nino do it", "hey nino ...", "..., nino") overrides toOthers.
 */
const THIRD_PERSON_AFTER_NAME = /^(?:would|is|was|has|had|does|did|says?|said|told|wants?|needs?|thinks?|knows?|likes?|loves?|hates?|looks?|seems?|runs?|uses?|makes?|gets?|got|went|came|just|still|never|always|actually|literally|really|probably|prolly|definitely|apparently|already|ain'?t|isn'?t|wasn'?t|doesn'?t|didn'?t|won'?t|can'?t|couldn'?t|shouldn'?t|wouldn'?t)\b/i;
export function addressesHerVocatively(text: string, botName: string): boolean {
  const name = botName.split(/\s+/)[0]?.trim();
  if (!name) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const clean = stripReplyLabel(text).replace(/<@!?\d+>/g, '').trim();
  const lead = new RegExp(`^(?:(?:hey|hi|yo|oi|ok|okay|alr|bro|bruh|wait|pls|please|um|uh|so|and|but)\\s+){0,2}${escaped}(?:$|[,!?.:]\\s*|\\s+(.*))`, 'iu').exec(clean);
  if (lead) {
    const rest = (lead[1] ?? '').trim();
    if (!rest || !THIRD_PERSON_AFTER_NAME.test(rest)) return true;
  }
  return new RegExp(`,\\s*${escaped}[?!.\\s]*$`, 'iu').test(clean);
}
/**
 * Who a group message replies to, kept on the message text (and so in history): without it every reply between two
 * friends read as if it were said to her (Nov 8). "you" is her; anyone else by the label their messages carry.
 */
export const replyLabel = (to: string) => `[replying to ${to.replace(/[\u0000-\u001f\[\]]/g, '').slice(0, 60)}] `;
export const stripReplyLabel = (text: string) => text.replace(/\[replying to [^\]\n]*\]\s*/g, '');

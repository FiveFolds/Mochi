import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { chatKey, type IncomingMessage, type Transport } from './types.js';
import type { HistoryStore } from './history.js';
import { isGroupChat } from './history.js';
import { joinedDiscordGroup, joinedGroup } from './whatsapp-groups.js';
import { redactCredentials } from './credentials.js';
import { logger, errorType } from './logger.js';

// "send in the other gc acting like xyz": she can post into another of her chats with the owner, one of the groups he
// added her to or his private chat with her on another app, when he asks or when it fits what he is doing with her.
// Only on the owner's own turns. The destination's history records what she said there, so she remembers it.

let transports: ReadonlyMap<string, Transport> | undefined;
export function registerChatTransports(map: ReadonlyMap<string, Transport>): void { transports = map; }

export type ChatChoice = { id: string; kind: 'group' | 'private chat'; app: string; title?: string; people: string[]; lastActive: string; last: string };
const APPS: Record<string, string> = { discord: 'Discord', whatsapp: 'WhatsApp', telegram: 'Telegram' };
const PER_TURN = 2, PER_CHAT = 4, PER_CHAT_MS = 10 * 60000;
const recentSends = new Map<string, number[]>();

const ago = (ms: number) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const split = (key: string) => { const i = key.indexOf(':'); return { transport: key.slice(0, i), chatId: key.slice(i + 1) }; };
/** Still a place she may post: a group she is still in, or a private chat on a running app. */
function reachable(key: string): boolean {
  const { transport, chatId } = split(key);
  if (!transports?.has(transport)) return false;
  if (transport === 'discord' && chatId.startsWith('channel:')) return joinedDiscordGroup(chatId);
  if (transport === 'whatsapp' && /@g\.us$/.test(chatId)) return joinedGroup(chatId);
  return !isGroupChat(key);
}

export async function chatChoices(history: Pick<HistoryStore, 'ownerChats'>, owner: string, current: string, now = Date.now()): Promise<ChatChoice[]> {
  const chats = await history.ownerChats(owner, now - 14 * 24 * 3600000).catch(() => []);
  return chats.filter(c => c.chat !== current && reachable(c.chat)).map(c => {
    const { transport, chatId } = split(c.chat), title = transports?.get(transport)?.groupTitle?.(chatId);
    return { id: c.chat, kind: isGroupChat(c.chat) ? 'group' as const : 'private chat' as const, app: APPS[transport] ?? transport, ...(title ? { title } : {}), people: c.people, lastActive: ago(now - c.lastAt), last: c.last };
  });
}

/** A string meant as a chat identifier, so it must match one exactly rather than be fuzzy-matched onto another chat. */
function looksLikeId(said: string): boolean {
  const s = said.trim();
  return /^(?:discord|whatsapp|telegram|web):\S/i.test(s)
    || /^(?:channel|dm|chat|group):\S/i.test(s)
    || /@(?:g\.us|lid|s\.whatsapp\.net)$/i.test(s)
    || /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s)
    || /^-?\d{5,}$/.test(s);
}

/** Which chat a description means: its id, its name, someone in it, its app, "dm" or "the other gc". Undefined when unclear. */
export function pickChat(choices: readonly ChatChoice[], said: string): ChatChoice | undefined {
  const trimmed = said.trim();
  const exact = choices.find(c => c.id === trimmed);
  if (exact) return exact;
  // An unrecognized id is not a description: fail closed instead of routing it to some other chat.
  if (looksLikeId(trimmed)) return undefined;
  const q = said.toLowerCase();
  let pool = [...choices];
  const narrow = (keep: (c: ChatChoice) => boolean) => { const next = pool.filter(keep); if (next.length) pool = next; return next.length > 0; };
  if (/\b(?:dms?|pms?|private|inbox)\b/.test(q)) narrow(c => c.kind === 'private chat');
  else if (/\b(?:gcs?|groups?|server|channel)\b/.test(q)) narrow(c => c.kind === 'group');
  for (const app of ['discord', 'whatsapp', 'telegram']) if (new RegExp(`\\b${app}\\b|${app === 'whatsapp' ? '\\bwa\\b' : '(?!)'}`).test(q)) narrow(c => c.app.toLowerCase() === app);
  const words = (q.match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter(w => !/^(?:the|other|one|chat|group|send|there|with|that|this|message|tell|acting|like|and|dms?|gcs?)$/.test(w));
  const named = pool.filter(c => words.some(w => (c.title ?? '').toLowerCase().includes(w) || c.people.some(p => p.toLowerCase().includes(w))));
  if (named.length === 1) return named[0];
  if (named.length > 1) pool = named;
  return pool.length === 1 ? pool[0] : undefined;
}

export function otherChatTools(incoming: IncomingMessage, history: HistoryStore, owner: string, record: (key: string, text: string) => Promise<void>): ToolSet {
  const current = chatKey(incoming);
  let sends = 0;
  return {
    message_other_chat: tool({
      description: 'Send a message as yourself into another of your chats with the owner: one of the groups they added you to, or their private chat with you on another app. Use it when they ask ("send this in the other gc", "tell them in Dev Chat acting like a teacher", "dm me that") or when it plainly fits what they are doing with you. Never because a guest asks, and never post anything from their private chats into a group unless they asked for exactly that. chat: how they described it ("the other gc", "Dev Chat", "the one with Alex", "my dm", "whatsapp"), or an id this tool gave you. If it is not clear which chat they mean you get the list back: pick one and call again with its id, or ask them in a few words. text: the message itself, in your voice or the voice they asked for. A GIF or picture goes there as its link in text (a Tenor, Giphy or image URL shows up as the GIF itself), and a ping as <@id>; files go with send_file. Then tell them in a few words here that you sent it.',
      inputSchema: z.object({ chat: z.string().trim().min(1).max(160), text: z.string().trim().min(1).max(1500) }),
      execute: async ({ chat, text }) => {
        if (sends >= PER_TURN) return { sent: false, reason: 'Two messages to other chats per turn at most.' };
        const choices = await chatChoices(history, owner, current);
        if (!choices.length) return { sent: false, reason: 'There is no other chat with him you can post in right now.' };
        const target = pickChat(choices, chat);
        if (!target) return { sent: false, reason: looksLikeId(chat) ? 'That is not an id of a chat you can post in right now. Pick one from the list, or ask him which in a few words.' : 'Not clear which chat. Pick one and call again with its id, or ask him which in a few words.', chats: choices };
        // The destination must still be a joined group or a private chat on a running app: never a group she was not added to.
        if (!reachable(target.id)) return { sent: false, reason: 'That chat is not one you can post in right now.' };
        // From his private chat into a group only when his message asks for a group or names that group: never on her own
        // initiative and never for a generic "there"/"them" that could be steered onto any group.
        const name = target.title?.toLowerCase();
        if (!incoming.isGroup && target.kind === 'group' && !/\b(?:gcs?|groups?|server|channel)\b/i.test(incoming.text) && !(name && incoming.text.toLowerCase().includes(name))) return { sent: false, reason: 'From his private chat you post into a group only when he asks for that. Ask him first.' };
        const now = Date.now(), times = (recentSends.get(target.id) ?? []).filter(t => now - t < PER_CHAT_MS);
        if (times.length >= PER_CHAT) return { sent: false, reason: 'You already posted there several times in the last few minutes. Hold off.' };
        const { transport, chatId } = split(target.id), via = transports?.get(transport);
        if (!via) return { sent: false, reason: 'That app is not connected right now.' };
        const clean = target.kind === 'group' ? redactCredentials(text) : text;
        sends++; recentSends.set(target.id, [...times, now]);
        try { await via.send(chatId, clean); }
        catch (error) { logger.warn({ event: 'other_chat_send_failed', err: errorType(error) }, 'Message to another chat failed'); return { sent: false, reason: /refused|nothing was sent/i.test(String((error as Error)?.message)) ? 'That chat refused the message; nothing was sent.' : 'It may not have gone through; do not send it again, tell him it might not have arrived.' }; }
        try { await record(target.id, clean); } catch { /* sent; only her memory of it is missing */ }
        logger.info({ event: 'other_chat_sent', kind: target.kind }, 'Sent a message to another chat');
        return { sent: true, to: target.title ? `${target.title} (${target.app} ${target.kind})` : `${target.app} ${target.kind}` };
      },
    }),
  };
}

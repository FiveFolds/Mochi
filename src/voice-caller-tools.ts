import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { config } from './config.js';
import { peopleStore, type Person } from './people.js';
import { discordGroups } from './whatsapp-groups.js';
import { addVoiceGuest, extraVoiceGuests } from './voice-guests.js';
import type { IncomingMessage } from './types.js';
import type { HistoryLine } from './history-storage.js';

export interface VoiceCallerCandidate { id: string; names: string[] }
type Line = Pick<HistoryLine, 'sender' | 'senderId'> | { sender?: string; senderId?: string };

const guestId = (value: string | undefined): string | undefined => {
  const match = /^discord-guest:([1-9][0-9]{16,19})$/.exec(value ?? '');
  return match?.[1];
};

/** Discord group members she knows, from people profiles and recent group lines, with their user IDs. */
export function knownVoiceCallers(people: readonly Pick<Person, 'id' | 'name' | 'nickname'>[], lines: Readonly<Record<string, readonly Line[]>> = {}): VoiceCallerCandidate[] {
  const found = new Map<string, Set<string>>();
  const add = (id: string, name: string | undefined) => {
    const clean = (name ?? '').replace(/\s*\(guest\)\s*$/i, '').trim();
    let names = found.get(id);
    if (!names) found.set(id, names = new Set());
    if (clean) names.add(clean);
  };
  for (const person of people) {
    const id = guestId(person.id);
    if (!id) continue;
    add(id, person.name);
    if (person.nickname) add(id, person.nickname);
  }
  for (const chatLines of Object.values(lines)) for (const line of chatLines) {
    const id = guestId(line.senderId);
    if (id) add(id, line.sender);
  }
  return [...found.entries()].map(([id, names]) => ({ id, names: [...names] })).sort((a, b) => (a.names[0] ?? a.id).localeCompare(b.names[0] ?? b.id));
}

/** Match a name/nickname or exact Discord user ID; ambiguous partials return choices instead of guessing. */
export function matchVoiceCaller(query: string, candidates: readonly VoiceCallerCandidate[]): { matched?: VoiceCallerCandidate; choices?: VoiceCallerCandidate[] } {
  const raw = query.trim();
  const direct = /^(?:discord-guest:)?([1-9][0-9]{16,19})$/.exec(raw);
  if (direct) { const id = direct[1]!; return { matched: candidates.find(c => c.id === id) ?? { id, names: [] } }; }
  const q = raw.toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ').trim();
  if (!q) return { choices: [...candidates].slice(0, 12) };
  const exact = candidates.filter(c => c.names.some(n => n.toLowerCase() === q));
  if (exact.length === 1) return { matched: exact[0] };
  const pool = exact.length > 1 ? exact : candidates.filter(c => c.names.some(n => {
    const name = n.toLowerCase();
    return name.includes(q) || (q.includes(name) && name.length >= 3);
  }));
  if (pool.length === 1) return { matched: pool[0] };
  return { choices: pool.slice(0, 12) };
}

export function voiceCallerTools(incoming: IncomingMessage, history?: { chatLines?: (chat: string, from: number, limit: number) => Promise<HistoryLine[]> }): ToolSet {
  const owner = incoming.senderId;
  if (!owner || !config.sandbox.allowed.has(owner)) return {};
  let added = 0;
  return {
    add_voice_caller: tool({
      description: 'Let the authenticated owner allow a Discord user to call you on Discord voice (guest call). Use when the owner says to let/add/allow someone to call you, e.g. "let lz call you" or "add makeify to my call list". Pass the exact Discord user ID, or a name/nickname the owner used for someone in your Discord group chats; if a name is unclear the result lists matches, so ask the owner or pass the ID. The person becomes a voice-only guest: they can DM-call you, with no tools, no owner context, no transcript and no main agent. Updates apply immediately and persist.',
      inputSchema: z.object({ person: z.string().trim().min(1).max(120).describe('Discord user ID or the name/nickname of someone from your Discord group chats.') }),
      execute: async ({ person }) => {
        if (!incoming.senderId || !config.sandbox.allowed.has(incoming.senderId)) return { added: false, reason: 'Only the authenticated owner can change who may call you.' };
        if (added >= 2) return { added: false, reason: 'Two additions is the limit for one turn.' };
        const lines: Record<string, HistoryLine[]> = {};
        try {
          for (const chat of discordGroups().list()) {
            const recent = await history?.chatLines?.(chat, Date.now() - 30 * 86400000, 300);
            if (recent?.length) lines[chat] = recent;
          }
        } catch { /* fall back to profiles only */ }
        const candidates = knownVoiceCallers(peopleStore().list(), lines);
        const result = matchVoiceCaller(person, candidates);
        if (!result.matched) {
          if (result.choices?.length) return { added: false, reason: 'More than one person matches. Ask the owner which one, or call again with the exact name or Discord user ID.', choices: result.choices.map(c => ({ name: c.names[0] ?? c.id, other_names: c.names.slice(1, 4), id: c.id })) };
          return { added: false, reason: 'No Discord member by that name is known from your group chats. Ask the owner for their Discord user ID.' };
        }
        const id = result.matched.id;
        const name = result.matched.names[0] ?? id;
        const self = process.env.DISCORD_VOICE_SELF_ID?.trim();
        const owners = new Set((process.env.DISCORD_VOICE_ALLOWED_USERS ?? '').split(',').map(s => s.trim()).filter(Boolean));
        if (id === self) return { added: false, reason: 'That is your own Discord account; it cannot be a guest caller.' };
        if (owners.has(id)) return { added: false, reason: `${name} is already an allowed owner caller.` };
        const envGuests = new Set((process.env.DISCORD_VOICE_GUEST_IDS ?? '').split(',').map(s => s.trim()).filter(Boolean));
        if (envGuests.has(id)) return { added: false, already: true, name, reason: `${name} is already allowed to call you.` };
        try {
          const saved = addVoiceGuest(id);
          if (saved.added) added++;
          return { added: saved.added, already: !saved.added, name, ...(result.matched.names.length > 1 ? { other_names: result.matched.names.slice(1, 3) } : {}), guests: new Set([...envGuests, ...saved.guests]).size, note: 'They can now DM-call you on Discord as a voice guest (no tools, owner context, transcript or main agent).' };
        } catch (error) {
          return { added: false, reason: String((error as Error)?.message ?? error).slice(0, 120) };
        }
      },
    }),
  };
}

/** A short current-chat hint of Discord member IDs for explicit <@id> pings. */
export function discordMentionHint(chatId: string, recent: readonly { senderId?: string; sender?: string }[] = []): string {
  if (!chatId.startsWith('channel:')) return '';
  const names = new Map<string, string>();
  for (const person of peopleStore().inChat(`discord:${chatId}`)) {
    const id = guestId(person.id);
    if (id) names.set(id, person.name || id);
  }
  for (const line of recent) {
    const id = guestId(line.senderId);
    if (id && line.sender) names.set(id, line.sender.replace(/\s*\(guest\)\s*$/i, '').trim() || id);
  }
  if (!names.size) return '';
  const list = [...names.entries()].slice(0, 20).map(([id, name]) => `${name} = <@${id}>`).join('; ');
  return `To ping someone in this Discord chat, write their mention exactly as <@ID> (only these members are listed): ${list}. Never ping a user ID not listed here, never @everyone or roles.`;
}

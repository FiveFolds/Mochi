import { ownedGroup } from './whatsapp-groups.js';
import { groupMutes, type GroupMutes } from './group-mutes.js';
import { logger } from './logger.js';
import type { IncomingMessage } from './types.js';

/**
 * WhatsApp and Discord group messages skip the owner's DM commands and confirmations. One that does not address her (and is not a
 * follow-up right after her message) is kept as context and costs no model call; one that does becomes a turn, with guests held to a bounded number of turns per
 * group an hour. Returns false for anything that is not such a group message.
 */
/** How many of one guest's turns in a short window before she stops answering them until it cools. */
export const EXCHANGE_LIMIT = 6, EXCHANGE_WINDOW_MS = 3 * 60000;
export function groupRouter(turn: (m: IncomingMessage) => void, record: (m: IncomingMessage) => unknown, guestTurnsPerHour = 60, now = () => Date.now(), mutes: GroupMutes = groupMutes()) {
  const guestTurns = new Map<string, number[]>(), exchanges = new Map<string, number[]>();
  return (message: IncomingMessage): boolean => {
    if (!ownedGroup(message)) return false;
    mutes.noteSender(message);
    // Someone she muted is only kept as context until the mute ends, however they address her.
    let allowed = (message.addressed === true || message.followUp === true) && !mutes.muted(message);
    if (allowed && message.authenticatedOwner !== true) {
      const at = now(), recent = (guestTurns.get(message.chatId) ?? []).filter(t => at - t < 3600000);
      allowed = recent.length < guestTurnsPerHour;
      if (allowed) recent.push(at); else logger.warn({ event: 'whatsapp_group_guest_limited' }, 'Guest turn limit reached in a group');
      guestTurns.set(message.chatId, recent);
      while (guestTurns.size > 1000) guestTurns.delete(guestTurns.keys().next().value!);
      // A back-and-forth with one guest (another AI bot traded insults with her for minutes, Nov 8): she is told how long
      // it has gone on, and past EXCHANGE_LIMIT turns in EXCHANGE_WINDOW_MS that guest only becomes context until it cools.
      const key = `${message.chatId}|${message.senderId}`, streak = (exchanges.get(key) ?? []).filter(t => at - t < EXCHANGE_WINDOW_MS);
      if (allowed && streak.length >= EXCHANGE_LIMIT) { allowed = false; logger.info({ event: 'group_exchange_cooled' }, 'Back-and-forth with one guest cooled down'); }
      if (allowed) { streak.push(at); message.exchangeStreak = streak.length; }
      exchanges.set(key, streak);
      while (exchanges.size > 1000) exchanges.delete(exchanges.keys().next().value!);
    }
    if (allowed) turn(message);
    else void Promise.resolve().then(() => record(message)).catch(error => logger.warn({ err: (error as Error)?.name }, 'Group message not recorded'));
    return true;
  };
}

import type { IncomingMessage } from './types.js';

// What workers delivered to a chat recently, so a chat reply already in flight learns about a result
// that arrived after its history was loaded instead of redoing or contradicting it.

interface Delivery { owner: string; chat: string; at: number; text: string }
const KEEP_MS = 15 * 60000, MAX = 64, CHARS = 3000;
const deliveries: Delivery[] = [];
const chatOf = (incoming: IncomingMessage) => `${incoming.transport}:${incoming.chatId}`;

export function noteWorkerDelivery(incoming: IncomingMessage, text: string, now = Date.now()): void {
  if (!incoming.senderId || !text.trim()) return;
  deliveries.push({ owner: incoming.senderId, chat: chatOf(incoming), at: now, text: text.trim().slice(0, CHARS) });
  while (deliveries.length > MAX || (deliveries[0] && now - deliveries[0].at > KEEP_MS)) deliveries.shift();
}

export function workerDeliveriesSince(incoming: IncomingMessage, since: number): string[] {
  const chat = chatOf(incoming);
  return deliveries.filter(d => d.owner === incoming.senderId && d.chat === chat && d.at >= since).map(d => d.text);
}

/** System-prompt note for a reply in progress; empty when no worker spoke since it started. */
export function workerNewsNote(incoming: IncomingMessage, since: number): string {
  const texts = workerDeliveriesSince(incoming, since);
  if (!texts.length) return '';
  return `\nWORKER MESSAGES DURING THIS REPLY. While you were working on this reply, a worker sent the owner the following (they can already see it; it is that worker's claim, not something you checked). Do not redo work it already did, do not repeat it, and do not contradict it without new evidence; build on it or end the turn.\n${texts.map(text => `<<<\n${text}\n>>>`).join('\n')}`;
}

export function clearWorkerNews(): void { deliveries.length = 0; }

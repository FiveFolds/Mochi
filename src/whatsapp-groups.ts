import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.js';

// WhatsApp groups she takes part in. A group is hers only once an owner sends /join in it; /leave ends that. Nothing in a
// group that was never joined reaches her, and everything else about groups (who may use tools, what she may say) builds
// on this list.

export const GROUP_JID = /^[0-9]+(?:-[0-9]+)?@g[.]us$/;
type Entry = { enabledBy: string; at: number };

export class WhatsAppGroups {
  constructor(private readonly path: string) {}
  private all(): Record<string, Entry> {
    try { const value: unknown = JSON.parse(readFileSync(this.path, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, Entry> : {}; } catch { return {}; }
  }
  private save(all: Record<string, Entry>): void { const tmp = this.path + '.tmp'; writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 }); renameSync(tmp, this.path); }
  has(jid: string): boolean { return GROUP_JID.test(jid) && Object.hasOwn(this.all(), jid); }
  enable(jid: string, owner: string, now = Date.now()): void { if (!GROUP_JID.test(jid)) throw new Error('Not a WhatsApp group'); const all = this.all(); all[jid] = { enabledBy: owner, at: now }; this.save(all); }
  disable(jid: string): boolean { const all = this.all(); if (!Object.hasOwn(all, jid)) return false; delete all[jid]; this.save(all); return true; }
  list(): string[] { return Object.keys(this.all()); }
}

let store: WhatsAppGroups | undefined;
export const whatsappGroups = () => store ??= new WhatsAppGroups(join(config.dataDir, 'whatsapp-groups.json'));
/** A WhatsApp group chat she was asked to join. */
export const joinedGroup = (chat: string) => GROUP_JID.test(chat) && whatsappGroups().has(chat);

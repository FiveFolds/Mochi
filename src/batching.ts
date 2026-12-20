import { ownedGroup } from './whatsapp-groups.js';
import {copyGroupControl,localDMOwner,removeLocalDM,trustMergedText,uploadScope} from './local-dm-context.js';
import {traceTurn,contentHash} from './turn-trace.js';
import {copyDiscordDM} from './discord-dm-context.js';
import { measureTurn, monotonicNow } from './latency.js';
import { chatKey, type IncomingMessage } from './types.js';

type Batch = { last: IncomingMessage; revision: number; due: number; busy: boolean; receivedAt:number; recording:Promise<void>; deliveredRevision?:number; timer?: NodeJS.Timeout;
  /** The running turn asked to finish before newer messages (quick computer work); they wait in queued until heldUntil. */
  heldUntil?: number; queued?: { message: IncomingMessage; recording: Promise<void> }[]; holdTimer?: NodeJS.Timeout };
/** Longest a running turn may keep newer messages waiting; after that they interrupt it as usual. */
export const HOLD_MS = 45000;
/** Messages waiting behind a held turn are bounded; older ones are already recorded in history. */
const MAX_QUEUED = 32;

/**
 * Turns are serialised per chat; in a WhatsApp or Discord group per sender too, so a guest's message never supersedes (cancels)
 * the owner's turn, or merges into it and runs with the guest's permissions.
 */
export const batchKey = (message: IncomingMessage) => ownedGroup(message) ? `${chatKey(message)}#${message.senderId}` : chatKey(message);
/** Serialize each chat, and discard a generated answer if a newer message arrived. */
const withGroupControl=(source:IncomingMessage,copy:IncomingMessage)=>{copyGroupControl(source,copy);return copy;};
export class ReplyBatches {
  private batches = new Map<string, Batch>();
  /** Group turns run one at a time per chat, so each sees the reply before it (two at once sent two answers to one moment). */
  private chatTurns = new Map<string, Promise<void>>();
  private seen = new Set<string>();
  constructor(private readonly debounceMs: number, private readonly maxChars: number,
    private readonly reply: (message: IncomingMessage, current: () => boolean, delivered?:()=>void, hold?:()=>void) => Promise<void>,
    private readonly record: (message: IncomingMessage) => void | Promise<void>,
    private readonly failed: (error: unknown) => void,
    private readonly holdMs = HOLD_MS,
    private readonly groupDebounceMs = debounceMs) {}

  private delayFor(message: IncomingMessage): number {
    return ownedGroup(message) && message.authenticatedOwner !== true ? this.groupDebounceMs : this.debounceMs;
  }

  receive(message: IncomingMessage): void {
    const key = batchKey(message);
    const id = `${key}:${message.id}`;
    if (this.seen.has(id)) {traceTurn(message,'turn_inbound_duplicate');return;}
    traceTurn(message,'turn_inbound',{inputHash:contentHash(message.text),priorInflight:this.batches.get(key)?.busy??false,priorRevision:this.batches.get(key)?.revision??0});
    this.seen.add(id);
    if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value!);
    const recording=Promise.resolve(this.record(message));
    const original = message;
    message = copyDiscordDM(message,{ ...message, text: message.text.slice(0, this.maxChars) });
    copyGroupControl(original, message);
    void recording.catch(()=>undefined);
    const existing = this.batches.get(key);
    // A turn doing quick computer work finishes first; the new message becomes the next turn.
    if (existing?.busy && existing.heldUntil && Date.now() < existing.heldUntil) { const queued = existing.queued ??= []; if (queued.length >= MAX_QUEUED) queued.shift(); queued.push({ message, recording }); traceTurn(message,'turn_queued_behind_hold'); return; }
    if (existing) this.merge(key, existing, message, recording);
    else {
      const batch: Batch = { last: message, revision: 1, due: Date.now() + this.delayFor(message), busy: false, receivedAt:monotonicNow(), recording };
      this.batches.set(key, batch);
      this.arm(key, batch);
    }
  }

  /** A newer message joins the chat's batch: it replaces (or, before any reply went out, extends) the pending text and supersedes a running turn. */
  private merge(key: string, existing: Batch, message: IncomingMessage, recording: Promise<void> = Promise.resolve()): void {
      existing.recording=Promise.all([existing.recording,recording]).then(()=>undefined);
      void existing.recording.catch(()=>undefined);
      if (existing.last.senderId === message.senderId && existing.deliveredRevision !== existing.revision) {
        const localTrusted=!!localDMOwner(message)&&!!localDMOwner(existing.last);
        // Two typed owner messages in a group stay the owner's; anything else in the merge (a forward) drops the scopes.
        const groupTrusted=message.isGroup&&!!uploadScope(message)&&!!uploadScope(existing.last);
        const source=message,previous=existing.last;
        message = copyDiscordDM(message,{ ...message,
          text: `${existing.last.text}\n${message.text}`.slice(-this.maxChars),
          media: [...(existing.last.media ?? []), ...(message.media ?? [])].slice(-4),
          addressed: Boolean(message.addressed || existing.last.addressed),
          credentialEligible: message.credentialEligible === true && existing.last.credentialEligible === true,
          learningEligible: message.learningEligible === true && existing.last.learningEligible === true });
        if(!localTrusted&&!groupTrusted)removeLocalDM(message);else {copyGroupControl(source,message,previous);trustMergedText(message);}
      }
      existing.last = message;
      existing.revision++;
      existing.receivedAt = monotonicNow();
      existing.due = Date.now() + this.delayFor(message);
      this.arm(key, existing);
  }
  /** Queued messages join the batch at once: after the held turn, or when the hold runs out. */
  private release(key: string, batch: Batch): void {
    clearTimeout(batch.holdTimer); batch.heldUntil = undefined;
    const queued = batch.queued ?? []; batch.queued = undefined;
    for (const { message, recording } of queued) this.merge(key, batch, message, recording);
  }

  private arm(key: string, batch: Batch): void {
    clearTimeout(batch.timer);
    batch.timer = setTimeout(() => void this.flush(key, batch), Math.max(0, batch.due - Date.now()));
  }
  private async flush(key: string, batch: Batch): Promise<void> {
    if (batch.busy || this.batches.get(key) !== batch) return;
    batch.busy = true;
    const revision = batch.revision;
    const tracedMessage=batch.last;
    traceTurn(tracedMessage,'turn_batch_start',{revision,inputHash:contentHash(batch.last.text)});
    const current = () => this.batches.get(key) === batch && batch.revision === revision;
    const hold = () => { if (!current() || batch.heldUntil) return; batch.heldUntil = Date.now() + this.holdMs; batch.holdTimer = setTimeout(() => { if (this.batches.get(key) === batch && batch.queued?.length) this.release(key, batch); }, this.holdMs); batch.holdTimer.unref?.(); };
    const chat = key.includes('#') ? key.slice(0, key.indexOf('#')) : undefined, previous = chat ? this.chatTurns.get(chat) : undefined;
    let finished!: () => void; const mine = new Promise<void>(resolve => { finished = resolve; });
    const chained = chat ? (previous ?? Promise.resolve()).then(() => mine) : undefined;
    if (chat) this.chatTurns.set(chat, chained!);
    try { await batch.recording; if (previous) await previous; if(!current())return; await measureTurn(monotonicNow()-batch.receivedAt,()=>this.reply(withGroupControl(batch.last,copyDiscordDM(batch.last,{ ...batch.last })), current,()=>{if(current())batch.deliveredRevision=revision;},hold)); }
    catch (error) { this.failed(error); }
    finally {
      finished();
      if (chat && this.chatTurns.get(chat) === chained) this.chatTurns.delete(chat);
      traceTurn(tracedMessage,'turn_batch_end',{revision,current:current(),delivered:batch.deliveredRevision===revision});
      batch.busy = false;
      if (batch.heldUntil || batch.queued?.length) this.release(key, batch);
      if (current()) { clearTimeout(batch.timer); this.batches.delete(key); }
      else if (this.batches.get(key) === batch) this.arm(key, batch);
    }
  }
  stop(): void {
    for (const batch of this.batches.values()) { clearTimeout(batch.timer); clearTimeout(batch.holdTimer); batch.queued = undefined; }
    this.batches.clear();
    this.chatTurns.clear();
    this.seen.clear();
  }
}

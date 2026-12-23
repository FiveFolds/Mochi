import {FUTURE_SKEW_MS} from '../clock-skew.js';
import {validateUpload} from '../file-upload.js';
import {bindGroupControl,bindGroupUpload,bindLocalDM} from '../local-dm-context.js';
import {DeliveryRefusedError} from '../delivery-preflight.js';
import {sttConfig} from '../voice-note.js';
import {whatsappMedia} from '../whatsapp-image.js';
import {stickerPack} from '../stickers.js';
import {gifToMp4} from '../media.js';
import {config} from '../config.js';
import {outgoingText} from '../outgoing-text.js';
import {Exchanges,FOLLOW_UP_MS,GROUP_JID,addressesHerVocatively,namesHer,namesOtherMember,replyLabel,talksAboutHer,whatsappGroups,type WhatsAppGroups} from '../whatsapp-groups.js';
import {peopleStore} from '../people.js';
import makeWASocket, {
  DisconnectReason,
  jidNormalizedUser,
  generateMessageIDV2,
  type proto,
  type WASocket,
  type WAMessage,
  type WAMessageKey,
} from "baileys";
import { pino } from "pino";
import { hash } from "../keys.js";
import { redactCredentials } from "../credentials.js";
import { privateAuth } from "../whatsapp-auth.js";
import { whatsappConfig, type WhatsAppConfig } from "../whatsapp-config.js";
import type { IncomingMessage, Transport, MediaInput } from "../types.js";
import type { IncomingCall } from "baileys-voip";
import type { VoiceConfig } from "../discord-voice-config.js";
import type { VoiceBridge } from "../discord-voice-bridge.js";
import { WhatsAppVoiceCalls, type WhatsAppVoiceHost, type WhatsAppOutboundCallInput } from "../whatsapp-voice.js";
import { atomic, insert, remove, rows } from "../sqlite.js";
import { logger } from "../logger.js";
import { cleanName, cleanText, guestText, noteHidden, plainTokens } from "../incoming-text.js";
/**
 * A sticker (static or animated WebP) is read as an image labelled "[sticker]": same keys, same bounded download and
 * decoding, animated ones as three frames. Before this she never saw stickers at all.
 */
export function withSticker<T extends { stickerMessage?: unknown; imageMessage?: unknown } | null | undefined>(m: T): T {
  if (!m?.stickerMessage || m.imageMessage) return m;
  return { ...m, imageMessage: { ...(m.stickerMessage as object), caption: "[sticker]" } };
}
export interface ClaimStore {
  claim(id: string): Promise<boolean>;
}
export class StoredWhatsAppClaims implements ClaimStore {
  constructor(private session: string) {}
  async claim(id: string) {
    // The strict schema has no WhatsApp table, so claims share the claims table
    // under their own namespace (Discord prunes only its own namespace). Kept 30 days: long enough
    // to suppress restart echoes and duplicate PN/LID deliveries.
    return atomic(() => {
      const ns = hash("whatsapp-claims:" + this.session), now = Date.now(), key = hash(this.session + ":" + id);
      for (const old of rows<{ _id: string; at: number }>("discord_claims", ns)) if (old.at + 30 * 86400000 <= now) remove("discord_claims", old._id);
      return insert("discord_claims", key, ns, { _id: key, at: now });
    });
  }
}
/**
 * Phones attach messageContextInfo to almost every message (device list, a per-message secret), so
 * refusing any of it meant no message ever counted as the owner's own DM. Only these routine keys
 * are accepted; anything else (bot, support, association metadata) keeps the message untrusted,
 * and the unknown key names (never values) are logged. Forwarding and quotes live in contextInfo,
 * which is checked separately.
 */
const ROUTINE_CONTEXT_KEYS = new Set(["deviceListMetadata", "deviceListMetadataVersion", "messageSecret", "paddingBytes", "reportingTokenVersion", "messageAddOnDurationInSecs", "threadId", "limitSharingV2"]);
export function routineContextInfo(info: unknown): boolean {
  if (info === undefined || info === null) return true;
  if (typeof info !== "object") return false;
  const unknown = Object.keys(info).filter(k => (info as Record<string, unknown>)[k] !== undefined && (info as Record<string, unknown>)[k] !== null && !ROUTINE_CONTEXT_KEYS.has(k));
  if (unknown.length) logger.info({ event: "whatsapp_context_untrusted", keys: unknown.slice(0, 8).map(k => k.slice(0, 40)) }, "WhatsApp message kept untrusted");
  return unknown.length === 0;
}
const DOC_TYPES: Record<string, string> = { pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json", zip: "application/zip", md: "text/markdown", html: "text/html", apk: "application/vnd.android.package-archive", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
/** A file as WhatsApp content: images, video and audio by their bytes, as inline media; the rest as a typed document. */
export function mediaContent(file: { data: Buffer; filename: string }) {
  const b = file.data, ext = file.filename.toLowerCase().split(".").at(-1) ?? "";
  const ascii = (from: number, to: number) => b.subarray(from, to).toString("latin1");
  const image = b[0] === 0x89 && ascii(1, 4) === "PNG" ? "image/png" : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg" : ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP" ? "image/webp" : undefined;
  if (image) return { image: file.data, mimetype: image };
  if (ascii(0, 4) === "GIF8") return { video: file.data, gifPlayback: true, mimetype: "image/gif" };
  if (ascii(4, 8) === "ftyp" && !/^(m4a|m4b)$/.test(ext)) return { video: file.data, mimetype: "video/mp4" };
  const audio = ascii(0, 4) === "OggS" ? "audio/ogg; codecs=opus" : ascii(0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0) ? "audio/mpeg" : ascii(4, 8) === "ftyp" ? "audio/mp4" : undefined;
  if (audio) return { audio: file.data, mimetype: audio };
  return { document: file.data, mimetype: DOC_TYPES[ext] ?? "application/octet-stream", fileName: file.filename };
}
export { FOLLOW_UP_MS };
export const reconnectDelay = (attempt: number) =>
  Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));
export class WhatsAppTransport implements Transport {
  readonly name = "whatsapp" as const;
  private socket?: WASocket;
  private auth?: Awaited<ReturnType<typeof privateAuth>>;
  private stopped = true;
  private mediaAbort = new AbortController();
  private connected = false;
  private localGeneration=0;
  private timer?: NodeJS.Timeout;
  private attempts = 0;
  private queue = Promise.resolve();
  private pending = 0;
  private destinations = new Map<string, string>();
  private accepted = new Map<string, WAMessageKey>();
  private closing?: Promise<void>;
  private quotes = new Map<string, { message: WAMessage; expires: number }>();
  private onMessage?: (m: IncomingMessage) => void;
  /** When she last said something in each group: people often answer her without replying or naming her. */
  private lastSpoke = new Map<string, number>();
  private exchanges = new Exchanges();
  /** Her own recent messages per chat (newest last), so she can delete them. In memory: gone after a restart. */
  private mine = new Map<string, { id: string; text: string }[]>();
  private sentMine(chat: string, id: string, text: string) { const list = this.mine.get(chat) ?? []; list.push({ id, text }); while (list.length > 40) list.shift(); this.mine.delete(chat); this.mine.set(chat, list); while (this.mine.size > 200) this.mine.delete(this.mine.keys().next().value!); }
  /** The chat each owner's private messages last arrived on: where group approvals and private output go. */
  private ownerDM = new Map<string, string>();
  private voiceRuntime?: { cfg: VoiceConfig; bridge?: VoiceBridge };
  private voiceCalls?: WhatsAppVoiceCalls;
  /** Group members' labels by group and JID (both the LID and phone forms), to say whose message a reply quotes. */
  private groupNames = new Map<string, string>();
  constructor(
    private cfg: WhatsAppConfig = whatsappConfig(),
    private store: ClaimStore = new StoredWhatsAppClaims(cfg.authDir),
    private factory: typeof makeWASocket = makeWASocket,
    private operatorEvent: (
      event: "auth-persistence-failed" | "receive-failed" | "queue-overflow" | "session-stopped",
    ) => void = () => {},
    private mediaDownload:typeof whatsappMedia=whatsappMedia,
    private groups:Pick<WhatsAppGroups,'has'|'enable'|'disable'>=whatsappGroups(),
  ) {}
  private event(event: Parameters<typeof this.operatorEvent>[0]) { try { this.operatorEvent(event); } catch {} }
  /** Voice calls reuse the already configured live-voice provider and owner bridge. */
  setVoiceRuntime(cfg: VoiceConfig, bridge?: VoiceBridge): void {
    this.voiceRuntime = { cfg, bridge };
  }
  /** Place an owner-directed outbound WhatsApp call from her own number. */
  placeOutboundCall(input: WhatsAppOutboundCallInput): Promise<{started:boolean;to:string}> {
    if (!this.voiceCalls) return Promise.reject(new Error("WhatsApp voice calls are unavailable"));
    return this.voiceCalls.placeOutbound(input);
  }
  private async resolveVoiceOwner(offer: IncomingCall, socket: WASocket) {
    for (const candidate of [offer.callerPn, offer.caller]) {
      if (typeof candidate !== "string") continue;
      const pn = await this.phone(candidate, socket).catch(() => null);
      if (!pn) continue;
      const owner = this.cfg.owners.get(pn);
      if (!owner || !config.sandbox.allowed.has(owner)) continue;
      const chat = this.ownerPrivateChat(owner) ?? jidNormalizedUser(pn);
      return { owner, chat };
    }
    return undefined;
  }
  async start(onMessage: (m: IncomingMessage) => void) {
    if (!this.cfg.enabled) return;
    if (this.closing) await this.closing;
    if (!this.stopped) throw new Error("Already started");
    this.auth = await privateAuth(this.cfg.authDir, false, {
      onFatal: () => {
        try {
          this.operatorEvent("auth-persistence-failed");
        } catch {}
        void this.stop().catch(() => {});
      },
    });
    if (!this.auth.state.creds.registered) {
      await this.auth.close();
      this.auth = undefined;
      throw new Error("Explicit terminal pairing required");
    }

    this.mediaAbort = new AbortController();
    this.stopped = false;
    this.onMessage = onMessage;
    if (this.cfg.callsEnabled && this.voiceRuntime?.cfg.voiceEnabled) {
      try {
        this.voiceCalls = new WhatsAppVoiceCalls(this.voiceRuntime.cfg, this.voiceRuntime.bridge);
        await this.voiceCalls.prepare();
      } catch (error) {
        this.voiceCalls = undefined;
        logger.warn({ event: "whatsapp_calls_unavailable", err: error instanceof Error ? error.message.slice(0, 120) : "unknown" }, "WhatsApp voice calls unavailable");
      }
    } else {
      this.voiceCalls = undefined;
    }
    try {
      this.connect();
    } catch (error) {
      await this.stop();
      throw error;
    }
  }
  private connect() {
    if (this.stopped || !this.auth) return;
    const socket = this.factory({
      auth: this.auth.state,
      logger: pino({ level: "silent" }),
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
    });
    this.socket = socket;
    if (this.voiceCalls) {
      const host: WhatsAppVoiceHost = {
        resolveOwner: (offer, sock) => this.resolveVoiceOwner(offer, sock),
        send: (chat, text) => this.send(chat, text),
        sendContact: (chat, text) => this.sendContactText(chat, text),
        upload: (chat, file) => this.uploadFile(chat, file),
        connected: () => !this.stopped && this.connected,
      };
      try { this.voiceCalls.attach(socket, host); }
      catch (error) { logger.warn({ event: "whatsapp_call_attach_failed", err: error instanceof Error ? error.message.slice(0, 120) : "unknown" }, "WhatsApp calls unavailable"); }
    }
    socket.ev.on("creds.update", () => {
      if (this.stopped || this.socket !== socket) return;
      void this.auth?.saveCreds().catch(() => {
        void this.stop().catch(() => {});
      });
    });
    socket.ev.on("connection.update", (u) => {
      if (this.stopped || this.socket !== socket) return;
      if (u.qr) {
        void this.stop().catch(() => {});
        return;
      }
      if (u.connection === "open") {
        this.connected = true;
        this.attempts = 0;
      }
      if (u.connection === "close") {
        if (this.timer) return;
        this.connected = false;
        // A reconnect of the same linked account keeps the owner's standing: bumping the generation here killed every
        // running worker with "Authorization revoked" whenever the socket blinked (Nov 9). stop() ends it for good.
        const code = (
          u.lastDisconnect?.error as { output?: { statusCode?: number } }
        )?.output?.statusCode;
        if (
          code === DisconnectReason.loggedOut ||
          code === DisconnectReason.badSession ||
          ++this.attempts > 8
        ) {
          void this.stop().catch(() => {});
          return;
        }
        this.timer = setTimeout(
          () => {
            this.timer = undefined;
            try {
              this.connect();
            } catch {
              void this.stop().catch(() => {});
            }
          },
          reconnectDelay(this.attempts - 1),
        );
      }
    });
    socket.ev.on("messages.upsert", (event) => {
      if (event.type !== "notify" || this.socket !== socket) return;
      for (const msg of event.messages) {
        if (this.stopped) break;
        if (this.pending >= 32) { this.event("queue-overflow"); break; }
        this.pending++;
        this.queue = this.queue
          .then(() => this.receive(msg, socket))
          .catch(() => { this.event("receive-failed"); })
          .finally(() => {
            this.pending--;
          });
      }
    });
  }
  /** Resolve only the authenticated socket's Signal LID store, never message phone hints. */
  private async phone(remote: string, socket: WASocket): Promise<string | null> {
    if (!/^[0-9]+(?::[0-9]+)?@(s[.]whatsapp[.]net|lid)$/.test(remote)) return null;
    const normalized = jidNormalizedUser(remote);
    const pn = normalized.endsWith("@lid")
      ? this.cfg.lidBindings.get(normalized) ?? await socket.signalRepository?.lidMapping?.getPNForLID(normalized)
      : normalized;
    return pn && /^[0-9]+(?::[0-9]+)?@s[.]whatsapp[.]net$/.test(pn) ? jidNormalizedUser(pn) : null;
  }
  /** Reserve outbound IDs durably BEFORE send, so racing echoes and restarts fail closed. */
  private async outboundId(chat: string, socket: WASocket) {
    const id = generateMessageIDV2(socket.user?.id);
    if (!(await this.store.claim((this.destinations.get(chat) ?? chat) + ":" + id))) throw new Error("Outbound reservation unavailable");
    return id;
  }
  async receive(msg: WAMessage, socket: WASocket = this.socket!) {
    const current = () =>
      !this.stopped && (!this.socket || this.socket === socket);
    if (!current() || !socket) return;
    if (msg.key.remoteJid && GROUP_JID.test(msg.key.remoteJid)) return this.receiveGroup(msg, socket, current);
    if (msg.key.participant) return;
    const remote = msg.key.remoteJid;
    if (!remote || !msg.key.id || !msg.message) return;
    const pn = await this.phone(remote, socket);
    if (!current() || !pn) return;
    if (msg.key.fromMe) {
      const self = socket.user?.id ? await this.phone(socket.user.id, socket) : null;
      if (!current() || !self || self !== pn) return;
    }
    const owner = this.cfg.owners.get(pn);
    if (!owner) return;
    if (this.destinations.size >= 256 && !this.destinations.has(remote)) return;

    const timestamp = Number(msg.messageTimestamp) * 1000;
    if (
      !Number.isFinite(timestamp) ||
      Date.now() - timestamp > this.cfg.maxAgeMs ||
      timestamp > Date.now() + FUTURE_SKEW_MS
    )
      return;
    // The owner's reaction to one of her messages answers an approval request she sent here. She offers no thumbs of
    // her own on WhatsApp; the owner reacts 👍 or 👎 to the request. It never reaches the chat model as a message.
    const reaction = msg.message.reactionMessage;
    if (reaction) {
      const target = reaction.key?.id, emoji = reaction.text ?? "";
      if (!target || !emoji || emoji.length > 32) return;
      if (!(await this.store.claim(pn + ":" + msg.key.id)) || !current()) return;
      const generation = this.localGeneration;
      const active = () => !this.stopped && this.localGeneration === generation && this.cfg.owners.get(pn) === owner && config.sandbox.allowed.has(owner);
      if (!active()) return;
      this.destinations.set(remote, pn);
      const answer: IncomingMessage = { transport: "whatsapp", chatId: remote, id: msg.key.id, sender: owner, senderId: owner, isGroup: false, addressed: true, authenticatedOwner: true, timestamp, text: "[reaction]", credentialEligible: false, learningEligible: false, reactionKey: { messageId: target, emoji } };
      bindLocalDM(answer, active, async t => { if (!active()) throw new Error("DM unavailable"); return this.send(remote, t); }, async file => { if (!active()) throw new Error("DM unavailable"); return this.uploadFile(remote, file); });
      this.onMessage?.(answer);
      return;
    }
    const m = withSticker(msg.message); // No wrapper unwrapping: view-once, ephemeral and edits are deferred.
    // A sticker in a DM she is in is a sticker she now owns, whether or not she was asked to look at it.
    if (msg.message.stickerMessage) this.collectSticker(() => current(), msg.message.stickerMessage);
    const context =
      m.extendedTextMessage?.contextInfo ??
      m.imageMessage?.contextInfo ??
      m.audioMessage?.contextInfo ??
      m.videoMessage?.contextInfo ??
      m.documentMessage?.contextInfo ??
      m.documentWithCaptionMessage?.message?.documentMessage?.contextInfo;
    const text = cleanText(
      m.conversation ??
      m.extendedTextMessage?.text ??
      m.imageMessage?.caption ??
      m.videoMessage?.caption ??
      m.documentMessage?.caption ??
      "");
    // A PDF or a zip has no caption, so it used to fall through as "nothing here" and never reach her at all: the
    // owner sent a picture to convert, watched her ask "which file", and answered "This one" to a message she had
    // never received (Nov 23).
    const attachment = m.imageMessage ?? m.audioMessage ?? m.videoMessage ?? m.documentMessage;
    const document = m.documentMessage as proto.Message.IDocumentMessage | undefined;
    const documentMime = String(document?.mimetype ?? '');
    const kind: MediaInput["kind"] | undefined = m.imageMessage
      ? "image"
      : m.audioMessage
        ? "audio"
        : m.videoMessage
          ? "video"
          : document
            ? documentMime.startsWith('image/') ? "image" : documentMime.startsWith('video/') ? "video" : documentMime.startsWith('audio/') ? "audio" : "document"
            : undefined;
    if (!text && !attachment) return;
    if (text.length > 8000) return;
    if (!current()) return;
    if (!(await this.store.claim(pn + ":" + msg.key.id)) || !current())
      return;
    const media: MediaInput[] = [];
    let suffix = "";
    // A documentMessage is always decrypted with the 'document' HKDF media-key type, whatever its inner MIME says;
    // an image/video/audio MIME only classifies how she reads it. An audio sent as a document still honours the STT
    // gate: it is not downloaded when transcription is disabled, exactly like a voice note.
    const audioDocument = Boolean(document) && documentMime.startsWith('audio/');
    const wantsDownload = m.imageMessage || m.videoMessage || (m.documentMessage && !audioDocument) || ((m.audioMessage || audioDocument) && sttConfig().enabled && config.sandbox.allowed.has(owner));
    if (wantsDownload) {
      try {
        const signal=AbortSignal.any([this.mediaAbort.signal,AbortSignal.timeout(config.mediaTimeoutMs)]);
        const item=m.imageMessage??m.videoMessage??m.documentMessage??m.audioMessage!; const type=kind??'image';
        const data=await this.mediaDownload(item,m.documentMessage?'document':type,this.cfg.maxMediaBytes,signal);
        if(!current())return;
        media.push({kind:type,mime:item.mimetype??'application/octet-stream',data,...(type==='document'?{filename:cleanName(String(document?.fileName??'attachment')).slice(0,120)||'attachment'}:{})});
      } catch { suffix=" [Image/video unavailable, unsupported or over limit. Do not pretend to have seen it.]"; }
    } else if(attachment) suffix=" [Audio inspection remains disabled on this transport. No attachment was downloaded.]";
    if (!current()) return;
    const direct = Boolean(text && !attachment && !context);
    const id = msg.key.id;
    this.destinations.set(remote, pn);
    if (!GROUP_JID.test(remote)) this.ownerDM.set(owner, remote);
    this.accepted.set(remote + ":" + id, { ...msg.key });
    for (const [key, entry] of this.quotes)
      if (entry.expires <= Date.now()) this.quotes.delete(key);
    this.quotes.set(remote + ":" + id, {
      message: {
        key: { ...msg.key },
        message: { conversation: redactCredentials(text).slice(0, 2000) },
        messageTimestamp: msg.messageTimestamp,
      },
      expires: Date.now() + 300000,
    });
    while (this.quotes.size > 256)
      this.quotes.delete(this.quotes.keys().next().value!);
    while (this.accepted.size > 256)
      this.accepted.delete(this.accepted.keys().next().value!);
    const incoming:IncomingMessage={
      transport: "whatsapp",
      chatId: remote,
      id,
      sender: owner,
      senderId: owner,
      isGroup: false,
      addressed: true,
      authenticatedOwner: true,
      timestamp,
      text: (text || "[" + kind + " attachment]") + suffix,
      media,
      learningEligible: direct,
      credentialEligible: direct,
      ...(context?.stanzaId && context.quotedMessage
        ? {
            replyContext: {
              id: context.stanzaId.slice(0, 200),
              text: redactCredentials(
                context.quotedMessage.conversation ??
                  context.quotedMessage.extendedTextMessage?.text ??
                  "",
              ).slice(0, 2000),
            },
          }
        : {}),
    };
    const generation=this.localGeneration;
    const active=()=>!this.stopped&&this.localGeneration===generation&&this.cfg.owners.get(pn)===owner&&config.sandbox.allowed.has(owner);
    // The owner's own typed message, also as a reply to one of HER messages or with a caption: it can carry file sends and
    // computer work ("send me that file" as a reply used to get nothing). A quote of anything else, or forwarded content,
    // never can, and credentials and learning still need a plain direct message (see direct).
    const quotedHer=Boolean(context?.quotedMessage&&context.participant&&this.selfIds(socket).has(jidNormalizedUser(context.participant)));
    // A photo or video the owner sends without a caption is theirs too: "[video]" then "cut the first 29 seconds" merged
    // into a batch without their scope, so the box never got the video (Nov 9). Forwarded media still is not.
    const ownTyped=(Boolean(text)||Boolean(attachment))&&!context?.isForwarded&&!context?.forwardingScore&&(!context?.quotedMessage||quotedHer);
    if(ownTyped&&!/^\s*>/m.test(text)&&routineContextInfo(m.messageContextInfo)&&active())bindLocalDM(incoming,active,async text=>{if(!active())throw new Error("DM unavailable");return this.send(remote,text);},async file=>{if(!active())throw new Error("DM unavailable");return this.uploadFile(remote,file);});
    this.onMessage?.(incoming);
  }
  /** The bot's own identities in a group: its phone JID and its LID, both normalised. */
  private selfIds(socket: WASocket): Set<string> {
    const ids = new Set<string>();
    for (const id of [socket.user?.id, (socket.user as { lid?: string } | undefined)?.lid]) if (id) ids.add(jidNormalizedUser(id));
    return ids;
  }
  /**
   * A message in a WhatsApp group. Only groups an owner joined with /join reach her. The sender is resolved through the
   * authenticated socket's own phone mapping, never the display name: an owner is recognised only that way, everyone
   * else is a guest who can chat but never use tools. Messages that do not address her (an @mention, a reply to her, or
   * her name) are passed on unaddressed so she can follow the conversation without answering it.
   */
  /** Group subjects ("General Chat"), looked up once per group from WhatsApp itself. */
  private titles = new Map<string, string>();
  groupTitle(chat: string) { return this.titles.get(chat); }
  private noteTitle(jid: string, socket: WASocket) {
    if (this.titles.has(jid) || this.titles.size > 256) return;
    this.titles.set(jid, '');
    void Promise.resolve().then(() => socket.groupMetadata(jid)).then(meta => { const subject = String(meta?.subject ?? '').replace(/[\u0000-\u001f\[\]]/g, '').trim().slice(0, 60); if (subject) this.titles.set(jid, subject); else this.titles.delete(jid); }).catch(() => this.titles.delete(jid));
  }
  private async receiveGroup(msg: WAMessage, socket: WASocket, current: () => boolean) {
    if (msg.key.remoteJid && this.groups.has(msg.key.remoteJid)) this.noteTitle(msg.key.remoteJid, socket);
    const remote = msg.key.remoteJid!, id = msg.key.id, participant = msg.key.participant ?? msg.participant ?? undefined;
    if (!id || !msg.message || msg.key.fromMe || !participant) return;
    const pn = await this.phone(participant, socket);
    if (!current()) return;
    const ownerId = pn ? this.cfg.owners.get(pn) : undefined;
    const owner = ownerId && config.sandbox.allowed.has(ownerId) ? ownerId : undefined;
    const m = withSticker(msg.message);
    const context = m.extendedTextMessage?.contextInfo ?? m.imageMessage?.contextInfo ?? m.videoMessage?.contextInfo ?? m.audioMessage?.contextInfo ?? m.documentMessage?.contextInfo;
    const typed = m.conversation ?? m.extendedTextMessage?.text ?? m.imageMessage?.caption ?? m.videoMessage?.caption ?? "", text = cleanText(typed);
    const command = text.trim().toLowerCase();
    if (owner && (command === "/join" || command === "/leave")) {
      if (!(await this.store.claim(remote + ":" + participant + ":" + id)) || !current()) return;
      if (command === "/join") { this.groups.enable(remote, owner); await this.send(remote, "ok i'm in. say my name or @ me when you want me").catch(() => {}); }
      else if (this.groups.has(remote)) { await this.send(remote, "ok, i'm out").catch(() => {}); this.groups.disable(remote); }
      return;
    }
    if (!this.groups.has(remote)) return;
    // Collect stickers in a joined group even when they are not aimed at her: that is how a person ends up with the
    // stickers their group actually uses. Never download from a group she is not in.
    if (msg.message.stickerMessage) this.collectSticker(() => current(), msg.message.stickerMessage);
    const timestamp = Number(msg.messageTimestamp) * 1000;
    if (!Number.isFinite(timestamp) || Date.now() - timestamp > this.cfg.maxAgeMs || timestamp > Date.now() + FUTURE_SKEW_MS) return;
    const attachment = m.imageMessage ?? m.audioMessage ?? m.videoMessage ?? (owner ? m.documentMessage : undefined);
    if ((!text && !attachment) || text.length > 8000) return;
    const self = this.selfIds(socket);
    const quoted = context?.quotedMessage && context.participant ? jidNormalizedUser(context.participant) : undefined;
    const quotedHer = Boolean(quoted && self.has(quoted));
    // A reply to someone else, or an @mention of someone else, is their conversation unless she is explicitly called vocatively.
    const toOthers = Boolean(quoted && !quotedHer) || Boolean(context?.mentionedJid?.some(j => !self.has(jidNormalizedUser(j))));
    const addressed = Boolean(context?.mentionedJid?.some(j => self.has(jidNormalizedUser(j))) || quotedHer || (toOthers ? addressesHerVocatively(text, config.botName) : namesHer(text, config.botName)));
    // Within a few minutes of her last message a plain message may be an answer to her; the turn decides, silence is fine.
    // Skip messages explicitly naming another group member.
    const myGuestId = `wa-guest:${pn ?? jidNormalizedUser(participant)}`;
    const otherNames = peopleStore().inChat("whatsapp:" + remote).filter(p => p.id !== myGuestId).flatMap(p => [p.name, p.nickname]).filter(Boolean);
    const followUp = !addressed && !toOthers && !talksAboutHer(text) && !namesOtherMember(text, otherNames, config.botName) && Date.now() - (this.lastSpoke.get(remote) ?? 0) < FOLLOW_UP_MS && this.exchanges.continues(remote, participant, [cleanName(msg.pushName ?? ""), peopleStore().get("whatsapp:" + remote, myGuestId)?.nickname ?? ""], text);
    if (addressed || followUp) this.exchanges.joined(remote, participant);
    if (!(await this.store.claim(remote + ":" + participant + ":" + id)) || !current()) return;
    // Media only when she is asked; in joined groups voice notes transcribe when STT is enabled.
    const media: MediaInput[] = []; let suffix = "";
    const kind: MediaInput["kind"] | undefined = m.imageMessage ? "image" : m.audioMessage ? "audio" : m.videoMessage ? "video" : owner && m.documentMessage ? "document" : undefined;
    if ((addressed || followUp) && (m.imageMessage || m.videoMessage || (owner && m.documentMessage) || (m.audioMessage && sttConfig().enabled))) {
      try {
        const item = m.imageMessage ?? m.videoMessage ?? (owner ? m.documentMessage : undefined) ?? m.audioMessage!, type = kind ?? 'image';
        const data = await this.mediaDownload(item, type === 'document' ? 'document' : type as "image" | "video" | "audio", this.cfg.maxMediaBytes, AbortSignal.any([this.mediaAbort.signal, AbortSignal.timeout(config.mediaTimeoutMs)]));
        if (!current()) return;
        media.push({ kind: type, mime: item.mimetype ?? "application/octet-stream", data, ...(type === 'document' ? { filename: cleanName(String((item as proto.Message.IDocumentMessage).fileName ?? 'attachment')).slice(0, 120) || 'attachment' } : {}) });
      } catch { suffix = " [Image/video unavailable, unsupported or over limit. Do not pretend to have seen it.]"; }
    } else if (attachment) suffix = addressed ? " [Attachment not opened.]" : "";
    if (!current()) return;
    this.accepted.set(remote + ":" + id, { ...msg.key });
    this.quotes.set(remote + ":" + id, { message: { key: { ...msg.key }, message: { conversation: redactCredentials(text).slice(0, 2000) }, messageTimestamp: msg.messageTimestamp }, expires: Date.now() + 300000 });
    while (this.quotes.size > 256) this.quotes.delete(this.quotes.keys().next().value!);
    while (this.accepted.size > 256) this.accepted.delete(this.accepted.keys().next().value!);
    const display = cleanName(msg.pushName ?? "").replace(/[\u0000-\u001f\[\]]/g, "").trim().slice(0, 40) || "someone";
    const label = owner ? "the owner" : `${display} (guest)`;
    for (const jid of [jidNormalizedUser(participant), ...(pn ? [pn] : [])]) this.groupNames.set(remote + "|" + jid, label);
    while (this.groupNames.size > 2048) this.groupNames.delete(this.groupNames.keys().next().value!);
    const repliedTo = quoted ? (quotedHer ? "you" : this.groupNames.get(remote + "|" + quoted) ?? "someone else") : undefined;
    // What a guest typed can't carry hidden text or pass for her labels; the transport's own labels are added after.
    const body = owner ? text : guestText(text); noteHidden(typed, body, owner ?? `wa-guest:${pn ?? jidNormalizedUser(participant)}`, remote);
    const incoming: IncomingMessage = {
      transport: "whatsapp", chatId: remote, id,
      // A guest picks their own display name, so it is always marked as a guest: "owner" or the owner's name there proves nothing.
      sender: owner ? "owner" : `${display} (guest)`,
      senderId: owner ?? `wa-guest:${pn ?? jidNormalizedUser(participant)}`,
      isGroup: true, addressed, ...(followUp ? { followUp: true } : {}), authenticatedOwner: Boolean(owner), timestamp,
      text: (repliedTo ? replyLabel(repliedTo) : "") + (body || "[" + kind + " attachment]") + suffix, media,
      credentialEligible: false, learningEligible: false,
      ...(context?.stanzaId && context.quotedMessage ? { replyContext: { id: context.stanzaId.slice(0, 200), text: redactCredentials(plainTokens(cleanText(context.quotedMessage.conversation ?? context.quotedMessage.extendedTextMessage?.text ?? ""))).slice(0, 2000), ...(repliedTo ? { author: repliedTo, toHer: quotedHer } : {}) } } : {}),
    };
    // The owner's own typed message (not forwarded; a quote only of hers) may have files sent into this group. Upload
    // only: computer work and commands stay in the private chat.
    if (owner && text && !context?.isForwarded && !context?.forwardingScore && (!context?.quotedMessage || quotedHer)) {
      const generation = this.localGeneration;
      const active = () => !this.stopped && this.localGeneration === generation && this.groups.has(remote) && this.cfg.owners.get(pn ?? "") === owner && config.sandbox.allowed.has(owner);
      if (active()) {
        bindGroupUpload(incoming, active, async file => { if (!active()) throw new Error("Group unavailable"); return this.uploadFile(remote, file); });
        // Their computer from the group, with approvals and private output in their DM: where their DMs arrive, else
        // their own chat as the authenticated socket resolved it for this message.
        let dm = this.ownerDM.get(owner);
        if (!dm && pn) { dm = jidNormalizedUser(participant); this.destinations.set(dm, pn); }
        if (dm && this.ownerChat(dm, owner)) {
          const chat = dm, live = () => this.connected && !this.stopped && this.ownerChat(chat, owner);
          bindGroupControl(incoming, { chat, transport: "whatsapp", send: async t => { if (!live()) throw new Error("DM unavailable"); return this.send(chat, t); }, upload: async f => { if (!live()) throw new Error("DM unavailable"); return this.uploadFile(chat, f); } });
        }
      }
    }
    this.onMessage?.(incoming);
  }
  private destination(chat: string) {
    // A group only once an owner joined it; every other destination is a private owner chat.
    if (GROUP_JID.test(chat)) {
      if (this.stopped || !this.connected || !this.socket || !this.groups.has(chat)) throw new Error("WhatsApp group not joined");
      return this.socket;
    }
    if (!/^[0-9]+(?::[0-9]+)?@(s[.]whatsapp[.]net|lid)$/.test(chat))
      throw new Error("Private destination required");
    if (
      this.stopped ||
      !this.connected ||
      !this.socket ||
      !this.cfg.owners.has(
        this.destinations.get(chat) ?? "",
      )
    )
      throw new Error("WhatsApp destination unavailable");
    return this.socket;
  }
  /**
   * After a restart the chat-to-phone map is empty, so worker reports, reminders and her own
   * messages could not reach a LID chat until the owner wrote first. Resolve it through the
   * authenticated socket's own mapping store; only an allowlisted owner phone is accepted.
   */
  async ensureDestination(chat: string): Promise<void> {
    if (GROUP_JID.test(chat) || this.destinations.has(chat) || !this.socket || !this.connected) return;
    const pn = await this.phone(chat, this.socket).catch(() => null);
    if (pn && this.cfg.owners.has(pn)) this.destinations.set(chat, pn);
  }
  /** Whether this chat belongs to this owner (by its resolved phone; unresolved chats are resolved in the background). */
  ownerChat(chat: string, owner: string): boolean {
    if (!/^[0-9]+(?::[0-9]+)?@(s[.]whatsapp[.]net|lid)$/.test(chat)) return false;
    const pn = this.destinations.get(chat);
    if (!pn) { void this.ensureDestination(chat); return false; }
    return this.cfg.owners.get(pn) === owner && config.sandbox.allowed.has(owner);
  }
  /** For reminder authorization, before a restart's chat lookup has run: an allowlisted owner and a private chat. The send itself checks the resolved phone. */
  mayOwnChat(chat: string, owner: string): boolean {
    return /^[0-9]+(?::[0-9]+)?@(s[.]whatsapp[.]net|lid)$/.test(chat) && [...this.cfg.owners.values()].includes(owner) && config.sandbox.allowed.has(owner);
  }
  /** The owner's primary private WhatsApp chat, when WhatsApp is connected and mapped for this owner. */
  ownerPrivateChat(owner: string): string | undefined {
    if (this.stopped || !this.connected || !this.cfg.enabled || !config.sandbox.allowed.has(owner)) return undefined;
    const seen = this.ownerDM.get(owner);
    if (seen && this.destinations.get(seen) && this.cfg.owners.get(this.destinations.get(seen)!) === owner) return seen;
    return [...this.cfg.owners].find(([, mapped]) => mapped === owner)?.[0];
  }
  /** Private owner chat message for a scheduler-fired task (follow-ups, routines). No credentials or learning; tied to this connection. */
  scheduledOwnerMessage(chat: string, owner: string, text: string, id: string): IncomingMessage | undefined {
    if (this.stopped || !this.connected || !this.ownerChat(chat, owner)) return undefined;
    const generation = this.localGeneration;
    const active = () => !this.stopped && this.localGeneration === generation && this.ownerChat(chat, owner);
    const message: IncomingMessage = { transport: "whatsapp", chatId: chat, id, senderId: owner, sender: "owner", text, isGroup: false, addressed: true, authenticatedOwner: true, credentialEligible: false, learningEligible: false, timestamp: Date.now() };
    bindLocalDM(message, active, async t => { if (!active()) throw new Error("DM unavailable"); return this.send(chat, t); }, async file => { if (!active()) throw new Error("DM unavailable"); return this.uploadFile(chat, file); });
    return message;
  }
  /** Fallback text to an explicitly dialed outbound call contact, without widening owner-chat destinations. */
  async sendContactText(chat: string, text: string) {
    if (!/^[0-9]{7,20}@(s[.]whatsapp[.]net|lid)$/.test(chat) || GROUP_JID.test(chat)) throw new Error("Private contact required");
    text = outgoingText(text);
    if (!text) return;
    if (text.length > 16000) throw new Error("Outbound cap");
    const chunks = Array.from({ length: Math.ceil(text.length / 3500) }, (_, i) => text.slice(i * 3500, (i + 1) * 3500));
    let last: string | undefined;
    for (const chunk of chunks) {
      if (this.stopped || !this.connected || !this.socket) throw new Error("WhatsApp unavailable");
      const socket = this.socket;
      const messageId = await this.outboundId(chat, socket);
      if (socket !== this.socket) throw new Error("WhatsApp destination unavailable");
      await socket.sendMessage(chat, { text: chunk }, { messageId });
      this.sentMine(chat, messageId, chunk);
      last = messageId;
    }
    return last ? { id: last } : undefined;
  }
  async send(chat: string, text: string, options?: { replyTo?: string }) {
    // A group is not private: keys, tokens and passwords never go there, whoever's turn it was.
    text = outgoingText(GROUP_JID.test(chat) ? redactCredentials(text) : text);
    if (!text) return;
    await this.ensureDestination(chat);
    this.preflight(chat,"send",options?.replyTo);
    const quoted = this.quote(chat, options?.replyTo);
    if (text.length > 16000) throw new Error("Outbound cap");
    const chunks = Array.from(
      { length: Math.ceil(text.length / 3500) },
      (_, i) => text.slice(i * 3500, (i + 1) * 3500),
    );
    let last: string | undefined;
    for (const chunk of chunks) {
      const socket = this.destination(chat);
      const messageId = await this.outboundId(chat, socket);
      if (socket !== this.destination(chat)) throw new Error("WhatsApp destination unavailable");
      await socket.sendMessage(chat, { text: chunk }, { ...(quoted ? { quoted } : {}), messageId });
      this.sentMine(chat, messageId, chunk);
      last = messageId;
    }
    if (GROUP_JID.test(chat)) { this.lastSpoke.set(chat, Date.now()); this.exchanges.spoke(chat, text); }
    // The sent ID lets an approval request be answered by the owner's 👍 on it.
    return last ? { id: last } : undefined;
  }
  private quote(chat: string, id?: string) {
    if (!id) return;
    const entry = this.quotes.get(chat + ":" + id);
    if (!entry || entry.expires <= Date.now())
      // The quoted message is gone (deleted, expired or never seen): nothing was sent, so it is a refusal, not an
      // unconfirmed delivery. chat-tools then sends the reply plain instead of retrying or failing the turn.
      throw new DeliveryRefusedError("Reply target unavailable");
    return entry.message;
  }
  /**
   * A sticker someone sent her in a chat she is in joins her own pack, so she can send the same ones back the way a
   * person does. Bounded and deduped; a failure here never affects the message itself.
   */
  private collectSticker(live: () => boolean, item: proto.Message.IStickerMessage): void {
    if (!live()) return;
    void (async () => {
      try {
        const signal = AbortSignal.any([this.mediaAbort.signal, AbortSignal.timeout(config.mediaTimeoutMs)]);
        const data = await this.mediaDownload(item as unknown as proto.Message.IImageMessage, 'image', this.cfg.maxMediaBytes, signal);
        if (!live()) return;
        await stickerPack().add(data, {animated: Boolean(item.isAnimated) || /animated/i.test(String(item.mimetype ?? '')) || Number(item.height) === 0});
      } catch { /* a sticker she cannot decode is not worth a word */ }
    })();
  }

  /** Send one of her collected stickers into this chat, as a real WhatsApp sticker. */
  async sendSticker(chat: string, file: { data: Buffer; filename: string }): Promise<{ receipt: string }> {
    const socket = this.destination(chat);
    const messageId = await this.outboundId(chat, socket);
    const sent = await socket.sendMessage(chat, { sticker: file.data, mimetype: 'image/webp' }, { messageId });
    if (!sent?.key?.id || sent.key.id !== messageId || sent.key.remoteJid !== chat) throw new Error('Sticker delivery unconfirmed, do not retry');
    this.sentMine(chat, sent.key.id, '');
    return { receipt: sent.key.id };
  }

  async uploadFile(chat:string,file:{data:Buffer;filename:string}){
    await this.ensureDestination(chat);
    validateUpload(file);this.preflight(chat,'send');
    const socket=this.destination(chat),messageId=await this.outboundId(chat,socket);
    if(socket!==this.destination(chat))throw new Error('DM session changed');
    // Photos, videos and audio go as WhatsApp media (shown inline), everything else as a document with its real type.
    // A GIF plays on WhatsApp only as a gifPlayback MP4.
    const content=file.data.subarray(0,4).toString('latin1')==='GIF8'?{video:await gifToMp4(file.data),gifPlayback:true,mimetype:'video/mp4'}:mediaContent(file);
    if(socket!==this.destination(chat))throw new Error('DM session changed');
    const sent=await socket.sendMessage(chat,content,{messageId});
    if(!sent?.key?.id||sent.key.id!==messageId||sent.key.remoteJid!==chat)throw new Error('Document delivery unconfirmed, do not retry');
    this.sentMine(chat,sent.key.id,'');
    return {receipt:sent.key.id};
  }
  /** Delete her own newest messages in this chat for everyone: only ones this process sent, never anyone else's. */
  async unsend(chat: string, options: { count: number; contains?: string }) {
    await this.ensureDestination(chat);
    const list = this.mine.get(chat) ?? [], needle = options.contains?.trim().toLowerCase();
    const picked = [...list].reverse().filter(m => !needle || m.text.toLowerCase().includes(needle)).slice(0, Math.min(10, Math.max(1, Math.round(options.count))));
    if (!picked.length) throw new Error('Nothing to unsend');
    for (const m of picked) {
      const socket = this.destination(chat);
      await socket.sendMessage(chat, { delete: { remoteJid: chat, fromMe: true, id: m.id } });
      list.splice(list.indexOf(m), 1);
    }
  }
  async sendVoice(_chat: string, _audio: Buffer, _options?: {replyTo?:string}): Promise<void> { throw new Error("WhatsApp outgoing voice disabled"); }
  preflight(chat:string,kind:"send"|"react"|"voice",id?:string) {
    if(kind==="voice")throw new Error("WhatsApp outgoing voice disabled");
    this.destination(chat);
    if(kind==="send")this.quote(chat,id);
    else if(!id||!this.accepted.has(chat+":"+id))throw new Error("Unaccepted reaction");
  }
  async react(m: IncomingMessage, emoji: string) {
    const key = this.accepted.get(m.chatId + ":" + m.id);
    if (!key || m.transport !== "whatsapp" || emoji.length > 16)
      throw new Error("Unaccepted reaction");
    const socket = this.destination(m.chatId);
    const messageId = await this.outboundId(m.chatId, socket);
    if (socket !== this.destination(m.chatId)) throw new Error("WhatsApp destination unavailable");
    await socket.sendMessage(m.chatId, { react: { key, text: emoji } }, { messageId });
  }
  startTyping(chat: string) {
    let done = false;
    try {
      void this.destination(chat)
        .sendPresenceUpdate("composing", chat)
        .catch(() => {});
    } catch { /* a typing indicator must never take the turn down with a sync throw */ }
    return () => {
      if (done) return;
      done = true;
      if (!this.stopped)
        void this.socket?.sendPresenceUpdate("paused", chat).catch(() => {});
    };
  }
  async stop() {
    if (this.closing) return this.closing;
    this.event("session-stopped");
    this.stopped = true;
    this.localGeneration++;
    this.mediaAbort.abort();
    this.connected = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    const voiceCalls = this.voiceCalls;
    this.voiceCalls = undefined;
    await voiceCalls?.destroy().catch(() => {});
    const socket = this.socket;
    this.socket = undefined;
    const auth = this.auth;
    this.auth = undefined;
    this.closing = (async () => {
      try {
        try {
          if (typeof socket?.end === 'function') socket.end(undefined);
          let timer: NodeJS.Timeout | undefined;
          try {
            await Promise.race([this.queue, new Promise<void>(resolve => { timer = setTimeout(resolve, 5000); })]);
          } finally { clearTimeout(timer); }
        } finally {
          await auth?.close();
        }
      } finally {
        this.accepted.clear();
        this.quotes.clear();
        this.destinations.clear();
      }
    })();
    try {
      await this.closing;
    } finally {
      this.closing = undefined;
    }
  }
}

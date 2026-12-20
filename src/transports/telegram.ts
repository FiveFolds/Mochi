import {validateUpload} from '../file-upload.js';
import {bindLocalDM} from '../local-dm-context.js';
import {dangerousConfirmations} from '../dangerous-confirmations.js';
import {sttConfig} from '../voice-note.js';
import {downloadAttachment} from '../attachment-download.js';
import {outgoingText} from '../outgoing-text.js';
import {cleanText} from '../incoming-text.js';
import { telegramText, entityParseFailure } from '../telegram-format.js';
import { captureCredentials, redactCredentials } from '../credentials.js';
import { InputFile, InlineKeyboard } from 'grammy';
import { trustedLocalOwner } from '../local-device-telegram.js';
import { localDevices } from '../local-device-service.js';
import { Bot } from 'grammy';
import { TypingActivity } from '../typing.js';
import type { Message, ReactionTypeEmoji } from 'grammy/types';
import { config, allowed } from '../config.js';
import { logger, errorType } from '../logger.js';
import type { IncomingMessage, MediaInput, Transport } from '../types.js';

export function isAddressed(message: Message, botId: number, username: string): boolean {
  if (message.reply_to_message?.from?.id === botId) return true;
  const text = message.text ?? message.caption ?? '';
  const entities = message.entities ?? message.caption_entities ?? [];
  return entities.some(e => (e.type === 'mention' && text.slice(e.offset, e.offset + e.length).toLowerCase() === `@${username.toLowerCase()}`)
    || (e.type === 'text_mention' && e.user.id === botId)
    || (e.type === 'bot_command' && text.slice(e.offset, e.offset + e.length).toLowerCase().endsWith(`@${username.toLowerCase()}`)));
}

export class TelegramTransport implements Transport {
  private readonly token: string;
  private localSession=0;
  readonly name = 'telegram' as const;
  readonly bot: Bot;
  private readonly typing: TypingActivity;
  constructor(token = config.telegramToken,private readonly download:typeof downloadAttachment=downloadAttachment) {
    if (!token) throw new Error('TELEGRAM_BOT_TOKEN is required');
    this.token = token;
    this.bot = new Bot(token);
    this.typing = new TypingActivity((chatId, signal) => this.bot.api.sendChatAction(chatId, 'typing', {},
      signal as unknown as Parameters<typeof this.bot.api.sendChatAction>[3]));
  }
  async start(onMessage: (message: IncomingMessage) => void): Promise<void> {
    await this.bot.init();
    const session=++this.localSession;
    localDevices?.setApprovalNotifier(async (owner, request) => {
      await this.bot.api.sendMessage(owner,
        `Local device action approval\nDevice ${request.deviceId}\nAction ${request.action}\n${request.preview}\nRequest ${request.digest}\nApprove only if this exact action is yours.`,
        { reply_markup: new InlineKeyboard().text('Approve once', `local:yes:${request.approvalId}`).text('Deny', `local:no:${request.approvalId}`), link_preview_options: { is_disabled: true } });
    });
    this.bot.on('callback_query:data', async ctx => {
      const match = /^local:(yes|no):([a-f0-9-]{16,64})$/.exec(ctx.callbackQuery.data);
      const message = ctx.callbackQuery.message;
      const owner = String(ctx.from.id);
      const trusted = Boolean(message && message.chat.type === 'private' && String(message.chat.id) === owner
        && message.from?.id === this.bot.botInfo.id && config.telegramAllowed.has(owner) && config.sandbox.allowed.has(owner));
      const accepted = trusted && match && localDevices ? await localDevices.approve(owner, match[2]!, match[1] === 'yes') : false;
      await ctx.answerCallbackQuery({ text: accepted ? 'Recorded for this action only.' : 'Unavailable, expired or unauthorized.' });
      if (accepted) await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => undefined);
    });
    this.bot.on('message', async ctx => {
      const message = ctx.message;
      // Only real user IDs can own workspaces. Anonymous admins/channel posts are ignored.
      if (!message.from || message.from.is_bot || message.sender_chat) return;
      const chatId = String(message.chat.id), senderId = String(message.from.id);
      const ownerSender = config.sandbox.allowed.has(senderId);
      if (!allowed(config.telegramAllowed, chatId)) return;
      const isGroup = message.chat.type !== 'private';
      const addressed = !isGroup || isAddressed(message, this.bot.botInfo.id, this.bot.botInfo.username ?? '');
      if (isGroup && config.groupMode === 'mentions' && !addressed) return;
      const text = cleanText(message.text ?? message.caption ?? '');
      const localCommand = /^\/(pair|devices|revoke)(?:@[a-zA-Z0-9_]+)?(?:\s+(.*))?$/i.exec(text.trim());
      if (localCommand) {
        const owner = trustedLocalOwner(message);
        if (!owner) return;
        if (!localDevices) { await ctx.reply('Local devices are not enabled.'); return; }
        const command = localCommand[1]!.toLowerCase();
        try {
          if (command === 'pair') {
            if (localCommand[2]) { await ctx.reply('Use /pair without arguments.'); return; }
            const pairing = await localDevices.issuePairCode(owner);
            await ctx.reply(`One-time local device pairing code\n${pairing.code}\nExpires ${new Date(pairing.expiresAt).toISOString()}\nRun kamakura auth on your own computer. Never enter this code into a website or send it to anyone.${config.localDevices.publicUrl ? `\nKAMAKURA_SERVER=${config.localDevices.publicUrl}` : '\nThe operator must configure the public WSS connector URL.'}`, { protect_content: true, link_preview_options: { is_disabled: true } });
          } else if (command === 'devices') {
            const devices = await localDevices.list(owner);
            await ctx.reply(devices.length ? devices.map(device => `${device.deviceId} ${device.name} ${device.connected ? 'connected' : 'offline'} ${device.paused ? 'paused' : 'ready'}`).join('\n') : 'No paired local devices.');
          } else {
            const id = localCommand[2]?.trim() ?? '';
            if (!/^[a-f0-9-]{16,64}$/.test(id)) { await ctx.reply('Use /revoke with a device ID from /devices.'); return; }
            await localDevices.revoke(owner, id);
            await ctx.reply('Device revoked. Any active connection and pending actions are stopped.');
          }
        } catch (error) { logger.warn({err:errorType(error)}, 'Local device control denied'); await ctx.reply('Local device command unavailable.'); }
        return;
      }
      captureCredentials(text);
      const media: MediaInput[] = [];
      const photo = message.photo?.at(-1);
      const file = photo ?? message.voice ?? message.audio ?? message.video ?? message.video_note ?? message.animation ?? message.document;
      let kind: MediaInput['kind'] | undefined;
      let mime = 'application/octet-stream';
      if (photo) { kind = 'image'; mime = 'image/jpeg'; }
      else if (message.voice || message.audio) { kind = 'audio'; mime = message.voice?.mime_type ?? message.audio?.mime_type ?? 'audio/ogg'; }
      else if (message.video || message.video_note || message.animation) { kind = 'video'; mime = message.video?.mime_type ?? message.animation?.mime_type ?? 'video/mp4'; }
      else if (message.document) {
        mime = message.document.mime_type ?? 'application/octet-stream';
        if (mime.startsWith('image/') || /\.hei[cf]$/i.test(message.document.file_name ?? '')) kind = 'image';
        else if (mime.startsWith('audio/')) kind = 'audio';
        else if (mime.startsWith('video/')) kind = 'video';
        else kind = 'document';
      }
      if (!text && !kind) return;
      let attachmentError = '';
      if (file && kind) {
        if(kind==='audio'&&(!sttConfig().enabled||isGroup||chatId!==String(message.from.id)||!config.telegramAllowed.has(chatId)||!config.sandbox.allowed.has(chatId))){
          attachmentError=' [Voice-note transcription disabled or private owner unavailable. No audio was downloaded.]';
        }else if(kind==='document'&&(isGroup||chatId!==String(message.from.id)||!config.telegramAllowed.has(chatId)||!config.sandbox.allowed.has(chatId))){
          attachmentError=' [Documents are only stored for the private owner chat. Nothing was downloaded.]';
        }else {
        try {
          if ((file.file_size ?? 0) > config.maxMediaBytes) throw new Error('Attachment too large');
          const remote = await this.bot.api.getFile(file.file_id);
          if (!remote.file_path || (remote.file_size ?? 0) > config.maxMediaBytes) throw new Error('Attachment unavailable');
          if(!/^[a-zA-Z0-9_/-]+[.][a-zA-Z0-9]+$/.test(remote.file_path)||remote.file_path.split('/').some(part=>part==='..'))throw new Error('Attachment path unavailable');
          const data=await this.download(`https://api.telegram.org/file/bot${this.token}/${remote.file_path}`,'telegram',config.maxMediaBytes,AbortSignal.timeout(config.mediaTimeoutMs));
          if(kind==='audio'&&(!config.telegramAllowed.has(chatId)||!config.sandbox.allowed.has(chatId)))return;
          media.push({kind,mime,data,...(kind==='document'?{filename:message.document?.file_name??'attachment'}:{})});
        } catch (error) {
          logger.warn({ err: errorType(error) }, 'Telegram attachment unavailable');
          attachmentError = '\n[Attachment unavailable or over the download limit. Do not pretend to have seen or heard it.]';
        }
      }
      }
      const incoming:IncomingMessage={ transport: 'telegram', chatId, id: String(message.message_id),
        ...(message.reply_to_message ? {replyContext:{id:String(message.reply_to_message.message_id),text:redactCredentials(message.reply_to_message.text??message.reply_to_message.caption??'').slice(0,2000),senderId:message.reply_to_message.from?String(message.reply_to_message.from.id):undefined}}:{}), senderId,
        sender: [message.from.first_name, message.from.last_name].filter(Boolean).join(' '),
        text: (text || `[${kind} attachment]`) + attachmentError, media, isGroup, addressed,
        credentialEligible: Boolean(ownerSender && !message.forward_origin && !message.quote && !message.external_reply && !message.via_bot && !kind && !message.entities?.some(entity => entity.type === 'blockquote' || entity.type === 'expandable_blockquote')),
        learningEligible: Boolean(ownerSender && (isGroup || chatId === senderId) && message.text && !message.reply_to_message && !message.forward_origin && !message.quote && !message.external_reply && !kind && !message.via_bot && !message.entities?.some(entity => entity.type === 'blockquote' || entity.type === 'expandable_blockquote' || entity.type === 'pre' || entity.type === 'code')),
        timestamp: message.date * 1000 };
      if(trustedLocalOwner(message)&&!kind&&!message.reply_to_message&&!message.entities?.some(e=>['blockquote','expandable_blockquote'].includes(e.type))&&!/^\s*>/m.test(text)){
        incoming.authenticatedOwner=true;
        bindLocalDM(incoming,()=>this.localSession===session&&config.telegramAllowed.has(chatId),async text=>{await this.bot.api.sendMessage(chatId,text,{link_preview_options:{is_disabled:true}});},async file=>{if(this.localSession!==session||!config.telegramAllowed.has(chatId))throw new Error('DM session expired');return this.uploadFile(chatId,file);});
      }
      if(await dangerousConfirmations.handle(incoming))return;
      onMessage(incoming);
    });
    this.bot.catch(error => logger.error({ err: errorType(error.error) }, 'Telegram update failed'));
    // start() resolves when polling stops, so do not await it during initialization.
    void this.bot.start({ allowed_updates: ['message', 'callback_query'], drop_pending_updates: true }).catch(error => {
      logger.fatal({ err: errorType(error) }, 'Telegram polling stopped');
      process.exitCode = 1;
      process.kill(process.pid, 'SIGTERM');
    });
  }
  /** Private owner chat message for a scheduler-fired task. No credentials, learning or command consumption; revoked with the session. */
  scheduledOwnerMessage(chatId: string, owner: string, text: string, id: string): IncomingMessage | undefined {
    const session = this.localSession;
    const active = () => this.localSession === session && config.telegramAllowed.has(chatId) && config.sandbox.allowed.has(owner);
    if (chatId !== owner || !active()) return undefined;
    const message: IncomingMessage = { transport: 'telegram', chatId, id, senderId: owner, sender: 'owner', text, isGroup: false, addressed: true, authenticatedOwner: true, credentialEligible: false, learningEligible: false, timestamp: Date.now() };
    bindLocalDM(message, active, async t => { if (!active()) throw new Error('DM session expired'); await this.bot.api.sendMessage(chatId, t, { link_preview_options: { is_disabled: true } }); });
    return message;
  }
  async send(chatId: string, text: string, options?: {replyTo?:string}): Promise<void> {
    text = outgoingText(text);
    if (!text) return;
    const rendered = telegramText(text);
    try {
      await this.bot.api.sendMessage(chatId, rendered.text, { entities: rendered.entities, ...(options?.replyTo ? {reply_parameters:{message_id:Number(options.replyTo),allow_sending_without_reply:false}}:{}), link_preview_options: { is_disabled: true } });
    } catch (error) {
      if (!entityParseFailure(error)) throw error;
      await this.bot.api.sendMessage(chatId, rendered.plain, { ...(options?.replyTo ? {reply_parameters:{message_id:Number(options.replyTo),allow_sending_without_reply:false}}:{}), link_preview_options: { is_disabled: true } });
    }
  }
  async uploadFile(chat:string,file:{data:Buffer;filename:string}){
    validateUpload(file);
    if(!config.telegramAllowed.has(chat))throw new Error('DM destination unavailable');
    const sent=await this.bot.api.sendDocument(chat,new InputFile(file.data,file.filename),{disable_content_type_detection:true});
    if(!sent.document?.file_id||String(sent.chat.id)!==chat||!sent.message_id)throw new Error('Document delivery unconfirmed, do not retry');
    return {receipt:String(sent.message_id)};
  }
  async sendVoice(chatId:string,audio:Buffer,options?:{replyTo?:string}):Promise<void>{
    await this.bot.api.sendVoice(chatId,new InputFile(audio,'reply.ogg'),options?.replyTo?{reply_parameters:{message_id:Number(options.replyTo),allow_sending_without_reply:false}}:{});
  }
  async react(message: IncomingMessage, emoji: string): Promise<void> {
    // Telegram can reject a valid emoji if chat reactions are disabled; text still sends.
    await this.bot.api.setMessageReaction(message.chatId, Number(message.id), [{ type: 'emoji', emoji: emoji as ReactionTypeEmoji['emoji'] }]);
  }
  startTyping(chatId: string): () => void { return this.typing.start(chatId); }
  async stop(): Promise<void> { this.localSession++; this.typing.stop(); if (this.bot.isRunning()) await this.bot.stop(); }
}

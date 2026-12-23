export interface MediaInput {
  kind: 'image' | 'video' | 'audio' | 'document';
  data: Buffer;
  mime: string;
  /** Original attachment name, for documents saved into the owner's box. */
  filename?: string;
}

export interface IncomingMessage {
  transport: 'telegram' | 'whatsapp' | 'discord' | 'web';
  addressed?: boolean;
  /** A group message right after hers in an active exchange: maybe for her, she decides (WhatsApp and Discord groups). */
  followUp?: boolean;
  /** Group chats: this guest's turns with her in the last few minutes, this one included. */
  exchangeStreak?: number;
  /** Adapter-only verified canonical owner identity, not message-supplied. */
  authenticatedOwner?: boolean;
  /** Verified platform account ID supplied by the Discord adapter only. */
  authenticatedAccountId?: string;
  chatId: string;
  id: string;
  replyContext?: { id: string; text: string; senderId?: string; /** Group chats: who wrote the quoted message ("you" when it was hers). */ author?: string; toHer?: boolean };
  sender: string;
  senderId?: string;
  /** Set only by authenticated transport, false for forwards/quotes/media. */
  learningEligible?: boolean;
  /** Authenticated transport provenance, never inferred from message wording. */
  credentialEligible?: boolean;
  media?: MediaInput[];
  text: string;
  isGroup: boolean;
  timestamp: number;
  /** A reaction the owner added in a DM, forwarded by the adapter: the message it landed on and the emoji. */
  reactionKey?: { messageId: string; emoji: string };
}

export interface Transport {
  name: IncomingMessage['transport'];
  start(onMessage: (message: IncomingMessage) => void): Promise<void>;
  send(chatId: string, text: string, options?: { replyTo?: string }): Promise<void | { id?: string }>;
  preflight?(chatId:string,kind:'send'|'react'|'voice',id?:string):void;
  sendVoice?(chatId:string,audio:Buffer,options?:{replyTo?:string}):Promise<void>;
  react?(message: IncomingMessage, emoji: string): Promise<void>;
  startTyping?(chatId: string): () => void;
  /** The group's own name, when the platform has shown it. */
  groupTitle?(chatId: string): string | undefined;
  /** Members of a joined group, when the platform has shown them, for resolving pings by name or id. */
  groupMembers?(chatId: string): { id: string; name: string }[];
  /** Delete her own most recent messages in this chat (never anyone else's): the newest `count`, or only those containing `contains`. */
  unsend?(chatId: string, options: { count: number; contains?: string }): Promise<void>;
  /** One file into this chat, as the platform's media where it is a picture, GIF or video. */
  uploadFile?(chatId: string, file: { data: Buffer; filename: string }): Promise<{ receipt: string }>;
  /** One sticker into this chat, as a real platform sticker rather than a photo of one. */
  sendSticker?(chatId: string, file: { data: Buffer; filename: string }): Promise<{ receipt: string }>;
  /** Adapter-minted owner message for a scheduler-fired task, under the same owner checks as an inbound DM. Never from model input. */
  scheduledOwnerMessage?(chatId: string, owner: string, text: string, id: string): IncomingMessage | undefined;
  stop(): Promise<void>;
}

export function chatKey(message: Pick<IncomingMessage, 'transport' | 'chatId'>): string {
  return `${message.transport}:${message.chatId}`;
}

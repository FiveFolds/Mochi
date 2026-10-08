import {discordDMOwner} from './discord-dm-context.js';
import {internalVoiceOwner} from './voice-owner-context.js';
import {config} from './config.js';
import type {IncomingMessage} from './types.js';
/** Identity comes from the authenticated adapter, never a phone hint in text. */
export function contextOwner(message:IncomingMessage):string|undefined {
 const owner=message.senderId;
 if(!owner||message.isGroup||!config.sandbox.allowed.has(owner))return;
 if(message.transport==='discord'&&(internalVoiceOwner(message)===owner||discordDMOwner(message)===owner))return owner;
 if(message.transport==='telegram'&&message.chatId===owner&&config.telegramAllowed.has(owner))return owner;
 if((message.transport==='whatsapp'||message.transport==='web')&&message.authenticatedOwner===true)return owner;
 if(message.transport==='discord'&&!config.discord.self&&message.authenticatedOwner===true&&config.discord.enabled&&message.authenticatedAccountId&&config.discord.owners.get(message.authenticatedAccountId)===owner)return owner;
}
export function ownerFactKey(message:IncomingMessage):string|undefined {const owner=contextOwner(message);return owner?'owner:'+owner:undefined;}

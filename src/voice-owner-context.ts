import type {IncomingMessage} from './types.js';
import {discordOwner} from './owner-id.js';
import {snowflake} from './discord-config.js';
/** Process-private authenticated call capability, never reconstructed from JSON or caller text. */
const scopes=new WeakMap<IncomingMessage,{owner:string;account:string;current:()=>boolean}>();
export function bindInternalVoice(message:IncomingMessage,account:string,owner:string,current:()=>boolean):void {
 if(!snowflake(account)||owner!==discordOwner(account)||message.transport!=='discord'||message.senderId!==owner||message.chatId!=='voice:'+owner||message.authenticatedAccountId!==account||message.isGroup||!current())throw new Error('Invalid internal voice owner');
 scopes.set(message,{owner,account,current});
}
export function internalVoiceOwner(message:IncomingMessage):string|undefined {
 const scope=scopes.get(message);
 return scope?.current()&&message.transport==='discord'&&!message.isGroup&&message.senderId===scope.owner&&message.authenticatedAccountId===scope.account&&message.authenticatedOwner===true&&message.chatId==='voice:'+scope.owner?scope.owner:undefined;
}
/**
 * Owners with a live call right now. A call and a text chat were separate brains with no idea about each other: the
 * owner could type "why did you switch to spanish" mid-call and the chat turn had no hint a call was happening, while
 * the call had no hint he was also typing. One small shared fact fixes both directions without joining the turns.
 */
const liveCalls=new Map<string,number>();
export function noteCallActive(owner:string):void{ liveCalls.set(owner,Date.now()); }
export function noteCallEnded(owner:string):void{ liveCalls.delete(owner); }
/** True when this owner has a call that started recently enough to still be the one in front of them. */
export function inLiveCall(owner:string,now=Date.now()):boolean{
 const at=liveCalls.get(owner);
 if(at===undefined)return false;
 // A call cannot outlive its own duration limit; a stale entry must not colour chat forever.
 if(now-at>4*60*60*1000){liveCalls.delete(owner);return false;}
 return true;
}

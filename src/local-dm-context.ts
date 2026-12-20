import {FUTURE_SKEW_MS} from './clock-skew.js';
import type {IncomingMessage} from './types.js';
import {config} from './config.js';
export type FileUpload=(file:{data:Buffer;filename:string})=>Promise<{receipt:string}>;
/** A joined group by name or id; titles lists the joined groups' names, so a send can tell which one the owner named. */
export type GroupUploadTarget=((target:string)=>{chat:string;upload:FileUpload}|undefined)&{titles?:()=>string[]};
/** A DM send reports the message id when the transport has one, so core can react to what it just sent. */
export type DMSend=(text:string)=>Promise<void|{id?:string}>;
/** React to a message core sent to this DM (an approval request offering thumbs up/down). */
export type DMReact=(messageId:string,emoji:string)=>Promise<void>;
/** The two thumbs that answer an approval message; the owner's own words still work too. */
export const APPROVE_REACTIONS=new Set(['👍','✅','☑️','✔️','thumbsup','white_check_mark']);
export const DENY_REACTIONS=new Set(['👎','❌','⛔','🛑','✖️','thumbsdown','x','cross_mark']);
// WhatsApp sends the thumb with the owner's skin tone ("👍🏻") and emoji with or without the variation selector.
const bareEmoji=(emoji:string)=>emoji.trim().toLowerCase().replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu,'');
const APPROVE_BARE=new Set([...APPROVE_REACTIONS].map(bareEmoji)),DENY_BARE=new Set([...DENY_REACTIONS].map(bareEmoji));
/** A reaction as an answer to an approval request: true allows, false stops it, undefined is not an answer. */
export function approvalAnswer(emoji:string):boolean|undefined{const e=bareEmoji(emoji);return APPROVE_BARE.has(e)?true:DENY_BARE.has(e)?false:undefined;}
type Scope={commandEligible:boolean;owner:string;chat:string;transport:string;account?:string;current:()=>boolean;send:DMSend;react?:DMReact;original:string;id:string;at:number;upload?:FileUpload;groupTargets?:GroupUploadTarget};
const scopes=new WeakMap<IncomingMessage,Scope>();
const consumed=new WeakSet<Scope>();
// Only authenticated adapters mint capabilities. JSON identity flags grant nothing.
export function bindLocalDM(message:IncomingMessage,current:()=>boolean,send:DMSend,upload?:FileUpload,groupTargets?:GroupUploadTarget,react?:DMReact){
 if(!['telegram','discord','whatsapp'].includes(message.transport)||message.isGroup||!message.senderId||!message.authenticatedOwner||!current()||!config.sandbox.allowed.has(message.senderId))throw new Error('Invalid local DM');
 scopes.set(message,{commandEligible:message.credentialEligible!==false&&!message.replyContext,owner:message.senderId,chat:message.chatId,transport:message.transport,account:message.authenticatedAccountId,current,send,react,original:message.text,id:message.id,at:message.timestamp,upload,groupTargets});
}
/**
 * The owner's own message in a WhatsApp or Discord group they joined her to may upload files to that group, and nothing else: no
 * computer work, no commands. Minted only by the WhatsApp or Discord adapter from the authenticated session, like the DM scope.
 */
const groupUploads=new WeakMap<IncomingMessage,Scope>();
export function bindGroupUpload(message:IncomingMessage,current:()=>boolean,upload:FileUpload){
 if((message.transport!=='whatsapp'&&message.transport!=='discord')||!message.isGroup||!message.senderId||message.authenticatedOwner!==true||!current()||!config.sandbox.allowed.has(message.senderId))throw new Error('Invalid group upload');
 groupUploads.set(message,{commandEligible:false,owner:message.senderId,chat:message.chatId,transport:message.transport,current,send:async()=>{throw new Error('Group upload scope cannot send text');},original:message.text,id:message.id,at:message.timestamp,upload});
}
function groupUploadScope(message:IncomingMessage){
 const s=groupUploads.get(message);
 return s&&s.current()&&config.sandbox.allowed.has(s.owner)&&message.isGroup&&message.senderId===s.owner&&message.chatId===s.chat&&message.transport===s.transport&&message.authenticatedOwner===true?s:undefined;
}
/** The owner's private chat on the same transport, for what a group must not see: approvals and private output. */
export type OwnerDMRoute={chat:string;transport:string;account?:string;send:DMSend;react?:DMReact;upload:FileUpload};
/**
 * The owner's own typed message in a joined group may also drive their paired computer from the chat turn, under the
 * group upload conditions. Every action but a read-only screenshot waits for an exact-action approval sent to the
 * owner's DM, and private output goes there. Kept apart from the upload scope: it is never copied into a worker, and a
 * batch keeps it only when every merged message had it.
 */
const groupControls=new WeakMap<IncomingMessage,{dm:OwnerDMRoute}>();
export function bindGroupControl(message:IncomingMessage,dm:OwnerDMRoute){
 const g=groupUploadScope(message);
 if(!g||dm.transport!==message.transport||!dm.chat)throw new Error('Invalid group control');
 groupControls.set(message,{dm});
}
export function groupControl(message:IncomingMessage){
 const c=groupControls.get(message),g=groupUploadScope(message);
 return c&&g?{...g,dm:c.dm}:undefined;
}
/** The batcher's copy of a message keeps computer control; a merged batch only when the earlier message had it too. */
export function copyGroupControl(source:IncomingMessage,copy:IncomingMessage,previous:IncomingMessage=source){
 const c=groupControls.get(source);
 if(c&&groupControl(source)&&groupControl(previous))groupControls.set(copy,c);
 if(!groupControl(copy))groupControls.delete(copy);
}
/**
 * A worker started from a group keeps only the owner's DM route, so an external action it declares can still ask the
 * owner there. It is not device control: the worker gets no shell or computer on the owner's machines from this.
 * Without it the first external command threw "Dangerous actions require a direct owner DM" and the task died (Nov 22).
 */
const approvalRoutes=new WeakMap<IncomingMessage,OwnerDMRoute>();
export function approvalRoute(message:IncomingMessage){return approvalRoutes.get(message);}
export function copyApprovalRoute(source:IncomingMessage,copy:IncomingMessage,current:()=>boolean){
 const dm=approvalRoutes.get(source)??groupControl(source)?.dm;
 if(dm)approvalRoutes.set(copy,{...dm,send:async text=>{if(!current())throw new Error('DM unavailable');return dm.send(text);}});
}
/** Where this message may upload files: the owner's DM scope, or the owner's own message in a joined group. */
export function uploadScope(message:IncomingMessage){const dm=localDMScope(message);return dm?.upload?dm:groupUploadScope(message);}
export function localDMScope(message:IncomingMessage){
 const s=scopes.get(message);
 return s&&s.current()&&config.sandbox.allowed.has(s.owner)&&!message.isGroup&&message.senderId===s.owner&&message.chatId===s.chat&&message.transport===s.transport&&message.authenticatedAccountId===s.account&&message.authenticatedOwner===true?s:undefined;
}
/** An authenticated Web UI owner DM: the local debug chat, never a group or a quoted message. */
export function webOwnerDM(message:IncomingMessage):boolean{
 return message.transport==='web'&&message.authenticatedOwner===true&&!message.isGroup&&Boolean(message.senderId)&&message.chatId===message.senderId&&!message.replyContext;
}
export function localDMOwner(message:IncomingMessage){return localDMScope(message)?.owner;}
export function copyLocalDM(source:IncomingMessage,copy:IncomingMessage){
 const s=localDMScope(source);if(s){scopes.set(copy,s);if(!localDMScope(copy))scopes.delete(copy);}
 const g=groupUploadScope(source);if(g){groupUploads.set(copy,g);if(!groupUploadScope(copy))groupUploads.delete(copy);}
 const merged=mergedTexts.get(source);if(merged!==undefined&&copy.text===merged)mergedTexts.set(copy,merged);
 return copy;
}
export function removeLocalDM(message:IncomingMessage){scopes.delete(message);groupUploads.delete(message);groupControls.delete(message);mergedTexts.delete(message);}
/**
 * The batcher's merge of the owner's own consecutive messages is still their request. Nov 28 "<link>" then "Dowbload and
 * send to china" was merged, and every send_file from the turn and its worker threw: the text was checked against the
 * last message only. Only the batcher marks a merge it kept the scopes for; local commands and confirmations still take
 * the exact single message.
 */
const mergedTexts=new WeakMap<IncomingMessage,string>();
export function trustMergedText(message:IncomingMessage){if(localDMScope(message)||groupUploadScope(message))mergedTexts.set(message,message.text);}
/** The message is the one its scope was minted for, or the batcher's merge of the owner's messages that ends with it. */
export function originText(message:IncomingMessage,scope:{original:string}){return message.text===scope.original||mergedTexts.get(message)===message.text&&message.text.endsWith(scope.original);}
const uploadDeadlines=new WeakMap<IncomingMessage,number>();
/**
 * A background worker's own copy of the owner's message may upload files to that same owner DM until the worker's
 * deadline (at most two hours out); the chat turn keeps the two-minute window. Only the copy's liveness is rebound
 * to the job deadline; owner, chat and account stay fixed.
 */
export function extendLocalUpload(message:IncomingMessage,until:number){
  if(!Number.isFinite(until))return;
  const bound=Math.min(until,Date.now()+2*3600000);
  const dm=scopes.get(message),group=groupUploads.get(message);
  // A worker outlives the chat turn that minted the scope. Keep its copy alive until the job
  // deadline (the scope is still bound to the same authenticated owner and origin chat), or
  // send_file would fail with "Current origin DM unavailable" the moment the turn ends.
  if(dm?.upload)scopes.set(message,{...dm,current:()=>Date.now()<=bound});
  if(group?.upload)groupUploads.set(message,{...group,current:()=>Date.now()<=bound});
  if(dm?.upload||group?.upload)uploadDeadlines.set(message,bound);
}
export function localUploadUntil(message:IncomingMessage):number|undefined{return uploadDeadlines.get(message);}
export function consumeLocalCommand(message:IncomingMessage){
 const s=localDMScope(message);
 if(!s||!s.commandEligible||message.credentialEligible===false||message.replyContext||consumed.has(s)||message.id!==s.id||message.text!==s.original||!Number.isFinite(s.at)||Date.now()-s.at>120000||s.at>Date.now()+FUTURE_SKEW_MS)return;
 consumed.add(s);return s;
}

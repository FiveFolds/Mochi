import {randomUUID,createHash} from 'node:crypto';
import {localDMScope,consumeLocalCommand,groupControl,approvalRoute,type DMSend,type DMReact} from './local-dm-context.js';
import {outgoingText} from './outgoing-text.js';
import {exactLocalActionPreview} from './local-devices.js';
import {logger,errorType} from './logger.js';
import type {IncomingMessage} from './types.js';
/** Where a pending external-action approval goes, and what may answer it. */
type Route={owner:string;chat:string;transport:string;account?:string;send:DMSend;react?:DMReact;current:()=>boolean;fromGroup:boolean};
type Pending={expires:number;owner:string;chat:string;transport:string;account?:string;fromGroup:boolean;current:()=>boolean;messageId?:string;done:(error?:Error)=>void};
/** The thumbs she offers on her own approval message; the owner's own words still work too. */
const ALLOW=new Set(['👍','✅','☑️','✔️','thumbsup','white_check_mark']),DENY=new Set(['👎','❌','⛔','🛑','✖️','thumbsdown','x','cross_mark']);
export class DangerousConfirmations {
 private pending=new Map<string,Pending>();
 constructor(private ttlMs=600000){}
 /**
  * A request made from a group still asks the owner, but in their DM. The group grant approved the task, not this
  * exact external action, and guests share that conversation. Before, a group-started worker's first external command
  * threw "Dangerous actions require a direct owner DM" and the work died on the spot (Nov 22, twice in one turn).
  */
 private routeOf(message:IncomingMessage):Route|undefined{
  const dm=localDMScope(message);
  if(dm)return {owner:dm.owner,chat:dm.chat,transport:dm.transport,account:dm.account,send:dm.send,react:dm.react,fromGroup:false,current:()=>!!localDMScope(message)};
  const group=groupControl(message);
  if(group)return {owner:group.owner,chat:group.dm.chat,transport:group.dm.transport,account:group.dm.account,send:group.dm.send,react:group.dm.react,fromGroup:true,current:()=>!!groupControl(message)};
  // A worker started from a group has the DM route but no device control; it can still ask the owner about this action.
  const dmRoute=approvalRoute(message);
  return dmRoute?{owner:message.senderId!,chat:dmRoute.chat,transport:dmRoute.transport,account:dmRoute.account,send:dmRoute.send,react:dmRoute.react,fromGroup:true,current:()=>!!approvalRoute(message)}:undefined;
 }
 /** Answered from the owner's DM: their own chat, or any of their DMs on that app for a group request. */
 private matches(p:Pending,s:{owner:string;chat:string;transport:string;account?:string}){
  return p.owner===s.owner&&p.transport===s.transport&&(p.fromGroup||p.chat===s.chat&&p.account===s.account);
 }
 async require(message:IncomingMessage,action:string,args:unknown,signal?:AbortSignal):Promise<void>{
  signal?.throwIfAborted();const route=this.routeOf(message);if(!route)throw new Error('Dangerous actions require a direct owner DM');
  if(this.pending.size>=128)throw new Error('Too many confirmations');
  const serialized=JSON.stringify(args);
  const preview=exactLocalActionPreview('shell',args),id=randomUUID();
  const digest=createHash('sha256').update(JSON.stringify({owner:route.owner,transport:route.transport,chat:route.chat,action,args})).digest('hex');
  // A bare /confirm or /cancel settles the only pending request; the ID is needed only when several wait.
  const text=['External action confirmation',...(route.fromGroup?['Requested from a group chat by your message there']:[]),action,preview,'Reply /confirm to allow, or /cancel to stop.','Or react to this message: 👍 allows, 👎 stops it.','If more than one is waiting: /confirm '+id+' or /cancel '+id,'Request '+digest].join('\n');
  if(outgoingText(text)!==text||Buffer.byteLength(text)>1900)throw new Error('Exact confirmation cannot fit one message');
  await new Promise<void>((resolve,reject)=>{
   let timer:ReturnType<typeof setTimeout>;
   const abort=()=>done(new Error('Confirmation aborted'));
   const done=(error?:Error)=>{if(!this.pending.delete(id))return;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve();};
   this.pending.set(id,{expires:Date.now()+this.ttlMs,owner:route.owner,chat:route.chat,transport:route.transport,account:route.account,fromGroup:route.fromGroup,current:route.current,done});
   timer=setTimeout(()=>done(new Error('Confirmation expired')),this.ttlMs);signal?.addEventListener('abort',abort,{once:true});
   if(signal?.aborted){abort();return;}
   // Offer the two thumbs on the message she just sent, so the owner can answer with one tap.
   const offer=(sent:void|{id?:string})=>{
    const messageId=sent&&typeof sent==='object'&&typeof sent.id==='string'?sent.id:undefined;
    logger.info({event:'confirmation_delivery',react:Boolean(route.react),id:Boolean(messageId),fromGroup:route.fromGroup,transport:route.transport},'Approval request delivered');
    if(!messageId||!route.react)return;
    const open=this.pending.get(id);if(open)open.messageId=messageId;
    const react=(emoji:string)=>Promise.resolve().then(()=>route.react!(messageId,emoji)).catch(error=>{logger.warn({event:'confirmation_thumb_failed',emoji,err:errorType(error)},'Could not offer a thumb');});
    return Promise.all([react('👍'),react('👎')]);
   };
   Promise.resolve().then(()=>route.send(text)).then(offer).catch(()=>done(new Error('Confirmation delivery failed')));
  });
  if(JSON.stringify(args)!==serialized)throw new Error('Action changed during confirmation');
  signal?.throwIfAborted();if(!route.current())throw new Error('Owner DM session changed');
 }
 eligible(message:IncomingMessage){
  const s=localDMScope(message);if(!s)return [];
  return [...this.pending].filter(([,p])=>p.expires>Date.now()&&this.matches(p,s)&&p.current()).map(([id])=>({id,description:'external action'}));
 }
 settle(message:IncomingMessage,id:string,allow:boolean):boolean{
  if(!this.eligible(message).some(p=>p.id===id))return false;
  this.pending.get(id)!.done(allow?undefined:new Error('Owner denied'));return true;
 }
 /**
  * The owner answered with a thumb on her approval message instead of typing. Only their own DM counts, only the
  * message that carried the request, and only the two thumbs she offered: anything else is left alone.
  */
 async handleReaction(message:IncomingMessage):Promise<boolean>{
  const key=message.reactionKey;if(!key)return false;
  const allow=ALLOW.has(key.emoji.trim().toLowerCase())?true:DENY.has(key.emoji.trim().toLowerCase())?false:undefined;
  if(allow===undefined)return false;
  const s=localDMScope(message);if(!s)return false;
  const hit=[...this.pending].find(([,p])=>p.messageId===key.messageId&&p.expires>Date.now()&&this.matches(p,s)&&p.current());
  if(!hit)return false;
  const [id,p]=hit;
  p.done(allow?undefined:new Error('Owner denied'));
  await Promise.resolve().then(()=>s.send(allow?'Approved for this exact action only.':'Cancelled.')).catch(()=>undefined);
  return true;
 }
 close(){for(const p of [...this.pending.values()])p.done(new Error('Confirmation service closed'));}
 async handle(message:IncomingMessage):Promise<boolean>{
  const match=/^\/(confirm|cancel)\s+([a-f0-9-]{36})$/i.exec(message.text.trim());if(!match)return false;
  const s=consumeLocalCommand(message);if(!s)return true;const p=this.pending.get(match[2]!);
  const valid=!!p&&p.expires>Date.now()&&this.matches(p,s)&&p.current();
  if(valid)p!.done(match[1]!.toLowerCase()==='confirm'?undefined:new Error('Owner denied'));
  await s.send(valid?'Recorded for this exact action only.':'Unavailable, expired or unauthorized.');return true;
 }
}
export const dangerousConfirmations=new DangerousConfirmations();

import type {IncomingMessage} from './types.js';
import {concealedText,type LocalDevices,type ApprovalNotice} from './local-devices.js';
import {APPROVE_REACTIONS,DENY_REACTIONS,consumeLocalCommand,groupControl,localDMScope,type DMReact} from './local-dm-context.js';
import {outgoingText} from './outgoing-text.js';
import {config} from './config.js';
import {randomUUID} from 'node:crypto';
import {logger} from './logger.js';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
/** A request the owner can still answer; ten minutes, because a minute expired before they had looked at it. */
const TTL_MS=600000;
const idOf=(sent:void|{id?:string})=>sent&&typeof sent==='object'&&typeof sent.id==='string'?sent.id:undefined;
export class LocalDMControl {
 private routes=new Map<string,{owner:string;chat:string;transport:string;account?:string;current:()=>boolean;expires:number;scope:object;fromGroup?:boolean;messageId?:string}>();
 /** An approval is settled from the DM it was sent to; one asked for in a group, from any of that owner's DMs on that app (never the group). */
 private matches(r:{owner:string;chat:string;transport:string;account?:string;fromGroup?:boolean},s:{owner:string;chat:string;transport:string;account?:string}){return r.owner===s.owner&&r.transport===s.transport&&(r.fromGroup||r.chat===s.chat&&r.account===s.account);}
 private prune(){for(const [id,r] of this.routes)if(r.expires<=Date.now()||!r.current())this.routes.delete(id);}
 /** Background work asked for from a group, waiting on the owner's yes in their DM. */
 private tasks=new Map<string,{owner:string;transport:string;expires:number;done:(allow:boolean)=>void;messageId?:string}>();
 /**
  * A worker started from a group runs on the owner's machines over ssh with no per-command approval, so the task itself
  * is approved first, in the owner's DM (Nov 12: a shell approval went unanswered and she started a worker for the same
  * thing instead). Resolves false when denied, unanswered after ten minutes, or the DM cannot be reached.
  */
 async requestTask(message:IncomingMessage,task:string,ttlMs=TTL_MS,signal?:AbortSignal):Promise<boolean>{
  if(signal?.aborted)return false;
  const group=groupControl(message);if(!group)return false;
  for(const [id,t] of this.tasks)if(t.expires<=Date.now())this.tasks.delete(id);
  if(this.tasks.size>=64)return false;
  const id=randomUUID(),normalized=outgoingText(task.replace(/\s+/g,' ').trim());
  // Show the whole task, never a silent truncation: a destructive tail past the cut would otherwise be approved blind.
  // If one approval message cannot carry it, fail closed rather than ask the owner to approve what they cannot see.
  const text=['Background work approval','Requested from a group chat by your message there','Task: '+normalized,'Reply /approve to start it or /deny to stop it. Or react 👍 or 👎 to this message.','Approving also lets ordinary commands from your own messages in that group run for the next 10 minutes; anything destructive still asks.','If more than one is waiting: /approve '+id+' or /deny '+id].join('\n');
  if(!normalized||concealedText.test(normalized)||outgoingText(text)!==text||Buffer.byteLength(text)>1900){
   logger.warn({event:'background_approval_unpreviewable'},'Background work approval cannot be shown in full');
   await Promise.resolve().then(()=>group.dm.send('A background work request was blocked: it is too long or contains hidden characters to show in full for approval.')).catch(()=>undefined);
   return false;
  }
  const react:DMReact|undefined=group.dm.react;
  return new Promise<boolean>(resolve=>{
   const onAbort=()=>done(false);
   const timer=setTimeout(()=>done(false),ttlMs);timer.unref?.();
   const done=(allow:boolean)=>{if(!this.tasks.delete(id))return;clearTimeout(timer);signal?.removeEventListener('abort',onAbort);resolve(allow);};
   signal?.addEventListener('abort',onAbort,{once:true});
   const record=(sent:void|{id?:string})=>{
    const messageId=idOf(sent);if(!messageId)return;
    const open=this.tasks.get(id);if(open)open.messageId=messageId;
    if(react)void Promise.allSettled([react(messageId,'👍'),react(messageId,'👎')]);
   };
   this.tasks.set(id,{owner:group.owner,transport:group.dm.transport,expires:Date.now()+ttlMs,done});
   Promise.resolve().then(()=>group.dm.send(text)).then(record).catch(()=>done(false));
  });
 }
 private waitingTasks(s:{owner:string;transport:string}){return [...this.tasks].filter(([,t])=>t.expires>Date.now()&&t.owner===s.owner&&t.transport===s.transport).map(([id])=>id);}
 approvalContext(message:IncomingMessage){
  const dm=localDMScope(message),group=dm?undefined:groupControl(message);
  // From a group the approval goes to the owner's DM: guests never see it and cannot answer it.
  const s=dm?{owner:dm.owner,chat:dm.chat,transport:dm.transport,account:dm.account,send:dm.send,react:dm.react}:group?{owner:group.owner,chat:group.dm.chat,transport:group.dm.transport,account:group.dm.account,send:group.dm.send,react:group.dm.react}:undefined;
  if(!s)throw new Error('Private owner DM required');
  const live=()=>dm?!!localDMScope(message):!!groupControl(message);
  const scope={};
  return {scope,dm:{owner:s.owner,transport:s.transport,chat:s.chat,account:s.account},current:live,notify:async(owner:string,n:ApprovalNotice)=>{
   this.prune();if(owner!==s.owner||!live()||this.routes.size>=4096)throw new Error('Approval unavailable');
   const entry:{owner:string;chat:string;transport:string;account?:string;current:()=>boolean;expires:number;scope:object;fromGroup?:boolean;messageId?:string}={owner,chat:s.chat,transport:s.transport,account:s.account,current:live,expires:Date.now()+TTL_MS,scope,...(group?{fromGroup:true}:{})};
   this.routes.set(n.approvalId,entry);
   // Exact bytes must fit one message. Never split or truncate approvals.
   const text=['Local device action approval',...(group?['Requested from a group chat by your message there']:[]),'Device '+n.deviceId,'Action '+n.action,n.preview,'Request '+n.digest,'Approve only if this exact action is yours.','Reply /approve to allow or /deny to stop. Or react 👍 or 👎 to this message.',...(group?['Approving also lets ordinary commands from your own messages in that group run for the next 10 minutes; anything destructive still asks.']:[]),'If more than one is waiting: /approve '+n.approvalId+' or /deny '+n.approvalId].join('\n');
   if(outgoingText(text)!==text||Buffer.byteLength(text)>1900){this.routes.delete(n.approvalId);throw new Error('Approval too long');}
   try{
    const messageId=idOf(await s.send(text));
    logger.info({event:'local_approval_delivery',react:Boolean(s.react),id:Boolean(messageId),fromGroup:Boolean(group)},'Device approval delivered');
    if(messageId){entry.messageId=messageId;if(s.react)await Promise.allSettled([s.react(messageId,'👍'),s.react(messageId,'👎')]);}
   }catch{this.routes.delete(n.approvalId);throw new Error('Approval delivery failed');}
  }};
 }
 eligible(message:IncomingMessage,devices:LocalDevices|undefined){
  const s=localDMScope(message);if(!s||!devices)return [];
  this.prune();return [...this.routes].filter(([id,r])=>this.matches(r,s)&&r.current()&&devices.eligibleApproval(s.owner,id,r.scope)).map(([id])=>({id,description:'local device action'}));
 }
 /** Background-work approvals waiting for the owner's DM, so /confirm and bare /approve see them like device actions. */
 eligibleTasks(message:IncomingMessage){
  const s=localDMScope(message);if(!s)return [];
  return [...this.tasks].filter(([,t])=>t.expires>Date.now()&&t.owner===s.owner&&t.transport===s.transport).map(([id])=>({id,description:'background work'}));
 }
 async settle(message:IncomingMessage,devices:LocalDevices|undefined,id:string,allow:boolean):Promise<boolean>{
  const s=localDMScope(message);if(!s)return false;
  const task=this.tasks.get(id);
  if(task&&task.expires>Date.now()&&task.owner===s.owner&&task.transport===s.transport){task.done(allow);return true;}
  if(!devices||!this.eligible(message,devices).some(r=>r.id===id))return false;
  const route=this.routes.get(id)!;this.routes.delete(id);
  return devices.approve(s.owner,id,allow,route.scope);
 }
 /**
  * The owner answered an approval with a thumb instead of typing. Same rules as /approve: their own DM, the message the
  * request was sent as, and only the two thumbs she offered. An unrelated reaction answers nothing.
  */
 async handleReaction(message:IncomingMessage,devices:LocalDevices|undefined):Promise<boolean>{
  const key=message.reactionKey;if(!key)return false;
  const emoji=key.emoji.trim().toLowerCase();
  const allow=APPROVE_REACTIONS.has(emoji)?true:DENY_REACTIONS.has(emoji)?false:undefined;
  if(allow===undefined)return false;
  const s=localDMScope(message);if(!s)return false;
  const task=[...this.tasks].find(([,t])=>t.messageId===key.messageId&&t.expires>Date.now()&&t.owner===s.owner&&t.transport===s.transport);
  if(task){const [,t]=task;t.done(allow);await Promise.resolve().then(()=>s.send(allow?'Approved, starting it now.':'Denied.')).catch(()=>undefined);return true;}
  this.prune();
  const hit=[...this.routes].find(([,r])=>r.messageId===key.messageId&&this.matches(r,s)&&r.current());
  if(!hit)return false;
  const [id,route]=hit;
  this.routes.delete(id);
  const accepted=Boolean(devices)&&await devices!.approve(s.owner,id,allow,route.scope);
  await Promise.resolve().then(()=>s.send(accepted?(allow?'Approved, running it now.':'Denied.'):'That request expired or was already answered.')).catch(()=>undefined);
  return true;
 }
 async handle(message:IncomingMessage,devices:LocalDevices|undefined):Promise<boolean>{
  if(!['telegram','discord','whatsapp'].includes(message.transport))return false;
  const command=/^\/(pair|devices|revoke|approve|deny)(?:\s+(.*))?$/i.exec(message.text.trim());
  if(!command)return false;
  const s=consumeLocalCommand(message);if(!s)return true;
  const kind=command[1]!.toLowerCase(),arg=command[2]?.trim()??'';
  if(!devices&&kind!=='approve'&&kind!=='deny'){await s.send('Local devices are not enabled.');return true;}
  try{
   if(kind==='pair'){
    if(arg)throw new Error('No arguments');
    const pair=await devices!.issuePairCode(s.owner);
    if(!localDMScope(message))throw new Error('Session changed');
    // One copyable command: kamakura setup pairs, remembers the server and starts at every login.
    const minutes=Math.max(1,Math.round((pair.expiresAt-Date.now())/60000));
    await s.send([`One-time pairing code (expires in ${minutes} min): ${pair.code}`,'On your own computer, run:',`kamakura setup ${pair.code}${config.localDevices.publicUrl?' --server '+config.localDevices.publicUrl:''}`,'Add --auto-resume to have it start resumed after reboots. Never share this code.'].join('\n'));
   }else if(kind==='devices'){
    if(arg)throw new Error('No arguments');
    const list=await devices!.list(s.owner);
    if(!localDMScope(message))throw new Error('Session changed');
    const text=list.length?list.map(d=>[d.deviceId,d.name,d.connected?'connected':'offline',d.paused?'paused':'ready'].join(' ')).join('\n'):'No paired local devices.';
    await s.send(text.length>1800?text.slice(0,1800).split('\n').slice(0,-1).join('\n')+'\nMore devices omitted.':text);
   }else if(kind==='revoke'){
    if(!UUID.test(arg))throw new Error('Invalid ID');
    await devices!.revoke(s.owner,arg);await s.send('Device revoked. Active connections and pending actions are stopped.');
   }else{
    // A bare /approve or /deny settles the only request waiting for this owner, like /confirm; an ID picks one of several.
    let id=arg.toLowerCase();
    if(!id){
     const waiting=devices?this.eligible(message,devices):[];
     const tasks=this.waitingTasks(s);
     if(tasks.length===1&&!waiting.length){this.tasks.get(tasks[0]!)!.done(kind==='approve');await s.send(kind==='approve'?'Approved, starting it now.':'Denied.');return true;}
     if(tasks.length&&(tasks.length>1||waiting.length)){await s.send('More than one request is waiting: reply with its ID, e.g. /'+kind+' '+(waiting[0]?.id??tasks[0]));return true;}
     if(waiting.length!==1){await s.send(waiting.length?'More than one request is waiting: reply with its ID, e.g. /'+kind+' '+waiting[0]!.id:'Nothing is waiting for approval. A request expires after a minute; ask again.');return true;}
     id=waiting[0]!.id;
    }
    if(!UUID.test(id)){await s.send('That is not a request ID. Reply /'+kind+' on its own to answer the only waiting request.');return true;}
    const task=this.tasks.get(id);
    if(task&&task.owner===s.owner&&task.transport===s.transport&&task.expires>Date.now()){task.done(kind==='approve');await s.send(kind==='approve'?'Approved, starting it now.':'Denied.');return true;}
    this.prune();const route=this.routes.get(id);
    const valid=devices&&route&&this.matches(route,s)&&route.current()&&localDMScope(message);
    const accepted=!!valid&&await devices.approve(s.owner,id,kind==='approve',route.scope);
    if(valid)this.routes.delete(id);
    await s.send(accepted?(kind==='approve'?'Approved, running it now.':'Denied.'):'That request expired or was already answered. A request expires after a minute; ask again.');
   }
  }catch(error){
   logger.warn({event:'local_device_command_failed',command:kind,error:String((error as Error)?.message??error).slice(0,160)},'Local device command failed');
   if(localDMScope(message))await s.send('Local device command unavailable.');
  }
  return true;
 }
}
export const localDMControl=new LocalDMControl();

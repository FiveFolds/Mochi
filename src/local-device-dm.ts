import type {IncomingMessage} from './types.js';
import type {LocalDevices,ApprovalNotice} from './local-devices.js';
import {consumeLocalCommand,groupControl,localDMScope} from './local-dm-context.js';
import {outgoingText} from './outgoing-text.js';
import {config} from './config.js';

export class LocalDMControl {
 private routes=new Map<string,{owner:string;chat:string;transport:string;account?:string;current:()=>boolean;expires:number;scope:object;fromGroup?:boolean}>();
 /** An approval is settled from the DM it was sent to; one asked for in a group, from any of that owner's DMs on that app (never the group). */
 private matches(r:{owner:string;chat:string;transport:string;account?:string;fromGroup?:boolean},s:{owner:string;chat:string;transport:string;account?:string}){return r.owner===s.owner&&r.transport===s.transport&&(r.fromGroup||r.chat===s.chat&&r.account===s.account);}
 private prune(){for(const [id,r] of this.routes)if(r.expires<=Date.now()||!r.current())this.routes.delete(id);}
 approvalContext(message:IncomingMessage){
  const dm=localDMScope(message),group=dm?undefined:groupControl(message);
  // From a group the approval goes to the owner's DM: guests never see it and cannot answer it.
  const s=dm?{owner:dm.owner,chat:dm.chat,transport:dm.transport,account:dm.account,send:dm.send}:group?{owner:group.owner,chat:group.dm.chat,transport:group.dm.transport,account:group.dm.account,send:group.dm.send}:undefined;
  if(!s)throw new Error('Private owner DM required');
  const live=()=>dm?!!localDMScope(message):!!groupControl(message);
  const scope={};
  return {scope,dm:{owner:s.owner,transport:s.transport,chat:s.chat,account:s.account},current:live,notify:async(owner:string,n:ApprovalNotice)=>{
   this.prune();if(owner!==s.owner||!live()||this.routes.size>=4096)throw new Error('Approval unavailable');
   this.routes.set(n.approvalId,{owner,chat:s.chat,transport:s.transport,account:s.account,current:live,expires:Date.now()+60000,scope,...(group?{fromGroup:true}:{})});
   // Exact bytes must fit one message. Never split or truncate approvals.
   const text=['Local device action approval',...(group?['Requested from a group chat by your message there']:[]),'Device '+n.deviceId,'Action '+n.action,n.preview,'Request '+n.digest,'Approve only if this exact action is yours.','/approve '+n.approvalId,'/deny '+n.approvalId].join('\n');
   if(outgoingText(text)!==text||Buffer.byteLength(text)>1900){this.routes.delete(n.approvalId);throw new Error('Approval too long');}
   try{await s.send(text);}catch{this.routes.delete(n.approvalId);throw new Error('Approval delivery failed');}
  }};
 }
 eligible(message:IncomingMessage,devices:LocalDevices|undefined){
  const s=localDMScope(message);if(!s||!devices)return [];
  this.prune();return [...this.routes].filter(([id,r])=>this.matches(r,s)&&r.current()&&devices.eligibleApproval(s.owner,id,r.scope)).map(([id])=>({id,description:'local device action'}));
 }
 async settle(message:IncomingMessage,devices:LocalDevices|undefined,id:string,allow:boolean):Promise<boolean>{
  const s=localDMScope(message);if(!s||!devices||!this.eligible(message,devices).some(r=>r.id===id))return false;
  const route=this.routes.get(id)!;this.routes.delete(id);
  return devices.approve(s.owner,id,allow,route.scope);
 }
 async handle(message:IncomingMessage,devices:LocalDevices|undefined):Promise<boolean>{
  if(!['telegram','discord','whatsapp'].includes(message.transport))return false;
  const command=/^\/(pair|devices|revoke|approve|deny)(?:\s+(.*))?$/i.exec(message.text.trim());
  if(!command)return false;
  const s=consumeLocalCommand(message);if(!s)return true;
  if(!devices){await s.send('Local devices are not enabled.');return true;}
  const kind=command[1]!.toLowerCase(),arg=command[2]?.trim()??'';
  try{
   if(kind==='pair'){
    if(arg)throw new Error('No arguments');
    const pair=await devices.issuePairCode(s.owner);
    if(!localDMScope(message))throw new Error('Session changed');
    // One copyable command: kama setup pairs, remembers the server and starts at every login.
    const minutes=Math.max(1,Math.round((pair.expiresAt-Date.now())/60000));
    await s.send([`One-time pairing code (expires in ${minutes} min): ${pair.code}`,'On your own computer, run:',`kama setup ${pair.code}${config.localDevices.publicUrl?' --server '+config.localDevices.publicUrl:''}`,'Add --auto-resume to have it start resumed after reboots. Never share this code.'].join('\n'));
   }else if(kind==='devices'){
    if(arg)throw new Error('No arguments');
    const list=await devices.list(s.owner);
    if(!localDMScope(message))throw new Error('Session changed');
    const text=list.length?list.map(d=>[d.deviceId,d.name,d.connected?'connected':'offline',d.paused?'paused':'ready'].join(' ')).join('\n'):'No paired local devices.';
    await s.send(text.length>1800?text.slice(0,1800).split('\n').slice(0,-1).join('\n')+'\nMore devices omitted.':text);
   }else{
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(arg))throw new Error('Invalid ID');
    if(kind==='revoke'){
     await devices.revoke(s.owner,arg);await s.send('Device revoked. Active connections and pending actions are stopped.');
    }else{
     this.prune();const route=this.routes.get(arg);
     const valid=route&&this.matches(route,s)&&route.current()&&localDMScope(message);
     const accepted=!!valid&&await devices.approve(s.owner,arg,kind==='approve',route.scope);
     if(valid)this.routes.delete(arg);
     await s.send(accepted?'Recorded for this action only.':'Unavailable, expired or unauthorized.');
    }
   }
  }catch{if(localDMScope(message))await s.send('Local device command unavailable.');}
  return true;
 }
}
export const localDMControl=new LocalDMControl();

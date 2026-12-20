import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../src/config.js';
import {bindLocalDM,bindGroupUpload,bindGroupControl} from '../src/local-dm-context.js';
import {DangerousConfirmations} from '../src/dangerous-confirmations.js';
import {LocalDMControl} from '../src/local-device-dm.js';
import {handleConfirmation} from '../src/confirmation-router.js';
import type {IncomingMessage} from '../src/types.js';
import type {LocalDevices} from '../src/local-devices.js';
const owner='approval-test-owner',other='approval-other';
const tick=()=>new Promise(r=>setTimeout(r,5));
function msg(text:string,out:string[]=[],fields:Partial<IncomingMessage>={},active=()=>true){
 const m={transport:'discord',chatId:'dm:test',senderId:owner,sender:owner,authenticatedOwner:true,isGroup:false,text,id:randomUUID(),timestamp:Date.now(),...fields} as IncomingMessage;
 bindLocalDM(m,active,async s=>{out.push(s)});return m;
}
test('bare cloud zero/one/many, owner/DM isolation, explicit selection and concurrent duplicate single-use',async()=>{
 config.sandbox.allowed.add(owner);config.sandbox.allowed.add(other);
 const c=new DangerousConfirmations(300),l=new LocalDMControl(),out:string[]=[];
 try{
 await handleConfirmation(msg('/confirm',out),undefined,c,l);assert.match(out.pop()!,/No pending/);
 let executed=0;const a=c.require(msg('task',out),'run_command',{command:'rm -rf /work/a'}).then(()=>{executed++});await tick();
 for(const fields of [{chatId:'foreign'},{senderId:other},{transport:'whatsapp' as const}]){
  const foreign:string[]=[];await handleConfirmation(msg('/confirm',foreign,fields),undefined,c,l);assert.match(foreign[0]!,/No pending/);assert.equal(executed,0);
 }
 const nonce=out[0]!.match(/\/confirm ([a-f0-9-]+)/)![1]!;assert.match(out[0]!,/Reply \/confirm to allow, or \/cancel to stop\./,'bare form advertised first');
 await handleConfirmation({...msg('/confirm')},undefined,c,l);assert.equal(executed,0);
 const modified=msg('/cancel');modified.text='/confirm';await handleConfirmation(modified,undefined,c,l);assert.equal(executed,0);
 await Promise.all([handleConfirmation(msg('  /CoNfIrM  '),undefined,c,l),handleConfirmation(msg('/confirm'),undefined,c,l)]);await a;assert.equal(executed,1);
 await handleConfirmation(msg('/confirm '+nonce),undefined,c,l);assert.equal(executed,1);
 const p1=c.require(msg('task',out),'run_command',{command:'rm -rf /work/a'}),p2=c.require(msg('task',out),'run_command',{command:'rm -rf /work/b'});
 const denied=Promise.all([assert.rejects(p1),assert.rejects(p2)]);await tick();
 await handleConfirmation(msg('/cancel',out),undefined,c,l);assert.match(out.at(-1)!,/More than one/);assert.equal(c.eligible(msg('task')).length,2);
 for(const p of c.eligible(msg('task')))await handleConfirmation(msg('/cancel '+p.id),undefined,c,l);
 await denied;await handleConfirmation(msg('/cancel',out),undefined,c,l);assert.match(out.at(-1)!,/No pending/);
 }finally{c.close();config.sandbox.allowed.delete(owner);config.sandbox.allowed.delete(other)}
});
test('a thumb on her own approval message answers it; the other thumb cancels',async()=>{
 config.sandbox.allowed.add(owner);
 try{
  const c=new DangerousConfirmations(5000),out:string[]=[],reacted:string[]=[];
  let active=true;
  const request=(text:string)=>{
   const m={transport:'discord',chatId:'dm:test',senderId:owner,sender:owner,authenticatedOwner:true,isGroup:false,text,id:randomUUID(),timestamp:Date.now()} as IncomingMessage;
   bindLocalDM(m,()=>active,async s=>{out.push(s);return {id:'approval-1'};},undefined,undefined,async(id,emoji)=>{reacted.push(id+' '+emoji)});
   return m;
  };
  const reaction=(emoji:string)=>{
   const m={transport:'discord',chatId:'dm:test',senderId:owner,sender:owner,authenticatedOwner:true,isGroup:false,text:'[reaction]',id:'approval-1',timestamp:Date.now(),reactionKey:{messageId:'approval-1',emoji}} as IncomingMessage;
   bindLocalDM(m,()=>active,async s=>{out.push(s);return {};});
   return m;
  };
  // She offers both thumbs on the message she just sent, without blocking delivery.
  let allowed=0;const p=c.require(request('task'),'run_command',{command:'rm -rf /work/a'}).then(()=>{allowed++});
  await tick();
  assert.deepEqual(reacted.sort(),['approval-1 👍','approval-1 👎'].sort(),'both thumbs offered on her own message');
  await handleConfirmation(reaction('👎'),undefined,c,new LocalDMControl());
  await assert.rejects(p);assert.equal(allowed,0);assert.match(out.at(-1)!,/Cancelled/);
  // A thumb with no matching request, or on someone else's message, is still swallowed and changes nothing.
  const other=c.require(request('task'),'run_command',{command:'rm -rf /work/b'}).then(()=>{allowed++});
  await tick();
  await handleConfirmation({...reaction('👍'),reactionKey:{messageId:'not-ours',emoji:'👍'}},undefined,c,new LocalDMControl());
  await handleConfirmation({...reaction('🤷'),reactionKey:{messageId:'approval-1',emoji:'🤷'}},undefined,c,new LocalDMControl());
  assert.equal(c.eligible(request('task')).length,1,'still waiting: neither an unknown message nor an unrelated emoji answers it');
  await handleConfirmation(reaction('👍'),undefined,c,new LocalDMControl());
  await other;assert.equal(allowed,1);assert.match(out.at(-1)!,/Approved/);
  c.close();
 }finally{config.sandbox.allowed.delete(owner)}
});
// WhatsApp: she cannot offer the thumbs herself, so the owner's own 👍 (with their skin tone) on the request answers it.
test('on WhatsApp the owner\'s own thumb on the request answers it, with no thumbs offered by her',async()=>{
 config.sandbox.allowed.add(owner);
 try{
  const c=new DangerousConfirmations(5000),out:string[]=[];
  const request={transport:'whatsapp',chatId:'15551234567@s.whatsapp.net',senderId:owner,sender:owner,authenticatedOwner:true,isGroup:false,text:'task',id:randomUUID(),timestamp:Date.now()} as IncomingMessage;
  bindLocalDM(request,()=>true,async s=>{out.push(s);return {id:'wa-approval'};});
  let allowed=0;const p=c.require(request,'run_command',{command:'rm -rf /work/c'}).then(()=>{allowed++});
  await tick();
  assert.match(out[0]!,/react to this message: 👍 allows/);
  const thumb={transport:'whatsapp',chatId:'15551234567@s.whatsapp.net',senderId:owner,sender:owner,authenticatedOwner:true,isGroup:false,text:'[reaction]',id:randomUUID(),timestamp:Date.now(),reactionKey:{messageId:'wa-approval',emoji:'👍🏻'}} as IncomingMessage;
  bindLocalDM(thumb,()=>true,async s=>{out.push(s);return {};});
  assert.equal(await handleConfirmation(thumb,undefined,c,new LocalDMControl()),true);
  await p;assert.equal(allowed,1);assert.match(out.at(-1)!,/Approved/);
  c.close();
 }finally{config.sandbox.allowed.delete(owner)}
});
test('expired, stale session, quoted/forwarded, replay and argument mutation never execute',async()=>{
 config.sandbox.allowed.add(owner);
 try{for(const mode of ['expire','stale','mutate','quote','forward'] as const){
 const c=new DangerousConfirmations(30),l=new LocalDMControl(),out:string[]=[],args={command:'rm -rf /work/a'};let active=true;
 const p=c.require(msg('task',out,{},()=>active),'run_command',args);const rejected=assert.rejects(p);await tick();
 if(mode==='expire')await new Promise(r=>setTimeout(r,35));if(mode==='stale')active=false;if(mode==='mutate')args.command='rm -rf /work/b';
 const m=msg('/confirm',out,mode==='quote'?{replyContext:{id:'old',text:'/confirm'}}:mode==='forward'?{credentialEligible:false}:{});
 await handleConfirmation(m,undefined,c,l);if(mode==='quote'||mode==='forward')assert.equal(c.eligible(msg('task')).length,1);
  await rejected;c.close();
  }}finally{config.sandbox.allowed.delete(owner)}
});
test('local device routes and background work settle through /confirm and /approve, and no queue is ignored',async()=>{
 config.sandbox.allowed.add(owner);
 try{
  const cloud=new DangerousConfirmations(5000),control=new LocalDMControl(),out:string[]=[];
  // 1. /confirm <local device UUID> settles a device action route, not only cloud confirmations.
  const approvalId=randomUUID();
  await control.approvalContext(msg('task',out)).notify(owner,{approvalId,deviceId:'dev-1',action:'shell',preview:'ls',digest:'d'});
  const approved:{id:string;allow:boolean}[]=[];
  const devices={eligibleApproval:(_o:string,id:string)=>id===approvalId,approve:async(_o:string,id:string,allow:boolean)=>{approved.push({id,allow});return id===approvalId;}} as unknown as LocalDevices;
  await handleConfirmation(msg('/confirm '+approvalId,out),devices,cloud,control);
  assert.deepEqual(approved,[{id:approvalId,allow:true}]);
  assert.match(out.at(-1)!,/Recorded for this exact action only/);
  // 2. /confirm <task UUID> resolves background work, and its prompt carries that UUID for an explicit reply.
  const dmSent:string[]=[],group=groupMsg(dmSent);
  const started=control.requestTask(group,'short background task');
  await tick();
  const taskId=dmSent[0]!.match(/If more than one is waiting: \/approve ([a-f0-9-]{36})/)![1]!;
  await handleConfirmation(msg('/confirm '+taskId,out),devices,cloud,control);
  assert.equal(await started,true);
  assert.match(out.at(-1)!,/Approved, starting it now/);
  // 3. A bare /approve settles the only cloud confirmation instead of ignoring that queue.
  let cloudDone=0;
  const cp=cloud.require(msg('task',out),'run_command',{command:'rm -rf /work/x'}).then(()=>{cloudDone++});
  await tick();
  await handleConfirmation(msg('/approve',out),devices,cloud,control);
  await cp;assert.equal(cloudDone,1);assert.match(out.at(-1)!,/Recorded for this exact action only/);
  // 4. Cloud and background work pending together: a bare word asks for an ID and lists both, never picks one blindly.
  const dmSent2:string[]=[],group2=groupMsg(dmSent2),task2=control.requestTask(group2,'second background task');
  await tick();
  const cp2=cloud.require(msg('task',out),'run_command',{command:'rm -rf /work/y'}),cloudRejected=assert.rejects(cp2);
  await tick();
  await handleConfirmation(msg('/approve',out),devices,cloud,control);
  const ambiguity=out.at(-1)!;
  assert.match(ambiguity,/More than one pending request/);
  const task2Id=dmSent2[0]!.match(/If more than one is waiting: \/approve ([a-f0-9-]{36})/)![1]!;
  const cloudId=cloud.eligible(msg('probe'))[0]!.id;
  assert.match(ambiguity,new RegExp(task2Id));
  assert.match(ambiguity,new RegExp(cloudId));
  assert.match(ambiguity,/background work/);
  assert.match(ambiguity,/external action/);
  await handleConfirmation(msg('/deny '+task2Id,out),devices,cloud,control);
  assert.equal(await task2,false);
  await handleConfirmation(msg('/cancel '+cloudId,out),devices,cloud,control);
  await cloudRejected;
 }finally{config.sandbox.allowed.delete(owner)}
});
function groupMsg(sent:string[]):IncomingMessage{
 const m={transport:'discord',chatId:'channel:1',senderId:owner,sender:owner,authenticatedOwner:true,isGroup:true,id:randomUUID(),text:'start work',timestamp:Date.now()} as IncomingMessage;
 bindGroupUpload(m,()=>true,async()=>({receipt:'r'}));
 bindGroupControl(m,{chat:'dm:test',transport:'discord',send:async text=>{sent.push(text)},upload:async()=>({receipt:'r'})});
 return m;
}

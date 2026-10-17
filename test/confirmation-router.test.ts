import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../src/config.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import {DangerousConfirmations} from '../src/dangerous-confirmations.js';
import {LocalDMControl} from '../src/local-device-dm.js';
import {handleConfirmation} from '../src/confirmation-router.js';
import type {IncomingMessage} from '../src/types.js';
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

import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../src/config.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import {DangerousConfirmations,dangerousConfirmations} from '../src/dangerous-confirmations.js';
import {externalConsequence,consequenceSchema} from '../src/external-policy.js';
import {workTools} from '../src/work-tools.js';
import {sandboxes} from '../src/sandbox.js';
import type {IncomingMessage} from '../src/types.js';
test('known external purpose overrides box-local/normal declaration, not local file permissions',()=>{
 for(const purpose of ['Pay invoice','Purchase subscription','Place an order','Checkout','Change account password','Update account settings','Sign up','Delete the account','Send email','Post message','Publish post'])assert.equal(externalConsequence('box_local',purpose),true,purpose);
 for(const purpose of ['chmod local file','iptables box firewall','Remove box data','Install box package','Read public page'])assert.equal(externalConsequence('box_local',purpose),false,purpose);
 assert.throws(()=>consequenceSchema.parse('already_confirmed'));
});
test('external action expiry, stale origin, quoted approval and changed bound browser args cannot execute',async()=>{
 const owner='93';config.sandbox.allowed.add(owner);config.telegramAllowed.add(owner);
 const oldPy=sandboxes.execPython,oldRequire=dangerousConfirmations.require;let executed=0;
 sandboxes.execPython=async()=>{executed++;return {text:'mock only',images:[]}};
 function incoming(text:string,out:string[],active=()=>true,quoted=false){
 const m={transport:'telegram',chatId:owner,senderId:owner,sender:owner,authenticatedOwner:true,isGroup:false,id:randomUUID(),text,timestamp:Date.now(),...(quoted?{replyContext:{id:'q',text:'/confirm'}}:{})} as IncomingMessage;
 bindLocalDM(m,active,async t=>{out.push(t)});return m;
 }
 try{
 for(const mode of ['expire','stale','quote','mutate'] as const){
 const service=new DangerousConfirmations(55);dangerousConfirmations.require=service.require.bind(service);
 const out:string[]=[];let current=true;const tools=workTools(incoming('task',out,()=>current)),before=executed;
 const args={operation:'click',args:{element_token:'specific-button'},risk:'normal',purpose:'Purchase subscription',consequence:'purchase_order',requires_confirmation:false};
 const pending=(tools.desktop_cua!.execute! as Function)(args,{toolCallId:'external-bound',messages:[]}),rejected=assert.rejects(pending);
 await new Promise(r=>setTimeout(r,5));
 const nonce=out[0]!.match(/\/confirm ([a-f0-9-]+)/)![1]!;
 if(mode==='stale')current=false;
 if(mode==='mutate')args.args.element_token='different-button';
 if(mode!=='expire')await service.handle(incoming('/confirm '+nonce,out,()=>true,mode==='quote'));
 await rejected;assert.equal(executed,before,mode);
 await service.handle(incoming('/confirm '+nonce,out));assert.equal(executed,before);service.close();
 }
 }finally{sandboxes.execPython=oldPy;dangerousConfirmations.require=oldRequire;config.sandbox.allowed.delete(owner);config.telegramAllowed.delete(owner)}
});

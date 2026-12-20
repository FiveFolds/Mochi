import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Reminders,DeferDelivery,type Reminder} from '../src/reminders.js';
import {namespace,hash} from '../src/keys.js';
import {config} from '../src/config.js';
import {sandboxes} from '../src/sandbox.js';
import {reminders} from '../src/reminder-store.js';
import {followupTool,startFollowup,startWorkers,stopWorkers} from '../src/worker.js';
import type {IncomingMessage} from '../src/types.js';

const owner='1000001';
const incoming=():IncomingMessage=>({transport:'telegram',chatId:owner,senderId:owner,sender:'owner',id:'1',text:'check the download later',isGroup:false,credentialEligible:true,timestamp:Date.now()});

test('a scheduled task is deferred when it cannot start, never run twice after a lapsed start, and reported when it gives up',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'followup-')),r=new Reminders(join(dir,'reminders.sqlite'));
 try{
  await r.ready();const bucket=namespace(dir)+':'+hash('chat');const repo=(r as unknown as {repository:{transition(b:string,m:object,p:Partial<Reminder>):Promise<boolean>}}).repository;
  const id=await r.schedule('telegram','chat','alice','check the download',Date.now()+1100,{kind:'task',depth:1});
  await delay(1200);
  const delivered:Reminder[]=[];
  await r.tick(async item=>{delivered.push(item);if(item.kind==='task')throw new DeferDelivery(60000);});
  let [item]=await r.list('chat','alice');
  assert.equal(item!.state,'pending');assert.equal(item!.attempts,1);assert.ok(item!.due>Date.now()+50000,'deferred, not dropped');
  // Lapsed lease mid-start: the worker may already be running.
  await repo.transition(bucket,{id,state:'pending'},{state:'sending',claim:'lost',leaseUntil:0,due:0});
  delivered.length=0;await r.tick(async item=>{delivered.push(item);});
  assert.equal(delivered.length,1);assert.equal(delivered[0]!.kind,undefined);assert.match(delivered[0]!.text,/may not have run/);assert.doesNotMatch(delivered[0]!.text,/download/i,'the worker task is never read back');
  assert.deepEqual(await r.list('chat','alice'),[]);
  delivered.length=0;await r.tick(async item=>{delivered.push(item);});assert.equal(delivered.length,0,'never re-run');
  // Too many deferrals: report and stop.
  const second=await r.schedule('telegram','chat','alice','another check',Date.now()+60000,{kind:'task',depth:1});
  await repo.transition(bucket,{id:second,state:'pending'},{attempts:6,due:0});
  delivered.length=0;await r.tick(async item=>{delivered.push(item);if(item.kind==='task')throw new DeferDelivery();});
  assert.equal(delivered.length,2);assert.match(delivered[1]!.text,/couldn't start after several tries/);assert.doesNotMatch(delivered[1]!.text,/download/i);assert.deepEqual(await r.list('chat','alice'),[]);
  // Plain text reminders keep their old shape.
  const text=await r.schedule('telegram','chat','alice','stretch',Date.now()+60000);
  assert.equal((await r.list('chat','alice')).find(x=>x.id===text)!.kind,undefined);
 }finally{await r.close();await rm(dir,{recursive:true,force:true});}
});

test('follow-ups are offered only to authorized owners, capped at 5 pending and 3 deep',async()=>{
 const auth=sandboxes.authorized;config.telegramAllowed.add(owner);
 try{
  sandboxes.authorized=()=>false;assert.deepEqual(Object.keys(followupTool(incoming(),1)),[]);
  sandboxes.authorized=()=>true;
  const tools=followupTool(incoming(),1);assert.deepEqual(Object.keys(tools),['schedule_followup']);
  const run=(t:typeof tools,args:{delay_minutes:number;task:string})=>t.schedule_followup!.execute!(args,{toolCallId:'x',messages:[]}) as Promise<{id:number}>;
  await assert.rejects(run(followupTool(incoming(),4),{delay_minutes:10,task:'too deep'}),/chain limit/);
  for(let i=0;i<5;i++)await run(tools,{delay_minutes:10+i,task:'check '+i});
  await assert.rejects(run(tools,{delay_minutes:30,task:'one too many'}),/already has 5 follow-ups pending/);
  const pending=(await reminders.list(owner,owner)).filter(r=>r.kind==='task');
  assert.equal(pending.length,5);assert.ok(pending.every(r=>r.depth===1&&r.tier==='quick'&&r.due>Date.now()+9*60000));
 }finally{sandboxes.authorized=auth;}
});

test('a due follow-up defers instead of dropping when workers are unavailable or busy',async()=>{
 const original=globalThis.fetch,auth=sandboxes.authorized;sandboxes.authorized=()=>true;config.telegramAllowed.add(owner);
 assert.throws(()=>startFollowup(incoming(),'check',1),DeferDelivery,'workers not started yet');
 globalThis.fetch=(async(_u:unknown,init?:RequestInit)=>new Promise((_r,reject)=>init?.signal?.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}))) as typeof fetch;
 startWorkers(async()=>{});
 try{
  for(let i=0;i<config.workerConcurrency;i++)startFollowup(incoming(),'check '+i,1);
  assert.throws(()=>startFollowup(incoming(),'one more',1),DeferDelivery);
  }finally{stopWorkers();globalThis.fetch=original;sandboxes.authorized=auth;await reminders.close();sandboxes.stop();}
});

test('a non-task reminder retries at most five times and then stops',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'reminder-retry-')),r=new Reminders(join(dir,'reminders.sqlite'));
 try{
  await r.ready();const bucket=namespace(dir)+':'+hash('chat');
  const repo=(r as unknown as {repository:{transition(b:string,m:object,p:Partial<Reminder>):Promise<boolean>}}).repository;
  const id=await r.schedule('telegram','chat','alice','stretch',Date.now()+1000,{});
  await delay(1200);let delivered=0;
  for(let attempt=1;attempt<=5;attempt++){
   await r.tick(async()=>{delivered++;throw new Error('down');});
   const items=await r.list('chat','alice');
   if(attempt<5){
    assert.equal(items.length,1);assert.equal(items[0]!.state,'pending');assert.equal(items[0]!.attempts,attempt);
    await repo.transition(bucket,{id,state:'pending'},{due:0});
   }else assert.equal(items.length,0,'a failed reminder is no longer pending or sending');
  }
  assert.equal(delivered,5);await r.tick(async()=>{delivered++;});assert.equal(delivered,5,'a failed reminder is never retried');
 }finally{await r.close();await rm(dir,{recursive:true,force:true});}
});

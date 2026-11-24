import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JobLedger,interruptedNotice} from '../src/job-ledger.js';
import {BackgroundJobs} from '../src/jobs.js';
import type {IncomingMessage} from '../src/types.js';

const incoming=(id='123'):IncomingMessage=>({transport:'telegram',chatId:id,senderId:id,sender:'owner',id:'1',text:'do it',isGroup:false,timestamp:0});
const authorize=(m:IncomingMessage)=>!m.isGroup&&m.chatId===m.senderId;

test('ledger keeps running jobs privately on disk, redacts credentials, and reports each interruption once',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ledger-'));const path=join(dir,'workers-active.json');
 try{
  const ledger=new JobLedger(path);
  ledger.add({id:'a',transport:'discord',chat:'dm:1',owner:'91',task:'deploy with token sk-proj-abcdefghijklmnopqrstuvwxyz0123456789',startedAt:1});
  ledger.add({id:'b',transport:'telegram',chat:'5',owner:'5',task:'x'.repeat(500),startedAt:2});
  ledger.remove('b');
  assert.equal(statSync(path).mode&0o777,0o600);
  const taken=ledger.take();assert.deepEqual(taken.map(e=>e.id),['a']);assert.doesNotMatch(taken[0]!.task,/sk-proj-abcdefghij/);
  assert.deepEqual(ledger.take(),[],'reported once');
  writeFileSync(path,'{not json');assert.deepEqual(new JobLedger(path).take(),[]);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('finished jobs leave the ledger; jobs aborted by shutdown stay for the next boot to report',async()=>{
 const added:string[]=[],removed:string[]=[];
 const ledger={add:(e:{id:string})=>{added.push(e.id);},remove:(id:string)=>{removed.push(id);}};
 const done=new BackgroundJobs(async()=>'ok',async()=>{},authorize,{concurrency:2,timeoutMs:1000,ledger});
 const a=done.start(incoming(),'quick');await done.drain();
 assert.deepEqual(added,[a.id]);assert.deepEqual(removed,[a.id]);
 const stopping=new BackgroundJobs(async(_job,signal)=>new Promise<string>((_r,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true})),async()=>{},authorize,{concurrency:2,timeoutMs:60000,ledger});
 const b=stopping.start(incoming(),'long');stopping.stop();await stopping.drain();
 assert.ok(added.includes(b.id));assert.ok(!removed.includes(b.id),'interrupted by shutdown, kept for the next boot');
});

test('interruption notice quotes the owner request, never the worker task, and never offers an automatic replay',()=>{
 // 2026-10-30 16:55 the notice read the worker instructions back ("The owner wants to know... ssh -F /work/.ssh/config mac").
 const text=interruptedNotice('try doing\n ping   192.168.10.12?');
 assert.equal(text,'a restart interrupted what you asked for ("try doing ping 192.168.10.12?") before it finished. some steps may already have run. tell me if you want me to start it again.');
 assert.match(interruptedNotice(),/^a restart interrupted a task before it finished/,'entries written before this change carry no request');
 assert.ok(interruptedNotice('y'.repeat(900)).length<300);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ActivityLog,type ActivityEntry} from '../src/activity-log.js';
import {BackgroundJobs} from '../src/jobs.js';
import type {IncomingMessage} from '../src/types.js';

const incoming=(id='123'):IncomingMessage=>({transport:'telegram',chatId:id,senderId:id,sender:'owner',id:'1',text:'do it',isGroup:false,timestamp:0});
const authorize=(m:IncomingMessage)=>!m.isGroup&&m.chatId===m.senderId;
const entry=(i:number,over:Partial<ActivityEntry>={}):ActivityEntry=>({id:'j'+i,owner:'91',transport:'discord',chat:'dm:1',task:'task '+i,startedAt:i*1000,endedAt:i*1000+500,outcome:'done',summary:'result '+i,...over});

test('activity log is private, redacted, capped per owner and filtered to the owner chat, newest first',()=>{
 const dir=mkdtempSync(join(tmpdir(),'activity-'));const path=join(dir,'activity-log.json');
 try{
  const log=new ActivityLog(path);
  for(let i=1;i<=55;i++)log.record(entry(i));
  log.record(entry(100,{owner:'92',chat:'dm:2'}));
  log.record(entry(101,{task:'deploy with sk-proj-abcdefghijklmnopqrstuvwxyz0123456789',summary:'used key sk-proj-abcdefghijklmnopqrstuvwxyz0123456789 ok '+'x'.repeat(900)}));
  assert.equal(statSync(path).mode&0o777,0o600);
  const mine=log.recent('91','discord','dm:1',20);
  assert.equal(mine[0]!.id,'j101');assert.equal(mine[1]!.id,'j55');
  assert.doesNotMatch(mine[0]!.task+mine[0]!.summary,/sk-proj-abcdefghij/);assert.ok(mine[0]!.summary.length<=500);
  assert.equal(log.recent('91','discord','dm:1',1).length,1);
  assert.deepEqual(log.recent('92','discord','dm:1'),[],'other chats never leak');
  assert.equal(log.recent('92','discord','dm:2')[0]!.id,'j100');
  const all=JSON.parse(readFileSync(path,'utf8')) as ActivityEntry[];
  assert.equal(all.filter(e=>e.owner==='91').length,50,'per-owner cap');
  writeFileSync(path,'{broken');assert.deepEqual(new ActivityLog(path).recent('91','discord','dm:1'),[]);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('the job runner records each way a worker can end',async()=>{
 const recorded:ActivityEntry[]=[];const activity={record:(e:ActivityEntry)=>{recorded.push(e);}};
 const settings=(timeoutMs=60000)=>({concurrency:5,timeoutMs,perOwner:5,activity});
 const wait=(signal:AbortSignal)=>new Promise<string>((_r,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
 const outcome=async(run:ConstructorParameters<typeof BackgroundJobs>[0],act?:(jobs:BackgroundJobs,id:string)=>void,timeoutMs?:number)=>{
  const jobs=new BackgroundJobs(run,async()=>{},authorize,settings(timeoutMs));const {id}=jobs.start(incoming(),'the task');
  await new Promise(resolve=>setImmediate(resolve));act?.(jobs,id);await jobs.drain();return recorded.find(e=>e.id===id)!;
 };
 assert.equal((await outcome(async()=>'all done')).outcome,'done');
 assert.equal((await outcome(async()=>'all done')).summary,'all done');
 assert.equal((await outcome(async()=>{throw new Error('boom');})).outcome,'failed');
 assert.equal((await outcome(async(_j,signal)=>wait(signal),undefined,20)).outcome,'timed out');
 assert.equal((await outcome(async(_j,signal)=>wait(signal),(jobs,id)=>jobs.cancel(incoming(),id))).outcome,'cancelled');
 const stopped=await outcome(async(_j,signal)=>wait(signal),jobs=>jobs.stop());
 assert.equal(stopped.outcome,'interrupted');assert.match(stopped.summary,/restart/);
 assert.equal((await outcome(async job=>{job.setOutcome!('step-limited');return 'partial';})).outcome,'step-limited');
 assert.equal((await outcome(async job=>{job.setOutcome!('output-limited');return 'partial';})).outcome,'output-limited');
 assert.ok(recorded.every(e=>e.owner==='123'&&e.chat==='123'&&e.transport==='telegram'&&e.task==='the task'&&e.endedAt>=e.startedAt));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {config} from '../src/config.js';
import {sandboxes} from '../src/sandbox.js';
import {reminders} from '../src/reminder-store.js';
import {DeferDelivery} from '../src/reminders.js';
import {fireFollowup,followupTask,startFollowup,startWorkers,stopWorkers} from '../src/worker.js';
import {closeMongo} from '../src/mongo.js';
import type {IncomingMessage} from '../src/types.js';

const owner='7000000032';
const item={id:7,chat:owner,owner,text:'Check free space on the anime volume and report it.',depth:1};
const minted=(text:string,id:string):IncomingMessage=>({transport:'telegram',chatId:owner,senderId:owner,sender:'owner',id,text,isGroup:false,credentialEligible:false,learningEligible:false,timestamp:Date.now()});

test('a fired follow-up starts its worker without a start notice, and waits while the work it checks is still running',async()=>{
 const original=globalThis.fetch,auth=sandboxes.authorized;sandboxes.authorized=()=>true;config.telegramAllowed.add(owner);
 globalThis.fetch=(async(_u:unknown,init?:RequestInit)=>new Promise((_r,reject)=>init?.signal?.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}))) as typeof fetch;
 const concurrency=config.workerConcurrency;(config as {workerConcurrency:number}).workerConcurrency=4;
 startWorkers(async()=>{});
 try{
  let mintedText='';
  await fireFollowup(item,{scheduledOwnerMessage:(_c,_o,text,id)=>{mintedText=text;return minted(text,id);}});
  assert.match(mintedText,/^\[Scheduled follow-up #7 from earlier in this chat; not a new owner message\]/);
  // Owner-requested work still running in this chat: the check-back waits for it, without using up its retries.
  startFollowup(minted('download the S1 dub','owner-1'),'download the S1 dub',0);
  const waiting=await fireFollowup({...item,id:8,due:Date.now()},{scheduledOwnerMessage:(_c,_o,text,id)=>minted(text,id)}).then(()=>undefined,error=>error);
  assert.ok(waiting instanceof DeferDelivery);assert.equal(waiting.counted,false);
  // Long overdue, it runs anyway.
  await fireFollowup({...item,id:10,due:Date.now()-2*3600000},{scheduledOwnerMessage:(_c,_o,text,id)=>minted(text,id)});
  // No owner destination yet: defer.
  await assert.rejects(fireFollowup({...item,id:9},{scheduledOwnerMessage:()=>undefined}),DeferDelivery);
 }finally{stopWorkers();(config as {workerConcurrency:number}).workerConcurrency=concurrency;globalThis.fetch=original;sandboxes.authorized=auth;await reminders.close();sandboxes.stop();await closeMongo();}
});

test('a follow-up whose outcome was already reported may stay silent',()=>{
 assert.match(followupTask('Check the S1 dub download.'),/^Check the S1 dub download\.\n\nIf one of the earlier worker runs .* exactly NOTHING_TO_REPORT/s);
});

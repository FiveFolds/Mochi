import test from 'node:test';
import assert from 'node:assert/strict';
import {config} from '../src/config.js';
import {sandboxes} from '../src/sandbox.js';
import {reminders} from '../src/reminder-store.js';
import {DeferDelivery} from '../src/reminders.js';
import {fireFollowup,startWorkers,stopWorkers} from '../src/worker.js';
import {closeMongo} from '../src/mongo.js';
import type {IncomingMessage} from '../src/types.js';

const owner='7000000032';
const item={id:7,chat:owner,owner,text:'Check free space on the anime volume and report it.',depth:1};
const minted=(text:string,id:string):IncomingMessage=>({transport:'telegram',chatId:owner,senderId:owner,sender:'owner',id,text,isGroup:false,credentialEligible:false,learningEligible:false,timestamp:Date.now()});

test('a fired follow-up starts its worker, then tells the owner it has begun, and remembers saying so',async()=>{
 const original=globalThis.fetch,auth=sandboxes.authorized;sandboxes.authorized=()=>true;config.telegramAllowed.add(owner);
 globalThis.fetch=(async(_u:unknown,init?:RequestInit)=>new Promise((_r,reject)=>init?.signal?.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}))) as typeof fetch;
 startWorkers(async()=>{});
 try{
  const sent:string[]=[],remembered:string[]=[];let mintedText='';
  await fireFollowup(item,{scheduledOwnerMessage:(_c,_o,text,id)=>{mintedText=text;return minted(text,id);},send:async(_c,text)=>{sent.push(text);}},async text=>{remembered.push(text);});
  assert.match(mintedText,/^\[Scheduled follow-up #7 from earlier in this chat; not a new owner message\]/);
  assert.equal(sent.length,1);assert.match(sent[0]!,/^starting the scheduled check now: "Check free space on the anime volume/);assert.match(sent[0]!,/report back when it's done/);
  assert.deepEqual(remembered,sent);
  // A failed heads-up never turns a started worker into a failed start.
  await fireFollowup({...item,id:8},{scheduledOwnerMessage:(_c,_o,text,id)=>minted(text,id),send:async()=>{throw new Error('send failed');}});
  // No owner destination yet: defer, and say nothing.
  const quiet:string[]=[];
  await assert.rejects(fireFollowup({...item,id:9},{scheduledOwnerMessage:()=>undefined,send:async(_c,t)=>{quiet.push(t);}}),DeferDelivery);
  assert.deepEqual(quiet,[]);
 }finally{stopWorkers();globalThis.fetch=original;sandboxes.authorized=auth;await reminders.close();sandboxes.stop();await closeMongo();}
});

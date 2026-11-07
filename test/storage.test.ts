import {storedRows,storedCount,changeRecord} from './storage-inspection.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,readdirSync } from 'node:fs';
import {tmpdir}from'node:os';import{join}from'node:path';import{randomUUID}from'node:crypto';
import Database from 'better-sqlite3';
import {ReplyBatches}from'../src/batching.js';
import {spawnSync}from'node:child_process';
import{config}from'../src/config.js';
import {HistoryStore}from'../src/history.js';import{FactsStore}from'../src/facts.js';import{LessonsStore}from'../src/learning.js';import{Reminders}from'../src/reminders.js';
import {namespace,hash} from '../src/keys.js';

test('concurrent facts, lessons and reminders have no lost updates or duplicate claims',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'storage-atomic-'));
 try{
  const facts=new FactsStore(join(dir,'facts'));await Promise.all(Array.from({length:20},(_,n)=>facts.update('telegram:chat','owner',`confirmed preference ${n}`,false,{transport:'telegram',chatId:'chat',senderId:'owner',sender:'owner',id:`fact-${n}`,text:`confirmed preference ${n}`,timestamp:Date.now(),learningEligible:true,isGroup:false})));assert.equal((await facts.read('telegram:chat','owner')).length,20);
  const lessons=new LessonsStore(join(dir,'learned'));await Promise.all(Array.from({length:12},(_,n)=>lessons.add('owner/chat','preference',`Remember preference number ${n}`,'teaching')));assert.equal((await lessons.list('owner/chat')).length,12);
  const path=join(dir,'reminders.sqlite');const a=new Reminders(path),b=new Reminders(path);const due=Date.now()+1500;
  const scheduled=await Promise.allSettled(Array.from({length:105},(_,n)=>a.schedule('telegram','chat','owner',`reminder ${n}`,due)));assert.equal(scheduled.filter(r=>r.status==='fulfilled').length,100);assert.equal((await a.list('chat','owner')).length,100);
  for(const bucket of await storedRows('reminders',{ns:namespace(dir)}))await changeRecord('reminders',bucket._id,r=>{for(const item of r.items)item.due=0;});
  let sends=0;for(let n=0;n<10;n++)await Promise.all([a.tick(async()=>{sends++;}),b.tick(async()=>{sends++;})]);assert.equal(sends,100);assert.equal((await a.list('chat','owner')).length,0);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('search merges overlapping chronological context, retains duplicate records and excludes other owners',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'storage-context-'));const history=new HistoryStore(dir,2);const previous=config.historyContextMessages;
 try{
  config.historyContextMessages=1;
  for(const row of [{id:'before',text:'before',role:'assistant'},{id:'a',text:'needle',role:'user'},{id:'other',text:'private',role:'user',senderId:'other'},{id:'b',text:'needle',role:'user'},{id:'after',text:'after',role:'assistant'}])await history.add('chat',{senderId:'owner',...row,role:row.role as 'user'|'assistant',at:100});
  const result=await history.lookup('chat','owner',{query:'needle',role:'user',order:'earliest'});
  assert.deepEqual(result.messages.map(r=>r.id),['a','b']);assert.deepEqual(result.context.map(r=>r.id),['before','a','b','after']);assert.deepEqual(result.context.map(r=>r.matched),[false,true,true,false]);assert.equal(result.messages[0]!.timestamp,'1970-01-01T00:00:00.100Z');
  config.historyContextMessages=0;assert.deepEqual((await history.lookup('chat','owner',{query:'needle'})).context.map(r=>r.id),['a','b']);
 }finally{config.historyContextMessages=previous;rmSync(dir,{recursive:true,force:true});}
});

test('batch persistence retains complete input while reply context is bounded',async()=>{
 const original='z'.repeat(10000);let recorded='',reply='';
 const batch=new ReplyBatches(0,50,async(message)=>{reply=message.text;},async(message)=>{recorded=message.text;},error=>{throw error;});
 batch.receive({transport:'telegram',chatId:'owner',senderId:'owner',sender:'owner',id:'full',text:original,timestamp:0,isGroup:false});
 await new Promise(resolve=>setTimeout(resolve,30));batch.stop();assert.equal(recorded,original);assert.equal(reply.length,50);
});


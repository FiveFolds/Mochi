import test from 'node:test';
import assert from 'node:assert/strict';
import {config} from '../src/config.js';
import {workerModelFor} from '../src/model-provider.js';
import {BackgroundJobs} from '../src/jobs.js';
import type {IncomingMessage} from '../src/types.js';

test('quick workers swap in WORKER_QUICK_MODEL on the worker provider; deep and unset keep the worker model',()=>{
 const prior={quick:config.workerQuickModel,style:config.workerProvider.apiStyle};
 try{
  config.workerQuickModel='';assert.equal((workerModelFor('quick') as {modelId:string}).modelId,config.workerModel);
  config.workerQuickModel='mimo-v2.6-flash';
  assert.equal((workerModelFor('quick') as {modelId:string}).modelId,'mimo-v2.6-flash');
  assert.equal((workerModelFor('deep') as {modelId:string}).modelId,config.workerModel);
  config.workerProvider.apiStyle='chat';assert.equal((workerModelFor('quick') as {provider:string}).provider,'openai.chat','same wire API as the worker');
  config.workerQuickModel='bad model';assert.throws(()=>workerModelFor('quick'),/OPENAI_WORKER_MODEL/);
 }finally{config.workerQuickModel=prior.quick;config.workerProvider.apiStyle=prior.style;}
});

test('a job keeps its tier for status and defaults to deep when none is given',async()=>{
 const incoming=(id='123'):IncomingMessage=>({transport:'telegram',chatId:id,senderId:id,sender:'owner',id:'1',text:'x',isGroup:false,timestamp:0});
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 const jobs=new BackgroundJobs(async()=>{await gate;return 'ok';},async()=>{},m=>m.chatId===m.senderId,{concurrency:3,timeoutMs:60000,perOwner:3});
 assert.equal(jobs.start(incoming(),'convert a file',{tier:'quick'}).tier,'quick');
 assert.equal(jobs.start(incoming(),'debug the build').tier,'deep');
 assert.deepEqual(jobs.status(incoming()).workers.map(w=>w.tier).sort(),['deep','quick']);
 release();await jobs.drain();
});

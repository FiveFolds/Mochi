import test from 'node:test';
import assert from 'node:assert/strict';
import {readProvider,validateProvider} from '../src/provider-settings.js';
import {config} from '../src/config.js';
import {modelFor} from '../src/model-provider.js';

const base={OPENAI_WORKER_BASE_URL:'https://api.example.com/v1',OPENAI_WORKER_API_KEY:'k',OPENAI_WORKER_MODEL:'m'};
test('roles default to the Responses API and may opt into chat completions; chat stays on Responses',()=>{
 assert.equal(readProvider('worker',base).apiStyle,undefined);
 const chat=readProvider('worker',{...base,OPENAI_WORKER_API_STYLE:' chat '});assert.equal(chat.apiStyle,'chat');
 assert.equal(validateProvider('worker',chat).apiStyle,'chat');
 assert.throws(()=>validateProvider('worker',{...chat,apiStyle:'grpc'}),/OPENAI_WORKER_API_STYLE/);
 const prior=config.workerProvider.apiStyle;
 try{
  config.workerProvider.apiStyle=undefined;assert.equal((modelFor('worker') as {provider:string}).provider,'openai.responses');
  config.workerProvider.apiStyle='chat';assert.equal((modelFor('worker') as {provider:string}).provider,'openai.chat');
  assert.equal((modelFor('chat') as {provider:string}).provider,'openai.responses');
 }finally{config.workerProvider.apiStyle=prior;}
});

test('low verbosity is only sent on the Responses API, since chat-compatible providers may reject it',async()=>{
 const {config}=await import('../src/config.js');const {lowVerbosity}=await import('../src/model-provider.js');
 const prior={...config.learningProvider},model=config.learningModel;
 try{
  Object.assign(config.learningProvider,{baseUrl:'https://example.test/v1',apiKey:'key',apiStyle:'chat'});config.learningModel='glm';
  assert.deepEqual(lowVerbosity('learning'),{});
  config.learningProvider.apiStyle='responses';assert.deepEqual(lowVerbosity('learning'),{textVerbosity:'low'});
  delete config.learningProvider.apiStyle;assert.deepEqual(lowVerbosity('learning'),{textVerbosity:'low'});
 }finally{Object.assign(config.learningProvider,prior);if(!('apiStyle' in prior))delete config.learningProvider.apiStyle;config.learningModel=model;}
});

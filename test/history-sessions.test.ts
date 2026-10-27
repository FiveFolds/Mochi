import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {config} from '../src/config.js';
import {HistoryStore} from '../src/history.js';
import {SessionsStore} from '../src/sessions.js';
import {bindDiscordDM} from '../src/discord-dm-context.js';
import {historyRepository} from '../src/history-storage.js';
import {namespace} from '../src/mongo.js';
import type {IncomingMessage} from '../src/types.js';

const owner='discord-111111111111111111',account='111111111111111111',key='discord:dm:'+account;
function dm(text:string):IncomingMessage{
 const m={transport:'discord' as const,chatId:'dm:'+account,senderId:owner,sender:owner,authenticatedOwner:true,authenticatedAccountId:account,isGroup:false,id:randomUUID(),text,timestamp:Date.now()};
 bindDiscordDM(m,account,owner,()=>true);
 return m;
}

test('owner sessions scope the ambient window while explicit recall spans every session',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'history-sessions-'));config.sandbox.allowed.add(owner);
 try{
  const sessions=new SessionsStore(join(dir,'sessions'));
  const history=new HistoryStore(dir,40,sessions);
  const scope='owner:'+owner;
  await history.add(key,{role:'user',senderId:owner,id:'a1',text:'alpha request',at:1},dm('alpha request'));
  const id=await sessions.start(scope,Date.now());
  assert.notEqual(id,'');
  await history.add(key,{role:'user',senderId:owner,id:'c1',text:'gamma request',at:3},dm('gamma request'));
  assert.deepEqual((await history.ownerRecent(dm('ping'))).map(m=>m.id),['c1'],'ambient context is the active session only');
  assert.equal((await history.lookup(key,owner,{order:'earliest',limit:5})).messages[0]!.id,'a1','explicit recall still spans sessions');
  assert.equal(await sessions.switch(scope,''),true);
  assert.deepEqual((await history.ownerRecent(dm('ping'))).map(m=>m.id),['a1']);
 }finally{config.sandbox.allowed.delete(owner);rmSync(dir,{recursive:true,force:true});}
});

test('chat sessions scope get() and rows without a session read as the default bucket',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'history-chat-sessions-'));
 try{
  const sessions=new SessionsStore(join(dir,'sessions'));
  const history=new HistoryStore(dir,40,sessions);
  const chat='telegram:-100';
  await historyRepository().commit({_id:randomUUID(),ns:namespace(dir),chat,owner:'someone',sequence:1,role:'user',id:'legacy',text:'legacy row',at:1});
  await history.add(chat,{role:'user',senderId:'someone',id:'g1',text:'group one',at:2});
  assert.deepEqual((await history.get(chat)).map(m=>m.id),['legacy','g1']);
  await sessions.start(chat,Date.now());
  await history.add(chat,{role:'user',senderId:'someone',id:'g2',text:'group two',at:3});
  assert.deepEqual((await history.get(chat)).map(m=>m.id),['g2']);
  await sessions.switch(chat,'');
  assert.deepEqual((await history.get(chat)).map(m=>m.id),['legacy','g1']);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

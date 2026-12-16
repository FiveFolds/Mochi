import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../src/config.js';
import {bindDiscordDM} from '../src/discord-dm-context.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import {handleMemoryCommand} from '../src/memory-command.js';
import {facts} from '../src/brain.js';
import {lessons} from '../src/learning-runtime.js';
import {learningScope} from '../src/learning.js';
import {chatKey,type IncomingMessage} from '../src/types.js';

const owner='discord-999999999999999999',account='999999999999999999',chat='discord:dm:'+account;
function message(text:string):IncomingMessage{
 return {transport:'discord',chatId:'dm:'+account,senderId:owner,sender:owner,authenticatedOwner:true,authenticatedAccountId:account,isGroup:false,id:randomUUID(),text,timestamp:Date.now(),learningEligible:true,credentialEligible:true};
}
function trusted(text:string,out:string[]){const m=message(text);bindDiscordDM(m,account,owner,()=>true);bindLocalDM(m,()=>true,async t=>{out.push(t);});return m;}

test('/memories answers in the Web UI through the transport callback',async()=>{
 const webOwner='2000102';config.sandbox.allowed.add(webOwner);
 const web=(text:string):IncomingMessage=>({transport:'web',chatId:webOwner,senderId:webOwner,sender:'Debug owner',authenticatedOwner:true,isGroup:false,id:randomUUID(),text,timestamp:Date.now()});
 try{
  const seed=web('you prefer metric units');
  await facts.update(chatKey(seed),undefined,'you prefer metric units',false,seed);
  const out:string[]=[];
  assert.equal(await handleMemoryCommand(web('/memories'),async t=>{out.push(t);}),true);
  assert.match(out.at(-1)!,/you prefer metric units/);
  // Without a reply callback the command is still consumed silently.
  const before=out.length;
  assert.equal(await handleMemoryCommand(web('/memories')),true);
  assert.equal(out.length,before);
 }finally{config.sandbox.allowed.delete(webOwner);}
});

test('/memories lists, rewrites and forgets facts and lessons, owner-only',async()=>{
 config.sandbox.allowed.add(owner);
 try{
  const seed=message('you prefer metric units');bindDiscordDM(seed,account,owner,()=>true);
  await facts.update(chat,undefined,'you prefer metric units',false,seed);
  await lessons.add(learningScope(seed),'preference','call it the shrine','teaching');

  const out:string[]=[];
  assert.equal(await handleMemoryCommand(trusted('/memories',out)),true);
  const listing=out.at(-1)!;
  assert.match(listing,/F1\s+you prefer metric units/);
  assert.match(listing,/L1\s+\(preference\) call it the shrine/);

  assert.equal(await handleMemoryCommand(trusted('/memories edit L1 call it the temple',out)),true);
  assert.equal(out.at(-1),'Updated.');
  assert.deepEqual((await lessons.list(learningScope(seed))).map(l=>l.text),['call it the temple']);

  assert.equal(await handleMemoryCommand(trusted('/memories edit F1 you prefer imperial units',out)),true);
  assert.deepEqual(await facts.read(chat),['you prefer imperial units']);

  assert.equal(await handleMemoryCommand(trusted('/memories forget F1',out)),true);
  assert.equal(out.at(-1),'Forgotten.');
  assert.deepEqual(await facts.read(chat),[]);

  assert.equal(await handleMemoryCommand(trusted('/memories forget L1',out)),true);
  assert.deepEqual(await lessons.list(learningScope(seed)),[]);

  assert.equal(await handleMemoryCommand(trusted('/memories forget F9',out)),true);
  assert.match(out.at(-1)!,/No memory/);

  // Unbound (not a fresh owner DM) is consumed without a reply.
  const before=out.length;
  assert.equal(await handleMemoryCommand(message('/memories')),true);
  assert.equal(out.length,before);
 }finally{config.sandbox.allowed.delete(owner);}
});

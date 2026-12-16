import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {config} from '../src/config.js';
import {bindDiscordDM} from '../src/discord-dm-context.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import {SessionsStore} from '../src/sessions.js';
import {handleSessionCommand} from '../src/session-commands.js';
import type {IncomingMessage} from '../src/types.js';

const owner='discord-111111111111111111',account='111111111111111111';
function message(text:string):IncomingMessage{
 return {transport:'discord',chatId:'dm:'+account,senderId:owner,sender:owner,authenticatedOwner:true,authenticatedAccountId:account,isGroup:false,id:randomUUID(),text,timestamp:Date.now()};
}
function trusted(text:string,out:string[],current=()=>true){
 const m=message(text);bindDiscordDM(m,account,owner,current);bindLocalDM(m,current,async t=>{out.push(t);});return m;
}

test('a Web UI owner /new and /resume execute and reply through the transport callback',async()=>{
 const webOwner='2000101';config.sandbox.allowed.add(webOwner);
 const store=new SessionsStore(join(tmpdir(),'session-web-'+randomUUID()));
 const web=(text:string):IncomingMessage=>({transport:'web',chatId:webOwner,senderId:webOwner,sender:'Debug owner',authenticatedOwner:true,isGroup:false,id:randomUUID(),text,timestamp:Date.now()});
 try{
  const out:string[]=[];
  assert.equal(await handleSessionCommand(web('/new'),store,async t=>{out.push(t);}),true);
  assert.match(out.at(-1)!,/new session/i);
  assert.equal(await handleSessionCommand(web('/resume'),store,async t=>{out.push(t);}),true);
  assert.match(out.at(-1)!,/Sessions \(newest first\)/);
  // Without a reply callback the command is still consumed silently.
  const before=out.length;
  assert.equal(await handleSessionCommand(web('/new'),store),true);
  assert.equal(out.length,before);
 }finally{config.sandbox.allowed.delete(webOwner);}
});

test('session commands are owner-only and /new and /resume round-trip',async()=>{
 config.sandbox.allowed.add(owner);
 const store=new SessionsStore(join(tmpdir(),'session-cmds-'+randomUUID()));
 try{
  const out:string[]=[];
  assert.equal(await handleSessionCommand(trusted('hello there',out),store),false,'an ordinary message is not consumed');
  assert.deepEqual(out,[]);

  assert.equal(await handleSessionCommand(trusted('/new',out),store),true);
  assert.match(out.at(-1)!,/new session/i);

  assert.equal(await handleSessionCommand(trusted('/resume',out),store),true);
  assert.match(out.at(-1)!,/Sessions \(newest first\)/);

  assert.equal(await handleSessionCommand(trusted('/resume 1',out),store),true);
  assert.match(out.at(-1)!,/Switched to/);

  assert.equal(await handleSessionCommand(trusted('/resume 9',out),store),true);
  assert.match(out.at(-1)!,/No session 9/);

  // Right shape but not a fresh authenticated owner DM: consumed, never answered, never reaching the model.
  const before=out.length;
  assert.equal(await handleSessionCommand(message('/new'),store),true);
  assert.equal(await handleSessionCommand(message('/resume'),store),true);
  assert.equal(out.length,before);
  let active=true;const stale=trusted('/new',out,()=>active);active=false;
  assert.equal(await handleSessionCommand(stale,store),true);
  assert.equal(out.length,before);
 }finally{config.sandbox.allowed.delete(owner);}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {whatsAppCallTools,registerWhatsAppCallRuntime} from '../src/whatsapp-call-tool.js';
import {normalizeWhatsAppCallTarget} from '../src/whatsapp-voice.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import {config} from '../src/config.js';
import type {IncomingMessage} from '../src/types.js';
import {contactsStore} from '../src/contacts.js';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {config} from '../src/config.js';

const options={toolCallId:'t',messages:[]};

test('outbound WhatsApp call target normalization accepts international numbers only', () => {
 assert.deepEqual(normalizeWhatsAppCallTarget('+1 (555) 123-4567'),{jid:'15551234567@s.whatsapp.net',display:'+15551234567'});
 assert.deepEqual(normalizeWhatsAppCallTarget('15551234567'),{jid:'15551234567@s.whatsapp.net',display:'+15551234567'});
 assert.deepEqual(normalizeWhatsAppCallTarget('15551234567@s.whatsapp.net'),{jid:'15551234567@s.whatsapp.net',display:'+15551234567'});
 for(const bad of ['', '12345', 'group@g.us', 'status@broadcast', '+1234567890123456', 'abc']) assert.equal(normalizeWhatsAppCallTarget(bad),undefined);
});

test('call_on_whatsapp is available only to the authenticated owner DM and reports back to the origin chat', async () => {
 const owner='1000001';const added=!config.sandbox.allowed.has(owner);if(added)config.sandbox.allowed.add(owner);
 const launches:any[]=[];const delivered:any[]=[];
 registerWhatsAppCallRuntime({
  launch:async input=>{launches.push(input);return {started:true,to:'+15551234567'};},
  deliver:async(incoming,text)=>{delivered.push({chat:incoming.chatId,text});},
 });
 const direct:IncomingMessage={transport:'whatsapp',chatId:'15550000000@s.whatsapp.net',id:'m1',senderId:owner,sender:'owner',text:'call +15551234567 and tell them I am late',isGroup:false,addressed:true,timestamp:0,authenticatedOwner:true};
 bindLocalDM(direct,()=>true,async()=>({}));
 const group:IncomingMessage={...direct,chatId:'group@g.us',isGroup:true,authenticatedOwner:false};
 const forged:IncomingMessage={...direct,authenticatedOwner:false};
 try{
  assert.equal(Object.hasOwn(whatsAppCallTools(group,[]),'call_on_whatsapp'),false,'groups never see the call tool');
  assert.equal(Object.hasOwn(whatsAppCallTools(forged,[]),'call_on_whatsapp'),false,'unauthenticated messages never see the call tool');
  const tools=whatsAppCallTools(direct,[{role:'user',text:'call +15551234567 and tell them I am late'}]) as Record<string,{execute:(i:object,o:object)=>Promise<Record<string,unknown>>}>;
  assert.equal(Object.hasOwn(tools,'call_on_whatsapp'),true);
  const started=await tools.call_on_whatsapp!.execute({to:'+1 555 123 4567',brief:'Tell them the owner will be 20 minutes late.',fallback_message:'hi, it is nino — the owner will be 20 minutes late'},options);
  assert.equal(started.started,true);
  assert.equal(launches.length,1);
  assert.equal(launches[0].owner,owner);
  assert.equal(launches[0].request,direct.text);
  assert.match(launches[0].tone,/call \+15551234567/);
  assert.equal(launches[0].fallbackMessage,'hi, it is nino — the owner will be 20 minutes late');
  await launches[0].report('called them, they said okay');
  assert.deepEqual(delivered,[{chat:direct.chatId,text:'called them, they said okay'}]);
  const second=await tools.call_on_whatsapp!.execute({to:'+15551234567',brief:'Again'},options);
  assert.equal(second.started,false);
  assert.equal(launches.length,1);
 }finally{if(added)config.sandbox.allowed.delete(owner);}
});


test('call_on_whatsapp resolves a saved contact or asks for a missing number instead of looking it up elsewhere', async () => {
 const owner='1000002';const added=!config.sandbox.allowed.has(owner);if(added)config.sandbox.allowed.add(owner);
 const launches:any[]=[];
 registerWhatsAppCallRuntime({
  launch:async input=>{launches.push(input);return {started:true,to:input.to};},
  deliver:async()=>{},
  record:async()=>{},
 });
 const direct:IncomingMessage={transport:'whatsapp',chatId:'15550000001@s.whatsapp.net',id:'m2',senderId:owner,sender:'owner',text:'call my tuition teacher and ask about tomorrow',isGroup:false,addressed:true,timestamp:0,authenticatedOwner:true};
 bindLocalDM(direct,()=>true,async()=>({}));
 try{
  rmSync(join(config.dataDir,'contacts.json'),{force:true});
  contactsStore().save(owner,{name:'Tuition Teacher',aliases:['teacher'],phone:'+15557654321'});
  const tools=whatsAppCallTools(direct,[]) as Record<string,{execute:(i:object,o:object)=>Promise<any>}>;
  const resolved=await tools.call_on_whatsapp!.execute({contact:'my tuition teacher',brief:'Politely ask if tomorrow\'s lesson is still on.'},options);
  assert.equal(resolved.started,true);
  assert.equal(resolved.to,'+15557654321');
  assert.equal(launches.length,1);
  assert.equal(launches[0].to,'+15557654321');
  const tools2=whatsAppCallTools(direct,[]) as Record<string,{execute:(i:object,o:object)=>Promise<any>}>;
  const missing=await tools2.call_on_whatsapp!.execute({contact:'Trayven',brief:'Ask if he is free.'},options);
  assert.equal(missing.started,false);
  assert.match(missing.reason,/don't have a contact named "Trayven"|phone number/i);
  assert.equal(launches.length,1);
 }finally{
  rmSync(join(config.dataDir,'contacts.json'),{force:true});
  if(added)config.sandbox.allowed.delete(owner);
 }
});

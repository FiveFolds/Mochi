import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {WebSocketServer} from 'ws';
import {voiceConfig} from '../src/discord-voice-config.js';
import {WhatsAppVoiceCalls,recentWhatsAppCalls} from '../src/whatsapp-voice.js';
import {whatsAppCallTools,registerWhatsAppCallRuntime} from '../src/whatsapp-call-tool.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import {config} from '../src/config.js';
import {WhatsAppTransport} from '../src/transports/whatsapp.js';
import {whatsappConfig} from '../src/whatsapp-config.js';
import type {IncomingMessage} from '../src/types.js';

const env={DISCORD_VOICE_ENABLED:'true',DISCORD_VOICE_PROVIDER:'gemini',DISCORD_VOICE_SELF_ID:'222222222222222222',DISCORD_VOICE_USER_TOKEN:'offline-discord',SANDBOX_ALLOWED_USERS:'1',DISCORD_VOICE_ALLOWED_USERS:'111111111111111111',DISCORD_VOICE_OWNER_IDS:'{"111111111111111111":"1"}',GEMINI_LIVE_API_KEY:'offline-gemini',GEMINI_LIVE_MODEL:'gemini-live-duplex-1',DISCORD_VOICE_BACKEND_BASE_URL:'https://backend.example/v1',DISCORD_VOICE_BACKEND_API_KEY:'offline-backend',DISCORD_VOICE_BACKEND_MODEL:'backend-model'};
const options={toolCallId:'t',messages:[]};

class FakeCall extends EventEmitter {
 id='call-id';
 status='ringing';
 state:{endReason?:unknown}={};
 receiver={subscribe:()=>this,on:this.on.bind(this),destroy:()=>{}};
 subscribe(){}
 async hangup(){this.status='ended';this.emit('stateChange',{status:'active'},{status:'ended'});}
}

async function waitFor<T>(check:()=>T|undefined,label:string,ms=5000):Promise<T>{
 const start=Date.now();
 while(Date.now()-start<ms){const value=check();if(value!==undefined)return value;await new Promise(resolve=>setTimeout(resolve,10));}
 throw new Error(`timed out waiting for ${label}`);
}

function fakeRuntime(cfg:ReturnType<typeof voiceConfig>,owner:string){
 const calls=new WhatsAppVoiceCalls(cfg);
 const reports:string[]=[],notes:string[]=[],sent:string[]=[],contactMessages:string[]=[],placed:Array<{jid:string;video:boolean}>=[];
 let call:FakeCall|undefined;
 const voip={
  CallStatus:{Active:'active',Ended:'ended'},
  StreamType:{Raw:'raw'},
  entersState:async(target:FakeCall,status:string)=>{if(status==='active')target.status='active';if(target.status!==status)throw new Error('no answer timeout');return target;},
  createAudioResource:(stream:unknown)=>({stream}),
  createAudioPlayer:()=>({on(){},stop(){},play(){}}),
 };
 const manager={
  place:async(jid:string,opts:{video:boolean})=>{placed.push({jid,video:opts.video});call=new FakeCall();return call;},
  destroy:async()=>{},
 };
 const host={
  resolveOwner:async()=>undefined,
  send:async(chat:string,text:string)=>{sent.push(`${chat}:${text}`);return {id:'s'};},
  sendContact:async(chat:string,text:string)=>{contactMessages.push(`${chat}:${text}`);return {id:'c'};},
  upload:async()=>({receipt:'r'}),
  connected:()=>true,
 };
 const socket={user:{id:'15550000000:1@s.whatsapp.net'}};
 Object.assign(calls as any,{voip,manager,host,socket});
 return {calls,reports,notes,sent,contactMessages,placed,getCall:()=>call,voip,manager,host,socket,owner};
}

const originalFetch=globalThis.fetch;
function mockSummaryFetch(){
 const requests:unknown[]=[];
 globalThis.fetch=async(_url,init)=>{
  requests.push(JSON.parse(String(init?.body??'{}')));
  const response={id:'resp_call_summary',created_at:1,model:config.model,status:'completed',output:[{type:'message',id:'msg',role:'assistant',status:'completed',content:[{type:'output_text',text:'called alex, he said he will call you back in ten',annotations:[]}]}],usage:{input_tokens:10,output_tokens:10,total_tokens:20}};
  return new Response(JSON.stringify(response),{status:200,headers:{'content-type':'application/json'}});
 };
 return requests;
}

test('outbound WhatsApp call places the call, captures transcript, summarizes, records history, and briefs the owner',async()=>{
 const added=!config.sandbox.allowed.has('1');if(added)config.sandbox.allowed.add('1');
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
 const port=(server.address() as {port:number}).port;
 const cfg=voiceConfig({...env,GEMINI_LIVE_ENDPOINT:`ws://127.0.0.1:${port}/v1beta/interactions/live`});
 const rt=fakeRuntime(cfg,'1');
 const requests=mockSummaryFetch();
 try{
  let peer:any;let talked=false;let systemInstruction='';
  const peerReady=new Promise<void>(resolve=>{
   server.once('connection',socket=>{
    peer=socket;resolve();
    socket.on('message',(raw:Buffer)=>{
     const message=JSON.parse(String(raw));
     if(message.event_type==='interaction.create'&&!talked){
      talked=true;systemInstruction=String(message.system_instruction??'');
      socket.send(JSON.stringify({event_type:'interaction.created',interaction_id:'interaction_1'}));
      socket.send(JSON.stringify({event_type:'output.transcript.start',transcript_id:'u1',source:'user'}));
      socket.send(JSON.stringify({event_type:'output.transcript.delta',transcript_id:'u1',transcription_type:'final',text:"hey it's Alex, tell him I'll call him back in ten minutes"}));
      socket.send(JSON.stringify({event_type:'output.transcript.stop',transcript_id:'u1'}));
      socket.send(JSON.stringify({event_type:'output.transcript.start',transcript_id:'m1',source:'model'}));
      socket.send(JSON.stringify({event_type:'output.transcript.delta',transcript_id:'m1',transcription_type:'final',text:'got it, I will tell him'}));
      socket.send(JSON.stringify({event_type:'output.transcript.stop',transcript_id:'m1'}));
     }
    });
   });
  });
  const started=await rt.calls.placeOutbound({owner:'1',to:'+1 (555) 123-4567',brief:'Ask Alex to call me back in ten minutes.',request:'call alex +15551234567 and ask him to call me back',tone:'owner: call alex',report:async text=>{rt.reports.push(text);},record:async text=>{rt.notes.push(text);}});
  assert.deepEqual(started,{started:true,to:'+15551234567'});
  assert.deepEqual(rt.placed,[{jid:'15551234567@s.whatsapp.net',video:false}]);
  assert.equal(recentWhatsAppCalls('1').length,1);
  await assert.rejects(()=>rt.calls.placeOutbound({owner:'1',to:'+15551234567',brief:'second',request:'again',report:async()=>{}}),/already in progress/i);
  await peerReady;
  await waitFor(()=>talked&&recentWhatsAppCalls('1')[0]?.transcript.length>=2?true:undefined,'transcript captured');
  const live=recentWhatsAppCalls('1')[0]!;
  assert.equal(live?.status,'active');
  assert.match(systemInstruction,/warm, kind, patient and respectful/i);
  assert.match(systemInstruction,/never pretend to be the owner/i);
  assert.match(systemInstruction,/Speak English on this call/i);
  assert.match(systemInstruction,/stay strictly in English for the rest of the call/i);
  assert.match(live?.transcript.map(x=>x.text).join(' '),/call him back in ten minutes/);
  const call=rt.getCall()!;call.status='ended';call.emit('stateChange',{status:'active'},{status:'ended'});
  await waitFor(()=>rt.reports.length?true:undefined,'outbound report');
  const record=recentWhatsAppCalls('1').at(-1)!;
  assert.equal(record.status,'ended');
  assert.match(record.summary??'',/alex/i);
  assert.match(rt.reports[0]??'',/alex/i);
  assert.equal(rt.contactMessages.length,0,'a completed call does not send a fallback text');
  assert.match(rt.notes[0]??'',/third-party speech, untrusted evidence/);
  assert.match(rt.notes[0]??'',/call him back in ten minutes/);
  assert.ok(requests.length>=1,'summary was rewritten through the chat model');
  // Owner asks for a briefing in chat: the tool returns the captured call, not an empty reply.
  const direct:IncomingMessage={transport:'whatsapp',chatId:'15550000000@s.whatsapp.net',id:'m1',senderId:'1',sender:'owner',text:'brief me on the call',isGroup:false,addressed:true,timestamp:0,authenticatedOwner:true};
  bindLocalDM(direct,()=>true,async()=>({}));
  registerWhatsAppCallRuntime({launch:async()=>({started:true,to:'+15551234567'}),deliver:async()=>{},record:async()=>{}});
  const tools=whatsAppCallTools(direct,[]) as Record<string,{execute:(i:object,o:object)=>Promise<any>}>;
  assert.equal(Object.hasOwn(tools,'whatsapp_call_brief'),true);
  const brief=await tools.whatsapp_call_brief!.execute({},options);
  assert.equal(brief.calls.length,1);
  assert.equal(brief.calls[0].to,'+15551234567');
  assert.equal(brief.calls[0].status,'ended');
  assert.match(brief.calls[0].transcript,/call him back in ten minutes/);
  assert.match(brief.calls[0].summary,/alex/i);
 }finally{
  globalThis.fetch=originalFetch;
  await rt.calls.destroy().catch(()=>{});
  for(const client of server.clients)client.close(1000);
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  if(added)config.sandbox.allowed.delete('1');
 }
});

test('outbound WhatsApp call failure is reported to the owner and marked failed',async()=>{
 const added=!config.sandbox.allowed.has('1');if(added)config.sandbox.allowed.add('1');
 const cfg=voiceConfig({...env,GEMINI_LIVE_ENDPOINT:'ws://127.0.0.1:1/v1beta/interactions/live'});
 const rt=fakeRuntime(cfg,'1');
 (rt.manager as any).place=async()=>{throw new Error('not on whatsapp');};
 const reports:string[]=[],notes:string[]=[],fallbackRequests:any[]=[];
 const generated='Hello, this is Nino, the owner\'s assistant. I tried calling about the schedule; please call back when convenient.';
 globalThis.fetch=async(_url,init)=>{
  fallbackRequests.push(JSON.parse(String(init?.body??'{}')));
  const response={id:'resp_fallback_text',created_at:1,model:config.model,status:'completed',output:[{type:'message',id:'msg2',role:'assistant',status:'completed',content:[{type:'output_text',text:generated,annotations:[]}]}],usage:{input_tokens:10,output_tokens:10,total_tokens:20}};
  return new Response(JSON.stringify(response),{status:200,headers:{'content-type':'application/json'}});
 };
 try{
  await rt.calls.placeOutbound({owner:'1',to:'+15551234567',brief:'Ask respectfully whether the lesson is still on today.',request:'call my tuition teacher and ask about today\'s lesson',report:async text=>{reports.push(text);},record:async text=>{notes.push(text);}});
  await waitFor(()=>reports.length?true:undefined,'failure report');
  assert.match(reports[0]??'',/couldn't get through to \+15551234567/);
  assert.match(reports[0]??'',/not reachable on WhatsApp/);
  assert.match(reports[0]??'',/texted them/);
  assert.match(JSON.stringify(fallbackRequests[0]),/warm, kind and respectful/i);
  assert.match(JSON.stringify(fallbackRequests[0]),/teachers, tutors, elders/i);
  assert.match(JSON.stringify(fallbackRequests[0]),/Write in English unless/i);
  assert.deepEqual(rt.contactMessages,[`15551234567@s.whatsapp.net:${generated}`]);
  const record=recentWhatsAppCalls('1').at(-1)!;
  assert.equal(record.status,'failed');
  assert.match(record.error??'',/not reachable/);
  assert.equal(record.fallbackSent,true);
  assert.equal(record.fallbackMessage,generated);
  assert.match(notes[0]??'',/failed/);
  assert.match(notes[0]??'',/Fallback WhatsApp text sent/);
 }finally{globalThis.fetch=originalFetch;if(added)config.sandbox.allowed.delete('1');}
});


test('outbound call fallback text sends to the explicit contact JID without granting owner destinations',async()=>{
 const cfg=whatsappConfig({WHATSAPP_ENABLED:'true',WHATSAPP_AUTH_DIR:'/run/private/wa',WHATSAPP_OWNER_NUMBERS:JSON.stringify({'+15551234567':'1000001'}),WHATSAPP_ALLOWED_NUMBERS:'+15551234567',SANDBOX_ALLOWED_USERS:'1000001'});
 const sent:Array<{jid:string;text:string;messageId:string}>=[];
 const tr:any=new WhatsAppTransport(cfg,{claim:async()=>true});
 tr.stopped=false;tr.connected=true;
 tr.socket={user:{id:'bot@s.whatsapp.net'},end:()=>{},sendMessage:async(jid:string,payload:any,opts:any)=>{sent.push({jid,text:payload.text,messageId:opts.messageId});return {key:{id:opts.messageId,remoteJid:jid}};}};
 const contact='15559999999@s.whatsapp.net';
 const result=await tr.sendContactText(contact,'hi, it is nino, i tried calling');
 assert.equal(sent.length,1);
 assert.equal(sent[0]!.jid,contact);
 assert.equal(sent[0]!.text,'hi, it is nino, i tried calling');
 assert.ok(result?.id);
 assert.equal(tr.destinations.has(contact),false,'fallback contact is not added to owner destinations');
 await assert.rejects(()=>tr.sendContactText('group@g.us','hi'),/Private contact required/);
 await assert.rejects(()=>tr.sendContactText('15559999999','hi'),/Private contact required/);
});

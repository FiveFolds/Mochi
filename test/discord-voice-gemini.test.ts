import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {voiceConfig} from '../src/discord-voice-config.js';
import {createVoiceLive} from '../src/discord-voice-provider.js';

const env={DISCORD_VOICE_ENABLED:'true',DISCORD_VOICE_PROVIDER:'gemini',DISCORD_VOICE_SELF_ID:'222222222222222222',DISCORD_VOICE_USER_TOKEN:'offline-discord',SANDBOX_ALLOWED_USERS:'1',DISCORD_VOICE_ALLOWED_USERS:'111111111111111111',DISCORD_VOICE_OWNER_IDS:'{"111111111111111111":"1"}',GEMINI_LIVE_API_KEY:'offline-gemini',DISCORD_VOICE_BACKEND_BASE_URL:'https://backend.example/v1',DISCORD_VOICE_BACKEND_API_KEY:'offline-backend',DISCORD_VOICE_BACKEND_MODEL:'backend-model'};
const audio=(bytes:number)=>Buffer.alloc(bytes,1).toString('base64');

test('Gemini defaults: 3.8 Live, header key never in the URL, isolated key, validated model and voice',()=>{
 const cfg=voiceConfig(env);
 assert.equal(cfg.model,'gemini-3.8-live');assert.equal(cfg.voice,'Kore');assert.equal(cfg.apiKey,'offline-gemini');
 assert.equal(cfg.endpoint,'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent');
 assert.equal(voiceConfig({...env,GEMINI_LIVE_MODEL:'models/gemini-3.8-live-extended-thinking'}).model,'gemini-3.8-live-extended-thinking');
 assert.throws(()=>voiceConfig({...env,GEMINI_LIVE_API_KEY:'',OPENAI_LIVE_API_KEY:'do-not-inherit',XAI_VOICE_API_KEY:'do-not-inherit'}),/GEMINI_LIVE_API_KEY/);
 assert.throws(()=>voiceConfig({...env,GEMINI_LIVE_ENDPOINT:'wss://host/ws?key=secret'}),/GEMINI_LIVE_ENDPOINT/);
 assert.throws(()=>voiceConfig({...env,GEMINI_LIVE_MODEL:'../x'}),/GEMINI_LIVE_MODEL/);
 assert.throws(()=>voiceConfig({...env,GEMINI_LIVE_VOICE:'Kore; drop'}),/GEMINI_LIVE_VOICE/);
});

async function fixture(){
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
 const cfg=voiceConfig({...env,GEMINI_LIVE_ENDPOINT:'ws://127.0.0.1:'+(server.address() as {port:number}).port+'/ws'});
 const connected=once(server,'connection'),live=createVoiceLive(cfg);live.on('error',()=>{});
 const opened=new Promise<void>(r=>live.socket.on('open',r));
 const [peer,request]=await connected;await opened;
 const sent:Record<string,any>[]=[];peer.on('message',(raw:Buffer)=>sent.push(JSON.parse(String(raw))));
 const events:Record<string,any>[]=[];live.on('event',e=>events.push(e));
 const sync=async()=>{
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('sync timeout')),1000);peer.once('pong',()=>{clearTimeout(timer);resolve();});peer.ping();});
  await new Promise<void>(r=>setImmediate(r));
 };
 // Gemini frames JSON in binary messages too; the fixture uses both.
 let binary=false;const send=async(e:unknown)=>{peer.send(JSON.stringify(e),{binary:binary=!binary});await sync();};
 const start=async(instructions='persona text')=>{live.send({type:'session.start',session:{model:cfg.model,instructions}} as never);await sync();await send({setupComplete:{}});};
 const cleanup=async()=>{live.close();for(const client of server.clients)client.close(1000);await new Promise<void>(resolve=>server.close(()=>resolve()));};
 return {cfg,live,peer,request,sent,events,send,sync,start,cleanup};
}

test('setup carries the persona, voice, transcription and a non-blocking delegate; audio goes in as 24 kHz PCM',async()=>{
 const f=await fixture();try{
  assert.equal(f.request.headers['x-goog-api-key'],'offline-gemini');
  const persona='x'.repeat(20000);await f.start(persona);
  const setup=f.sent[0]!.setup;
  assert.equal(setup.model,'models/gemini-3.8-live');
  assert.deepEqual(setup.generationConfig,{responseModalities:['AUDIO'],speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName:'Kore'}}}});
  assert.equal(setup.systemInstruction.parts[0].text,persona);
  assert.deepEqual(setup.inputAudioTranscription,{});assert.deepEqual(setup.outputAudioTranscription,{});
  assert.equal(setup.tools[0].functionDeclarations[0].name,'delegate_current_request');assert.equal(setup.tools[0].functionDeclarations[0].behavior,'NON_BLOCKING');
  assert.deepEqual(f.events,[{type:'session.started'}]);
  f.live.send({type:'session.input_audio.append',audio:audio(960)} as never);await f.sync();
  assert.deepEqual(f.sent.at(-1),{realtimeInput:{audio:{data:audio(960),mimeType:'audio/pcm;rate=24000'}}});
  f.live.send({type:'session.instructions.append',content:'stop'} as never);await f.sync();
  assert.equal(f.sent.length,2,'barge-in is Gemini\'s own; nothing is sent for it');
 }finally{await f.cleanup();}
});

test('a turn: the caller\'s words are one fragment ahead of her audio, and her words are one fragment at turn end',async()=>{
 const f=await fixture();try{
  await f.start();
  await f.send({voiceActivity:{type:'ACTIVITY_START',audioOffset:'0.160s'}});
  await f.send({});
  await f.send({serverContent:{inputTranscription:{text:"Hey, what's 2 + 2?"}}});
  await f.send({voiceActivity:{type:'ACTIVITY_END',audioOffset:'3.120s'}});
  await f.send({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:audio(20000)}}],role:'model'},outputTranscription:{text:'Two plus two '}}});
  await f.send({serverContent:{modelTurn:{parts:[{text:'thinking',thought:true},{inlineData:{mimeType:'audio/pcm;rate=24000',data:audio(4000)}}],role:'model'},outputTranscription:{text:'is four.'}}});
  await f.send({serverContent:{generationComplete:true}});
  await f.send({serverContent:{turnComplete:true},usageMetadata:{totalTokenCount:686}});
  await new Promise(r=>setTimeout(r,700));// 24000 bytes play out at 20 ms a 960-byte frame
  const kinds=f.events.map(e=>e.type);
  assert.deepEqual(kinds.slice(0,3),['session.started','session.input_transcript.delta','session.output_audio.delta'],'the caller first, then her audio');
  assert.equal(f.events[1]!.delta,"Hey, what's 2 + 2?");
  const pieces=f.events.filter(e=>e.type==='session.output_audio.delta').map(e=>Buffer.from(e.delta,'base64').length);
  assert.equal(pieces.reduce((n,b)=>n+b,0),24000,'every byte');assert.ok(pieces.every(b=>b<=2880),'never more than a 60 ms head start at once');
  assert.deepEqual(f.events.filter(e=>e.type==='session.output_transcript.delta').map(e=>e.delta),['Two plus two is four.']);
 }finally{await f.cleanup();}
});

test('a delegation follows the caller\'s words; the answer goes back once, when idle; a cancelled call drops its late answer',async()=>{
 const f=await fixture();try{
  await f.start();
  await f.send({serverContent:{inputTranscription:{text:'Can you check my calendar tomorrow?'}}});
  await f.send({toolCall:{functionCalls:[{name:'delegate_current_request',args:{},id:'call_3324616556342382671'}]}});
  assert.deepEqual(f.events.slice(1).map(e=>e.type),['session.input_transcript.delta','session.delegation.created']);
  assert.deepEqual(f.events[2]!.delegation,{id:'call_3324616556342382671',target:'client'});
  assert.ok(f.events[1]!.start_ms<=f.events[2]!.offset_ms,'the bridge reads fragments up to the offset');
  f.live.send({type:'session.commentary.append',delegation_id:'call_3324616556342382671',content:'Dentist at 10am.'} as never);await f.sync();
  assert.deepEqual(f.sent.at(-1),{toolResponse:{functionResponses:[{id:'call_3324616556342382671',name:'delegate_current_request',response:{output:'Dentist at 10am.',scheduling:'WHEN_IDLE'}}]}});
  assert.throws(()=>f.live.send({type:'session.commentary.append',delegation_id:'call_3324616556342382671',content:'again'} as never),/DUPLICATE/);
  assert.throws(()=>f.live.send({type:'session.commentary.append',delegation_id:'unknown',content:'x'} as never),/UNKNOWN/);
  await f.send({toolCall:{functionCalls:[{name:'delegate_current_request',id:'call_2'}]}});
  await f.send({toolCallCancellation:{ids:['call_2']}});
  const before=f.sent.length;f.live.send({type:'session.commentary.append',delegation_id:'call_2',content:'late'} as never);await f.sync();
  assert.equal(f.sent.length,before);
 }finally{await f.cleanup();}
});

test('after an interruption the rest of that answer is dropped until the next turn',async()=>{
 const f=await fixture();try{
  await f.start();
  await f.send({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:audio(960)}}]},outputTranscription:{text:'I can only '}}});
  await f.send({serverContent:{interrupted:true}});
  await f.send({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:audio(960)}}]},outputTranscription:{text:'provide short answers'}}});
  await f.send({serverContent:{turnComplete:true}});
  await f.send({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:audio(960)}}]},outputTranscription:{text:'Kamakura.'}}});
  await f.send({serverContent:{turnComplete:true}});
  assert.deepEqual(f.events.slice(1).map(e=>e.type==='session.output_transcript.delta'?e.delta:e.type),['session.output_audio.delta','I can only','session.output_audio.delta','Kamakura.']);
 }finally{await f.cleanup();}
});

test('a new turn after an interruption plays and transcribes even when turnComplete never arrives',async()=>{
  const f=await fixture();try{
   await f.start();
   await f.send({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:audio(960)}}]},outputTranscription:{text:'old answer'}}});
   await f.send({serverContent:{interrupted:true}});
   // No turnComplete for the interrupted turn: the next reply would have been dropped 100% while dropping stayed true.
   await f.send({voiceActivity:{type:'ACTIVITY_START',audioOffset:'0.0s'}});
   await f.send({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:audio(960)}}]},outputTranscription:{text:'new answer'}}});
   await f.send({serverContent:{turnComplete:true}});
   const transcripts=f.events.filter(e=>e.type==='session.output_transcript.delta').map(e=>e.delta);
   assert.deepEqual(transcripts,['old answer','new answer']);
   assert.equal(f.events.filter(e=>e.type==='session.output_audio.delta').length,2,'both answers produced audio');
  }finally{await f.cleanup();}
});

test('wrong audio, a foreign function and malformed frames fail closed; a clean local close is reusable',async()=>{
 for(const bad of [{serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=16000',data:audio(960)}}]}}},{toolCall:{functionCalls:[{name:'run_command',args:{},id:'c1'}]}},{toolCall:{functionCalls:[{name:'delegate_current_request',args:{cmd:'rm'},id:'c1'}]}},'not json']){
  const f=await fixture();try{
   await f.start();const closed=once(f.live as never,'close');
   if(typeof bad==='string'){f.peer.send(bad);}else f.peer.send(JSON.stringify(bad));
   await closed;
   assert.equal(f.events.at(-1)!.type,'error');assert.equal(f.live.locallyClosed,false);
  }finally{await f.cleanup();}
 }
 const f=await fixture();try{
  await f.start();const closed=once(f.live as never,'close');f.live.send({type:'session.close'} as never);await closed;
  assert.equal(f.live.locallyClosed,true);
 }finally{await f.cleanup();}
});

// Nov 18: the default prompt became the ~20 KB persona and the 8 KB cap threw at startup, crash-looping the whole core.
test('the default call prompt always fits its provider: the whole persona on Gemini, a short line with her name elsewhere',async()=>{
 const {defaultVoiceInstructions,voicePromptBudget,voiceCallStyle}=await import('../src/discord-voice-service.js');
 const {personaPrompt}=await import('../src/persona.js');
 const {config}=await import('../src/config.js');
 const big='She is a whole persona. '.repeat(900);
 const saved=config.personaText;Object.assign(config,{personaText:big});
 try{
  assert.ok(Buffer.byteLength(personaPrompt())>8000,'fixture persona is over the old cap');
  const gemini=voiceConfig(env),gpt={...gemini,provider:'gpt-live' as const},xai={...gemini,provider:'xai' as const};
  assert.equal(defaultVoiceInstructions(gemini),personaPrompt()+voiceCallStyle);
  for(const cfg of [gpt,xai]){const text=defaultVoiceInstructions(cfg);assert.ok(Buffer.byteLength(text)<=voicePromptBudget(cfg)-1500);assert.match(text,new RegExp(config.botName));}
  Object.assign(config,{personaText:'x'.repeat(40000)});
  assert.ok(Buffer.byteLength(defaultVoiceInstructions(gemini))<=voicePromptBudget(gemini)-1500,'even Gemini falls back rather than throwing');
 }finally{Object.assign(config,{personaText:saved});}
});

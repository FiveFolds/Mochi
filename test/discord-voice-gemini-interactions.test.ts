import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {voiceConfig} from '../src/discord-voice-config.js';
import {createVoiceLive} from '../src/discord-voice-provider.js';
import {resample24to16Pcm} from '../src/discord-voice-gemini-interactions.js';

const env={DISCORD_VOICE_ENABLED:'true',DISCORD_VOICE_PROVIDER:'gemini',DISCORD_VOICE_SELF_ID:'222222222222222222',DISCORD_VOICE_USER_TOKEN:'offline-discord',SANDBOX_ALLOWED_USERS:'1',DISCORD_VOICE_ALLOWED_USERS:'111111111111111111',DISCORD_VOICE_OWNER_IDS:'{"111111111111111111":"1"}',GEMINI_LIVE_API_KEY:'offline-gemini',GEMINI_LIVE_MODEL:'gemini-live-duplex-1',DISCORD_VOICE_BACKEND_BASE_URL:'https://backend.example/v1',DISCORD_VOICE_BACKEND_API_KEY:'offline-backend',DISCORD_VOICE_BACKEND_MODEL:'backend-model'};
const audio=(bytes:number)=>Buffer.alloc(bytes,1).toString('base64');
const pcm24=()=>{const b=Buffer.alloc(960);for(let i=0;i<960;i+=2)b.writeInt16LE(100,i);return b;};

async function fixture(){
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
 const port=(server.address() as {port:number}).port;
 const cfg=voiceConfig({...env,GEMINI_LIVE_ENDPOINT:`ws://127.0.0.1:${port}/v1beta/interactions/live`});
 const connected=once(server,'connection'),live=createVoiceLive(cfg);live.on('error',()=>{});
 const opened=new Promise<void>(r=>live.socket.on('open',r));
 const [peer,request]=await connected;await opened;
 const sent:Record<string,any>[]=[];peer.on('message',(raw:Buffer)=>sent.push(JSON.parse(String(raw))));
 const events:Record<string,any>[]=[];live.on('event',e=>events.push(e));
 const sync=async()=>{
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('sync timeout')),1000);peer.once('pong',()=>{clearTimeout(timer);resolve();});peer.ping();});
  await new Promise<void>(r=>setImmediate(r));
 };
 const send=async(e:unknown)=>{peer.send(JSON.stringify(e));await sync();};
 const start=async(instructions='persona text')=>{live.send({type:'session.start',session:{model:cfg.model,instructions}} as never);await sync();await send({event_type:'interaction.created',interaction_id:'v1_test'});};
 const cleanup=async()=>{for(const client of server.clients)client.close(1000);await new Promise<void>(resolve=>server.close(()=>resolve()));};
 return {cfg,live,peer,request,sent,events,send,sync,start,cleanup};
}

test('duplex selects Interactions, sends interaction.create with tools/voice and resamples input to 16 kHz',async()=>{
 const f=await fixture();try{
  assert.equal(f.request.headers['x-goog-api-key'],'offline-gemini');
  const persona='x'.repeat(20000);await f.start(persona);
  const create=f.sent[0]!;
  assert.equal(create.event_type,'interaction.create');
  assert.equal(create.model,'gemini-live-duplex-1');
  assert.equal(create.store,false);
  assert.equal(create.system_instruction,persona);
  assert.deepEqual(create.generation_config,{thinking_level:'low',speech_config:[{voice:'Kore',language:'en-US'}],audio_config:{input_stream:'audio/pcm;rate=16000',vad_mode:'auto'}});
  assert.deepEqual(create.tools,[{type:'function',name:'delegate_current_request',description:create.tools[0].description,parameters:{type:'object',properties:{}}}]);
  assert.deepEqual(f.events[0],{type:'session.started'});
  const input=pcm24();
  f.live.send({type:'session.input_audio.append',audio:input.toString('base64')} as never);await f.sync();
  const expected=resample24to16Pcm(input);
  assert.equal(expected.length,640);
  const sentAudio=f.sent.filter(m=>m.event_type==='input.audio.append'&&m.data===expected.toString('base64'));
  assert.equal(sentAudio.length,1,'24 kHz bridge audio becomes 16 kHz PCM');
  f.live.send({type:'session.instructions.append',content:'stop'} as never);await f.sync();
  assert.equal(f.sent.some(m=>m.event_type==='input.audio.stop'||m.event_type==='interaction.update'),false,'duplex has no manual interruption command');
 }finally{await f.cleanup();}
});

test('duplex audio, transcripts and delegation map onto the existing voice events',async()=>{
 const f=await fixture();try{
  await f.start();
  await f.send({event_type:'output.audio.start',stream_id:'out_0',mime_type:'audio/pcm;rate=24000'});
  await f.send({event_type:'output.audio.append',stream_id:'out_0',data:audio(2000)});
  await new Promise(r=>setTimeout(r,120));
  const pieces=f.events.filter(e=>e.type==='session.output_audio.delta').map(e=>Buffer.from(e.delta,'base64').length);
  assert.equal(pieces.reduce((n,b)=>n+b,0),2000);
  await f.send({event_type:'output.transcript.start',transcript_id:'u1',source:'user'});
  await f.send({event_type:'output.transcript.delta',transcript_id:'u1',transcription_type:'interim',text:'hey'});
  await f.send({event_type:'output.transcript.delta',transcript_id:'u1',transcription_type:'final',text:'hey there'});
  await f.send({event_type:'output.transcript.stop',transcript_id:'u1'});
  await f.send({event_type:'output.transcript.start',transcript_id:'m1',source:'model'});
  await f.send({event_type:'output.transcript.delta',transcript_id:'m1',transcription_type:'final',text:'hi!'});
  await f.send({event_type:'output.transcript.stop',transcript_id:'m1'});
  assert.deepEqual(f.events.filter(e=>e.type==='session.input_transcript.delta').map(e=>e.delta),['hey there']);
  assert.deepEqual(f.events.filter(e=>e.type==='session.output_transcript.delta').map(e=>e.delta),['hi!']);
  await f.send({event_type:'function_call',call_id:'call_1',name:'delegate_current_request',arguments:{}});
  const delegation=f.events.find(e=>e.type==='session.delegation.created');
  assert.deepEqual(delegation?.delegation,{id:'call_1',target:'client'});
  f.live.send({type:'session.commentary.append',delegation_id:'call_1',content:'Dentist at 10am.'} as never);await f.sync();
  const result=f.sent.find(m=>m.event_type==='function_result');
  assert.deepEqual(result,{event_type:'function_result',call_id:'call_1',name:'delegate_current_request',is_error:false,result:'Dentist at 10am.'});
  assert.throws(()=>f.live.send({type:'session.commentary.append',delegation_id:'call_1',content:'again'} as never),/DUPLICATE/);
  assert.throws(()=>f.live.send({type:'session.commentary.append',delegation_id:'unknown',content:'x'} as never),/UNKNOWN/);
 }finally{await f.cleanup();}
});

test('duplex completes the interaction on close and marks a clean local close reuseable',async()=>{
 const f=await fixture();try{
  await f.start();
  const closed=once(f.live as never,'close');
  f.live.send({type:'session.close'} as never);await f.sync();
  assert.equal(f.sent.some(m=>m.event_type==='interaction.complete'),true);
  await f.send({event_type:'interaction.completed'});
  await closed;
  assert.equal(f.live.locallyClosed,true);
 }finally{await f.cleanup();}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {WebSocketServer} from 'ws';
import {voiceConfig} from '../src/discord-voice-config.js';
import {createVoiceLive} from '../src/discord-voice-provider.js';
import {VoiceSession} from '../src/discord-voice-session.js';

const env={DISCORD_VOICE_ENABLED:'true',DISCORD_VOICE_PROVIDER:'gemini',DISCORD_VOICE_SELF_ID:'222222222222222222',DISCORD_VOICE_USER_TOKEN:'offline-discord',SANDBOX_ALLOWED_USERS:'1',DISCORD_VOICE_ALLOWED_USERS:'111111111111111111',DISCORD_VOICE_OWNER_IDS:'{"111111111111111111":"1"}',GEMINI_LIVE_API_KEY:'offline-gemini',DISCORD_VOICE_BACKEND_BASE_URL:'https://backend.example/v1',DISCORD_VOICE_BACKEND_API_KEY:'offline-backend',DISCORD_VOICE_BACKEND_MODEL:'backend-model'};
const wait=(ms:number)=>new Promise(r=>setTimeout(r,ms));

// The real session plays 20 ms a tick, keeps at most 200 ms queued and drops anything older than 250 ms. Gemini sends a
// whole answer in a few hundred milliseconds; passed straight through, every chunk flushed the last and the first call
// on Gemini (Nov 18) was silent: outputAudio 9, eight output_backlog_flushed, nothing heard.
async function call(){
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
 const cfg=voiceConfig({...env,GEMINI_LIVE_ENDPOINT:'ws://127.0.0.1:'+(server.address() as {port:number}).port+'/ws'});
 const connected=once(server,'connection');const live=createVoiceLive(cfg);live.on('error',()=>{});
 const frames:number[]=[];const flushes:number[]=[];const reasons:string[]=[];let ready=false;const t0=Date.now();
 const session=new VoiceSession(cfg,{send:e=>live.send(e),close:()=>live.close(),buffered:()=>live.socket.platformSocket.bufferedAmount},e=>{
  if(e.type==='ready')ready=true;
  if(e.type==='audio')frames.push(Date.now()-t0);
  if(e.type==='flush')flushes.push(Date.now()-t0);
 },()=>true,async()=>'unused','persona',()=>{},{diagnostic:r=>reasons.push(r)});
 live.on('event',e=>session.event(e as never));
 const [peer]=await connected;await new Promise<void>(r=>live.socket.on('open',r));
 const setup=once(peer,'message');session.start();await setup;
 peer.send(JSON.stringify({setupComplete:{}}));
 for(let i=0;i<50&&!ready;i++)await wait(10);
 // The Discord sidecar's steady 20 ms input, silence when nobody talks.
 let seq=0;const silence=Buffer.alloc(960).toString('base64');
 const feeder=setInterval(()=>session.input({type:'audio',seq:seq++,pcm:silence,speech:false}),20);
 const say=(ms:number)=>{const bytes=Buffer.alloc(ms*48,7);for(let i=0;i<bytes.length;i+=36480)peer.send(JSON.stringify({serverContent:{modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:bytes.subarray(i,i+36480).toString('base64')}}],role:'model'}}}));};
 const talk=(frames:number)=>{const voice=Buffer.alloc(960);for(let i=0;i<960;i+=2)voice.writeInt16LE(i%4?3000:-3000,i);for(let i=0;i<frames;i++)session.input({type:'audio',seq:seq++,pcm:voice.toString('base64'),speech:true});};
 const cleanup=async()=>{clearInterval(feeder);live.close();for(const c of server.clients)c.close(1000);await new Promise<void>(r=>server.close(()=>r()));};
 return {live,peer,session,frames,flushes,reasons,say,talk,cleanup,ready:()=>ready};
}

test('a whole Gemini answer sent in one burst is heard in full, at speaking pace',async()=>{
 const c=await call();try{
  assert.ok(c.ready(),'session became ready');
  c.say(1500);c.peer.send(JSON.stringify({serverContent:{turnComplete:true}}));
  await wait(2300);
  assert.deepEqual(c.reasons.filter(r=>r==='output_backlog_flushed'),[]);
  assert.deepEqual(c.flushes,[]);
  assert.ok(c.frames.length>=72,`only ${c.frames.length} of 75 frames played`);
 }finally{await c.cleanup();}
});

test('an interruption, from Gemini or from the caller, drops the rest of the answer at once',async()=>{
 const c=await call();try{
  c.say(3000);await wait(400);
  c.peer.send(JSON.stringify({serverContent:{interrupted:true}}));await wait(300);
  const played=c.frames.length;await wait(600);
  assert.ok(c.frames.length-played<=2,`kept playing ${c.frames.length-played} frames after the interruption`);
  c.say(3000);await wait(400);
  c.live.send({type:'session.instructions.append',content:'stop'} as never);await wait(300);
  const again=c.frames.length;await wait(600);
  assert.ok(c.frames.length-again<=2,`kept playing ${c.frames.length-again} frames after barge-in`);
 }finally{await c.cleanup();}
});

// Nov 18, second call: "Hello." then "Hey, what's up?" 110 ms later; the session's 300 ms after-speech guard dropped the
// start of every Gemini reply (first frame out 340 ms after the first audio arrived).
test('a reply that starts the moment the caller stops talking is not clipped',async()=>{
 const c=await call();try{
  c.talk(10);c.say(1000);
  await wait(1500);
  assert.ok(c.frames.length>=48,`only ${c.frames.length} of 50 frames played`);
 }finally{await c.cleanup();}
});

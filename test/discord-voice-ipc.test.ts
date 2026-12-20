import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,lstat,rm,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {EventEmitter,once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {PassThrough} from 'node:stream';
import {connect,type Socket} from 'node:net';
import type {ChildProcess,SpawnOptions} from 'node:child_process';
import type {VoiceLive} from '../src/discord-voice-provider.js';
import {voiceConfig} from '../src/discord-voice-config.js';
import {startDiscordVoice,safeVoiceDiagnostic,type VoiceDependencies} from '../src/discord-voice-service.js';
import {peopleStore} from '../src/people.js';
const self='222222222222222222',user='111111111111111111',channel='333333333333333333';
async function fixture(backend?: (prompt:string,signal:AbortSignal)=>Promise<string>,provider:'gpt-live'|'xai'|'gemini'='gpt-live',extra:Partial<VoiceDependencies>={},moreEnv:NodeJS.ProcessEnv={}){
 const parent=await mkdtemp(join(tmpdir(),'voice-offline-')),directory=join(parent,'ipc');
 const cfg=voiceConfig({DISCORD_VOICE_PROVIDER:provider,XAI_VOICE_API_KEY:'offline-xai',GEMINI_LIVE_API_KEY:'offline-gemini',DISCORD_VOICE_ENABLED:'true',DISCORD_VOICE_SELF_ID:self,DISCORD_VOICE_USER_TOKEN:'fake-discord',OPENAI_LIVE_BASE_URL:'https://api.openai.com/v1',OPENAI_LIVE_MODEL:'gpt-live-1',DISCORD_VOICE_BACKEND_BASE_URL:'https://backend.example.test/v1',DISCORD_VOICE_BACKEND_API_KEY:'offline-backend',DISCORD_VOICE_BACKEND_MODEL:'backend-model',OPENAI_LIVE_API_KEY:'fake-model',SANDBOX_ALLOWED_USERS:'1',DISCORD_VOICE_ALLOWED_USERS:user,DISCORD_VOICE_OWNER_IDS:JSON.stringify({[user]:'1'}),DISCORD_VOICE_IPC_DIR:directory,...moreEnv});
 let env:NodeJS.ProcessEnv={},creates=0,kills=0;
 const child=new EventEmitter() as ChildProcess;child.exitCode=null;Object.assign(child,{stdout:new PassThrough()});child.kill=()=>{kills++;child.exitCode=0;child.emit('exit',0);return true;};
 const providers:Array<{events:EventEmitter;socket:EventEmitter;sent:unknown[];live:VoiceLive}>=[];
 const makeLive=()=>{
  const events=new EventEmitter(),socket=new EventEmitter(),sent:unknown[]=[];Object.assign(socket,{platformSocket:{bufferedAmount:0}});
  const live=Object.assign(events,{socket,locallyClosed:false,send:(e:unknown)=>{sent.push(e);},close:()=>{}}) as unknown as VoiceLive;
  providers.push({events,socket,sent,live});return live;
 };
 const stop=await startDiscordVoice(cfg,{instructions:'offline test',spawnChild:(_p,_a,options:SpawnOptions)=>{env=options.env??{};return child;},connect:()=>{creates++;return makeLive();},backend:backend??(async()=> 'offline'),...extra});
 const peer=connect(env.DISCORD_VOICE_IPC_PATH!);await once(peer,'connect');peer.on('error',()=>{});
 const identity={call:'a'.repeat(32),user,channel,self,owner:'1'};
 const send=(msg:unknown)=>peer.write(JSON.stringify(msg)+'\n');
 const hello=async()=>{
  const data=once(peer,'data');send({type:'hello',token:env.DISCORD_VOICE_IPC_TOKEN,self});await data;
 };
 const closed=()=>once(peer,'close');
 const cleanup=async()=>{peer.destroy();await stop();await rm(parent,{recursive:true,force:true});};
 return {parent,directory,cfg,env,stop,peer,identity,send,hello,closed,cleanup,providers,child,counts:()=>({creates,kills})};
}
test('OFF creates neither Unix listener nor Python child',async()=>{
 let touched=false;
 const stop=await startDiscordVoice(voiceConfig({}),{spawnChild:()=>{touched=true;throw new Error('must not spawn');},connect:()=>{touched=true;throw new Error('must not connect');}});
 await stop();assert.equal(touched,false);
});
test('private Unix endpoint, sanitized Python environment and child cleanup',async()=>{
 const f=await fixture();try{
  assert.equal((await lstat(f.directory)).mode&0o777,0o700);
  assert.equal((await lstat(f.env.DISCORD_VOICE_IPC_PATH!)).mode&0o777,0o600);
  assert.equal(f.env.DISCORD_VOICE_USER_TOKEN,'fake-discord');assert.equal(f.env.OPENAI_API_KEY,undefined);assert.equal(f.env.OPENAI_LIVE_API_KEY,undefined);assert.equal(f.env.TELEGRAM_BOT_TOKEN,undefined);
  await f.hello();assert.equal(f.counts().creates,0);
 }finally{await f.cleanup();}
 assert.ok(f.counts().kills>=1);
});
test('bad peer secret rejects before any provider connection',async()=>{
 const f=await fixture();try{const close=f.closed();f.send({type:'hello',token:'0'.repeat(64),self});await close;assert.equal(f.counts().creates,0);}finally{await f.cleanup();}
});
test('canonical mapping and self checks precede provider connection',async()=>{
 for(const patch of [{owner:'2'},{self:user},{user:'444444444444444444'},{channel:'bad'}]){
  const f=await fixture();try{await f.hello();const close=f.closed();f.send({...f.identity,...patch,type:'begin'});await close;assert.equal(f.counts().creates,0);}finally{await f.cleanup();}
 }
});
test('valid authenticated identity opens only injected offline Live; changed call id ends',async()=>{
 const f=await fixture();try{
  await f.hello();f.send({...f.identity,type:'begin'});
  await new Promise(r=>setTimeout(r,30));assert.equal(f.counts().creates,1);
  f.providers[0]!.socket.emit('open');f.providers[0]!.events.emit('event',{type:'session.started'});
  const close=f.closed();f.send({...f.identity,call:'b'.repeat(32),type:'audio',seq:0,pcm:Buffer.alloc(960).toString('base64'),speech:false});await close;
 }finally{await f.cleanup();}
});
test('pre-existing directory is refused without mutation',async()=>{
 const parent=await mkdtemp(join(tmpdir(),'voice-path-test-')),directory=join(parent,'ipc');await mkdir(directory,{mode:0o700});
 const cfg={...voiceConfig({}),enabled:true,directory,baseUrl:'https://live.test/v1',apiKey:'live',model:'live',backendBaseUrl:'https://backend.test/v1',backendApiKey:'backend',backendModel:'backend'};
 try{await assert.rejects(startDiscordVoice(cfg,{instructions:'offline'}),{code:'EEXIST'});assert.ok((await lstat(directory)).isDirectory());}finally{await rm(parent,{recursive:true,force:true});}
});

function inbox(peer:Socket){
 const queued:Array<Record<string,unknown>>=[],pending:Array<(e:Record<string,unknown>)=>void>=[];let buffer='';
 peer.on('data',chunk=>{buffer+=chunk.toString();for(;;){const at=buffer.indexOf('\n');if(at<0)break;const msg=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);const resolve=pending.shift();if(resolve)resolve(msg);else queued.push(msg);}});
 return async(type:string):Promise<Record<string,unknown>>=>{
  for(;;){const msg=queued.shift()??await new Promise<Record<string,unknown>>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('IPC timeout '+type)),1500);pending.push(e=>{clearTimeout(timer);resolve(e);});});if(msg.type===type)return msg;}
 };
}
async function startCall(f:Awaited<ReturnType<typeof fixture>>,call:string,read:ReturnType<typeof inbox>){
 const identity={...f.identity,call};f.send({...identity,type:'begin'});
 // A local round-trip ensures the begin was consumed before injecting provider events.
 f.send({...identity,call:'e'.repeat(32),type:'begin'});await read('declined');
 const provider=f.providers.at(-1)!;provider.socket.emit('open');provider.events.emit('event',{type:'session.started'});await read('ready');return {identity,provider};
}
test('two sequential calls reuse authenticated Unix peer with clean finalization and no context/audio/sequence leakage',async()=>{
 const prompts:string[]=[];const f=await fixture(async p=>{prompts.push(p);return 'answer';});const read=inbox(f.peer);
 try{
  await f.hello();
  const first=await startCall(f,'a'.repeat(32),read);
  first.provider.events.emit('event',{type:'session.input_transcript.delta',event_id:'same-event-id',delta:'FIRST-CALL-SECRET',start_ms:0,end_ms:1});
  first.provider.events.emit('event',{type:'session.delegation.created',offset_ms:1,delegation:{id:'same-delegation-id',target:'client'}});
  await new Promise(r=>setImmediate(r));
  first.provider.events.emit('event',{type:'session.output_audio.delta',delta:Buffer.alloc(1920,1).toString('base64')});
  f.send({...first.identity,type:'end'});first.provider.events.emit('event',{type:'session.closed'});
  f.send({...first.identity,type:'clean',ok:true});
  assert.equal((await read('complete')).finalized,true);
  const second=await startCall(f,'b'.repeat(32),read);
  assert.equal(f.counts().creates,2);assert.notEqual(first.provider,second.provider);
  // Old callbacks may still fire, but cannot write into the new identity/session.
  first.provider.events.emit('event',{type:'session.output_audio.delta',delta:Buffer.alloc(960,1).toString('base64')});
  f.send({...second.identity,type:'audio',seq:0,pcm:Buffer.alloc(960).toString('base64'),speech:false});
  second.provider.events.emit('event',{type:'session.input_transcript.delta',event_id:'same-event-id',delta:'SECOND-CALL-REQUEST',start_ms:0,end_ms:1});
  second.provider.events.emit('event',{type:'session.delegation.created',offset_ms:1,delegation:{id:'same-delegation-id',target:'client'}});
  await new Promise(r=>setImmediate(r));
  assert.equal(prompts.length,2);assert.match(prompts[1]!,/SECOND-CALL-REQUEST/);assert.doesNotMatch(prompts[1]!,/FIRST-CALL-SECRET/);
  second.provider.events.emit('event',{type:'session.output_audio.delta',delta:Buffer.alloc(960,2).toString('base64')});
  const audio=await read('audio');assert.equal(audio.call,second.identity.call);assert.equal(audio.pcm,Buffer.alloc(960,2).toString('base64'));
  f.send({...second.identity,type:'end'});f.send({...second.identity,type:'clean',ok:true});second.provider.events.emit('event',{type:'session.closed'});assert.equal((await read('complete')).finalized,true);
  f.send({...first.identity,type:'begin'});assert.equal((await read('declined')).reason,'busy_or_reused_id');assert.equal(f.counts().creates,2);
 }finally{await f.cleanup();}
 await assert.rejects(lstat(f.directory),{code:'ENOENT'});
});
test('overlap is declined without opening a second provider; finalized without clean still cannot reuse',async()=>{
 const f=await fixture(),read=inbox(f.peer);try{
  await f.hello();const first=await startCall(f,'a'.repeat(32),read);
  f.send({...f.identity,call:'b'.repeat(32),type:'begin'});assert.equal((await read('declined')).reason,'busy_or_reused_id');assert.equal(f.counts().creates,1);
  first.provider.events.emit('event',{type:'session.closed'});
  f.send({...f.identity,call:'c'.repeat(32),type:'begin'});await read('declined');assert.equal(f.counts().creates,1);
  f.send({...first.identity,type:'clean',ok:true});assert.equal((await read('complete')).finalized,true);
 }finally{await f.cleanup();}
});
test('a declined call handshake (late end/clean) does not tear down the socket',async()=>{
 const f=await fixture(),read=inbox(f.peer);try{
  await f.hello();await startCall(f,'a'.repeat(32),read);
  // startCall already declined the 'e…' call id; a sidecar that still sends its end/clean must not be read as a
  // protocol/identity failure that destroys the socket.
  const declined={...f.identity,call:'e'.repeat(32)};
  f.send({...declined,type:'end'});f.send({...declined,type:'clean',ok:true});
  await new Promise(r=>setTimeout(r,30));
  assert.equal(f.peer.destroyed,false,'socket survives a declined call handshake');
  assert.equal(f.counts().creates,1);
 }finally{await f.cleanup();}
});

test('uncertain provider close permanently blocks another paid session on same authenticated peer',async()=>{
 const f=await fixture(),read=inbox(f.peer);try{
  await f.hello();const first=await startCall(f,'a'.repeat(32),read);
  first.provider.events.emit('close');f.send({...first.identity,type:'clean',ok:true});assert.equal((await read('complete')).finalized,false);
  // A late finalization event cannot unlock an earlier uncertain close.
  first.provider.events.emit('event',{type:'session.closed'});
  f.send({...f.identity,call:'b'.repeat(32),type:'begin'});assert.equal((await read('declined')).reason,'provider_finalization_unknown');assert.equal(f.counts().creates,1);
 }finally{await f.cleanup();}
});

test('backend that has not acknowledged cancellation blocks reuse even after provider finalization',async()=>{
 let release:(s:string)=>void=()=>{},signal:AbortSignal|undefined;
 const f=await fixture(async(_p,s)=>{signal=s;return new Promise<string>(resolve=>{release=resolve;});}),read=inbox(f.peer);
 try{
  await f.hello();const first=await startCall(f,'a'.repeat(32),read);
  first.provider.events.emit('event',{type:'session.input_transcript.delta',event_id:'id',delta:'request',start_ms:0,end_ms:1});
  first.provider.events.emit('event',{type:'session.delegation.created',offset_ms:1,delegation:{id:'id',target:'client'}});
  await new Promise(r=>setImmediate(r));
 first.provider.events.emit('event',{type:'session.closed'});assert.equal(signal?.aborted,true);
  f.send({...first.identity,type:'clean',ok:true});assert.equal((await read('complete')).finalized,false);
  release('late secret');await new Promise(r=>setImmediate(r));
  f.send({...f.identity,call:'b'.repeat(32),type:'begin'});await read('declined');assert.equal(f.counts().creates,1);
  assert.equal(first.provider.sent.some(e=>(e as {type:string}).type==='session.commentary.append'),false);
 }finally{release('cleanup');await f.cleanup();}
});
test('approved voice base fits startup budget without replacing the text persona',async()=>{
 const f=await fixture();try{
  const {readFile}=await import('node:fs/promises');
  const index=await readFile(new URL('../src/index.ts',import.meta.url),'utf8');
  // Calls are the same person as the chat: no separate voice character, and the persona file is only read.
  assert.doesNotMatch(index,/shrine cat|instructions:'/);
  const {voiceCallStyle}=await import('../src/discord-voice-service.js');assert.match(voiceCallStyle,/LIVE VOICE CALL/);
  const before=await readFile(new URL('../persona.md',import.meta.url),'utf8');
  await f.hello();
  f.send({type:'ready',self,username:'offline.cat'});await new Promise(r=>setTimeout(r,10));
  assert.equal(f.counts().creates,0);assert.equal(f.peer.destroyed,false);
  assert.equal(await readFile(new URL('../persona.md',import.meta.url),'utf8'),before);
 }finally{await f.cleanup();}
});

test('sidecar diagnostics retain only fixed stage names and numeric counters, never content or credentials',async()=>{
 const {safeVoiceDiagnostic}=await import('../src/discord-voice-service.js');
 assert.deepEqual(safeVoiceDiagnostic({stage:'call_counters',counters:{rtp_packets:7,pcm_queued:3,token:'SECRET',audio:'RAW',transcript:'WORDS',speech_frames:-1},errorType:'SECRET',token:'SECRET'}),{stage:'call_counters',counters:{rtp_packets:7,pcm_queued:3},errorType:'other'});
 assert.equal(safeVoiceDiagnostic({stage:'SECRET',counters:{rtp_packets:1}}),undefined);
});

 test('stderr emits only allowlisted exception classes and never traceback values',async()=>{
 const {safeVoiceStderrCode}=await import('../src/discord-voice-service.js');
 assert.equal(safeVoiceStderrCode('AttributeError: PRIVATE TOKEN AND CONTENT'),'AttributeError');
 assert.equal(safeVoiceStderrCode('discord.errors.ClientException: PRIVATE'),'ClientException');
 assert.equal(safeVoiceStderrCode('TOKEN SECRET private audio'),undefined);
 assert.equal(safeVoiceStderrCode('  File "/private/path", line 1'),undefined);
 });


test('voice diagnostic stack excludes free-form messages and payloads',async()=>{
 const {safeVoiceDiagnostic}=await import('../src/discord-voice-service.js');
 const result=safeVoiceDiagnostic({stage:'discord_connect',attempt:'0123456789abcdef',errorType:'ValueError',reason:'token=PRIVATE',stack:[{file:'https://secret@host/token',line:228,exception:'ValueError',locals:{key:'SECRET'}}],payload:'PRIVATE'});
 assert.deepEqual(result,{stage:'discord_connect',counters:{},errorType:'ValueError',attempt:'0123456789abcdef',stack:[{file:'redacted',line:228,exception:'ValueError'}]});
});

test('voice event entry retains only authorized diagnostic fields',async()=>{
 const {safeVoiceDiagnostic}=await import('../src/discord-voice-service.js');
 assert.deepEqual(safeVoiceDiagnostic({stage:'accept_entry',callerDiscordId:'111111111111111111',gate:'allowlist_miss',counters:{voice_clients:1},token:'SECRET'}),{stage:'accept_entry',counters:{voice_clients:1},errorType:'other',callerDiscordId:'111111111111111111',gate:'allowlist_miss'});
});

test('handshake trace accepts fixed stages and booleans only',async()=>{
 const {safeVoiceDiagnostic}=await import('../src/discord-voice-service.js');
 assert.deepEqual(safeVoiceDiagnostic({stage:'handshake_trace',attempt:'0123456789abcdef',eventId:'fedcba9876543210',step:'ready',status:'start',counters:{aes_offered:1,xchacha_offered:1,endpoint:'private',secret_key:'SECRET'},payload:{token:'SECRET'}}),{stage:'handshake_trace',counters:{aes_offered:1,xchacha_offered:1},errorType:'other',eventId:'fedcba9876543210',step:'ready',status:'start',attempt:'0123456789abcdef'});
});


test('xAI local clean closure permits sequential calls without claiming provider finalization',async()=>{
 const prompts:string[]=[];const f=await fixture(async p=>{prompts.push(p);return 'answer';},'xai'),read=inbox(f.peer);
 try{
  await f.hello();
  assert.equal(f.env.XAI_VOICE_API_KEY,undefined);
  for(const [index,call] of ['a','b'].entries()){
   const current=await startCall(f,call.repeat(32),read);
   current.provider.events.emit('event',{type:'session.input_transcript.delta',event_id:'reused',delta:index?'SECOND-CALL':'FIRST-CALL-PRIVATE',start_ms:0,end_ms:1});
   current.provider.events.emit('event',{type:'session.delegation.created',offset_ms:1,delegation:{id:'reused',target:'client'}});
   await new Promise(r=>setImmediate(r));
   if(index){assert.match(prompts[1]!,/SECOND-CALL/);assert.doesNotMatch(prompts[1]!,/FIRST-CALL-PRIVATE/);}
   f.send({...current.identity,type:'end'});
   Object.assign(current.provider.live,{locallyClosed:true});current.provider.events.emit('close');
   f.send({...current.identity,type:'clean',ok:true});
   const result=await read('complete');assert.equal(result.finalized,false);assert.equal(result.reusable,true);
  }
  assert.equal(f.counts().creates,2);
 }finally{await f.cleanup();}
});
// Nov 27: the Gemini socket did not open within 10 seconds, the sidecar gave up and ended the call, and the uncertain
// finalization left every later call declined until a restart. Nothing opened, so nothing could be billed.
test('a provider that never opened ends clean and the next call is answered',async()=>{
 const f=await fixture(async()=>'answer','gemini'),read=inbox(f.peer);
 try{
  await f.hello();
  const identity={...f.identity,call:'a'.repeat(32)};f.send({...identity,type:'begin'});
  f.send({...identity,call:'e'.repeat(32),type:'begin'});await read('declined');
  const failed=f.providers.at(-1)!;
  f.send({...identity,type:'end'});failed.events.emit('error',new Error('GEMINI_VOICE_CONNECTION'));failed.events.emit('close');
  f.send({...identity,type:'clean',ok:true});
  assert.equal((await read('complete')).finalized,true,'the sidecar is told there is nothing pending, so it does not cool off either');
  await startCall(f,'b'.repeat(32),read);
  assert.equal(f.counts().creates,2,'the second call opened a provider instead of being declined');
 }finally{await f.cleanup();}
});

test('Gemini local clean closure permits a second call instead of declining it as unfinalized',async()=>{
 const f=await fixture(async()=>'answer','gemini'),read=inbox(f.peer);
 try{
  await f.hello();
  for(const call of ['a','b']){
   const current=await startCall(f,call.repeat(32),read);
   f.send({...current.identity,type:'end'});
   Object.assign(current.provider.live,{locallyClosed:true});current.provider.events.emit('close');
   f.send({...current.identity,type:'clean',ok:true});
   const result=await read('complete');assert.equal(result.finalized,false);assert.equal(result.reusable,true);
  }
  assert.equal(f.counts().creates,2);
 }finally{await f.cleanup();}
});
test('xAI uncertain socket close or failed Discord cleanup blocks reuse',async()=>{
 for(const local of [false,true]){
  const f=await fixture(undefined,'xai'),read=inbox(f.peer);
  try{
   await f.hello();const current=await startCall(f,'a'.repeat(32),read);
   Object.assign(current.provider.live,{locallyClosed:local});current.provider.events.emit('close');
   f.send({...current.identity,type:'clean',ok:!local});
   const result=await read('complete');assert.equal(result.finalized,false);assert.equal(result.reusable,false);
   f.send({...f.identity,call:'b'.repeat(32),type:'begin'});
   assert.equal((await read('declined')).reason,'provider_finalization_unknown');assert.equal(f.counts().creates,1);
  }finally{await f.cleanup();}
 }
});
test('xAI local close cannot override a backend ignoring cancellation',async()=>{
 let release:(s:string)=>void=()=>{};
 const f=await fixture(async()=>new Promise<string>(r=>{release=r;}),'xai'),read=inbox(f.peer);
 try{
  await f.hello();const current=await startCall(f,'a'.repeat(32),read);
  current.provider.events.emit('event',{type:'session.input_transcript.delta',event_id:'id',delta:'request',start_ms:0,end_ms:1});
  current.provider.events.emit('event',{type:'session.delegation.created',offset_ms:1,delegation:{id:'id',target:'client'}});
  await new Promise(r=>setImmediate(r));
  Object.assign(current.provider.live,{locallyClosed:true});current.provider.events.emit('close');
  f.send({...current.identity,type:'clean',ok:true});
  const result=await read('complete');assert.equal(result.finalized,false);assert.equal(result.reusable,false);
  release('late secret');await new Promise(r=>setImmediate(r));
  f.send({...f.identity,call:'b'.repeat(32),type:'begin'});await read('declined');assert.equal(f.counts().creates,1);
  assert.equal(current.provider.sent.some(e=>(e as {type:string}).type==='session.commentary.append'),false);
 }finally{release('cleanup');await f.cleanup();}
});

test('sidecar loss after a stable Discord session reports a restartable exit, even when IPC closes first',async()=>{
 const exits:boolean[]=[];const f=await fixture(undefined,'gpt-live',{stableAfterMs:0,onUnexpectedExit:({ready})=>{exits.push(ready);}});
 await f.hello();f.send({type:'ready',self,username:'mochiko.exe'});await delay(20);f.peer.destroy();await delay(30);
 assert.deepEqual(exits,[true]);assert.ok(f.counts().kills>=1,'sidecar is stopped');
 await f.cleanup();assert.deepEqual(exits,[true],'operator stop adds no report');
});
test('operator stop is not an unexpected sidecar exit',async()=>{
 const exits:boolean[]=[];const f=await fixture(undefined,'gpt-live',{onUnexpectedExit:({ready})=>{exits.push(ready);}});
 await f.hello();await f.cleanup();assert.deepEqual(exits,[]);
});
test('a sidecar that never authenticated is reported as not ready, so core does not crash-loop',async()=>{
 const exits:boolean[]=[];const f=await fixture(undefined,'gpt-live',{onUnexpectedExit:({ready})=>{exits.push(ready);}});
 f.peer.destroy();await delay(30);
 assert.deepEqual(exits,[false]);await f.cleanup();
});
test('IPC hello alone is not health: a Discord login failure never asks core to restart',async()=>{
 const exits:boolean[]=[];const f=await fixture(undefined,'gpt-live',{stableAfterMs:0,onUnexpectedExit:({ready})=>{exits.push(ready);}});
 await f.hello();f.peer.destroy();await delay(30);
 assert.deepEqual(exits,[false]);await f.cleanup();
});
test('a Discord session that drops soon after connecting is not restartable, avoiding login loops',async()=>{
 const exits:boolean[]=[];const f=await fixture(undefined,'gpt-live',{stableAfterMs:60000,onUnexpectedExit:({ready})=>{exits.push(ready);}});
 await f.hello();f.send({type:'ready',self,username:'mochiko.exe'});await delay(20);f.peer.destroy();await delay(30);
 assert.deepEqual(exits,[false]);await f.cleanup();
});

test('watchdog stages survive the allowlist; a long gateway outage is reported, a blip is not',async()=>{
 assert.deepEqual(safeVoiceDiagnostic({stage:'gateway_up',counters:{outage_seconds:90,secret:'x'}})?.counters,{outage_seconds:90});
 for(const stage of ['gateway_disconnect','gateway_resumed','gateway_down','gateway_watchdog_exit'])assert.equal(safeVoiceDiagnostic({stage})?.stage,stage);
 const outages:{since:number;until:number}[]=[];const f=await fixture(undefined,'gpt-live',{onGatewayOutage:o=>{outages.push(o);}});
 const emit=(d:object)=>(f.child.stdout as PassThrough).write(JSON.stringify(d)+'\n');
 emit({stage:'gateway_down'});emit({stage:'gateway_up',counters:{outage_seconds:20}});await delay(20);
 assert.deepEqual(outages,[],'short blip');
 emit({stage:'gateway_down'});emit({stage:'gateway_up',counters:{outage_seconds:90}});await delay(20);
 assert.equal(outages.length,1);assert.ok(Math.abs(outages[0]!.until-outages[0]!.since-90000)<1000);
 await f.cleanup();
});
test('exit 75 from the watchdog restarts core even without a long stable session, and carries when Discord went quiet',async()=>{
 const exits:{ready:boolean;downSince?:number}[]=[];const f=await fixture(undefined,'gpt-live',{onUnexpectedExit:i=>{exits.push(i);}});
 await f.hello();(f.child.stdout as PassThrough).write(JSON.stringify({stage:'gateway_down'})+'\n');await delay(20);
 const before=Date.now();f.child.emit('exit',75,null);await delay(20);
 assert.equal(exits.length,1);assert.equal(exits[0]!.ready,true);assert.ok(exits[0]!.downSince!<=before&&exits[0]!.downSince!>before-5000);
 await f.cleanup();
});
test('an ordinary early sidecar crash still does not restart core',async()=>{
 const exits:{ready:boolean}[]=[];const f=await fixture(undefined,'gpt-live',{onUnexpectedExit:i=>{exits.push(i);}});
 await f.hello();f.child.emit('exit',1,null);await delay(20);
 assert.deepEqual(exits.map(e=>e.ready),[false]);await f.cleanup();
});

// Nov 28: Itsukinskano, a friend from one of the owner's groups, rang three times and was dropped as allowlist_miss.
const guest='555555555555555555';
test('a named guest gets a call with the guest prompt and none of the owner bridge',async()=>{
 const prompts:string[]=[];let hooked=0,ended=0,recovered=0;
 const bridge={hooks:()=>{hooked++;return {};},end:()=>{ended++;},recover:async()=>{recovered++;}} as unknown as VoiceDependencies['bridge'];
 const f=await fixture(async p=>{prompts.push(p);return 'answer';},'gpt-live',{bridge},{DISCORD_VOICE_GUEST_IDS:guest}),read=inbox(f.peer);
 try{
  assert.equal(f.env.DISCORD_VOICE_GUEST_IDS,guest);
  peopleStore().put({chat:'discord:channel:777777777777777777',id:'discord-guest:'+guest,name:'Itsuki',nickname:'',details:['gets cranky at 4pm'],read:[],withYou:'',updatedAt:1,through:1});
  await f.hello();
  const identity={...f.identity,user:guest,owner:'discord-guest:'+guest,call:'c'.repeat(32)};f.send({...identity,type:'begin'});
  f.send({...identity,call:'e'.repeat(32),type:'begin'});await read('declined');
  const provider=f.providers.at(-1)!;provider.socket.emit('open');provider.events.emit('event',{type:'session.started'});await read('ready');
  const start=provider.sent.find(e=>(e as {type?:string}).type==='session.start') as {session:{instructions:string}};
  assert.match(start.session.instructions,/not with the owner/);assert.match(start.session.instructions,/no tools/);
  assert.doesNotMatch(start.session.instructions,/offline test|main agent/,'never the owner\'s instructions or delegation note');
  assert.match(start.session.instructions,/Talk to them the way a friend remembers; never read it out.*Itsuki: gets cranky at 4pm/,'she knows who it is and does not read her notes back to them');
  provider.events.emit('event',{type:'session.input_transcript.delta',event_id:'g1',delta:'check my messages for me',start_ms:0,end_ms:1});
  provider.events.emit('event',{type:'session.delegation.created',offset_ms:1,delegation:{id:'d1',target:'client'}});
  await delay(20);
  assert.ok(provider.sent.some(e=>(e as {type?:string;content?:string}).type==='session.commentary.append'&&/guest call with no tools/.test((e as {content:string}).content)));
  assert.equal(prompts.length,0,'no backend or main agent runs for a guest');
  f.send({...identity,type:'end'});provider.events.emit('event',{type:'session.closed'});f.send({...identity,type:'clean',ok:true});
  assert.equal((await read('complete')).finalized,true);
  assert.deepEqual({hooked,ended,recovered},{hooked:0,ended:0,recovered:0},'no owner context, main agent or transcript');
  await startCall(f,'d'.repeat(32),read);assert.equal(hooked,1,'the owner still calls with the bridge');
 }finally{await f.cleanup();}
});
test('a guest cannot pass as an owner, an owner cannot pass as a guest, and nobody unnamed gets in',async()=>{
 for(const patch of [{user:guest,owner:'1'},{user:guest,owner:'discord-'+guest},{user:'444444444444444444',owner:'discord-guest:444444444444444444'},{owner:'discord-guest:'+user}]){
  const f=await fixture(undefined,'gpt-live',{},{DISCORD_VOICE_GUEST_IDS:guest});try{await f.hello();const close=f.closed();f.send({...f.identity,...patch,type:'begin'});await close;assert.equal(f.counts().creates,0,JSON.stringify(patch));}finally{await f.cleanup();}
 }
 const f=await fixture();try{await f.hello();const close=f.closed();f.send({...f.identity,user:guest,owner:'discord-guest:'+guest,type:'begin'});await close;assert.equal(f.counts().creates,0,'not named, not answered');}finally{await f.cleanup();}
});
test('the guest list takes only other people\'s Discord ids',()=>{
 const env={DISCORD_VOICE_ENABLED:'true',DISCORD_VOICE_SELF_ID:self,DISCORD_VOICE_USER_TOKEN:'fake-discord',OPENAI_LIVE_BASE_URL:'https://api.openai.com/v1',OPENAI_LIVE_MODEL:'gpt-live-1',OPENAI_LIVE_API_KEY:'fake-model',DISCORD_VOICE_BACKEND_BASE_URL:'https://backend.example.test/v1',DISCORD_VOICE_BACKEND_API_KEY:'offline-backend',DISCORD_VOICE_BACKEND_MODEL:'backend-model',SANDBOX_ALLOWED_USERS:'1',DISCORD_VOICE_ALLOWED_USERS:user,DISCORD_VOICE_OWNER_IDS:JSON.stringify({[user]:'1'}),DISCORD_VOICE_IPC_DIR:'/tmp/voice-guest-config'};
 assert.deepEqual([...voiceConfig({...env,DISCORD_VOICE_GUEST_IDS:` ${guest}, 666666666666666666 `}).guests],[guest,'666666666666666666']);
 assert.equal(voiceConfig(env).guests.size,0);
 for(const bad of [user,self,'Itsukinskano','12345'])assert.throws(()=>voiceConfig({...env,DISCORD_VOICE_GUEST_IDS:bad}),/Invalid voice guest list/,bad);
});

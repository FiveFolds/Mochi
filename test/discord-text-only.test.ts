import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {EventEmitter,once} from 'node:events';
import {PassThrough} from 'node:stream';
import {connect} from 'node:net';
import type {ChildProcess,SpawnOptions} from 'node:child_process';
import {voiceConfig} from '../src/discord-voice-config.js';
import {discordConfig} from '../src/discord-config.js';
import {startDiscordVoice} from '../src/discord-voice-service.js';
const self='222222222222222222',user='111111111111111111',channel='333333333333333333';
/** A self-account operator who wants TEXT only: no realtime provider is configured anywhere. */
const textEnv=()=>({DISCORD_ENABLED:'false',DISCORD_SELF_DM_ENABLED:'true',DISCORD_VOICE_ENABLED:'true',DISCORD_VOICE_CALLS_ENABLED:'false',DISCORD_VOICE_SELF_ID:self,DISCORD_VOICE_USER_TOKEN:'fake-discord',DISCORD_VOICE_ALLOWED_USERS:user,DISCORD_VOICE_OWNER_IDS:JSON.stringify({[user]:'1'}),SANDBOX_ALLOWED_USERS:'1'});
/// Provider variables a text-only start must never silently ignore.
const providerVars=['DISCORD_VOICE_PROVIDER','DISCORD_VOICE_BACKEND_PROVIDER','OPENAI_LIVE_API_KEY','OPENAI_LIVE_BASE_URL','OPENAI_LIVE_MODEL','OPENAI_LIVE_ENDPOINT','XAI_VOICE_API_KEY','XAI_VOICE_BASE_URL','XAI_VOICE_MODEL','XAI_VOICE_ENDPOINT','XAI_VOICE_VOICE','DISCORD_VOICE_BACKEND_API_KEY','DISCORD_VOICE_BACKEND_BASE_URL','DISCORD_VOICE_BACKEND_MODEL'];

test('the calls flag is explicit: invalid values reject and absent means exactly today, calls on',()=>{
 assert.equal(voiceConfig({}).calls,true,'absent defaults to voice calls enabled');
 // Explicitly on is exactly today: a provider is required, so this text-only config now fails.
 assert.throws(()=>voiceConfig({...textEnv(),DISCORD_VOICE_CALLS_ENABLED:'true'}),/OPENAI_LIVE_BASE_URL/);
 assert.throws(()=>voiceConfig({DISCORD_VOICE_ENABLED:'true',DISCORD_VOICE_CALLS_ENABLED:'yes'}),/Invalid voice calls flag/);
});
test('calls disabled boots a valid text-only config with no provider at all',()=>{
 const cfg=voiceConfig(textEnv());
 assert.equal(cfg.enabled,true);assert.equal(cfg.calls,false);assert.equal(cfg.owners.get(user),'1');
 assert.equal(cfg.apiKey,'');assert.ok(cfg.bridge,'bridge policy is still validated in text-only mode');
});
test('calls enabled or absent keeps the strict provider validation byte for byte',()=>{
 const {DISCORD_VOICE_CALLS_ENABLED,...absent}=textEnv();
 const enabled={...textEnv(),DISCORD_VOICE_CALLS_ENABLED:'true'};
 // No provider anywhere: with calls on (or no flag) this is still the old fatal error, never a text-only fallback.
 for(const env of [absent,enabled])assert.throws(()=>voiceConfig(env),/OPENAI_LIVE_BASE_URL/);
 // A fully configured provider is still accepted exactly as before, and keeps calls on.
 const full={...enabled,OPENAI_LIVE_API_KEY:'k',OPENAI_LIVE_BASE_URL:'https://api.openai.com/v1',OPENAI_LIVE_MODEL:'m',DISCORD_VOICE_BACKEND_API_KEY:'b',DISCORD_VOICE_BACKEND_BASE_URL:'https://backend.test/v1',DISCORD_VOICE_BACKEND_MODEL:'bm'};
 assert.equal(voiceConfig(full).calls,true);assert.equal(voiceConfig(full).endpoint,'wss://api.openai.com/v1/live/sessions');
});
test('text-only refuses every operator-supplied provider or backend variable, naming it',()=>{
 for(const name of providerVars)assert.throws(()=>voiceConfig({...textEnv(),[name]:'x'}),error=>error instanceof Error&&error.message.includes(name),name);
 // An absent/empty provider config is fine; a present one never is.
 assert.equal(voiceConfig(textEnv()).calls,false);
 assert.throws(()=>voiceConfig({...textEnv(),OPENAI_LIVE_API_KEY:''}),/OPENAI_LIVE_API_KEY/);
});
test('the core refuses a voice owner mapping that includes the self account at boot, matching the sidecar',()=>{
 const selfEnv={DISCORD_ENABLED:'false',DISCORD_SELF_DM_ENABLED:'true',DISCORD_VOICE_ENABLED:'true',DISCORD_ALLOWED_USERS:user,DISCORD_OWNER_IDS:JSON.stringify({[user]:'1'}),DISCORD_VOICE_OWNER_IDS:JSON.stringify({[user]:'1'}),SANDBOX_ALLOWED_USERS:'1'};
 assert.equal(discordConfig(selfEnv).owners.get(user),'1');
 assert.throws(()=>discordConfig({...selfEnv,DISCORD_VOICE_SELF_ID:user}),/self account/);
 // voiceConfig already refuses the same mapping late; the sidecar is the stricter rule and is unchanged.
 assert.throws(()=>voiceConfig({...textEnv(),DISCORD_VOICE_OWNER_IDS:JSON.stringify({[user]:'1',[self]:'1'})}),/Invalid voice owner mapping/);
});
test('the sidecar refusal is the operator-visible log line for a blocked call',async()=>{
 const {safeVoiceDiagnostic}=await import('../src/discord-voice-service.js');
 assert.deepEqual(safeVoiceDiagnostic({stage:'call_gate',gate:'voice_calls_disabled',callerDiscordId:user,counters:{voice_clients:0},token:'SECRET'}),{stage:'call_gate',counters:{voice_clients:0},errorType:'other',callerDiscordId:user,gate:'voice_calls_disabled'});
});
test('text-only self mode still spawns the sidecar with the text IPC path and refuses every voice call',async()=>{
 const parent=await mkdtemp(join(tmpdir(),'discord-text-only-')),directory=join(parent,'ipc');
 const textPath=join(directory,'text.sock'),cfg=voiceConfig({...textEnv(),DISCORD_VOICE_IPC_DIR:directory});
 let env:NodeJS.ProcessEnv={},spawns=0,connects=0;
 const child=new EventEmitter() as ChildProcess;child.exitCode=null;Object.assign(child,{stdout:new PassThrough()});child.kill=()=>{child.exitCode=0;child.emit('exit',0);return true;};
 const stop=await startDiscordVoice(cfg,{instructions:'offline test',textEnv:{DISCORD_SELF_DM_ENABLED:'true',DISCORD_TEXT_IPC_PATH:textPath,DISCORD_TEXT_IPC_TOKEN:'t'.repeat(64)},
  spawnChild:(_p,_a,opts:SpawnOptions)=>{spawns++;env=opts.env??{};return child;},
  connect:()=>{connects++;throw new Error('text-only mode must never open a provider');}});
 const peer=connect(env.DISCORD_VOICE_IPC_PATH!);await once(peer,'connect');peer.on('error',()=>{});
 try{
  peer.write(JSON.stringify({type:'hello',token:env.DISCORD_VOICE_IPC_TOKEN,self})+'\n');await once(peer,'data');
  const identity={call:'a'.repeat(32),user,channel,self,owner:'1'};
  peer.write(JSON.stringify({...identity,type:'begin'})+'\n');
  const [chunk]=await once(peer,'data') as [Buffer];
  const declined=JSON.parse(chunk.toString());
  assert.equal(declined.type,'declined');assert.equal(declined.reason,'voice_calls_disabled');
  assert.equal(declined.call,identity.call);assert.equal(declined.user,user);
  // The sidecar ran for text and the refusal opened no provider session and no audio path.
  assert.equal(spawns,1);assert.equal(connects,0);
  assert.equal(env.DISCORD_VOICE_ENABLED,'true');assert.equal(env.DISCORD_VOICE_CALLS_ENABLED,'false');
  assert.equal(env.DISCORD_TEXT_IPC_PATH,textPath);assert.equal(env.DISCORD_TEXT_IPC_TOKEN,'t'.repeat(64));
 }finally{peer.destroy();await stop();await rm(parent,{recursive:true,force:true});}
});

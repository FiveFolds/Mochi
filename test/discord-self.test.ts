import test from 'node:test';
import assert from 'node:assert/strict';
import {connect} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {localDMOwner} from '../src/local-dm-context.js';
import {DiscordSelfTransport} from '../src/transports/discord-self.js';
import {discordConfig} from '../src/discord-config.js';
import {bindDiscordDM,copyDiscordDM,discordDMOwner,isDiscordVoiceDM} from '../src/discord-dm-context.js';
import {contextOwner,ownerFactKey} from '../src/owner-context.js';
import {config} from '../src/config.js';
import {VoiceBridge} from '../src/discord-voice-bridge.js';
import {voiceConfig} from '../src/discord-voice-config.js';
import {BackgroundJobs} from '../src/jobs.js';
const a='111111111111111111',b='222222222222222222',self='333333333333333333',owner='91',other='92',channel='444444444444444444';
const env={DISCORD_ENABLED:'false',DISCORD_SELF_DM_ENABLED:'true',DISCORD_VOICE_ENABLED:'true',DISCORD_ALLOWED_USERS:a+','+b,DISCORD_OWNER_IDS:JSON.stringify({[a]:owner,[b]:other}),DISCORD_VOICE_OWNER_IDS:JSON.stringify({[a]:owner,[b]:other}),SANDBOX_ALLOWED_USERS:owner+','+other};
test('self config rejects bot mode and mismatched owners, allows voice-optional self DM',()=>{
 const cfg=discordConfig(env);assert.equal(cfg.self,true);assert.equal(cfg.token,'');assert.equal(cfg.owners.get(a),owner);
 const textOnly=discordConfig({...env,DISCORD_VOICE_ENABLED:'false'});assert.equal(textOnly.self,true);assert.equal(textOnly.enabled,true);
 const vCfg=voiceConfig({DISCORD_SELF_DM_ENABLED:'true',DISCORD_VOICE_ENABLED:'false',DISCORD_VOICE_SELF_ID:self,DISCORD_VOICE_USER_TOKEN:'user-tok',DISCORD_ALLOWED_USERS:a,DISCORD_OWNER_IDS:JSON.stringify({[a]:owner}),SANDBOX_ALLOWED_USERS:owner});
 assert.equal(vCfg.enabled,true);assert.equal(vCfg.voiceEnabled,false);assert.equal(vCfg.owners.get(a),owner);
 for(const patch of [{DISCORD_ENABLED:'true'},{DISCORD_VOICE_OWNER_IDS:'{}'},{DISCORD_OWNER_IDS:JSON.stringify({[a]:other,[b]:owner})}])assert.throws(()=>discordConfig({...env,...patch}));
});
test('private DM capability cannot be forged/cloned or cross-routed; worker completion stays private',async()=>{
 config.sandbox.allowed.add(owner);let active=true;
 const msg:any={transport:'discord',chatId:'dm:'+a,senderId:owner,authenticatedOwner:true,authenticatedAccountId:a,isGroup:false,id:'555555555555555555',text:'do it',timestamp:Date.now(),sender:'owner'};
 try{
 bindDiscordDM(msg,a,owner,()=>active);assert.equal(contextOwner(msg),owner);assert.equal(ownerFactKey(msg),'owner:'+owner);
 assert.equal(discordDMOwner({...msg}),undefined);
 const clone=copyDiscordDM(msg,{...msg});assert.equal(discordDMOwner(clone),owner);
 assert.throws(()=>copyDiscordDM(msg,{...msg,chatId:'dm:'+b}));
 const sent:string[]=[];const jobs=new BackgroundJobs(async job=>{assert.equal(discordDMOwner(job.incoming),owner);await job.sendMessage!('progress');return 'final result';},async(_job,text)=>{sent.push(text)},m=>!!discordDMOwner(m));
 jobs.start(msg,'task');await jobs.drain();assert.deepEqual(sent,['progress','final result'],'Discord workers are never silent at the end');
 active=false;assert.equal(discordDMOwner(clone),undefined);assert.equal(contextOwner(msg),undefined);
 }finally{config.sandbox.allowed.delete(owner);}
});
test('authenticated Unix adapter, duplicates, owner denial, attachments, ACK/error/replies and disconnect revocation',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'discord-text-test-'));const ipc=join(dir,'voice');
 process.env.DISCORD_VOICE_IPC_DIR=ipc;process.env.DISCORD_VOICE_SELF_ID=self;config.sandbox.allowed.add(owner);config.sandbox.allowed.add(other);
 const priorSTT={url:process.env.STT_URL,key:process.env.STT_KEY,model:process.env.STT_MODEL};process.env.STT_URL='https://fixture.test/v1';process.env.STT_KEY='stt-only';process.env.STT_MODEL='distil-whisper-large-v3';
 const seen:any[]=[];const claimed=new Set<string>();let downloads=0;
 const transport=new DiscordSelfTransport(discordConfig(env),async(_url,platform,_max,signal)=>{assert.equal(platform,'discord');assert.equal(signal.aborted,false);downloads++;return Buffer.from('fixture');},{claim:async(c,id)=>{const k=c+id;if(claimed.has(k))return false;claimed.add(k);return true}});
 let peer:ReturnType<typeof connect>|undefined;const commands:any[]=[];
 try{
 await transport.start(m=>seen.push(m));const e=transport.sidecarEnv();
 peer=connect(e.DISCORD_TEXT_IPC_PATH!);await new Promise<void>(r=>peer!.once('connect',r));
 let buf='';peer.on('data',chunk=>{buf+=chunk;let i;while((i=buf.indexOf('\n'))>=0){const row=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);if(row.type==='send'||row.type==='react'||row.type==='typing'||row.type.startsWith('file_')){commands.push(row);peer!.write(JSON.stringify({type:'result',request:row.request,ok:row.text!=='error'})+'\n');}}});
 const write=(m:any)=>peer!.write(JSON.stringify(m)+'\n');
 write({type:'hello',self,token:e.DISCORD_TEXT_IPC_TOKEN});await delay(15);
 const incoming:any={type:'message',self,account:a,owner,channel,id:'555555555555555555',text:'hello',at:Date.now(),recipient:a,dm:true,guild:false,group:false,bot:false,webhook:false,system:false,reference:false,embeds:false,snapshots:false,attachments:[]};
 write({...incoming,owner:other});write({...incoming,group:true});write({...incoming,account:self});await delay(15);assert.equal(seen.length,0);
 write(incoming);write(incoming);await delay(30);assert.equal(seen.length,1);assert.equal(discordDMOwner(seen[0]),owner);assert.equal(localDMOwner(seen[0]),owner);assert.equal(commands.length,0,'no auto-send');
 for(const patch of [{reference:true},{snapshots:true},{embeds:true},{snapshots:undefined},{text:'> /pair'}]){write({...incoming,...patch,id:String(BigInt(incoming.id)+100n+BigInt(seen.length))});await delay(15);assert.equal(localDMOwner(seen.at(-1)),undefined);}
 seen.splice(1);
 write({...incoming,id:'555555555555555556',text:'video',attachments:[{url:'https://cdn.discordapp.com/attachments/1/2/a.mp4',mime:'video/mp4',size:6}]});await delay(30);
 write({...incoming,id:'555555555555555560',text:'convert this',attachments:[{url:'https://cdn.discordapp.com/attachments/1/2/cv.pptx',mime:'application/vnd.openxmlformats-officedocument.presentationml.presentation',size:6,filename:'Job_Application.pptx'}]});await delay(30);
 {const doc=seen.at(-1);assert.equal(doc.media[0].kind,'document');assert.equal(doc.media[0].filename,'Job_Application.pptx');seen.pop();downloads--;}
 assert.equal(downloads,1);assert.equal(seen[1].media[0].kind,'video');assert.equal(seen[1].credentialEligible,false);
 write({...incoming,id:'555555555555555557',text:'',attachments:[{url:'https://cdn.discordapp.com/attachments/1/2/a.ogg',mime:'audio/ogg',size:6}]});await delay(30);assert.equal(downloads,2);assert.equal(seen[2].media[0].kind,'audio');assert.equal(discordDMOwner(seen[2]),owner);assert.equal(seen[2].credentialEligible,false);
 write({...incoming,id:'555555555555555558',owner:other,attachments:[{url:'https://cdn.discordapp.com/attachments/1/2/a.ogg',mime:'audio/ogg',size:6}]});await delay(15);assert.equal(downloads,2);
 process.env.STT_URL='';process.env.STT_KEY='';write({...incoming,id:'555555555555555559',attachments:[{url:'https://cdn.discordapp.com/attachments/1/2/a.ogg',mime:'audio/ogg',size:6}]});await delay(15);assert.equal(downloads,2);assert.equal(seen.at(-1).media.length,0);
 await transport.send('dm:'+a,'first');await transport.send('dm:'+a,'second',{replyTo:incoming.id});await transport.react(seen[0],'⭐');
 assert.equal(commands.length,3);assert.ok(commands.every(c=>c.account===a&&c.owner===owner&&c.channel===channel));
 const stopTyping=transport.startTyping('dm:'+a);await delay(25);stopTyping();
 assert.equal(commands.pop()?.type,'typing','startTyping sends typing IPC command');
 await transport.uploadFile('dm:'+a,{data:Buffer.from('bounded attachment'),filename:'safe.txt'});
 const upload=commands.slice(3);assert.deepEqual(upload.map(c=>c.type),['file_begin','file_chunk','file_finish']);
 assert.ok(upload.every(c=>c.account===a&&c.owner===owner&&c.channel===channel));
 assert.equal(Buffer.from(upload[1].data,'base64').toString(),'bounded attachment');
 await assert.rejects(transport.uploadFile('dm:'+b,{data:Buffer.from('foreign'),filename:'safe.txt'}));
 
 await assert.rejects(transport.send('dm:'+b,'foreign'));await assert.rejects(transport.send('dm:'+a,'quote',{replyTo:'999999999999999999'}));await assert.rejects(transport.send('dm:'+a,'error'),/unconfirmed/);
 peer.destroy();await delay(20);assert.equal(discordDMOwner(seen[0]),undefined);assert.equal(localDMOwner(seen[0]),undefined);await assert.rejects(transport.send('dm:'+a,'late'));
 }finally{for(const [key,value]of Object.entries({STT_URL:priorSTT.url,STT_KEY:priorSTT.key,STT_MODEL:priorSTT.model}))if(value===undefined)delete process.env[key];else process.env[key]=value;peer?.destroy();await transport.stop();config.sandbox.allowed.delete(owner);config.sandbox.allowed.delete(other);delete process.env.DISCORD_VOICE_IPC_DIR;delete process.env.DISCORD_VOICE_SELF_ID;rmSync(dir,{recursive:true,force:true});}
});
test('voice uses own Discord history and call-only capability, legacy destination preserved',async()=>{
 config.sandbox.allowed.add(owner);const old={self:config.discord.self,enabled:config.discord.enabled,owners:config.discord.owners};
 config.discord.self=true;config.discord.enabled=true;config.discord.owners=new Map([[a,owner]]);
 const dir=mkdtempSync(join(tmpdir(),'discord-dm-voice-'));
 try{
 const cfg=voiceConfig({...env,DISCORD_VOICE_SELF_ID:self,DISCORD_VOICE_USER_TOKEN:'fixture',OPENAI_LIVE_BASE_URL:'https://api.openai.com/v1',OPENAI_LIVE_MODEL:'gpt-live-1',OPENAI_LIVE_API_KEY:'fixture',DISCORD_VOICE_BACKEND_BASE_URL:'https://example.test/v1',DISCORD_VOICE_BACKEND_MODEL:'fixture',DISCORD_VOICE_BACKEND_API_KEY:'fixture',DISCORD_VOICE_ALLOWED_USERS:a+','+b,DISCORD_VOICE_CONTEXT_ENABLED:'true',DISCORD_VOICE_MAIN_AGENT_ENABLED:'true',DISCORD_VOICE_TRANSCRIPT_ENABLED:'true',DISCORD_VOICE_MAIN_CHATS:JSON.stringify({[owner]:'discord:dm:'+a,[other]:'discord:dm:'+b})});
 const written:any[]=[];
 const history:any={ownerRecent:async(m:any)=>{assert.equal(m.chatId,'dm:'+a);assert.equal(contextOwner(m),owner);assert.equal(isDiscordVoiceDM(m),true);return [{role:'user',text:'own DM only',at:1}];},add:async(key:any,m:any)=>written.push({key,m})};
 const facts:any={read:async(k:string)=>{assert.equal(k,'discord:dm:'+a);return [];},readUser:async(m:any)=>{assert.equal(ownerFactKey(m),'owner:'+owner);return ['shared owner fact'];}};
 const run:any=async(_r:any,m:any,_media:any,_announce:any,c:any)=>{assert.equal(isDiscordVoiceDM(m),true);await c.delivery.send('spoken only');return 'unused private prose';};
 const bridge=new VoiceBridge(cfg,history,facts,dir,run),call='a'.repeat(32),hooks=bridge.hooks({call,user:a,owner},()=>true);
 assert.match(await hooks.context!(),/own DM only/);assert.throws(()=>bridge.hooks({call:'b'.repeat(32),user:b,owner},()=>true));
 const fragment={id:'1',role:'user' as const,text:'do something',start:1,end:2};assert.equal(await hooks.delegate!([fragment],'d1',2,new AbortController().signal),'spoken only');
 hooks.capture!(fragment);bridge.end(call);await bridge.recover();assert.equal(written[0].key,'discord:dm:'+a);
 }finally{Object.assign(config.discord,old);config.sandbox.allowed.delete(owner);rmSync(dir,{recursive:true,force:true});}
});

test('authenticated Discord video catalog and implicit opinion intent are available, never to a forged DM',async()=>{
 const {workTools}=await import('../src/work-tools.js');const {runtimeCapabilities}=await import('../src/runtime-capabilities.js');
 const prior=process.env.VIDEO_LINK_ENABLED;process.env.VIDEO_LINK_ENABLED='true';config.sandbox.allowed.add(owner);
 const msg:any={transport:'discord',chatId:'dm:'+a,senderId:owner,authenticatedOwner:true,authenticatedAccountId:a,isGroup:false,id:'555555555555555555',text:'what do you think of this',timestamp:Date.now(),sender:'owner'};
 try{bindDiscordDM(msg,a,owner,()=>true);const names=Object.keys(workTools(msg));assert.ok(names.includes('inspect_video_url'));
 const text=runtimeCapabilities({transport:'discord',toolNames:names,isGroup:false,sandbox:config.sandbox,desktopPublicBaseUrl:'',localDevices:config.localDevices});
 assert.match(text,/opinion or content question/);assert.match(text,/follow-up referring to the preceding link/);assert.doesNotMatch(text,/sandbox actions.*unavailable/);
 assert.deepEqual(Object.keys(workTools({...msg})),[]);
 }finally{config.sandbox.allowed.delete(owner);if(prior===undefined)delete process.env.VIDEO_LINK_ENABLED;else process.env.VIDEO_LINK_ENABLED=prior;}
});
test('sidecar-restored owner DM lets reminders and notices send after a restart, under owner checks',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'discord-restore-test-'));const ipc=join(dir,'voice');
 process.env.DISCORD_VOICE_IPC_DIR=ipc;process.env.DISCORD_VOICE_SELF_ID=self;config.sandbox.allowed.add(owner);config.sandbox.allowed.add(other);
 const transport=new DiscordSelfTransport(discordConfig(env),async()=>Buffer.from(''),{claim:async()=>true});
 let peer:ReturnType<typeof connect>|undefined;const commands:any[]=[];
 try{
  await transport.start(()=>{});const e=transport.sidecarEnv();
  peer=connect(e.DISCORD_TEXT_IPC_PATH!);await new Promise<void>(r=>peer!.once('connect',r));
  let buf='';peer.on('data',chunk=>{buf+=chunk;let i;while((i=buf.indexOf('\n'))>=0){const row=JSON.parse(buf.slice(0,i));buf=buf.slice(i+1);if(row.type==='send'){commands.push(row);peer!.write(JSON.stringify({type:'result',request:row.request,ok:true})+'\n');}}});
  const write=(m:any)=>peer!.write(JSON.stringify(m)+'\n');
  write({type:'hello',self,token:e.DISCORD_TEXT_IPC_TOKEN});await delay(15);
  await assert.rejects(transport.send('dm:'+a,'before restore'),/unavailable/);
  write({type:'destination',self,account:b,owner,channel:'555555555555555555'});
  write({type:'destination',self,account:a,owner,channel});
  write({type:'destination',self,account:a,owner,channel:'666666666666666666'});
  await delay(20);
  await transport.send('dm:'+a,'your reminder');
  assert.equal(commands.length,1);assert.equal(commands[0].channel,channel,'first restored channel wins');assert.equal(commands[0].owner,owner);
  await assert.rejects(transport.send('dm:'+b,'mismatched owner never restored'),/unavailable/);
  assert.equal(transport.ownerChat('dm:'+a,owner),true);assert.equal(transport.ownerChat('dm:'+a,other),false);assert.equal(transport.ownerChat('dm:'+b,other),true);assert.equal(transport.ownerChat('telegram-ish',owner),false);
 }finally{peer?.destroy();await transport.stop();config.sandbox.allowed.delete(owner);config.sandbox.allowed.delete(other);delete process.env.DISCORD_VOICE_IPC_DIR;rmSync(dir,{recursive:true,force:true});}
});
test('a scheduler-fired Discord owner message is owner-bound, cannot act as a command, and dies with the session',async()=>{
 const {localDMScope,consumeLocalCommand,copyLocalDM}=await import('../src/local-dm-context.js');
 const {LocalDMControl}=await import('../src/local-device-dm.js');
 const {DangerousConfirmations}=await import('../src/dangerous-confirmations.js');
 const {captureHabit}=await import('../src/habits.js');
 const dir=mkdtempSync(join(tmpdir(),'discord-scheduled-test-'));const ipc=join(dir,'voice');
 process.env.DISCORD_VOICE_IPC_DIR=ipc;process.env.DISCORD_VOICE_SELF_ID=self;config.sandbox.allowed.add(owner);config.sandbox.allowed.add(other);
 const transport=new DiscordSelfTransport(discordConfig(env),async()=>Buffer.from(''),{claim:async()=>true});
 let peer:ReturnType<typeof connect>|undefined;const seen:any[]=[];const sent:any[]=[];
 try{
  await transport.start(m=>seen.push(m));const e=transport.sidecarEnv();
  peer=connect(e.DISCORD_TEXT_IPC_PATH!);await new Promise<void>(r=>peer!.once('connect',r));
  let buffer='';peer.on('data',chunk=>{buffer+=chunk;let i;while((i=buffer.indexOf('\n'))>=0){const row=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);if(row.type==='send')sent.push(row);if(row.type==='send')peer!.write(JSON.stringify({type:'result',request:row.request,ok:true})+'\n');}});
  const write=(m:any)=>peer!.write(JSON.stringify(m)+'\n');
  write({type:'hello',self,token:e.DISCORD_TEXT_IPC_TOKEN});await delay(15);
  assert.equal(transport.scheduledOwnerMessage('dm:'+a,owner,'task','followup:1'),undefined,'no destination yet');
  write({type:'destination',self,account:a,owner,channel});await delay(20);
  assert.equal(transport.scheduledOwnerMessage('dm:'+a,other,'task','followup:1'),undefined,'wrong owner');
  const message=transport.scheduledOwnerMessage('dm:'+a,owner,'[Scheduled follow-up] check the download','followup:1')!;
  assert.equal(discordDMOwner(message),owner);assert.ok(localDMScope(message));
  assert.equal(message.credentialEligible,false);assert.equal(message.learningEligible,false);
  assert.equal(consumeLocalCommand({...message,text:'/confirm'}),undefined);assert.equal(consumeLocalCommand(message),undefined,'never usable as an owner command');
  const local=new LocalDMControl(),cloud=new DangerousConfirmations();
  const {handleConfirmation}=await import('../src/confirmation-router.js');
  const deviceCalls:string[]=[];const devices:any={issuePairCode:async()=>{deviceCalls.push('pair');return {code:'fixture',expiresAt:Date.now()+60000};},list:async()=>{deviceCalls.push('list');return [];},revoke:async()=>deviceCalls.push('revoke'),approve:async()=>{deviceCalls.push('approve');return true;}};
  const uuid='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  for(const text of ['/confirm','/cancel','/confirm '+uuid,'/cancel '+uuid,'/pair','/devices','/revoke '+uuid,'/approve '+uuid,'/deny '+uuid]){
   const scheduled=transport.scheduledOwnerMessage('dm:'+a,owner,text,'followup:'+text)!;
   assert.ok(localDMScope(scheduled),'scheduled requested work retains current owner scope');
   assert.equal(scheduled.credentialEligible,false);assert.equal(scheduled.learningEligible,false);
   assert.equal(captureHabit(scheduled),undefined);
   await handleConfirmation(scheduled,devices,cloud,local);await cloud.handle(scheduled);await local.handle(scheduled,devices);
   assert.equal(consumeLocalCommand(scheduled),undefined,'exact scheduled command is never fresh owner input');
   // Copying or mutating public identity flags cannot upgrade adapter provenance.
   scheduled.credentialEligible=true;
   assert.equal(consumeLocalCommand(scheduled),undefined);
   assert.equal(consumeLocalCommand(copyLocalDM(scheduled,{...scheduled})),undefined);
  }
  assert.deepEqual(deviceCalls,[]);assert.deepEqual(sent,[],'synthetic commands neither act nor send a command receipt');
  const fresh=async(text:string)=>{
   const id=String(555555555555555555n+BigInt(seen.length));
   write({type:'message',self,account:a,owner,channel,id,text,at:Date.now(),recipient:a,dm:true,guild:false,group:false,bot:false,webhook:false,system:false,reference:false,embeds:false,snapshots:false,attachments:[]});
   await delay(25);const m=seen.at(-1)!;assert.equal(m.text,text);assert.equal(m.credentialEligible,true);return m;
  };
  await local.handle(await fresh('/pair'),devices);assert.deepEqual(deviceCalls,['pair']);
  for(const allow of [true,false]){
   let outcome='pending';const pending=cloud.require(message,'external test',{command:'fixture'}).then(()=>{outcome='allowed';},()=>{outcome='denied';});
   await delay(25);const id=cloud.eligible(message)[0]!.id;
   for(const verb of ['confirm','cancel']){
    await handleConfirmation(transport.scheduledOwnerMessage('dm:'+a,owner,'/'+verb,'synthetic:bare:'+verb)!,devices,cloud,local);
    await handleConfirmation(transport.scheduledOwnerMessage('dm:'+a,owner,'/'+verb+' '+id,'synthetic:'+verb)!,devices,cloud,local);
   }
   assert.equal(outcome,'pending','synthetic confirm/cancel cannot settle an existing action');
   await handleConfirmation(await fresh(allow?'/confirm':'/cancel'),devices,cloud,local);await pending;
   assert.equal(outcome,allow?'allowed':'denied');
  }
  // Ordinary reminders and requested scheduled work remain usable through the existing owner-bound delivery policy.
  await transport.send('dm:'+a,'normal reminder');assert.ok(sent.some(row=>row.text==='normal reminder'));
  assert.ok(localDMScope(message));cloud.close();
  peer.destroy();await delay(20);
  assert.equal(discordDMOwner(message),undefined,'revoked with the session');
 }finally{peer?.destroy();await transport.stop();config.sandbox.allowed.delete(owner);config.sandbox.allowed.delete(other);delete process.env.DISCORD_VOICE_IPC_DIR;rmSync(dir,{recursive:true,force:true});}
});

import {tool} from 'ai';
import {z} from 'zod';
import {habitLocalTools,habits} from '../src/habit-runtime.js';
import {captureHabit,parseHabitAction} from '../src/habits.js';
import {receiptSource,type ReceiptClassifier} from '../src/receipt-model.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {config} from '../src/config.js';
import {bindGroupUpload,bindLocalDM} from '../src/local-dm-context.js';
import {sendFileTools,executionArtifacts,namedGroups} from '../src/send-file.js';
import {sandboxes} from '../src/sandbox.js';
import {transferPath,decodeWorkspaceBytes,workspaceReadPython,workspaceReadRefusal} from '../src/workspace-bytes.js';
import {createHash} from 'node:crypto';
import {TelegramTransport} from '../src/transports/telegram.js';
import {WhatsAppTransport} from '../src/transports/whatsapp.js';
import {whatsappConfig} from '../src/whatsapp-config.js';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {IncomingMessage} from '../src/types.js';
const owner='987654325';const data=Buffer.from('safe artifact'),sha256=createHash('sha256').update(data).digest('hex');
test('send_file immutable origin on all channels, successful actual upload receipt, duplicate/failure/current-owner revocation fail closed',async()=>{
 config.sandbox.allowed.add(owner);config.telegramAllowed.add(owner);
 const original=sandboxes.workspaceBytes;sandboxes.workspaceBytes=async(o,p)=>{assert.equal(o,owner);return {data,sha256,bytes:data.length,path:p,box:'fixture-owner-box'};};
 try{
 for(const channel of ['telegram','whatsapp','discord'] as const){
 let sends=0,active=true;const m:IncomingMessage={id:'file-'+channel,text:'send the result',transport:channel,chatId:channel==='telegram'?owner:'current-dm',sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
 bindLocalDM(m,()=>active,async()=>{},async file=>{sends++;assert.deepEqual(file.data,data);assert.equal(file.filename,'result.txt');return {receipt:'fixture'};});
 const tools=sendFileTools(m),opts={toolCallId:'one',messages:[]};assert.equal((await tools.send_file!.execute!({path:'result.txt'},opts) as any).sent,true);assert.equal(sends,1);
 await assert.rejects(async()=>tools.send_file!.execute!({path:'result.txt'},opts));assert.equal(sends,1);
 active=false;await assert.rejects(async()=>tools.send_file!.execute!({path:'other.txt'},opts));assert.equal(sends,1);
 assert.deepEqual(sendFileTools({...m}),{});
 }
 let attempts=0;const m:IncomingMessage={id:'failure',text:'send the result',transport:'telegram',chatId:owner,sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
 bindLocalDM(m,()=>true,async()=>{},async()=>{attempts++;throw new Error('upload failed');});const tools=sendFileTools(m),opts={toolCallId:'failure',messages:[]};
 await assert.rejects(async()=>tools.send_file!.execute!({path:'result.txt'},opts));await assert.rejects(async()=>tools.send_file!.execute!({path:'result.txt'},opts));assert.equal(attempts,1);
 sandboxes.workspaceBytes=async()=>{throw new Error('read failure');};await assert.rejects(async()=>tools.send_file!.execute!({path:'missing.txt'},opts));assert.equal(attempts,1);
 }finally{sandboxes.workspaceBytes=original;}
});
test('a DM can target a joined group with its own upload, and group targets are DM-only',async()=>{
 config.sandbox.allowed.add(owner);
 const original=sandboxes.workspaceBytes;sandboxes.workspaceBytes=async(o,p)=>{assert.equal(o,owner);return {data,sha256,bytes:data.length,path:p,box:'fixture-owner-box'};};
 try{
  let dm=0,group=0;
  const groupTargets=(target:string)=>target==='Team Chat'?{chat:'channel:123456789012345678',upload:async file=>{group++;assert.equal(file.filename,'result.txt');return {receipt:'group'};}}:undefined;
  const m:IncomingMessage={id:'group-target-dm',text:'send it to the group',transport:'discord',chatId:'dm-current',sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
  bindLocalDM(m,()=>true,async()=>{},async()=>{dm++;return {receipt:'dm'};},groupTargets);
  const tools=sendFileTools(m),opts={toolCallId:'group-target',messages:[]};
  const out=await tools.send_file!.execute!({path:'result.txt',group:'Team Chat'},opts) as any;
  assert.equal(out.sent,true);assert.equal(out.receipt,'group');assert.equal(group,1);assert.equal(dm,0);
  await assert.rejects(async()=>tools.send_file!.execute!({path:'result.txt',group:'nope'},opts),/Unknown or unauthorized group/);
  let groupOriginUploads=0;
  const gm:IncomingMessage={id:'group-origin',text:'send it here',transport:'discord',chatId:'channel:123456789012345678',sender:owner,senderId:owner,isGroup:true,authenticatedOwner:true,timestamp:Date.now()};
  bindGroupUpload(gm,()=>true,async()=>{groupOriginUploads++;return {receipt:'origin'};});
  const gt=sendFileTools(gm);
  await assert.rejects(async()=>gt.send_file!.execute!({path:'result.txt',group:'Team Chat'},{toolCallId:'group-origin',messages:[]}),/only available from a DM/);
  assert.equal(groupOriginUploads,0);
 }finally{sandboxes.workspaceBytes=original;}
});
test('bounded canonical regular-file reads exclude traversal, symlinks, pipes, secrets and nested mounts',()=>{
 for(const p of ['/etc/passwd','../escape','a/../escape','a//file','.env','credentials.json','tokens.txt','/work/id_rsa','secret.dat'])assert.throws(()=>transferPath(p));
 assert.equal(transferPath('/work/reports/result.txt'),'reports/result.txt');
 const dir=mkdtempSync(join(tmpdir(),'workspace-read-'));try{
 mkdirSync(join(dir,'reports'));writeFileSync(join(dir,'reports','safe.txt'),data);symlinkSync('/etc/passwd',join(dir,'link.txt'));symlinkSync('/etc',join(dir,'outside'));spawnSync('mkfifo',[join(dir,'fifo')]);
 const script=workspaceReadPython.replace("os.open('/work'","os.open("+JSON.stringify(dir));
 const run=(p:string,cap=8192)=>spawnSync('python3',['-I','-c',script,p,String(cap)],{encoding:'utf8',timeout:3000});
 const safe=run('reports/safe.txt');assert.equal(safe.status,0);assert.deepEqual(decodeWorkspaceBytes(safe.stdout,'reports/safe.txt','box',8192).data,data);
 for(const p of ['link.txt','outside/passwd','fifo'])assert.notEqual(run(p).status,0);
 assert.notEqual(run('reports/safe.txt',2).status,0);
 assert.throws(()=>decodeWorkspaceBytes(JSON.stringify({data:data.toString('base64'),sha256:'bad',bytes:data.length}),'safe','box',8192));
 const secrets=Buffer.from('password=not-for-delivery');assert.throws(()=>decodeWorkspaceBytes(JSON.stringify({data:secrets.toString('base64'),sha256:createHash('sha256').update(secrets).digest('hex'),bytes:secrets.length}),'safe','box',8192));
 assert.match(workspaceReadPython,/mount\.startswith\('\/work\/'\)/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('Telegram real upload adapter requires returned document and correct DM acknowledgement',async()=>{
 config.telegramAllowed.add(owner);const tr=new TelegramTransport('12345:offline-fixture-only'),api:any=tr.bot.api;const old=api.sendDocument;let calls=0;
 api.sendDocument=async(chat:string,file:any)=>{calls++;assert.equal(chat,owner);assert.ok(file);return {document:{file_id:'fixture'},chat:{id:Number(owner)},message_id:88};};
 try{assert.deepEqual(await tr.uploadFile(owner,{data,filename:'result.txt'}),{receipt:'88'});assert.equal(calls,1);await assert.rejects(tr.uploadFile('987000000',{data,filename:'result.txt'}));assert.equal(calls,1);
 api.sendDocument=async()=>({chat:{id:Number(owner)},message_id:88});await assert.rejects(tr.uploadFile(owner,{data,filename:'result.txt'}));
 await assert.rejects(tr.uploadFile(owner,{data:Buffer.alloc(8*1024*1024+1),filename:'large.bin'}));
 }finally{api.sendDocument=old;}
});
test('WhatsApp actual document upload waits for SDK acknowledgement, reserved ID and exact socket destination',async()=>{
 const chat='15551234567@s.whatsapp.net',cfg=whatsappConfig({WHATSAPP_ENABLED:'true',WHATSAPP_AUTH_DIR:'/run/private/wa',WHATSAPP_OWNER_NUMBERS:JSON.stringify({'+15551234567':owner}),WHATSAPP_ALLOWED_NUMBERS:'+15551234567',SANDBOX_ALLOWED_USERS:owner});
 const tr:any=new WhatsAppTransport(cfg,{claim:async()=>true});tr.stopped=false;tr.connected=true;let sends=0;tr.socket={user:{id:'other@s.whatsapp.net'},end:()=>{},sendMessage:async(jid:string,payload:any,options:any)=>{sends++;assert.equal(jid,chat);assert.deepEqual(payload.document,data);assert.equal(payload.fileName,'result.txt');return {key:{id:options.messageId,remoteJid:chat}};}};
 tr.destinations.set(chat,chat);
 try{assert.ok((await tr.uploadFile(chat,{data,filename:'result.txt'})).receipt);assert.equal(sends,1);
 await assert.rejects(tr.uploadFile('15559999999@s.whatsapp.net',{data,filename:'result.txt'}));assert.equal(sends,1);
 tr.socket.sendMessage=async()=>({key:{id:'foreign',remoteJid:chat}});await assert.rejects(tr.uploadFile(chat,{data,filename:'result.txt'}));
 }finally{await tr.stop();}
});
test('fresh successful execution artifacts are current-turn scoped, hash-bound, single-use; changed and foreign files are denied',async()=>{
 config.sandbox.allowed.add(owner);config.telegramAllowed.add(owner);
 const previous={read:sandboxes.workspaceBytes,changed:sandboxes.changedWorkspaceFiles};
 let changed=false,sends=0;
 sandboxes.changedWorkspaceFiles=async()=>['new.txt'];
 sandboxes.workspaceBytes=async(o,path)=>({data:changed?Buffer.from('changed'):data,sha256:changed?'different':sha256,bytes:data.length,path,box:'owner-artifact-box'});
 try{
  const m:IncomingMessage={id:'artifact-test',text:'download the report',transport:'telegram',chatId:owner,sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
  bindLocalDM(m,()=>true,async()=>{},async()=>{sends++;return {receipt:'fixture'};});
  const found=await executionArtifacts(m,Date.now());assert.equal(found.length,1);
  const opts={toolCallId:'artifact',messages:[]},tools=sendFileTools(m);
  changed=true;await assert.rejects(async()=>tools.send_file!.execute!({artifact_handle:found[0]!.artifact_handle},opts));assert.equal(sends,0);
  changed=false;assert.equal((await tools.send_file!.execute!({artifact_handle:found[0]!.artifact_handle},opts) as any).sent,true);assert.equal(sends,1);
  await assert.rejects(async()=>tools.send_file!.execute!({artifact_handle:found[0]!.artifact_handle},opts));assert.equal(sends,1);
  const fresh=await executionArtifacts(m,Date.now());const n={...m,id:'different-turn',timestamp:Date.now()};bindLocalDM(n,()=>true,async()=>{},async()=>{sends++;return {receipt:'bad'};});
  await assert.rejects(async()=>sendFileTools(n).send_file!.execute!({artifact_handle:fresh[0]!.artifact_handle},opts));assert.equal(sends,1);
 }finally{sandboxes.workspaceBytes=previous.read;sandboxes.changedWorkspaceFiles=previous.changed;}
});


test('parallel send_file calls cannot both consume one single-use artifact handle',async()=>{
 config.sandbox.allowed.add(owner);config.telegramAllowed.add(owner);
 const previous={read:sandboxes.workspaceBytes,changed:sandboxes.changedWorkspaceFiles};
 let block=false,release!:()=>void,reads=0;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 sandboxes.changedWorkspaceFiles=async()=>['result.txt'];
 sandboxes.workspaceBytes=async(o,p)=>{reads++;const file={data,sha256,bytes:data.length,path:p,box:'concurrent-box'};if(block)await gate;return file;};
 try{
  const m:IncomingMessage={id:'concurrent-artifact',text:'deliver the report',transport:'telegram',chatId:owner,sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
  let sends=0;bindLocalDM(m,()=>true,async()=>{},async()=>{sends++;return {receipt:'concurrent'};});
  const found=await executionArtifacts(m,Date.now());assert.equal(found.length,1);
  reads=0;block=true;
  const artifact_handle=found[0]!.artifact_handle,tool=sendFileTools(m).send_file!,opts={toolCallId:'concurrent',messages:[]};
  const settle=(p:Promise<unknown>)=>p.then(()=>({ok:true,error:undefined}),error=>({ok:false,error}));
  const first=settle(tool.execute!({artifact_handle},opts)),second=settle(tool.execute!({artifact_handle},opts));
  await new Promise(resolve=>setImmediate(resolve));
  release();
  const settled=await Promise.all([first,second]);
  assert.equal(settled.filter(result=>result.ok).length,1);
  assert.match(String(settled.find(result=>!result.ok)?.error??''),/Artifact expired or foreign|Artifact changed/);
  assert.equal(reads,1,'the losing call must not read the workspace');
  assert.equal(sends,1);
 }finally{sandboxes.workspaceBytes=previous.read;sandboxes.changedWorkspaceFiles=previous.changed;}
});

test('normal model tool pipeline delivers current-X artifact once; old path, replay and foreign owner are denied',async()=>{
 config.learning.enabled=true;config.learning.owners.add(owner);config.sandbox.allowed.add(owner);config.telegramAllowed.add(owner);
 const old={read:sandboxes.workspaceBytes,changed:sandboxes.changedWorkspaceFiles};
 sandboxes.workspaceBytes=async(o,p)=>({data,sha256,bytes:data.length,path:p,box:'pipeline-box'});
 sandboxes.changedWorkspaceFiles=async()=>['result.txt'];
 let sends=0;
 const x=parseHabitAction('arbitrary_transform',{},'transform this input')!,y=parseHabitAction('send_file',{},'deliver this result')!;
 function m(id:string,text:string,at=Date.now()){
  const msg:IncomingMessage={id,text,transport:'telegram',chatId:owner,sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,learningEligible:true,timestamp:at};
  bindLocalDM(msg,()=>true,async()=>{},async()=>{sends++;return {receipt:'actual-upload'};});return msg;
 }
 try{
 for(let i=3;i>0;i--){
  const at=Date.now()-i*3600000;
  const a=captureHabit(m('pipeline-x'+i,'transform this input',at),at)!;
  const b=captureHabit(m('pipeline-y'+i,'deliver this result',at+1000),at+1000)!;
  await habits.success(receiptSource(a,x,{}, {fresh_artifacts:[{}]}),x);
  await habits.success(receiptSource(b,y,{artifact_handle:'historical'}, {sent:true}),y);
 }
 const msg=m('pipeline-current','transform this input');
 const classifier:ReceiptClassifier=async(c,name,input)=>name==='arbitrary_transform'?parseHabitAction(name,input,'transform this input'):undefined;
 const tools=habitLocalTools(msg,{...sendFileTools(msg),arbitrary_transform:tool({inputSchema:z.object({}),execute:async()=>({ok:true,fresh_artifacts:await executionArtifacts(msg,Date.now())})})},undefined,classifier);
 const opts={toolCallId:'transform',messages:[]};
 const result=await tools.arbitrary_transform!.execute!({},opts) as any;
 const advisory=await tools.arbitrary_transform!.toModelOutput!({toolCallId:'transform',input:{},output:result});
 assert.match(JSON.stringify(advisory),/Learned advisory followup/);
 assert.equal(sends,0);
 await assert.rejects(async()=>tools.send_file!.execute!({path:'old.txt'},opts));assert.equal(sends,0);
 // Mock the usual model choosing its next registered tool, not a stored command executor.
 await tools.send_file!.execute!({artifact_handle:result.fresh_artifacts[0].artifact_handle},opts);assert.equal(sends,1);
 await assert.rejects(async()=>tools.send_file!.execute!({artifact_handle:result.fresh_artifacts[0].artifact_handle},opts));assert.equal(sends,1);
 }finally{sandboxes.workspaceBytes=old.read;sandboxes.changedWorkspaceFiles=old.changed;}
});

test('send_file shows the sender any image it sent, detected from the bytes, and only text for other files', async () => {
 const {sentImageType}=await import('../src/send-file.js');
 const png=Uint8Array.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0]);
 assert.equal(sentImageType(png),'image/png');
 assert.equal(sentImageType(Uint8Array.from([0xff,0xd8,0xff,0xe0,0,0,0,0,0,0,0,0])),'image/jpeg');
 assert.equal(sentImageType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')),'image/webp');
 assert.equal(sentImageType(new TextEncoder().encode('plain text file')),undefined);
 config.sandbox.allowed.add(owner);config.telegramAllowed.add(owner);
 const m:IncomingMessage={id:'file-image',text:'show me',transport:'telegram',chatId:owner,sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
 bindLocalDM(m,()=>true,async()=>{},async()=>({receipt:'r1'}));
 const prior=sandboxes.workspaceBytes;
 sandboxes.workspaceBytes=async(_o,p)=>({data:Buffer.from(png),bytes:png.length,sha256:'img-sha',box:'fixture-owner-box',path:p});
 try{
  const tool=sendFileTools(m).send_file!;
  const out=await tool.execute!({path:'shot.png'},{toolCallId:'img',messages:[]}) as {image?:{mediaType:string}};
  assert.equal(out.image?.mediaType,'image/png');
  const model=await tool.toModelOutput!({toolCallId:'img',input:{path:'shot.png'},output:out} as never) as {value:Array<{type:string;mediaType?:string;text?:string}>};
  assert.equal(model.value[1]?.type,'file');assert.equal(model.value[1]?.mediaType,'image/png');
  assert.match(model.value[0]!.text!,/the image you just sent/);assert.doesNotMatch(model.value[0]!.text!,/iVBOR/,'no base64 in the text part');
 }finally{sandboxes.workspaceBytes=prior;}
});

test('send_file ignores blank fields models fill in, and file-name errors say what to fix', async () => {
 assert.throws(()=>transferPath('Video by example.user [abc123XYZ].mp3'),/only use letters, digits.*no spaces, brackets/);
 assert.throws(()=>transferPath('tokens.txt'),/secret-like names/);
 assert.equal(transferPath('/work/reel_audio.mp3'),'reel_audio.mp3');
 config.sandbox.allowed.add(owner);config.telegramAllowed.add(owner);
 const m:IncomingMessage={id:'file-blank',text:'send it',transport:'telegram',chatId:owner,sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
 let sends=0;bindLocalDM(m,()=>true,async()=>{},async()=>{sends++;return {receipt:'r-blank'};});
 const prior=sandboxes.workspaceBytes;
 sandboxes.workspaceBytes=async(_o,p)=>({data:Buffer.from('mp3 bytes'),bytes:9,sha256:'blank-sha',box:'fixture-owner-box',path:p});
 try{
  const tool=sendFileTools(m).send_file!;
  const input=(tool.inputSchema as unknown as {parse:(v:unknown)=>{path?:string;artifact_handle?:string}}).parse({artifact_handle:'',path:'/work/reel_audio.mp3'});
  assert.equal(input.path,'/work/reel_audio.mp3');assert.equal(input.artifact_handle,undefined,'a blank handle counts as left out');
  const out=await tool.execute!(input as never,{toolCallId:'blank',messages:[]}) as {sent:boolean};
  assert.equal(out.sent,true);assert.equal(sends,1);
 }finally{sandboxes.workspaceBytes=prior;}
});

// Nov 19, 21 and 28: "download and send this in shooting squad" went to the owner's DM every time, reported as sent to the group.
test('a group the owner named is where the file goes: a call that leaves it out is sent back once',async()=>{
 const titles=['Shooting Squad 💀💀','China 🇨🇳','hjfjfjf','The BETTER Quintessential Quintuplets'];
 assert.deepEqual(namedGroups('nino download and send this in shooting squad https://www.youtube.com/shorts/OoIwpi7RR2s',titles),['Shooting Squad 💀💀']);
 assert.deepEqual(namedGroups('send it to china and shooting squad',titles),['Shooting Squad 💀💀','China 🇨🇳']);
 assert.deepEqual(namedGroups('send me the better quintessential quintuplets clip',titles),['The BETTER Quintessential Quintuplets']);
 assert.deepEqual(namedGroups('send me that file https://example.com/china/x.mp4',titles),[],'a word inside a link names nothing');
 assert.deepEqual(namedGroups('send it here',titles),[]);
 config.sandbox.allowed.add(owner);
 const original=sandboxes.workspaceBytes;sandboxes.workspaceBytes=async(_o,p)=>({data,sha256,bytes:data.length,path:p,box:'fixture-owner-box'});
 try{
  const sent:string[]=[];
  const chats:Record<string,string>={'shooting squad':'channel:1296534823661469706','Shooting Squad 💀💀':'channel:1296534823661469706'};
  const groupTargets=Object.assign((q:string)=>chats[q]?{chat:chats[q]!,upload:async()=>{sent.push('squad');return {receipt:'group'};}}:undefined,{titles:()=>titles});
  const m:IncomingMessage={id:'nov28-short',text:'nino download and send this in shooting squad https://www.youtube.com/shorts/OoIwpi7RR2s',transport:'discord',chatId:'dm:811',sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
  bindLocalDM(m,()=>true,async()=>{},async()=>{sent.push('dm');return {receipt:'dm'};},groupTargets);
  const tools=sendFileTools(m),opts={toolCallId:'nov28',messages:[]};
  await assert.rejects(async()=>tools.send_file!.execute!({path:'yt_short_16s_small.mp4'},opts),/asked for this in Shooting Squad 💀💀.*group "Shooting Squad 💀💀"/);
  assert.deepEqual(sent,[],'nothing went to the DM');
  const out=await tools.send_file!.execute!({path:'yt_short_16s_small.mp4',group:'shooting squad'},opts) as any;
  assert.equal(out.to,'the shooting squad group');assert.deepEqual(sent,['squad']);
  const again=sendFileTools(m);
  await assert.rejects(async()=>again.send_file!.execute!({path:'other.mp4'},opts),/asked for this in Shooting Squad/);
  const here=await again.send_file!.execute!({path:'other.mp4'},opts) as any;
  assert.match(here.to,/DM.*not a group/,'asked once; a second call without group sends it here');assert.deepEqual(sent,['squad','dm']);
 }finally{sandboxes.workspaceBytes=original;}
});

// Nov 20, from WhatsApp: "the tool says you haven't joined that group".
test('without group targets, a group send says files only go to this chat; an unknown group lists the real ones',async()=>{
 config.sandbox.allowed.add(owner);
 const wa:IncomingMessage={id:'wa-dm-group',text:'send this on discord in china',transport:'whatsapp',chatId:'213967486111775@lid',sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
 bindLocalDM(wa,()=>true,async()=>{},async()=>({receipt:'dm'}));
 await assert.rejects(async()=>sendFileTools(wa).send_file!.execute!({path:'song.mp4',group:'china'},{toolCallId:'wa',messages:[]}),/only goes here/);
 const dm:IncomingMessage={...wa,id:'dc-dm-group',transport:'discord',chatId:'dm:811',text:'send it to the gc'};
 bindLocalDM(dm,()=>true,async()=>{},async()=>({receipt:'dm'}),Object.assign(()=>undefined,{titles:()=>['China 🇨🇳']}));
 await assert.rejects(async()=>sendFileTools(dm).send_file!.execute!({path:'song.mp4',group:'chna'},{toolCallId:'dc',messages:[]}),/Unknown or unauthorized group "chna".*China 🇨🇳/);
});

test('a path that is not there says so and names the newest files, never the hidden ones',()=>{
 const dir=mkdtempSync(join(tmpdir(),'workspace-missing-'));try{
  mkdirSync(join(dir,'inbox'));writeFileSync(join(dir,'old.mp4'),'a');writeFileSync(join(dir,'inbox','photo.png'),'b');writeFileSync(join(dir,'.secret'),'c');writeFileSync(join(dir,'big.mp4'),Buffer.alloc(64));
  const script=workspaceReadPython.replace("os.open('/work'","os.open("+JSON.stringify(dir)).replace("open('/proc/self/mountinfo').read().splitlines()","[]");
  const r=spawnSync('python3',['-I','-c',script,'OoIwpi7RR2s.mp4','32'],{encoding:'utf8',timeout:3000});
  assert.notEqual(r.status,0);
  const why=workspaceReadRefusal(r.stdout,32)!;
  assert.match(why,/no file at that path/);assert.match(why,/old\.mp4/);assert.match(why,/inbox\/photo\.png/);assert.match(why,/big\.mp4 \(0\.0 MB, too big to send\)/);
  assert.doesNotMatch(why,/secret/);
  assert.equal(workspaceReadRefusal(JSON.stringify({error:'Workspace file read denied or unavailable'}),32),undefined,'a refusal for any other reason stays generic');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

// Nov 28, 11:04: "<link>" then "Dowbload and send to china" 8 s later. The batcher merged the two, the worker downloaded the
// short, and every send_file threw "Current owner origin DM expired": it checked the merged text against the last message.
test('the owner\'s two messages merged into one turn still send the file, from the turn and from its worker',async()=>{
 const {ReplyBatches}=await import('../src/batching.js');
 const {copyDiscordDM}=await import('../src/discord-dm-context.js');
 const {extendLocalUpload,localDMOwner,consumeLocalCommand}=await import('../src/local-dm-context.js');
 config.sandbox.allowed.add(owner);
 const original=sandboxes.workspaceBytes;sandboxes.workspaceBytes=async(_o,p)=>({data,sha256,bytes:data.length,path:p,box:'fixture-owner-box'});
 const sent:string[]=[];
 const groupTargets=Object.assign((q:string)=>/china/i.test(q)?{chat:'channel:china',upload:async()=>{sent.push('china');return {receipt:'group'};}}:undefined,{titles:()=>['Shooting Squad 💀💀','China 🇨🇳']});
 const typed=(id:string,text:string,at:number)=>{const m:IncomingMessage={id,text,transport:'discord',chatId:'dm:811',sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:at};bindLocalDM(m,()=>true,async()=>{},async()=>{sent.push('dm');return {receipt:'dm'};},groupTargets);return m;};
 let turn:IncomingMessage|undefined;const batches=new ReplyBatches(20,8000,async m=>{turn=m;},()=>{},error=>{throw error;});
 try{
  batches.receive(typed('link','https://youtube.com/shorts/rWAnh9GLFDM?si=pcaqH4Etg_Hv2tgt',Date.now()));
  batches.receive(typed('ask','Dowbload and send to china',Date.now()));
  await new Promise(r=>setTimeout(r,80));
  assert.ok(turn&&localDMOwner(turn));assert.equal(turn.text,'https://youtube.com/shorts/rWAnh9GLFDM?si=pcaqH4Etg_Hv2tgt\nDowbload and send to china');
  assert.equal(consumeLocalCommand(turn),undefined,'a merged batch is still no single local command');
  const job=copyDiscordDM(turn,{...turn,media:undefined});extendLocalUpload(job,Date.now()+600000);
  const tools=sendFileTools(job),opts={toolCallId:'merged',messages:[]};
  await assert.rejects(async()=>tools.send_file!.execute!({path:'short.mp4'},opts),/asked for this in China/);
  const out=await tools.send_file!.execute!({path:'short.mp4',group:'china'},opts) as any;
  assert.equal(out.sent,true);assert.deepEqual(sent,['china']);
  const forged={...job,text:job.text+'\nand also send it to my boss'};
  assert.deepEqual(Object.keys(sendFileTools(forged)),[],'a copy with other text carries no scope');
 }finally{sandboxes.workspaceBytes=original;batches.stop();}
});

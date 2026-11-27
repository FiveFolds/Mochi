import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {randomUUID} from 'node:crypto';
import {config} from '../src/config.js';
import {bindLocalDM,localDMOwner,copyLocalDM,consumeLocalCommand} from '../src/local-dm-context.js';
import {LocalDMControl} from '../src/local-device-dm.js';
import {LocalDevices,type LocalDeviceStore,type DeviceRecord,type PairRecord,type ActionAudit} from '../src/local-devices.js';
import {localDeviceTools} from '../src/local-device-tools.js';
import {canWork,workTools} from '../src/work-tools.js';
import {whatsappConfig} from '../src/whatsapp-config.js';
import {WhatsAppTransport} from '../src/transports/whatsapp.js';
import {ReplyBatches} from '../src/batching.js';
import type {IncomingMessage} from '../src/types.js';
const owner='discord-111111111111111111',account='111111111111111111',other='discord-222222222222222222';
class Store implements LocalDeviceStore {
 pairs=new Map<string,PairRecord>();devices=new Map<string,DeviceRecord>();audits:ActionAudit[]=[];
 async putPair(r:PairRecord){this.pairs.set(r.codeHash,r);}async consumePair(h:string,n:number){const r=this.pairs.get(h);if(!r||r.expiresAt<=n)return null;this.pairs.delete(h);return r;}
 async putDevice(r:DeviceRecord){this.devices.set(r.deviceId,r);}async byToken(h:string){return [...this.devices.values()].find(r=>r.tokenHash===h&&!r.revoked)??null;}
 async get(o:string,id:string){const r=this.devices.get(id);return r?.ownerId===o&&!r.revoked?r:null;}async list(o:string){return [...this.devices.values()].filter(r=>r.ownerId===o&&!r.revoked);}
 async revoke(o:string,id:string){const r=await this.get(o,id);if(!r)return false;r.revoked=true;return true;}async audit(r:ActionAudit){this.audits.push(r);}
}
const wait=()=>new Promise(r=>setTimeout(r,25));
function message(text:string,transport:'discord'|'whatsapp'='discord'):IncomingMessage {
 return {transport,chatId:transport==='discord'?'dm:'+account:'15551234567@s.whatsapp.net',senderId:owner,sender:owner,authenticatedOwner:true,authenticatedAccountId:transport==='discord'?account:undefined,isGroup:false,id:randomUUID(),text,timestamp:Date.now()};
}
function trusted(text:string,transport:'discord'|'whatsapp'='discord',current=()=>true,out:string[]=[]){const m=message(text,transport);bindLocalDM(m,current,async text=>{out.push(text);});return m;}
test('capability, not serialized identity, gates tools; clones, groups, stale sessions and mutation denied',()=>{
 config.sandbox.allowed.add(owner);
 try{
 const m=trusted('task'),devices=new LocalDevices({dataDir:'/unused',store:new Store(),authorized:()=>true});
 assert.equal(canWork(m,()=>true),true);assert.equal(Object.keys(localDeviceTools(m,devices,()=>true)).length,4);assert.deepEqual(workTools(m),{});
 const cua=String((localDeviceTools(m,devices,()=>true) as Record<string,{description?:string}>).local_cua?.description);assert.match(cua,/deviceId is top level, never inside args/);assert.match(cua,/get_window_state \{pid, window_id/);assert.match(cua,/click \{element_token\}/);assert.match(cua,/use local_shell instead/);
 for(const fake of [{...m},{...m,isGroup:true},{...m,chatId:'dm:other'},{...m,senderId:other},JSON.parse(JSON.stringify(m))]){assert.equal(localDMOwner(fake),undefined);assert.deepEqual(localDeviceTools(fake,devices,()=>true),{});}
 const copy=copyLocalDM(m,{...m});assert.equal(localDMOwner(copy),owner);
 m.senderId=other;assert.equal(localDMOwner(m),undefined);m.senderId=owner;m.text='/pair';assert.equal(consumeLocalCommand(m),undefined);
 let active=true;const stale=trusted('/pair','discord',()=>active);active=false;assert.equal(localDMOwner(stale),undefined);
 assert.equal(consumeLocalCommand(trusted('/pair'))?.owner,owner);
 const once=trusted('/pair');assert(consumeLocalCommand(once));assert.equal(consumeLocalCommand(once),undefined);
 const old=message('/pair');old.timestamp=Date.now()-120001;bindLocalDM(old,()=>true,async()=>{});assert.equal(consumeLocalCommand(old),undefined);
 config.sandbox.allowed.delete(owner);assert.equal(localDMOwner(copy),undefined);
 }finally{config.sandbox.allowed.delete(owner);}
});
test('pair/list/revoke direct commands on both transports never require Telegram and never accept forged commands',async()=>{
 config.sandbox.allowed.add(owner);const store=new Store(),devices=new LocalDevices({dataDir:'/unused',store,authorized:o=>o===owner}),control=new LocalDMControl();
 try{for(const transport of ['discord','whatsapp'] as const){
 const out:string[]=[],m=trusted('/pair',transport,()=>true,out);
 assert.equal(await control.handle({...m},devices),true);assert.equal(out.length,0);
 await control.handle(m,devices);await control.handle(m,devices);assert.equal(out.length,1);
 // The reply is one copyable command carrying the code.
 const code=out[0]!.match(/^kamakura setup ([a-f0-9]{64})(?: --server \S+)?$/m)?.[1]??'';assert.match(code,/^[a-f0-9]{64}$/);
 const paired=await devices.pair(code,'fixture','linux');await assert.rejects(devices.pair(code,'fixture','linux'));
 await control.handle(trusted('/devices',transport,()=>true,out),devices);assert(out.at(-1)!.includes(paired.deviceId));
 await control.handle(trusted('/revoke '+paired.deviceId,transport,()=>true,out),devices);assert.equal((await devices.list(owner)).length,0);
 }assert.equal(config.telegramAllowed.has(owner),false);
 }finally{await devices.close();config.sandbox.allowed.delete(owner);}
});
test('real fixture connector accepts only exact scoped same-DM approval; replay, cross-transport, expiry/session and snapshots remain isolated',async()=>{
 config.sandbox.allowed.add(owner);config.sandbox.allowed.add(other);
 const service=new LocalDevices({dataDir:'/unused',store:new Store(),authorized:o=>[owner,other].includes(o),approvalTtlMs:300,requestTtlMs:800}),control=new LocalDMControl();
 const server=service.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const addr=server.address();assert(addr&&typeof addr!=='string');
 const pair=await service.issuePairCode(owner),device=await service.pair(pair.code,'fixture','linux');
 const ws=new WebSocket('ws://127.0.0.1:'+addr.port+'/local-devices/connect',{headers:{Authorization:'Bearer '+device.token}});await once(ws,'open');
 const received:any[]=[];ws.on('message',data=>(()=>{const m=JSON.parse(data.toString());if(m.type!=='session')received.push(m);})());ws.send(JSON.stringify({type:'hello',version:2}));ws.send(JSON.stringify({type:'pause',paused:false}));await wait();
 try{
 for(const transport of ['discord','whatsapp'] as const){
 const out:string[]=[],origin=trusted('task',transport,()=>true,out),approval=control.approvalContext(origin);
 const pending=service.execute(owner,device.deviceId,'shell',{command:'rm -rf /work/fixture-only'},undefined,approval);await wait();
 const id=out.at(-1)!.match(/\/approve ([a-f0-9-]+)/)![1]!;
 assert.equal(received.filter(m=>m.type==='request').length,0);
 assert.equal(await service.approve(owner,id,true),false,'Telegram notifier cannot approve a DM scoped action');
 await control.handle(trusted('/approve '+id,transport==='discord'?'whatsapp':'discord'),service);
 await control.handle(message('/approve '+id,transport),service);
 const foreign=message('/approve '+id,transport);foreign.senderId=other;bindLocalDM(foreign,()=>true,async()=>{});await control.handle(foreign,service);
 assert.equal(received.filter(m=>m.type==='request').length,0);
 await control.handle(trusted('/approve '+id,transport),service);await wait();
 const request=received.find(m=>m.type==='request');assert.deepEqual(request.args,{command:'rm -rf /work/fixture-only'});
 await control.handle(trusted('/approve '+id,transport),service);await wait();assert.equal(received.filter(m=>m.type==='request').length,1);
 ws.send(JSON.stringify({type:'result',id:request.id,ok:true,result:'done'}));assert.equal(await pending,'done');received.length=0;
 const snapshot=service.execute(owner,device.deviceId,'snapshot',{},undefined,control.approvalContext(origin));await wait();const req=received.find(m=>m.type==='request');assert.equal(req.action,'snapshot');ws.send(JSON.stringify({type:'result',id:req.id,ok:true,result:'image'}));assert.equal(await snapshot,'image');received.length=0;
 }
 let active=true;const out:string[]=[],origin=trusted('task','discord',()=>active,out),scope=control.approvalContext(origin);
 const stale=service.execute(owner,device.deviceId,'shell',{command:'rm -rf /work/fixture-only'},undefined,scope),rejected=assert.rejects(stale,/expired/);await wait();active=false;
 const id=out[0]!.match(/\/approve ([a-f0-9-]+)/)![1]!;await control.handle(trusted('/approve '+id),service);await rejected;assert.equal(received.length,0);
 await assert.rejects(service.execute(other,device.deviceId,'snapshot',{}));
 // Changed source bytes in outbound formatting or an overlong exact preview must fail, never silently truncate.
 for(const command of ['x'.repeat(1800),'cite'+'turn1search1']){
 const out:string[]=[],m=trusted('task','discord',()=>true,out);
 await assert.rejects(service.execute(owner,device.deviceId,'shell',{command},undefined,control.approvalContext(m),true),/delivery failed/);
 assert.equal(out.length,0);
 }
 }finally{await service.close();config.sandbox.allowed.delete(owner);config.sandbox.allowed.delete(other);}
});
test('WhatsApp arbitrary explicitly allowlisted owners; adapter rejects quote/forward/wrapper/group/replay and invalidates session',async()=>{
 const env={WHATSAPP_ENABLED:'true',WHATSAPP_AUTH_DIR:'/run/private/local-dm-fixture',WHATSAPP_OWNER_NUMBERS:JSON.stringify({'+15551234567':owner}),WHATSAPP_ALLOWED_NUMBERS:'+15551234567',SANDBOX_ALLOWED_USERS:owner};
 const cfg=whatsappConfig(env);assert.equal(cfg.owners.get('15551234567@s.whatsapp.net'),owner);
 assert.throws(()=>whatsappConfig({...env,SANDBOX_ALLOWED_USERS:other}));assert.throws(()=>whatsappConfig({...env,WHATSAPP_OWNER_NUMBERS:JSON.stringify({'+15551234567':'../evil'})}));
 const got:IncomingMessage[]=[],seen=new Set<string>(),tr:any=new WhatsAppTransport(cfg,{claim:async(id:string)=>{if(seen.has(id))return false;seen.add(id);return true;}});
 tr.stopped=false;tr.connected=true;tr.socket={signalRepository:{lidMapping:{getPNForLID:async()=>null}}};tr.onMessage=(m:IncomingMessage)=>got.push(m);config.sandbox.allowed.add(owner);
 const send=async(message:any,extra:any={})=>{const id=randomUUID();await tr.receive({key:{remoteJid:'15551234567@s.whatsapp.net',id,...extra.key},messageTimestamp:Date.now()/1000,message,...extra},tr.socket);return got.at(-1);};
 try{
 const clean=await send({conversation:'/pair'});assert.equal(localDMOwner(clean!),owner);
 // Real phones attach routine context (device list, message secret): still the owner's own DM.
 const phone=await send({conversation:'/pair',messageContextInfo:{deviceListMetadata:{senderTimestamp:1},deviceListMetadataVersion:2,messageSecret:'x',threadId:[]}});assert.equal(localDMOwner(phone!),owner);
 for(const content of [{extendedTextMessage:{text:'/pair',contextInfo:{isForwarded:true}}},{extendedTextMessage:{text:'/pair',contextInfo:{quotedMessage:{conversation:'task'},stanzaId:'x'}}},{conversation:'> /pair'},{conversation:'/pair',messageContextInfo:{botMetadata:{}}},{ephemeralMessage:{message:{conversation:'/pair'}}}]){
 const before=got.length;await send(content);if(got.length>before)assert.equal(localDMOwner(got.at(-1)!),undefined);
 }
 const count=got.length;await tr.receive({key:{remoteJid:'15551234567@s.whatsapp.net',id:clean!.id},messageTimestamp:Date.now()/1000,message:{conversation:'/pair'}},tr.socket);assert.equal(got.length,count);
 await send({conversation:'/pair'},{key:{remoteJid:'1@g.us',id:randomUUID()}});assert.equal(got.length,count);
 // The owner's thumb on one of her messages comes through as an approval answer in their DM, never as chat.
 const thumb=await send({reactionMessage:{key:{remoteJid:'15551234567@s.whatsapp.net',fromMe:true,id:'her-request'},text:'👍🏻'}});
 assert.deepEqual(thumb!.reactionKey,{messageId:'her-request',emoji:'👍🏻'});assert.equal(thumb!.text,'[reaction]');assert.equal(localDMOwner(thumb!),owner);
 const afterThumb=got.length;await send({reactionMessage:{key:{remoteJid:'15551234567@s.whatsapp.net',fromMe:true,id:'her-request'},text:''}});assert.equal(got.length,afterThumb,'a removed reaction answers nothing');
 await tr.receive({key:{remoteJid:'15551234567@s.whatsapp.net',id:thumb!.id},messageTimestamp:Date.now()/1000,message:{reactionMessage:{key:{id:'her-request'},text:'👍'}}},tr.socket);assert.equal(got.length,afterThumb,'a replayed reaction is dropped');
 tr.localGeneration++;assert.equal(localDMOwner(clean!),undefined);
 }finally{config.sandbox.allowed.delete(owner);}
});
test('batching carries only authenticated capabilities and drops them if any combined text is untrusted',async()=>{
 config.sandbox.allowed.add(owner);try{for(const untrusted of [false,true]){
 let result:IncomingMessage|undefined;const batches=new ReplyBatches(1,8000,async m=>{result=m;},()=>{},error=>{throw error;});
 const first=untrusted?message('untrusted'):trusted('first'),second=trusted('second');
 batches.receive(first);batches.receive(second);await wait();assert(result);assert.equal(!!localDMOwner(result),!untrusted);batches.stop();
 }}finally{config.sandbox.allowed.delete(owner);}
});

test('unified bare consent counts real cloud plus CLI pending actions, ignores stale entries and routes exactly once',async()=>{
 const {DangerousConfirmations}=await import('../src/dangerous-confirmations.js');
 const {handleConfirmation}=await import('../src/confirmation-router.js');
 config.sandbox.allowed.add(owner);
 const cloud=new DangerousConfirmations(2000),control=new LocalDMControl(),service=new LocalDevices({dataDir:'/unused',store:new Store(),authorized:o=>o===owner,approvalTtlMs:2000,requestTtlMs:3000});
 const server=service.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const addr=server.address();assert(addr&&typeof addr!=='string');
 const pair=await service.issuePairCode(owner),device=await service.pair(pair.code,'fixture','linux');
 const ws=new WebSocket('ws://127.0.0.1:'+addr.port+'/local-devices/connect',{headers:{Authorization:'Bearer '+device.token}});await once(ws,'open');
 const received:any[]=[];ws.on('message',data=>{const m=JSON.parse(data.toString());if(m.type==='request')received.push(m)});
 ws.send(JSON.stringify({type:'hello',version:2}));ws.send(JSON.stringify({type:'pause',paused:false}));await wait();
 const out:string[]=[];const command=(s:string)=>trusted(s,'discord',()=>true,out);
 try{
 for(const allow of [true,false]){
 const pending=service.execute(owner,device.deviceId,'shell',{command:'rm -rf /work/fixture'},undefined,control.approvalContext(command('task')));
 const result=allow?pending:assert.rejects(pending,/denied/);await wait();
 await handleConfirmation(command(allow?'/confirm':'/cancel'),service,cloud,control);await wait();
 if(allow){assert.equal(received.length,1);ws.send(JSON.stringify({type:'result',id:received.pop().id,ok:true,result:'done'}));assert.equal(await result,'done')}else await result;
 await handleConfirmation(command('/confirm'),service,cloud,control);assert.match(out.at(-1)!,/No pending/);
 }
 const cli=service.execute(owner,device.deviceId,'shell',{command:'rm -rf /work/fixture'},undefined,control.approvalContext(command('task'))),cliDenied=assert.rejects(cli,/denied/);
 const cp=cloud.require(command('task'),'run_command',{command:'rm -rf /work/cloud'}),cloudDenied=assert.rejects(cp,/denied/);await wait();
 await handleConfirmation(command('/confirm'),service,cloud,control);assert.match(out.at(-1)!,/More than one/);assert.equal(received.length,0);
 assert.equal(control.eligible(command('task'),service).length,1);assert.equal(cloud.eligible(command('task')).length,1);
 await handleConfirmation(command('/cancel '+cloud.eligible(command('task'))[0]!.id),service,cloud,control);await cloudDenied;
 await Promise.all([handleConfirmation(command('/cancel'),service,cloud,control),handleConfirmation(command('/confirm'),service,cloud,control)]);await cliDenied;assert.equal(received.length,0);
 // Two CLI requests are ambiguous too; neither executes until selected.
 const a=service.execute(owner,device.deviceId,'shell',{command:'rm -rf /work/a'},undefined,control.approvalContext(command('task'))),b=service.execute(owner,device.deviceId,'shell',{command:'rm -rf /work/b'},undefined,control.approvalContext(command('task')));
 const rejected=Promise.all([assert.rejects(a),assert.rejects(b)]);await wait();
 await handleConfirmation(command('/cancel'),service,cloud,control);assert.match(out.at(-1)!,/More than one/);
 for(const row of control.eligible(command('task'),service))await handleConfirmation(command('/cancel '+row.id),service,cloud,control);
 await rejected;assert.equal(received.length,0);
 }finally{cloud.close();await service.close();config.sandbox.allowed.delete(owner)}
});

test('with one connected computer the model can leave deviceId out, and operation works as tool', async () => {
 config.sandbox.allowed.add(owner);
 const calls: { deviceId: string; action: string; args: unknown }[] = [];
 let devicesList = [{ deviceId: '11111111-1111-4111-8111-111111111111', name: 'mac', platform: 'darwin', createdAt: 0, connected: true }];
 const devices = { list: async () => devicesList, execute: async (_o: string, deviceId: string, action: string, args: unknown) => { calls.push({ deviceId, action, args }); return { content: [{ type: 'text', text: 'ok' }] }; } } as unknown as LocalDevices;
 try {
  const tools = localDeviceTools(trusted('look'), devices, () => true) as Record<string, { execute: (input: unknown, o: unknown) => Promise<unknown> }>;
  const o = { toolCallId: 't', messages: [] };
  await tools.local_snapshot!.execute({}, o);
  await tools.local_cua!.execute({ operation: 'list_windows', args: {}, risk: 'normal', purpose: 'find a window' }, o);
  assert.deepEqual(calls.map(c => [c.deviceId.slice(0, 8), c.action, (c.args as { tool?: string }).tool]), [['11111111', 'snapshot', undefined], ['11111111', 'cua', 'list_windows']]);
  await assert.rejects(tools.local_cua!.execute({ args: {}, risk: 'normal', purpose: 'x' }, o), /Pass tool/);
  // A second computer connected: no silent default, the model must say which one.
  devicesList = [...devicesList, { ...devicesList[0]!, deviceId: '22222222-2222-4222-8222-222222222222', createdAt: 5 }];
  await assert.rejects(tools.local_snapshot!.execute({}, o), /Several computers are connected; pass deviceId/);
  await tools.local_snapshot!.execute({ deviceId: '22222222-2222-4222-8222-222222222222' }, o);
  assert.equal(calls.at(-1)!.deviceId.slice(0, 8), '22222222');
  // Once the model named one, later calls in the same task stay on it.
  await tools.local_snapshot!.execute({}, o);
  assert.equal(calls.at(-1)!.deviceId.slice(0, 8), '22222222');
  devicesList = [];
  await assert.rejects(tools.local_snapshot!.execute({}, o), /No computer is paired/);
 } finally { config.sandbox.allowed.delete(owner); }
});

// Nov 24: the thumbs never appeared on a Mac approval, so "/approve" was the only way through. The Mac approval path
// had no reaction affordance at all.
test('a thumb answers a local device approval, and an unrelated one answers nothing', async () => {
 config.sandbox.allowed.add(owner);
 try {
  for (const [emoji, allow] of [['👍', true], ['👎', false]] as const) {
   const control = new LocalDMControl(), out: string[] = [], thumbs: string[] = [];
   const origin = message('list the folder');
   bindLocalDM(origin, () => true, async (text: string) => { out.push(text); return { id: 'approval-42' }; }, undefined, undefined,
     async (id: string, glyph: string) => { thumbs.push(id + ' ' + glyph); });
   const ctx = control.approvalContext(origin), approvalId = randomUUID();
   await ctx.notify(owner, { approvalId, deviceId: 'dev-1', action: 'shell', preview: 'ls ~/Movies', digest: 'abcdef' });
   assert.deepEqual(thumbs.sort(), ['approval-42 👍', 'approval-42 👎'].sort(), 'both thumbs sit on the approval message');
   assert.match(out[0]!, /react 👍 or 👎/, 'the text says the thumbs work');
   let approved: boolean | undefined;
   const devices = { approve: async (_o: string, id: string, yes: boolean) => { approved = yes; return id === approvalId; } } as unknown as LocalDevices;
   const reaction = { ...message('[reaction]'), id: 'approval-42', reactionKey: { messageId: 'approval-42', emoji } } as IncomingMessage;
   bindLocalDM(reaction, () => true, async (text: string) => { out.push(text); return {}; });
   assert.equal(await control.handleReaction(reaction, devices), true);
   assert.equal(approved, allow, `${emoji} means ${allow ? 'approve' : 'deny'}`);
   assert.match(out.at(-1)!, allow ? /Approved/ : /Denied/);
  }
  // An unrelated reaction on the same message is not an answer.
  const control = new LocalDMControl(), thumbs: string[] = [];
  const origin = message('task');
  bindLocalDM(origin, () => true, async () => ({ id: 'approval-7' }), undefined, undefined, async (id, glyph) => { thumbs.push(id + ' ' + glyph); });
  await control.approvalContext(origin).notify(owner, { approvalId: randomUUID(), deviceId: 'd', action: 'shell', preview: 'ls', digest: 'x' });
  const shrug = { ...message('[reaction]'), id: 'approval-7', reactionKey: { messageId: 'approval-7', emoji: '🤷' } } as IncomingMessage;
  bindLocalDM(shrug, () => true, async () => ({}));
  assert.equal(await control.handleReaction(shrug, undefined), false, 'an unrelated emoji does not answer an approval');
 } finally { config.sandbox.allowed.delete(owner); }
});

test('group background task /approve and /deny work even when local devices are disabled', async () => {
 const { bindGroupControl, bindGroupUpload } = await import('../src/local-dm-context.js');
 config.sandbox.allowed.add(owner);
 const control = new LocalDMControl(), dmSent: string[] = [];
 const groupMsg: IncomingMessage = { transport: 'discord', chatId: 'channel:123', id: 'g1', sender: 'owner', senderId: owner, authenticatedOwner: true, isGroup: true, text: 'ssh test', timestamp: Date.now() };
 bindGroupUpload(groupMsg, () => true, async () => ({ receipt: 'ok' }));
 bindGroupControl(groupMsg, { chat: 'dm:u1', transport: 'discord', account: 'u1', send: async t => { dmSent.push(t); }, upload: async () => ({ receipt: 'ok' }) });
 try {
  const pending = control.requestTask(groupMsg, 'ssh debianmakeify ls', 5000);
  await wait();
  assert.equal(dmSent.length, 1);
  const replyOut: string[] = [];
  const handled = await control.handle(trusted('/approve', 'discord', () => true, replyOut), undefined);
  assert.equal(handled, true);
  assert.equal(await pending, true);
  assert.equal(replyOut.at(-1), 'Approved, starting it now.');
  const pairOut: string[] = [];
  await control.handle(trusted('/pair', 'discord', () => true, pairOut), undefined);
  assert.equal(pairOut.at(-1), 'Local devices are not enabled.');
 } finally { config.sandbox.allowed.delete(owner); }
});

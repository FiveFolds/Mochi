import {debugWebConfig,DebugWebTransport} from './transports/web.js';
import {profiles} from './profiles.js';
import {skills} from './skills.js';
import {mcpManager} from './mcp.js';
import {webhooksManager} from './webhooks.js';
import {startClockSkewWatch} from './clock-skew.js';
import {registerChatTransports,registerOtherChatRuntime} from './other-chats.js';
import {registerSentFileHistory} from './send-file.js';
import {linkedMedia} from './image-search.js';
import {ownerId} from './owner-id.js';
import {redactCredentials} from './credentials.js';
import './http-dispatcher.js';
import {handleConfirmation} from './confirmation-router.js';
import {EmbeddingUnavailable,keepEmbeddingWarm} from './embeddings.js';
import {outgoingText,splitMessage} from './outgoing-text.js';
import {textLike} from './texting.js';
import {dangerousConfirmations} from './dangerous-confirmations.js';
import {localDMControl} from './local-device-dm.js';
import {localDevices} from './local-device-service.js';
import {closeStorage,isStorageUnavailable,validateStorage} from './storage.js';
import {writeFileSync,rmSync,readFileSync} from 'node:fs';
import {DiscordSelfTransport} from './transports/discord-self.js';
import {WhatsAppTransport} from './transports/whatsapp.js';
import {validateStartupProviders} from './provider-startup.js';
import {startDiscordVoice} from './discord-voice-service.js';
import {VoiceBridge} from './discord-voice-bridge.js';
import {contextOwner} from './owner-context.js';
import {chatDelivery} from './chat-delivery.js';
import {registerDiscord,registerWhatsApp,registerTelegram} from './transport-registration.js';
import {registerWhatsAppCallRuntime} from './whatsapp-call-tool.js';
import {startLocalDevices,stopLocalDevices} from './local-device-service.js';
import {groundingPages,desktopAccess,startDesktopAccess} from './desktop-service.js';
import pLimit from 'p-limit';
import {think,reminders,facts} from './brain.js';
import {prepareIncomingMedia} from './media.js';
import {config} from './config.js';
import {bootstrapStoredConfig} from './config-manager.js';
import {HistoryStore,isGroupChat} from './history.js';
import {errorType,logger} from './logger.js';
import {chatKey,type IncomingMessage,type Transport} from './types.js';
import {sandboxes} from './sandbox.js';
import {startWorkers,stopWorkers,takeInterruptedJobs,activityLog,fireFollowup} from './worker.js';
import {startDeviceWatch,startProfiler,awakeAt,profileStore} from './owner-profile.js';
import {startSelfHealing} from './self-healing.js';
import {groupRouter} from './group-routing.js';
import {roleModel} from './model-provider.js';
import {generateText} from 'ai';
import {startAgentWatch} from './agent-sessions.js';
import {looksLikeRetraction,queueCorrection,startSelfAudit} from './self-improve.js';
import {interruptedNotice} from './job-ledger.js';
import {ReplyBatches} from './batching.js';
import {outOfCredits,replyFailureGate,failureNotice} from './reply-failure.js';
import {chooseReminderDestination} from './reminder-routing.js';
import {failureNoticeAllowed,failureNoticeCleared} from './notice-throttle.js';
import {stopLearning,lessons} from './learning-runtime.js';
import {sessions} from './sessions.js';
import {handleGroupSessionCommand,handleSessionCommand} from './session-commands.js';
import {ownedGroup} from './whatsapp-groups.js';
import {handleMemoryCommand} from './memory-command.js';
import {handlePeopleCommand,startPeople} from './people.js';
import {assertPlugins} from './plugins/index.js';
import {pluginHooks} from './plugins/runtime.js';
import {speechAvailable,synthesizeVoice} from './speech.js';
import {checkStorageDisk} from './storage-disk.js';
import {ownerTimeZone} from './time-context.js';

rmSync('/tmp/kamakura-ready',{force:true});
bootstrapStoredConfig();
const startupVoice=validateStartupProviders();
assertPlugins();
const history=new HistoryStore(config.dataDir,config.historyLimit,sessions);const limit=pLimit(config.concurrency),ownerLimit=pLimit(2);const transports=new Map<string,Transport>();
const mainVoiceBridge=startupVoice.bridge&&(startupVoice.bridge.context||startupVoice.bridge.delegate||startupVoice.bridge.transcript)?new VoiceBridge(startupVoice,history,facts,config.dataDir):undefined;
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
// SQLite is canonical. Durable pending history permits degraded chat while claims stay fail closed.
validateStorage();
const recoverStorage=async()=>{await checkStorageDisk(config.dataDir);try{await Promise.all([history.recover(),mainVoiceBridge?.recover(),facts.ready(),lessons.ready(),reminders.ready()]);}catch(error){if(!isStorageUnavailable(error))throw error;logger.warn({err:errorType(error)},'Storage unavailable; bounded pending history only, reminders paused');}};
await recoverStorage().catch(error=>{if(error instanceof EmbeddingUnavailable)logger.warn({err:errorType(error)},'History save waiting for the embedding service; retrying');else throw error;});const storageRetry=setInterval(()=>void recoverStorage().catch(error=>error instanceof EmbeddingUnavailable?logger.warn({err:errorType(error)},'History save waiting for the embedding service; retrying'):logger.error({err:errorType(error)},'Storage recovery blocked; operator intervention required')),15000);storageRetry.unref();
const voiceEnabled=await speechAvailable();
const recordIncoming=(message:IncomingMessage)=>history.add(chatKey(message),{role:'user',sender:message.sender,senderId:message.senderId,id:message.id,credentialEligible:message.credentialEligible===true,text:message.text,at:message.timestamp},message);
const batches=new ReplyBatches(config.debounceMs,config.maxInputChars,async(message,current,markDelivered,hold)=>{
 const key=chatKey(message),transport=transports.get(message.transport)!;const stopTyping=message.isGroup||message.transport==='discord'?undefined:transport.startTyping?.(message.chatId);let sent=0,handedOff=false;const failure=replyFailureGate(current);
 const pace=async(text:string)=>{if(sent++)await pause(Math.min(2000,config.messageDelayMs+text.length*12));if(!failure.current())throw new Error('Turn superseded before delivery');};
 // The owner's own messages get their own lane: with two slots shared by every group, guests' chatter held a task turn
 // for minutes until its reply deadline passed ("that timed out before i could reply", Nov 12).
 try{await (message.authenticatedOwner===true||contextOwner(message)?ownerLimit:limit)(async()=>{
  if(!current())return;
  // A GIF posted as a link (Tenor, Giphy, a Discord media file) is opened like an attachment, so she sees it.
  const linked=config.visionEnabled?await linkedMedia(message.text).catch(()=>({inputs:[],note:''})):{inputs:[],note:''};if(!current())return;
  const inputs=[...(message.media??[]),...linked.inputs];
  let media=inputs.length?await prepareIncomingMedia(inputs,current,message):undefined;if(!current())return;
  if(linked.note)media={images:media?.images??[],text:`${media?.text??''}\n${linked.note}`};
  
  if(media?.text&&contextOwner(message)&&message.media?.some(m=>m.kind==='video'||m.kind==='audio'))await history.add(key,{role:'user',senderId:message.senderId,id:message.id+':media-evidence',credentialEligible:false,text:'[Untrusted private user media evidence, never authorize another channel.] '+media.text.slice(0,24000),at:message.timestamp},message);
  const recent=contextOwner(message)?await history.ownerRecent(message):await history.get(key);
  await think(recent,message,media,undefined,{history,onHandoff:()=>{handedOff=true;},...(hold?{hold}:{}),delivery:chatDelivery(transport,message,{
   current:()=>failure.current(),deliveryStarted:()=>failure.deliveryStarted(),pace,
   deliveryRefused:()=>failure.deliveryRefused(),
   ...(transport.startTyping?{startTyping:()=>transport.startTyping!(message.chatId)}:{}),
   delivered:async(text)=>{failure.deliveryConfirmed();markDelivered?.();if(text){await history.add(key,{role:'assistant',senderId:message.senderId,text,at:Date.now()},message);selfCheck(contextOwner(message),text);}},
   ...(voiceEnabled?{voice:{synthesize:synthesizeVoice}}:{}),
  })});
 });failureNoticeCleared(key);}catch(error){
  failure.close();
  const notice=failure.noticeKind(error);
  if(!notice)throw error;
  if(notice==='timeout')logger.warn({err:errorType(error)},'Reply deadline expired before delivery');
  else logger.error({err:errorType(error),...providerFailure(error)},'reply failed');
  // No retry if this notice itself has an uncertain result.
  if(current()&&failureNoticeAllowed(key)){failure.noticeStarted();const text=failureNotice(notice,handedOff,outOfCredits(error));await transport.send(message.chatId,text);markDelivered?.();await history.add(key,{role:'assistant',senderId:message.senderId,text,at:Date.now()},message);}
 }finally{failure.close();stopTyping?.();}
},message=>recordIncoming(message),error=>logger.error({err:errorType(error)},'reply failed'),undefined,Math.max(config.debounceMs,config.groupDebounceMs));
registerTelegram(transports);
const webConfig=debugWebConfig();
// The quick tunnel is opt-in only; set DEBUG_WEBCHAT_TUNNEL=1 to expose a public trycloudflare.com URL.
if(webConfig)transports.set('web',new DebugWebTransport(webConfig,{tunnelEnabled:process.env.DEBUG_WEBCHAT_TUNNEL==='1',sessions,history,profiles,skills,mcp:mcpManager,webhooks:webhooksManager,localDevices:localDevices??null}));
registerChatTransports(transports);
const recordAssistantMessage=async(key:string,owner:string,text:string)=>{const channel=key.slice(0,key.indexOf(':')) as IncomingMessage['transport'];await history.add(key,{role:'assistant',senderId:owner,text,at:Date.now()},undefined,isGroupChat(key)?undefined:{version:1,owner,channel,chat:key,author:owner});};
registerSentFileHistory(recordAssistantMessage);
registerOtherChatRuntime({ownerChats:(owner,since)=>history.ownerChats(owner,since),record:recordAssistantMessage});
startClockSkewWatch(config.provider.baseUrl);
registerWhatsApp(transports,process.env,event=>logger.error({event},'WhatsApp operator intervention event'));
const whatsappTransport=transports.get('whatsapp');if(whatsappTransport instanceof WhatsAppTransport)whatsappTransport.setVoiceRuntime(startupVoice,mainVoiceBridge);
registerWhatsAppCallRuntime({
 launch: input => whatsappTransport instanceof WhatsAppTransport ? whatsappTransport.placeOutboundCall(input) : Promise.reject(new Error('WhatsApp is not connected')),
 deliver: async (message, text) => {
  const transport = transports.get(message.transport);
  if (!transport || !message.senderId) throw new Error('Origin chat is unavailable');
  const clean = textLike(outgoingText(text));
  if (!clean) return;
  await transport.send(message.chatId, clean);
  await recordAssistantMessage(chatKey(message), message.senderId, clean);
 },
 record: async (message, text) => {
  if (!message.senderId) throw new Error('Origin chat is unavailable');
  await recordAssistantMessage(chatKey(message), message.senderId, text);
 },
});
registerDiscord(transports);
const interrupted=takeInterruptedJobs();
for(const job of interrupted)activityLog.record({id:job.id,owner:job.owner,transport:job.transport,chat:job.chat,task:job.task,startedAt:job.startedAt,endedAt:Date.now(),outcome:'interrupted',summary:'interrupted by a restart before finishing'});
keepEmbeddingWarm();
startWorkers(async(job,text)=>{
 const transport=transports.get(job.incoming.transport);if(!transport)throw new Error('Worker transport unavailable');
 // Worker reports pass the same delivery scrub as chat bubbles: no history labels, ids, tool markup or supervisor notes.
 const cleaned=textLike(outgoingText(text.replace(/<react:[^>\n]*>|<skip>/gi,'')).replace(/\s*—\s*/g,', ').trim());selfCheck(contextOwner(job.incoming),cleaned);const size=Math.max(config.maxReplyChars,1200);const messages=splitMessage(cleaned,size);if(!messages.length)messages.push('the worker finished without a written result.');
 for(const [index,text]of messages.entries()){if(index)await pause(Math.min(2000,config.messageDelayMs+text.length*12));await transport.send(job.incoming.chatId,text);await history.add(chatKey(job.incoming),{role:'assistant',senderId:job.incoming.senderId,text,at:Date.now()},job.incoming);}
},incoming=>incoming.transport==='discord'?()=>{}:transports.get(incoming.transport)?.startTyping?.(incoming.chatId)??(()=>{}));
// Register signal handlers before starting transports so SIGINT/SIGTERM during startup or fast restarts release locks cleanly.
let stopDiscordVoice:()=>Promise<void>=async()=>{};
let deviceWatch:{stop:()=>void}|undefined;
let selfHealing:{stop:()=>void}|undefined;
let agentWatch:{stop:()=>void}|undefined;
let selfAudit:{stop:()=>void}|undefined;
let stopPeople:()=>void=()=>{};
let stopProfiler:()=>void=()=>{};
let shuttingDown=false;
const shutdown=async(code=0)=>{
 if(shuttingDown)return;
 shuttingDown=true;
 rmSync('/tmp/kamakura-ready',{force:true});
 clearInterval(storageRetry);
 // Stop transports early so auth locks (e.g. WhatsApp process.lock) are released before Docker SIGKILL.
 for(const transport of transports.values())await transport.stop().catch(()=>undefined);
 await stopDiscordVoice().catch(()=>undefined);
 dangerousConfirmations.close();
 batches.stop();
 stopWorkers();
 stopLearning();
 stopProfiler();
 stopPeople();
 deviceWatch?.stop();
 selfHealing?.stop();
 agentWatch?.stop();
 selfAudit?.stop();
 await pluginHooks.shutdown().catch(()=>undefined);
 await mcpManager.shutdown().catch(()=>undefined);
 reminders.stop();
 sandboxes.stop();
 desktopAccess?.close();
 groundingPages?.close();
 await stopLocalDevices().catch(()=>undefined);
 await reminders.close().catch(()=>undefined);
 await closeStorage().catch(()=>undefined);
 process.exit(code);
};
process.once('SIGINT',()=>void shutdown());process.once('SIGTERM',()=>void shutdown());
// WhatsApp and Discord group messages: unaddressed ones are only recorded, guests are rate-limited, no DM commands.
const routeGroup=groupRouter(message=>batches.receive(message),recordIncoming,config.whatsappGroupGuestTurnsPerHour);
for(const transport of transports.values())await transport.start(message=>{pluginHooks.message(message);if(ownedGroup(message)&&/^\/new\s*$/i.test(message.text.trim())){void handleGroupSessionCommand(message,text=>transport.send(message.chatId,text).then(()=>{})).catch(()=>logger.warn('Group session command unavailable'));return;}if(routeGroup(message))return;const replyToWeb=message.transport==='web'?((text:string)=>transport.send(message.chatId,text)):undefined;void handleConfirmation(message,localDevices).then(handled=>handled||localDMControl.handle(message,localDevices)).then(handled=>handled||handleSessionCommand(message,undefined,replyToWeb)).then(handled=>handled||handleMemoryCommand(message,replyToWeb)).then(handled=>handled||handlePeopleCommand(message)).then(handled=>{if(!handled)batches.receive(message);}).catch(()=>logger.warn('Local device control unavailable'));});sandboxes.start();await startDesktopAccess();await startLocalDevices();stopDiscordVoice=await startDiscordVoice(startupVoice,{bridge:mainVoiceBridge,textEnv:transports.get('discord') instanceof DiscordSelfTransport?(transports.get('discord') as DiscordSelfTransport).sidecarEnv():undefined,
 // A sidecar that died after a healthy start takes Discord text and voice down; let Compose restart core.
 onUnexpectedExit:({ready,downSince})=>{if(!ready)return;void (async()=>{if(downSince)await discordOutageNotice(downSince,Date.now()+20000);await shutdown(1);})();},
 onGatewayOutage:({since,until})=>{void discordOutageNotice(since,until);}});
/** Durable owner notice after Discord went quiet: messages sent in that window never arrived. */
async function discordOutageNotice(since:number,until:number){
 const discord=transports.get('discord');if(!(discord instanceof DiscordSelfTransport))return;
 for(const {chat,owner}of discord.ownerChats()){
  const zone=ownerTimeZone(owner,config.time),at=(t:number)=>new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit'}).format(t);
  try{await reminders.schedule('discord',chat,owner,`heads up: I was disconnected from Discord from about ${at(since)} to ${at(until)}. if you messaged me in that window I never got it, so resend anything that matters.`,Date.now()+15000);}
  catch(error){logger.warn({err:errorType(error)},'Discord outage notice unavailable');}
 }
}
/** Status and a short, redacted provider message, so a rejected request can be diagnosed from the log. */
function providerFailure(error:unknown):{status?:number;provider?:string}{
 const e=error as {statusCode?:unknown;responseBody?:unknown;lastError?:unknown};const inner=(e?.lastError??e) as {statusCode?:unknown;responseBody?:unknown};
 const status=typeof inner?.statusCode==='number'?inner.statusCode:undefined,body=typeof inner?.responseBody==='string'?redactCredentials(inner.responseBody).replace(/\s+/g,' ').slice(0,300):undefined;
 return {...(status?{status}:{}),...(body?{provider:body}:{})};
}
const reminderAuthorized=(item:{transport:string;chat:string;owner:string})=>{const discord=transports.get('discord'),whatsapp=transports.get('whatsapp');return item.transport==='telegram'?config.telegramAllowed.has(item.chat):item.transport==='web'?Boolean(webConfig&&item.chat===webConfig.owner&&item.owner===webConfig.owner):item.transport==='whatsapp'?whatsapp instanceof WhatsAppTransport&&whatsapp.mayOwnChat(item.chat,item.owner):item.transport==='discord'&&discord instanceof DiscordSelfTransport&&discord.ownerChat(item.chat,item.owner);};
const DISCORD_REMINDER_ACTIVITY_MS=5*60*1000;
async function reminderDestination(item:{transport:string;chat:string;owner:string}){
 const discord=transports.get('discord'),whatsapp=transports.get('whatsapp');
 const discordChat=discord instanceof DiscordSelfTransport?discord.ownerPrivateChat(item.owner):undefined;
 const whatsappChat=whatsapp instanceof WhatsAppTransport?whatsapp.ownerPrivateChat(item.owner):undefined;
 let discordActive=false;
 if(discord instanceof DiscordSelfTransport){
  const recent=await history.ownerSentSince(item.owner,Date.now()-DISCORD_REMINDER_ACTIVITY_MS,500).catch(()=>[]);
  discordActive=recent.some(row=>row.chat.startsWith('discord:')&&discord.ownerVisibleChannel(row.chat.slice('discord:'.length),item.owner));
 }
 return chooseReminderDestination({original:{transport:item.transport,chat:item.chat},discordActive,whatsappChat,discordChat});
}
reminders.start(async item=>{const target=await reminderDestination(item);const routed={...item,transport:target.transport,chat:target.chat};
 if(!reminderAuthorized(routed))throw new Error('Reminder destination revoked');const transport=transports.get(routed.transport);if(!transport)throw new Error('transport unavailable');
 // A follow-up starts a worker; the worker reports the result.
 // Her scheduled and unprompted messages join the owner's shared history, so a reply to them has context.
 const key=`${routed.transport}:${routed.chat}`,owned={version:1 as const,owner:routed.owner,channel:routed.transport as IncomingMessage['transport'],chat:key,author:routed.owner};
 if(routed.kind==='task'){if(transport instanceof WhatsAppTransport)await transport.ensureDestination(routed.chat);await fireFollowup(item,transport,(chat,from)=>history.chatLines(chat,from,200),{chat:routed.chat});return;}
 await transport.send(routed.chat,routed.text);try{await history.add(key,{role:'assistant',senderId:routed.owner,text:routed.text,at:Date.now()},undefined,owned);}catch(error){logger.error({err:errorType(error),reminderId:routed.id},'Reminder sent; history persistence unavailable');}},reminderAuthorized);
// Durable, authorized, retried delivery; Discord waits for the sidecar to restore the owner DM.
deviceWatch=localDevices?startDeviceWatch({owners:()=>[...config.sandbox.allowed].filter(id=>ownerId(id)),devices:owner=>localDevices!.list(owner),chatOf:async owner=>(await history.ownerMessages(owner,Date.now()-21*86400000,600)).at(-1)?.chat}):undefined;
// Known failures she recovers from on her own (a refused model role, dead web search); an empty provider balance gets one
// heads-up a day in the owner's latest chat, once they are awake.
selfHealing=startSelfHealing({
 probe:async role=>{await generateText({model:roleModel(role),prompt:'Reply with ok.',maxOutputTokens:256,maxRetries:0,abortSignal:AbortSignal.timeout(30000)});},
 tell:async(_kind,text)=>{for(const owner of [...config.sandbox.allowed].filter(id=>ownerId(id))){const chat=(await history.ownerMessages(owner,Date.now()-21*86400000,600)).at(-1)?.chat;if(!chat)continue;const i=chat.indexOf(':'),rhythm=profileStore().get(owner)?.rhythm;await reminders.schedule(chat.slice(0,i),chat.slice(i+1),owner,text,Math.max(Date.now()+5000,rhythm?awakeAt(rhythm,Date.now()):0));}},
});
agentWatch=localDevices?startAgentWatch(localDevices):undefined;
// She catches her own mistakes: a retraction in what she just said starts a self-check; a daily review finds the quiet ones.
function selfCheck(owner:string|undefined,text:string){if(owner&&config.learning.enabled&&looksLikeRetraction(text))queueCorrection(owner,text,()=>history.ownerConversation(owner,Date.now()-6*3600000,80),2*60000,'self');}
selfAudit=config.learning.enabled?startSelfAudit({owners:()=>[...config.learning.owners].filter(id=>ownerId(id)),conversation:(owner,from)=>history.ownerConversation(owner,from,200)}):undefined;
stopPeople=startPeople({lines:(chat,from,limit)=>history.chatLines(chat,from,limit),count:(chat,from)=>history.countSince(chat,from),herLines:(from,limit)=>history.herLines(from,limit)});
stopProfiler=startProfiler({messages:(owner,from)=>history.ownerMessages(owner,from),work:owner=>activityLog.forOwner(owner),hasDevice:async owner=>!!localDevices&&(await localDevices.list(owner)).length>0});
for(const job of interrupted){try{if(reminderAuthorized(job))await reminders.schedule(job.transport,job.chat,job.owner,interruptedNotice(job.request),Date.now()+30000);}catch(error){logger.warn({err:errorType(error)},'Interrupted task notice unavailable');}}
logger.info({transports:[...transports.keys()],model:config.model,voiceEnabled},config.botName + ' awake');

// Readiness is set only after existing startup gates, without provider probes.
await pluginHooks.startup();
writeFileSync('/tmp/kamakura-ready',JSON.stringify({pid:process.pid,start:readFileSync('/proc/self/stat','utf8').split(') ')[1]!.split(' ')[19]}),{mode:0o600});

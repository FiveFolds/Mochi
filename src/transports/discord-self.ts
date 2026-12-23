import {FUTURE_SKEW_MS} from '../clock-skew.js';
import {validateUpload} from '../file-upload.js';
import {DeliveryRefusedError} from '../delivery-preflight.js';
import {bindGroupControl,bindGroupUpload,bindLocalDM,type GroupUploadTarget} from '../local-dm-context.js';
import {DISCORD_GROUP,Exchanges,FOLLOW_UP_MS,addressesHerVocatively,discordGroups,namesHer,namesOtherMember,replyLabel,talksAboutHer,type GroupStore} from '../whatsapp-groups.js';
import {peopleStore} from '../people.js';
import {redactCredentials} from '../credentials.js';
import {cleanName,cleanText,guestText,noteHidden,plainTokens} from '../incoming-text.js';
import {sttConfig} from '../voice-note.js';
import {createServer,type Server,type Socket} from 'node:net';
import {mkdir,chmod,unlink,rmdir,lstat} from 'node:fs/promises';
import {readFileSync,writeFileSync} from 'node:fs';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {join} from 'node:path';
import {config} from '../config.js';
import {snowflake,type DiscordConfig} from '../discord-config.js';
import {downloadAttachment} from '../attachment-download.js';
import {outgoingText,splitMessage} from '../outgoing-text.js';
import {bindDiscordDM} from '../discord-dm-context.js';
import {StoredDiscordClaims,type DiscordClaims} from '../discord-claims.js';
import {logger,errorType} from '../logger.js';
import {TypingActivity} from '../typing.js';
import type {IncomingMessage,MediaInput,Transport} from '../types.js';
export class DiscordSelfTransport implements Transport {
 readonly name='discord' as const;
 private server?:Server;private peer?:Socket;private authenticated=false;private stopped=true;private generation=0;
 private token=randomBytes(32).toString('hex');private directory=(process.env.DISCORD_VOICE_IPC_DIR??'/tmp/kamakura-discord-voice')+'-text';
 private self=process.env.DISCORD_VOICE_SELF_ID??'';private callback?:(message:IncomingMessage)=>void;
 private destinations=new Map<string,{account:string;owner:string;channel:string}>();
 /** Group names as Discord shows them ("Dev Chat"), learned from messages there and persisted across restarts. */
 private titles=new Map<string,string>();
 /** Member roster per joined group, learned from the sidecar's group_titles update. */
 private members=new Map<string,{id:string;name:string}[]>();
 private readonly titlesFile=join(config.dataDir,'discord-group-titles.json');
 groupTitle(chat:string){return this.titles.get(chat);}
 groupMembers(chat:string){const key=DISCORD_GROUP.test(chat)?chat:/^[0-9]{17,20}$/.test(chat)?'channel:'+chat:'';return key?[...(this.members.get(key)??[])]:[];}
 private loadTitles(){
  try{
   const raw=JSON.parse(readFileSync(this.titlesFile,'utf8')) as Record<string,unknown>;
   if(!raw||typeof raw!=='object'||Array.isArray(raw))return;
   for(const [key,name] of Object.entries(raw)){
    const chat=DISCORD_GROUP.test(key)?key:/^[0-9]{17,20}$/.test(key)?'channel:'+key:'';
    if(!chat||typeof name!=='string'||!name.trim())continue;
    this.titles.set(chat,name.replace(/[\u0000-\u001f\[\]]/g,'').trim().slice(0,60));
   }
  }catch{}
 }
 private saveTitles(){
  try{
   const raw=Object.fromEntries([...this.titles].map(([chat,name])=>[chat.slice(8),name]));
   writeFileSync(this.titlesFile,JSON.stringify(raw),{mode:0o600});
  }catch{}
 }
 private accepted=new Map<string,number>();private pending=new Map<string,{resolve:(result?:Record<string,unknown>)=>void;reject:(refused?:boolean)=>void;timer:ReturnType<typeof setTimeout>}>();private queue=Promise.resolve();private queued=0;private abort=new AbortController();
 private lastSpoke=new Map<string,number>();private exchanges=new Exchanges();
 private readonly typing:TypingActivity;
 constructor(private cfg:DiscordConfig,private download=downloadAttachment,private claims:DiscordClaims=new StoredDiscordClaims(),private groups:GroupStore=discordGroups()){
  this.loadTitles();
  this.typing=new TypingActivity(async(chat,signal)=>{
   signal.throwIfAborted();
   this.preflight(chat,'send');
   await this.command(chat,'typing',{});
  },7000);
 }
 sidecarEnv():NodeJS.ProcessEnv{return {DISCORD_SELF_DM_ENABLED:'true',DISCORD_TEXT_IPC_PATH:join(this.directory,'text.sock'),DISCORD_TEXT_IPC_TOKEN:this.token};}
 async start(callback:(message:IncomingMessage)=>void){
  if(!this.cfg.enabled)return;if(!this.stopped||!this.cfg.self||!snowflake(this.self))throw new Error('Invalid DM startup');
  await mkdir(this.directory,{mode:0o700});const st=await lstat(this.directory);
  if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o777)!==0o700)throw new Error('Unsafe text IPC directory');
  this.stopped=false;this.generation++;this.callback=callback;this.abort=new AbortController();
  this.server=createServer(socket=>{
   if(this.stopped){logger.warn({event:'discord_text_socket_rejected',stopped:true},'Text IPC connection refused');socket.destroy();return;}
   // Take over from the previous connection instead of refusing this one. The sidecar reconnects as soon as its
   // caller sees a dead socket, which is usually before the old close reaches us; rejecting that made the new
   // socket die immediately and looped (Nov 24). A stale close must never clear the newer connection.
   const previous=this.peer;this.peer=socket;let buffer=Buffer.alloc(0);const timer=setTimeout(()=>{logger.warn({event:'discord_text_hello_timeout'},'Text IPC hello did not arrive');socket.destroy();},3000);
   if(previous&&previous!==socket){logger.warn({event:'discord_text_socket_replaced'},'Text IPC connection replaced');this.authenticated=false;this.generation++;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject();}this.pending.clear();previous.destroy();}
   socket.on('error',error=>{logger.warn({event:'discord_text_socket_error',err:errorType(error)},'Text IPC socket error');socket.destroy();});socket.on('close',()=>{clearTimeout(timer);if(this.peer!==socket){logger.warn({event:'discord_text_socket_closed',stale:true},'Text IPC stale connection closed');return;}logger.warn({event:'discord_text_socket_closed',authenticated:this.authenticated},'Text IPC connection closed');this.authenticated=false;this.generation++;this.peer=undefined;this.destinations.clear();for(const p of this.pending.values()){clearTimeout(p.timer);p.reject();}this.pending.clear();});
   socket.on('data',chunk=>{
    try{
     buffer=Buffer.concat([buffer,chunk]);if(buffer.length>65536)throw new Error('IPC bound');
     let i:number;while((i=buffer.indexOf(10))>=0){const line=buffer.subarray(0,i);buffer=buffer.subarray(i+1);if(line.length>49152)throw new Error('IPC bound');
      const m=JSON.parse(line.toString());
      if(!this.authenticated){if(m.type!=='hello'||m.self!==this.self||typeof m.token!=='string'||m.token.length!==64||!timingSafeEqual(Buffer.from(m.token),Buffer.from(this.token)))throw new Error('IPC auth');this.authenticated=true;clearTimeout(timer);this.write({type:'hello'});this.pushGroups();continue;}
      if(m.type==='ready'){if(m.self!==this.self)throw new Error('Identity');logger.info({event:'discord_text_ready'},'Discord self DM listener ready');continue;}
      if(m.type==='result'){const p=this.pending.get(m.request);if(p){clearTimeout(p.timer);this.pending.delete(m.request);if(m.ok===true)p.resolve(m);else p.reject(m.refused===true);}if(m.ok!==true&&typeof m.reason==='string')logger.warn({event:'discord_text_refused',reason:m.reason},'Discord text command refused');continue;}
      if(m.type==='reaction'){this.reaction(m);continue;}
      if(m.type==='destination'){this.restore(m);continue;}
      if(m.type==='group_titles'){
       if(m.self!==this.self||!m.titles||typeof m.titles!=='object'||Array.isArray(m.titles))throw new Error('Group titles');
       let changed=false;
       for(const [key,name] of Object.entries(m.titles as Record<string,unknown>)){
        const chat=DISCORD_GROUP.test(key)?key:/^[0-9]{17,20}$/.test(key)?'channel:'+key:'';
        if(!chat||!this.groups.has(chat)||typeof name!=='string'||!name.trim())continue;
        const clean=name.replace(/[\u0000-\u001f\[\]]/g,'').trim().slice(0,60);
        if(clean&&this.titles.get(chat)!==clean){this.titles.set(chat,clean);changed=true;}
       }
       if(changed)this.saveTitles();
       if(m.members&&typeof m.members==='object'&&!Array.isArray(m.members)){
        for(const [key,list] of Object.entries(m.members as Record<string,unknown>)){
         const chat=DISCORD_GROUP.test(key)?key:/^[0-9]{17,20}$/.test(key)?'channel:'+key:'';
         if(!chat||!this.groups.has(chat)||!Array.isArray(list))continue;
         const members:{id:string;name:string}[]=[],seen=new Set<string>();
         for(const raw of list.slice(0,100)){
          if(!raw||typeof raw!=='object')continue;
          const item=raw as {id?:unknown;name?:unknown};
          const id=typeof item.id==='string'?item.id:'';
          if(!/^[1-9][0-9]{16,19}$/.test(id)||seen.has(id))continue;
          const name=typeof item.name==='string'?item.name.replace(/[\u0000-\u001f\[\]]/g,'').trim().slice(0,60)||id:id;
          seen.add(id);members.push({id,name});
         }
         if(members.length)this.members.set(chat,members);else this.members.delete(chat);
        }
       }
       continue;
      }
      if((m.type!=='message'&&m.type!=='group_message')||this.queued>=32)throw new Error('IPC type/budget');
      const generation=this.generation;this.queued++;this.queue=this.queue.then(()=>m.type==='group_message'?this.receiveGroup(m,generation):this.receive(m,generation)).catch(()=>logger.warn('Discord DM unavailable')).finally(()=>this.queued--);
     }
    }catch(error){logger.warn({event:'discord_text_rejected',reason:error instanceof SyntaxError?'invalid json':error instanceof Error?error.message.slice(0,80):'unknown'},'Text IPC message rejected');socket.destroy();}
   });
  });
  await new Promise<void>((resolve,reject)=>{this.server!.once('error',reject);this.server!.listen(join(this.directory,'text.sock'),resolve);});await chmod(join(this.directory,'text.sock'),0o600);
 }
 private write(m:unknown){if(!this.authenticated||!this.peer||this.peer.destroyed||this.peer.writableLength>65536)throw new Error('Text IPC unavailable');this.peer.write(JSON.stringify(m)+'\n');}
 async receive(m:Record<string,unknown>,generation=this.generation){
  const current=()=>!this.stopped&&this.authenticated&&this.generation===generation;
  if(!current()||!snowflake(m.account)||m.account===this.self||!snowflake(m.channel)||!snowflake(m.id)||m.self!==this.self||typeof m.text!=='string'||m.text.length>8000||typeof m.at!=='number'||!Number.isFinite(m.at)||Date.now()-m.at>this.cfg.maxAgeMs||m.at>Date.now()+FUTURE_SKEW_MS||m.dm!==true||m.recipient!==m.account||m.guild!==false||m.group!==false||m.bot!==false||m.webhook!==false||m.system!==false)return;
  const owner=this.cfg.owners.get(m.account);if(!owner||m.owner!==owner||!config.sandbox.allowed.has(owner))return;
  const text=cleanText(m.text);
  const account=m.account,channel=m.channel,id=m.id;const active=()=>current()&&this.cfg.owners.get(account)===owner&&config.sandbox.allowed.has(owner);
  if(!await this.claims.claim(channel,id)||!active())return;
  const media:MediaInput[]=[];let suffix='';const attachments=Array.isArray(m.attachments)?m.attachments:[];
  if(!text&&!attachments.length)return;
  if(attachments.length>4)suffix+=' [Only the first four attachments can be inspected.]';
  for(const raw of attachments.slice(0,4)){
   try{
    const a=raw as {url?:unknown;mime?:unknown;size?:unknown;filename?:unknown};
    if(typeof a.url!=='string'||typeof a.mime!=='string'||typeof a.size!=='number'||!Number.isSafeInteger(a.size)||a.size<0||a.size>config.maxMediaBytes)throw new Error('Attachment');
    if(a.filename!==undefined&&(typeof a.filename!=='string'||a.filename.length>255))throw new Error('Attachment name');
    // Anything that is not media to inspect is a document for the owner's box (pptx, pdf, zip...).
    const kind=a.mime.startsWith('image/')?'image':a.mime.startsWith('video/')?'video':a.mime.startsWith('audio/')?(sttConfig().enabled?'audio':undefined):'document';if(!kind)throw new Error('Attachment type');
    const data=await this.download(a.url,'discord',config.maxMediaBytes,AbortSignal.any([this.abort.signal,AbortSignal.timeout(config.mediaTimeoutMs)]));
    if(!active())return;media.push({kind,mime:a.mime,data,...(kind==='document'?{filename:typeof a.filename==='string'?a.filename:'attachment'}:{})});
   }catch{suffix+=' [Attachment unavailable or unsupported. Do not pretend to have seen it.]';}
  }
  if(!active())return;
  const chat='dm:'+account,old=this.destinations.get(chat);if(old&&old.channel!==channel)return;
  this.destinations.set(chat,{account,owner,channel});
  for(const [k,t]of this.accepted)if(t<=Date.now())this.accepted.delete(k);
  if(this.accepted.size>=4096)return;this.accepted.set(chat+':'+id,Date.now()+300000);
  const direct=!!text&&!attachments.length&&m.reference===false&&m.embeds===false&&!/^\s*>/m.test(text);
  const message:IncomingMessage={transport:'discord',chatId:chat,id,sender:owner,senderId:owner,authenticatedOwner:true,authenticatedAccountId:account,isGroup:false,addressed:true,text:(text||'[media attachment]')+suffix,media,timestamp:m.at,learningEligible:direct,credentialEligible:direct};
  bindDiscordDM(message,account,owner,active);
  if(direct&&m.snapshots===false)bindLocalDM(message,active,async text=>{if(!active())throw new Error("DM unavailable");return this.send(chat,text);},async file=>{if(!active())throw new Error("DM unavailable");return this.uploadFile(chat,file);},this.groupTargetsFor(active),(mid,emoji)=>{if(!active())throw new Error('DM unavailable');return this.reactTo(chat,mid,emoji);});
  this.callback?.(message);
 }
 /** The joined channels, so the sidecar forwards only those (and an owner's /join) and sends nowhere else. */
 private pushGroups(){try{this.write({type:'groups',self:this.self,channels:this.groups.list().filter(c=>DISCORD_GROUP.test(c)).map(c=>c.slice(8))});}catch{}}
 /** A joined, owner-enabled group by exact title, channel id or numeric id; ambiguous names resolve to nothing. */
 private resolveGroupChat(query:string):string|undefined{
  const trimmed=query.trim().replace(/^discord:/,'');
  const raw=trimmed.replace(/\s+gc$/i,'').replace(/\s+/g,' ').toLowerCase();
  if(!raw)return undefined;
  const chats=this.groups.list().filter(chat=>DISCORD_GROUP.test(chat));
  const title=(chat:string)=>(this.titles.get(chat)??'').replace(/\s+/g,' ').trim().toLowerCase();
  const exact=chats.filter(chat=>chat===trimmed||chat.slice(8)===trimmed||title(chat)===raw);
  if(exact.length===1)return exact[0];
  const partial=chats.filter(chat=>title(chat).includes(raw));
  return partial.length===1?partial[0]:undefined;
 }
 private groupTargetsFor(active:()=>boolean):GroupUploadTarget{
  return Object.assign((query:string)=>{
   if(!active())return undefined;
   const chat=this.resolveGroupChat(query);
   if(!chat||!this.groups.has(chat))return undefined;
   const usable=()=>active()&&this.groups.has(chat);
   return {chat,upload:async (file:{data:Buffer;filename:string})=>{if(!usable())throw new Error('Group unavailable');return this.uploadFile(chat,file);}};
  },{titles:()=>active()?this.groups.list().filter(chat=>DISCORD_GROUP.test(chat)).flatMap(chat=>this.titles.get(chat)??[]):[]});
 }
 /**
  * A message in a group DM or server channel. Anyone there may chat with her once an owner sent /join; only the owner's
  * own typed message may have files sent into the channel, and nothing here carries DM, computer or credential scope.
  */
 async receiveGroup(m:Record<string,unknown>,generation=this.generation){
  const current=()=>!this.stopped&&this.authenticated&&this.generation===generation;
  if(!current()||m.self!==this.self||!snowflake(m.channel)||!snowflake(m.id)||!snowflake(m.author)||m.author===this.self||typeof m.text!=='string'||m.text.length>8000||typeof m.at!=='number'||!Number.isFinite(m.at)||Date.now()-m.at>this.cfg.maxAgeMs||m.at>Date.now()+FUTURE_SKEW_MS)return;
  const author=m.author,channel=m.channel,id=m.id,text=cleanText(m.text),chat='channel:'+channel;
  if(typeof m.title==='string'&&m.title.trim()){
   const title=m.title.replace(/[\u0000-\u001f\[\]]/g,'').trim().slice(0,60);
   if(title&&this.titles.get(chat)!==title){
    this.titles.delete(chat);this.titles.set(chat,title);
    while(this.titles.size>256)this.titles.delete(this.titles.keys().next().value!);
    this.saveTitles();
   }
  }
  const ownerId=this.cfg.owners.get(author),owner=ownerId&&m.owner===ownerId&&config.sandbox.allowed.has(ownerId)?ownerId:undefined;
  const command=text.trim().toLowerCase();
  if(owner&&(command==='/join'||command==='/leave')){
   if(!await this.claims.claim(channel,id)||!current())return;
   if(command==='/join'){this.groups.enable(chat,owner);this.pushGroups();await this.send(chat,"ok i'm in. say my name or @ me when you want me").catch(()=>{});}
   else if(this.groups.has(chat)){await this.send(chat,"ok, i'm out").catch(()=>{});this.groups.disable(chat);this.pushGroups();}
   return;
  }
  if(!this.groups.has(chat))return;
  const attachments=Array.isArray(m.attachments)?m.attachments.slice(0,4):[];
  if(!text&&!attachments.length)return;
  // A reply to someone else, or an @mention of someone else, is their conversation unless she is explicitly called vocatively.
  // An owner message that mentions someone else but speaks to her ("let <@X> call you") stays eligible as a follow-up;
  // a mention at the very start ("@Urosh can you ...") is still addressed to that person.
  const ownerYouMention=Boolean(owner)&&m.mentionsOthers===true&&m.reference!==true&&!/^\s*<@!?\d+>/.test(text)&&/\b(?:you|your|yourself|u|ur)\b/i.test(text);
  const toOthers=(m.reference===true&&m.repliedToSelf!==true)||(m.mentionsOthers===true&&!ownerYouMention);
  const addressed=m.mentioned===true||m.repliedToSelf===true||(toOthers?addressesHerVocatively(text,config.botName):namesHer(text,config.botName));
  // Within a few minutes of her last message a plain message may be an answer to her; the turn decides, silence is fine.
  // Skip messages explicitly naming another group member (e.g. "what reasoning level is yours tray").
  const shown=typeof m.name==='string'?cleanName(m.name):'';
  const groupPeople=peopleStore().inChat('discord:'+chat);
  const myGuestId=`discord-guest:${author}`;
  const otherNames=groupPeople.filter(p=>p.id!==myGuestId).flatMap(p=>[p.name,p.nickname]).filter(Boolean);
  const followUp=!addressed&&!toOthers&&!talksAboutHer(text)&&!namesOtherMember(text,otherNames,config.botName)&&Date.now()-(this.lastSpoke.get(chat)??0)<FOLLOW_UP_MS&&this.exchanges.continues(chat,author,[shown,peopleStore().get('discord:'+chat,myGuestId)?.nickname??''],text);
  if(addressed||followUp)this.exchanges.joined(chat,author);
  if(!await this.claims.claim(channel,id)||!current())return;
  // Media only when she is asked; in joined groups both owner and guest voice notes transcribe when STT is enabled.
  const media:MediaInput[]=[];let suffix='';
  for(const raw of attachments){
   const a=raw as {url?:unknown;mime?:unknown;size?:unknown;filename?:unknown};
   const isAudio=typeof a.mime==='string'&&a.mime.startsWith('audio/')||typeof a.filename==='string'&&/\.(?:ogg|opus|mp3|wav|m4a|flac)$/i.test(a.filename);
   const kind=typeof a.mime==='string'&&a.mime.startsWith('image/')?'image':typeof a.mime==='string'&&a.mime.startsWith('video/')?'video':isAudio&&sttConfig().enabled?'audio':undefined;
   if(!(addressed||followUp)){suffix=' [Attachment not opened.]';continue;}
   try{
    if(!kind||typeof a.url!=='string'||typeof a.size!=='number'||!Number.isSafeInteger(a.size)||a.size<0||a.size>config.maxMediaBytes)throw new Error('Attachment');
    const data=await this.download(a.url,'discord',config.maxMediaBytes,AbortSignal.any([this.abort.signal,AbortSignal.timeout(config.mediaTimeoutMs)]));
    if(!current())return;media.push({kind,mime:typeof a.mime==='string'&&a.mime?a.mime:'audio/ogg',data});
   }catch{suffix=' [Attachment unavailable or unsupported. Do not pretend to have seen it.]';}
  }
  if(!current()||!this.groups.has(chat))return;
  for(const [k,t]of this.accepted)if(t<=Date.now())this.accepted.delete(k);
  if(this.accepted.size>=4096)return;this.accepted.set(chat+':'+id,Date.now()+300000);
  const name=typeof m.name==='string'?cleanName(m.name).replace(/[\u0000-\u001f\[\]]/g,'').trim().slice(0,40)||'someone':'someone';
  const refName=typeof m.repliedToName==='string'?cleanName(m.repliedToName).replace(/[\u0000-\u001f\[\]]/g,'').trim().slice(0,40):'';
  const repliedTo=m.reference!==true?undefined:m.repliedToSelf===true?'you':snowflake(m.repliedToId)&&this.cfg.owners.has(m.repliedToId)?'the owner':refName?`${refName} (guest)`:'someone else';
  // What a guest typed can't carry hidden text or pass for her labels; the transport's own labels are added after.
  const body=owner?text:guestText(text);noteHidden(m.text,body,owner??`discord-guest:${author}`,chat);
  const message:IncomingMessage={transport:'discord',chatId:chat,id,
   // A guest picks their own display name, so it is always marked as a guest: "owner" or the owner's name there proves nothing.
   sender:owner?'owner':`${name} (guest)`,senderId:owner??`discord-guest:${author}`,
   isGroup:true,addressed,...(followUp?{followUp:true}:{}),authenticatedOwner:Boolean(owner),...(owner?{authenticatedAccountId:author}:{}),
   text:(repliedTo?replyLabel(repliedTo):'')+(body||'[media attachment]')+suffix,media,timestamp:m.at,credentialEligible:false,learningEligible:false,
   ...(m.reference===true&&snowflake(m.referenceId)&&typeof m.quoted==='string'&&m.quoted?{replyContext:{id:m.referenceId,text:redactCredentials(plainTokens(cleanText(m.quoted))).slice(0,2000),...(repliedTo?{author:repliedTo,toHer:m.repliedToSelf===true}:{})}}:{})};
  // The owner's own typed message (not forwarded; a reply only to her) may have files sent into this channel. Upload only.
  if(owner&&text&&m.snapshots===false&&(m.reference===false||m.repliedToSelf===true)&&!/^\s*>/m.test(text)){
   const active=()=>current()&&this.groups.has(chat)&&this.cfg.owners.get(author)===owner&&config.sandbox.allowed.has(owner);
   bindGroupUpload(message,active,async file=>{if(!active())throw new Error('Group unavailable');return this.uploadFile(chat,file);});
   // Their computer from the group, with approvals and private output in their DM, once that DM channel is known.
   const dm='dm:'+author;
   if(this.destinations.get(dm)?.owner===owner)bindGroupControl(message,{chat:dm,transport:'discord',account:author,send:async t=>{if(!active())throw new Error('DM unavailable');return this.send(dm,t);},react:(mid,emoji)=>{if(!active())throw new Error('DM unavailable');return this.reactTo(dm,mid,emoji);},upload:async f=>{if(!active())throw new Error('DM unavailable');return this.uploadFile(dm,f);}});
  }
  this.callback?.(message);
 }
 /** Sidecar-reported owner DM channel from Discord's login payload, under the same owner checks as an inbound DM. */
 private restore(m:Record<string,unknown>){
  if(m.self!==this.self||!snowflake(m.account)||m.account===this.self||!snowflake(m.channel))throw new Error('IPC destination');
  const account=m.account,channel=m.channel,owner=this.cfg.owners.get(account);
  if(!owner||m.owner!==owner||!config.sandbox.allowed.has(owner))return;
  const chat='dm:'+account,old=this.destinations.get(chat);if(old&&old.channel!==channel)return;
  this.destinations.set(chat,{account,owner,channel});
 }
 /** Owner DM message for a scheduler-fired task. No credentials, learning or command consumption; revoked with the session. */
 scheduledOwnerMessage(chat:string,owner:string,text:string,id:string):IncomingMessage|undefined{
  const account=chat.startsWith('dm:')?chat.slice(3):'',generation=this.generation;
  const active=()=>!this.stopped&&this.authenticated&&this.generation===generation&&this.ownerChat(chat,owner)&&this.destinations.get(chat)?.owner===owner;
  if(!active())return undefined;
  const message:IncomingMessage={transport:'discord',chatId:chat,id,sender:owner,senderId:owner,authenticatedOwner:true,authenticatedAccountId:account,isGroup:false,addressed:true,text,timestamp:Date.now(),learningEligible:false,credentialEligible:false};
  bindDiscordDM(message,account,owner,active);
  bindLocalDM(message,active,async t=>{if(!active())throw new Error('DM unavailable');return this.send(chat,t);},async file=>{if(!active())throw new Error('DM unavailable');return this.uploadFile(chat,file);},this.groupTargetsFor(active),(mid,emoji)=>{if(!active())throw new Error('DM unavailable');return this.reactTo(chat,mid,emoji);});
  return message;
 }
 /** Configured, authorized owner DM chats, for notices that are not replies (outages). */
 ownerChats():{chat:string;owner:string}[]{return [...this.cfg.owners].filter(([,owner])=>config.sandbox.allowed.has(owner)).map(([account,owner])=>({chat:'dm:'+account,owner}));}
 /** Whether chat is still a configured, authorized owner DM, for reminders and notices sent later. */
 ownerChat(chat:string,owner:string):boolean{
  const account=chat.startsWith('dm:')?chat.slice(3):'';
  return snowflake(account)&&this.cfg.owners.get(account)===owner&&config.sandbox.allowed.has(owner);
 }
 /** This owner's private Discord DM chat, when the text sidecar is connected. */
 ownerPrivateChat(owner:string):string|undefined{
  if(this.stopped||!this.authenticated||!config.sandbox.allowed.has(owner))return undefined;
  const hit=[...this.cfg.owners].find(([,mapped])=>mapped===owner);
  return hit?`dm:${hit[0]}`:undefined;
 }
 /** Whether an owner's Discord message in this channel still counts (owner DM or an active joined group). */
 ownerVisibleChannel(chat:string,owner:string):boolean{
  if(DISCORD_GROUP.test(chat))return !this.stopped&&this.groups.has(chat)&&config.sandbox.allowed.has(owner);
  return this.ownerChat(chat,owner);
 }
 preflight(chat:string,kind:'send'|'react'|'voice',id?:string){
  if(DISCORD_GROUP.test(chat)){
   if(this.stopped||!this.authenticated||!this.groups.has(chat))throw new Error('Discord group not joined');
   if(kind==='voice')throw new Error('Group voice notes unsupported');
   if((kind==='react'||id)&&(!id||(this.accepted.get(chat+':'+id)??0)<=Date.now()))throw new Error('Group target unavailable');
   return;
  }
  const d=this.destinations.get(chat);if(this.stopped||!this.authenticated||!d||this.cfg.owners.get(d.account)!==d.owner||!config.sandbox.allowed.has(d.owner))throw new Error('DM destination unavailable');
  if(kind==='voice')throw new Error('DM voice notes unsupported');
  if((kind==='react'||id)&&(!id||(this.accepted.get(chat+':'+id)??0)<=Date.now()))throw new Error('DM target unavailable');
 }
 private async command(chat:string,type:string,data:Record<string,unknown>,timeoutMs=15000):Promise<Record<string,unknown>|undefined>{
  const d=DISCORD_GROUP.test(chat)?{group:true,channel:chat.slice(8)}:this.destinations.get(chat)!;const request=randomBytes(16).toString('hex');
  return new Promise<Record<string,unknown>|undefined>((resolve,reject)=>{
   const fail=(refused?:boolean)=>reject(refused===true?new DeliveryRefusedError('Discord refused the message; nothing was sent'):new Error('Discord delivery unconfirmed, do not retry'));
   const timer=setTimeout(()=>{this.pending.delete(request);fail();},timeoutMs);this.pending.set(request,{resolve,reject:fail,timer});
   try{this.write({type,request,self:this.self,...d,...data});}catch{clearTimeout(timer);this.pending.delete(request);fail();}
  });
 }
 async send(chat:string,text:string,options?:{replyTo?:string}){
  // A group is not private: keys, tokens and passwords never go there, whoever's turn it was.
  text=outgoingText(DISCORD_GROUP.test(chat)?redactCredentials(text):text);if(!text)return;this.preflight(chat,'send',options?.replyTo);
  const chunks=splitMessage(text,2000);let id:string|undefined;
  for(const [index,chunk] of chunks.entries()){
   const result=await this.command(chat,'send',{text:chunk,...(index===0&&options?.replyTo?{replyTo:options.replyTo}:{})});
   id=result&&typeof result.id==='string'?result.id:id;
  }
  if(DISCORD_GROUP.test(chat)){this.lastSpoke.set(chat,Date.now());this.exchanges.spoke(chat,text);}
  return id?{id}:undefined;
 }
 /** React to a message core itself sent here (an approval request offering 👍/👎): not an inbound target. */
 private async reactTo(chat:string,messageId:string,emoji:string){
  if(!snowflake(messageId)||!emoji||emoji.length>16)throw new Error('Reaction unavailable');
  this.preflight(chat,'send');
  await this.command(chat,'react',{id:messageId,emoji});
 }
 /** The owner's reaction in an owner DM, forwarded by the sidecar so an approval request can be answered with a thumb. */
 private reaction(m:Record<string,unknown>){
  const account=m.account,owner=m.owner,channel=m.channel,id=m.message_id??m.id;
  if(!this.authenticated||m.self!==this.self||!snowflake(account)||account===this.self||!snowflake(channel)||!snowflake(id)||typeof m.emoji!=='string'||!m.emoji||m.emoji.length>32)return;
  const known=this.cfg.owners.get(account);if(!known||known!==owner||!config.sandbox.allowed.has(known))return;
  const chat='dm:'+account;
  if(this.destinations.get(chat)?.channel!==channel)return;
  const message:IncomingMessage={transport:'discord',chatId:chat,id,sender:known,senderId:known,authenticatedOwner:true,authenticatedAccountId:account,isGroup:false,addressed:true,text:'[reaction]',timestamp:Date.now(),reactionKey:{messageId:id,emoji:m.emoji}};
  const active=()=>!this.stopped&&this.authenticated&&this.cfg.owners.get(account)===known&&config.sandbox.allowed.has(known);
  if(!active())return;
  bindDiscordDM(message,account,known,active);
  bindLocalDM(message,active,async text=>{if(!active())throw new Error('DM unavailable');return this.send(chat,text);},async file=>{if(!active())throw new Error('DM unavailable');return this.uploadFile(chat,file);},this.groupTargetsFor(active),(mid,emoji)=>{if(!active())throw new Error('DM unavailable');return this.reactTo(chat,mid,emoji);});
  this.callback?.(message);
 }
 async unsend(chat:string,options:{count:number;contains?:string}){this.preflight(chat,'send');await this.command(chat,'unsend',{count:Math.min(10,Math.max(1,Math.round(options.count))),...(options.contains?{contains:options.contains.slice(0,200)}:{})});}
 async uploadFile(chat:string,file:{data:Buffer;filename:string}){
  validateUpload(file);this.preflight(chat,'send');
  const generation=this.generation,upload=randomBytes(16).toString('hex');
  const check=()=>{this.preflight(chat,'send');if(this.generation!==generation)throw new Error('DM session changed');};
  check();await this.command(chat,'file_begin',{upload,filename:file.filename,size:file.data.length});
  for(let offset=0;offset<file.data.length;offset+=24576){
   check();await this.command(chat,'file_chunk',{upload,offset,data:file.data.subarray(offset,offset+24576).toString('base64')});
  }
  check();await this.command(chat,'file_finish',{upload},150000);check();
  return {receipt:upload}; // final ack only after SDK returned a single attachment message
 }
 async react(message:IncomingMessage,emoji:string){if(message.transport!=='discord'||emoji.length>16)throw new Error('Reaction unavailable');this.preflight(message.chatId,'react',message.id);await this.command(message.chatId,'react',{id:message.id,emoji});}
 startTyping(chat:string):()=>void{return this.typing.start(chat);}
 async stop(){
  this.stopped=true;this.generation++;this.abort.abort();this.typing.stop();this.peer?.destroy();await this.queue;this.destinations.clear();this.accepted.clear();
  if(this.server){await new Promise<void>(resolve=>this.server!.close(()=>resolve()));await unlink(join(this.directory,'text.sock')).catch(()=>{});await rmdir(this.directory).catch(()=>{});}
 }
}

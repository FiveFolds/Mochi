import {historyProvenance,boundedOwnerMessages,stableOwnerWindow,ownerHistoryLimit,ownerHistoryBytes,type HistoryProvenance} from './owner-history.js';
import { DurableBuffer } from './storage-buffer.js';
import { embedText, embeddingConfig, validatedVector, cosine, EmbeddingUnavailable, type StoredEmbedding } from './embeddings.js';
import { config } from './config.js';
import { randomUUID } from 'node:crypto';
import {historyRepository,type HistoryLine,type HistorySelection,type HistoryRow} from './history-storage.js';
import type {SessionsStore} from './sessions.js';
import {sqlite} from './sqlite.js';
import { captureCredentials, redactStoredCredentials as redactCredentials } from './credentials.js';
import {isStorageUnavailable} from './storage.js';
import {hash,namespace} from './keys.js';
export interface StoredMessage {provenance?:HistoryProvenance;voiceCall?:string;voiceCoverage?:string;voiceStartMs?:number;voiceEndMs?:number;sourceChat?:string;role:'user'|'assistant';sender?:string;senderId?:string;id?:string;credentialEligible?:boolean;text:string;at:number;}
export interface RecalledExchange {chat:string;score:number;messages:StoredMessage[];}
export interface RecallOptions {query:string;currentChat:string;owner?:string;isGroup:boolean;excludeIds?:ReadonlySet<string>;excludeTexts?:ReadonlySet<string>;days?:number;limit?:number;minScore?:number;}
export interface HistoryQuery {query?:string;limit?:number;order?:'earliest'|'latest';role?:'user'|'assistant'|'all';afterId?:string;beforeId?:string;from?:number;to?:number;exact?:boolean;session?:string;count?:boolean;context?:boolean;}
type CachedVec={id?:string;chat:string;role:'user'|'assistant';sender?:string;senderId?:string;owner:string;text:string;at:number;sequence:number;vec:Float32Array;};
import {contextOwner} from './owner-context.js';
import {chatKey,type IncomingMessage} from './types.js';
type Row=HistoryRow;
/** A WhatsApp group, a Discord channel or group DM, or a Telegram group, by its chat key. */
export const isGroupChat=(chat:string)=>chat.endsWith('@g.us')||chat.startsWith('discord:channel:')||chat.startsWith('telegram:-');
const clean=(m:StoredMessage):StoredMessage=>{captureCredentials(m.text);return {...m,text:redactCredentials(m.text),credentialEligible:false};};
const message=(r:Row):StoredMessage=>{const {_id,ns,chat,owner,sequence,embedding,session,...m}=r;return clean({...m,sourceChat:chat});};
/** Exactly one active store owns each DATA_DIR journal. Stop it before constructing its recovery replacement. */
export class HistoryStore {
 private readonly repository=historyRepository(); private readonly ns:string; private readonly buffer:DurableBuffer<Row>;private recent=new Map<string,StoredMessage[]>();private sequence=0;
 constructor(private readonly dir:string,private readonly limit:number,private readonly sessions?:SessionsStore){sqlite();this.ns=namespace(dir);this.buffer=new DurableBuffer<Row>(dir,undefined,'history-pending-sqlite.json');this.sequence=this.buffer.pending().reduce((max,r)=>Math.max(max,r.sequence),0);}
 /** A session is scoped like the history it partitions: the authenticated owner across channels, else the chat. */
 private scopeOf(m:IncomingMessage):string{const owner=contextOwner(m);return owner?'owner:'+owner:chatKey(m);}
 private async activeSession(scope:string):Promise<string>{return (await this.sessions?.active(scope))??'';}
 /** Active session id for this message's scope. The empty string is the conversation held before the first /new. */
 async sessionFor(incoming:IncomingMessage):Promise<string>{return this.activeSession(this.scopeOf(incoming));}
 private cacheKey(key:string,session:string):string{return session+'\u0000'+key;}
 async recover():Promise<void>{await this.ready();await this.buffer.flush(async doc=>{
  const config=embeddingConfig();
  const embedding=await embedText(doc.text,config,doc.provenance?.owner);
  // The row and its vector commit together in one insert-only storage record.
  const stored=await this.repository.commit({...doc,embedding});
  if(!stored||stored.ns!==doc.ns||stored.chat!==doc.chat||stored.owner!==doc.owner||stored.text!==doc.text||stored.role!==doc.role||stored.id!==doc.id)throw new Error('History idempotency conflict');
  validatedVector(stored.embedding,stored.text,config);
 });}
 private snapshot(key:string,session:string):StoredMessage[]{const pending=this.buffer.pending().filter(r=>r.chat===key&&r.ns===this.ns&&(r.session??'')===session).map(message);return [...(this.recent.get(this.cacheKey(key,session))??[]),...pending].slice(-this.limit);}
 // No history migration or backfill. Existing unvectorized history requires the approved beta-only wipe.
 async ready():Promise<void>{await this.repository.ready();}
 async get(key:string):Promise<StoredMessage[]>{
  const session=await this.activeSession(key);
  // An embedding outage only delays saving pending rows: the committed rows are still readable, so keep the chat's context.
  try{await this.recover();}catch(error){if(isStorageUnavailable(error))return this.snapshot(key,session);if(!(error instanceof EmbeddingUnavailable))throw error;}
  try{const rows=(await this.repository.select({ns:this.ns,chat:key,session},'newest',this.limit)).reverse().map(message);this.recent.set(this.cacheKey(key,session),rows);while(this.recent.size>64)this.recent.delete(this.recent.keys().next().value!);
   const pending=this.buffer.pending().filter(r=>r.chat===key&&r.ns===this.ns&&(r.session??'')===session).map(message);return [...rows,...pending].slice(-this.limit);
  }catch(error){if(!isStorageUnavailable(error))throw error;return this.snapshot(key,session);}
 }
 async add(key:string,m:StoredMessage,incoming?:IncomingMessage,captured?:HistoryProvenance):Promise<void>{const provenance=incoming&&chatKey(incoming)===key?historyProvenance(incoming):captured?.version===1&&captured.chat===key&&captured.owner===m.senderId&&captured.channel===key.split(':')[0]?captured:undefined;m={...m,provenance};// A verified owner message without an incoming one (reminders, her own check-ins) belongs to that owner's session, like the rest of their conversation.
 const scope=incoming&&chatKey(incoming)===key?this.scopeOf(incoming):provenance?'owner:'+provenance.owner:key;const session=await this.activeSession(scope);const owner=provenance?.owner??m.senderId??(key.startsWith('telegram:')&&!key.startsWith('telegram:-')?key.slice(9):'');const sessionTitle=m.role==='user'?redactCredentials(m.text):undefined;const doc:Row={...clean(m),session,_id:(m.role==='user'||m.voiceCall)&&m.id?hash(JSON.stringify([this.ns,key,owner,m.role,m.id])):randomUUID(),ns:this.ns,chat:key,owner,sequence:this.sequence=Math.max(this.sequence+1,Date.now()*1000)};this.buffer.append(doc);if(this.sessions)void this.sessions.touch(scope,session,m.at,sessionTitle).catch(()=>{});try{await this.recover();}catch(error){if(!isStorageUnavailable(error)&&!(error instanceof EmbeddingUnavailable))throw error;/* Accepted only after durable journal fsync; background recovery retries, so an embedding outage never costs a reply. */}}
 async ownerLookup(incoming:IncomingMessage,options:HistoryQuery={}) {
  const owner=contextOwner(incoming);if(!owner)throw new Error("Authenticated private owner context required");
  return this.lookup(chatKey(incoming),owner,options,true);
 }
 async ownerRecent(incoming:IncomingMessage):Promise<StoredMessage[]> {
  // Fetch the configured history budget (at least the stable window's maximum) before windowing: a hard 20 here
  // dropped the oldest fetched message every turn and moved the prompt-cache boundary with it.
  const limit=Math.max(ownerHistoryLimit*2,this.limit);
  const result=await this.ownerLookup(incoming,{limit,role:"all",session:await this.sessionFor(incoming),count:false,context:false});return stableOwnerWindow(result.messages,ownerHistoryLimit,limit).reverse();
 }
 async lookup(key:string,owner:string,options:HistoryQuery={},shared=false){
  try{return await this.lookupOnline(key,owner,options,shared);}catch(error){
   if(!isStorageUnavailable(error)&&!(error instanceof EmbeddingUnavailable))throw error;
   return {messages:[] as (StoredMessage&{timestamp:string})[],context:[] as (StoredMessage&{timestamp:string;matched:boolean})[],matched:0,missingAnchor:false,earliestAvailable:null,latestAvailable:null,degraded:true,retrieval:'unavailable',coverage:'History search is unavailable; no lexical, cached, journal or bounded-window fallback. Do not infer absence.'};
  }
 }
 private async lookupOnline(key:string,owner:string,options:HistoryQuery={},shared=false){
  if(options.query&&options.exact)throw new Error('Exact lexical search is unsupported; query search uses embeddings only');
  await this.recover();const repo=this.repository;const scope:HistorySelection={ns:this.ns,...(shared?{verified:true}:{chat:key}),owner,...(options.session===undefined?{}:{session:options.session})};
  const earliest=(await repo.select(scope,'oldest',1))[0],latest=(await repo.select(scope,'newest',1))[0];
  const base:HistorySelection={...scope};let missingAnchor=false;
  for(const [id,after]of [[options.afterId,true],[options.beforeId,false]] as const)if(id){
   const anchor=(await repo.select({...scope,id},'oldest',1))[0];
   if(!anchor){missingAnchor=true;continue;}base[after?'after':'before']={at:anchor.at,sequence:anchor.sequence};
  }
  if(options.role&&options.role!=='all')base.role=options.role;
  if(options.from!==undefined)base.from=options.from;if(options.to!==undefined)base.to=options.to;
  const direction=options.order==='earliest'?1:-1;
  const limit=Math.min(Math.max(1,this.limit),Math.max(1,options.limit??8));
  let matched=0,selected:Row[]=[],retrieval=options.query?'semantic':'chronological';
  let semanticCoverage:unknown;
  if(options.query&&!missingAnchor){
   const config=embeddingConfig(),q=await embedText(options.query,config,owner),ranked:{row:Row;score:number}[]=[];
   // Immutable rows, server-enforced scope, stable ordering and a fixed sequence high-water mark.
   // Saves concurrent with this cursor may appear on the next query; this is not a transactional snapshot.
   const high=(await repo.select(base,'sequenceDesc',1))[0];let scanned=0;
   const cursor=repo.scan({...base,highWater:high?.sequence??0});
   for await(const row of cursor){
    const score=cosine(q.vector,validatedVector(row.embedding,row.text,config));scanned++;
    if(score<config.minScore)continue;matched++;ranked.push({row,score});
    ranked.sort((a,b)=>b.score-a.score||a.row.sequence-b.row.sequence||a.row._id.localeCompare(b.row._id));if(ranked.length>limit)ranked.pop();
   }
   selected=ranked.map(hit=>hit.row);
   if(options.order)selected.sort((a,b)=>direction*(a.at-b.at||a.sequence-b.sequence||a._id.localeCompare(b._id)));
   semanticCoverage={scanned,scope:shared?'All retained verified rows in authenticated canonical owner namespace; no candidate cap':'All retained eligible rows in authenticated transport/chat/owner scope; no candidate cap',highWaterSequence:high?.sequence??0};
  }else if(!missingAnchor){
   matched=options.count===false?0:await repo.count(base);selected=await repo.select(base,direction===1?'oldest':'newest',limit);
  }

  const contextCount=options.context===false?0:config.historyContextMessages;
  const contextRows=new Map<string,Row>();
  for(const hit of selected){contextRows.set(hit._id,hit);if(contextCount){
   const before=await repo.select({...scope,before:{at:hit.at,sequence:hit.sequence}},'newest',contextCount);
   const after=await repo.select({...scope,after:{at:hit.at,sequence:hit.sequence}},'oldest',contextCount);
   for(const row of [...before,...after])contextRows.set(row._id,row);
  }}
  const hitIds=new Set(selected.map(row=>row._id));const timestamp=(row:Row)=>({...message(row),timestamp:new Date(row.at).toISOString()});
  const context=[...contextRows.values()].sort((a,b)=>a.at-b.at||a.sequence-b.sequence).map(row=>({...timestamp(row),matched:hitIds.has(row._id)}));
  const ownerBound=limit,ownerBytes=limit>ownerHistoryLimit?ownerHistoryBytes*2:ownerHistoryBytes;
  return {messages:shared?boundedOwnerMessages(selected.map(timestamp),ownerBound,ownerBytes):selected.map(timestamp),context:shared?boundedOwnerMessages(context,ownerBound,ownerBytes):context,matched,retrieval,semanticCoverage,degraded:false,missingAnchor,earliestAvailable:earliest?.at??null,latestAvailable:latest?.at??null,coverage:'Retained messages only. Legacy recent-window caps may have discarded older messages. Earliest available is not proof of first-ever. Text is exact except credential redaction; never infer missing messages.'};
 }
 /** The owner's own verified messages across their chats since `from`, oldest first; for the owner profile only. */
 async ownerMessages(owner:string,from:number,limit=600):Promise<{text:string;at:number;chat:string}[]>{await this.ready();return (await this.repository.select({ns:this.ns,owner,role:'user',verified:true,from},'newest',limit)).reverse().map(r=>({text:redactCredentials(r.text),at:r.at,chat:r.chat}));}
 /** Every recent message the owner sent, including group messages (which carry no verified provenance). */
 async ownerSentSince(owner:string,from:number,limit=500):Promise<{chat:string;at:number}[]>{await this.ready();return (await this.repository.select({ns:this.ns,owner,role:'user',from},'newest',limit)).filter(r=>r.senderId===owner).map(r=>({chat:r.chat,at:r.at}));}
 /** Both sides of the owner's conversation since `from`, oldest first: owner rows only with verified provenance, never a WhatsApp or Discord group; for her self-review. */
 async ownerConversation(owner:string,from:number,limit=200):Promise<StoredMessage[]>{await this.ready();return (await this.repository.select({ns:this.ns,owner,from},'newest',limit)).filter(r=>!r.chat.endsWith('@g.us')&&!r.chat.startsWith('discord:channel:')&&(r.role==='assistant'||r.provenance?.owner===owner)).reverse().map(r=>({role:r.role,text:redactCredentials(r.text),at:r.at}));}
 /**
  * What the owner typed in their other group chats lately and what she answered them there, oldest first: her memory of
  * those chats when the owner talks to her somewhere else. Other people's messages are never included. Owner DMs are
  * already one shared conversation (ownerRecent), so only groups are read here.
  */
 private elsewhere=new Map<string,{at:number;rows:StoredMessage[]}>();
 private vecCache=new Map<string,{profile:string;lastAt:number;items:CachedVec[]}>();
 async ownerGroupsElsewhere(owner:string,except:string,from:number,limit=14):Promise<StoredMessage[]>{
  const key=owner+'\u0000'+except,hit=this.elsewhere.get(key);
  if(hit&&Date.now()-hit.at<45000)return hit.rows;
  let rows:StoredMessage[]=[];
  try{
   await this.ready();
   const raw=(await this.repository.select({ns:this.ns,owner,from},'newest',600))
    .filter(r=>r.chat!==except&&isGroupChat(r.chat)&&(r.role==='assistant'||r.senderId===owner)&&!r.text.startsWith('['));
   // Drop 1-word filler/emoji noise so one noisy chat doesn't drown out real conversations in other groups.
   const substantive=raw.filter(r=>{
    const t=r.text.replace(/^(?:\s*\[[^\]\n]{0,80}\]\s*)+/,'').trim();
    return t.split(/\s+/).filter(Boolean).length>=2||/\?/.test(t);
   });
   const pool=substantive.length>=Math.min(limit,3)?substantive:raw;
   // Spread across active groups round-robin (newest first per group) so one busy group never wipes out another.
   const byChat=new Map<string,Row[]>();
   for(const r of pool){const list=byChat.get(r.chat)??[];list.push(r);byChat.set(r.chat,list);}
   const picked:Row[]=[],queues=[...byChat.values()];
   for(let i=0;picked.length<limit;i++){
    let added=false;
    for(const q of queues){if(i<q.length&&picked.length<limit){picked.push(q[i]!);added=true;}}
    if(!added)break;
   }
   rows=picked.sort((a,b)=>a.at-b.at||a.sequence-b.sequence).map(r=>({role:r.role,text:redactCredentials(r.text).slice(0,240),at:r.at,sourceChat:r.chat}));
  }
  catch(error){if(!isStorageUnavailable(error))throw error;}
  this.elsewhere.set(key,{at:Date.now(),rows});while(this.elsewhere.size>32)this.elsewhere.delete(this.elsewhere.keys().next().value!);
  return rows;
 }
 /**
  * Fast automatic semantic recall over stored SQLite embeddings, with strict privacy boundaries:
  * - Guest in a group (`!owner`): ONLY older messages in `currentChat`.
  * - Owner in a group (`isGroup && owner`): older messages in `currentChat` + owner's own lines & her replies in OTHER groups (never DMs, never guests from other groups).
  * - Owner in a DM (`!isGroup && owner`): owner's own lines & her replies across ALL chats (DMs + groups, never guests).
  * Fail-open: returns [] on any embedding/storage error so chat latency and reliability are never harmed.
  */
 async recallRelevant(opts:RecallOptions):Promise<RecalledExchange[]>{
  const query=opts.query.trim();
  if(query.length<4)return [];
  try{
   await this.ready();
   const cfg=embeddingConfig();
   const qEmb=await embedText(query,cfg,opts.owner);
   const qVec=validatedVector(qEmb,query,cfg);
   const days=opts.days??14,limit=Math.min(5,Math.max(1,opts.limit??3)),minScore=opts.minScore??0.48;
   const cutoff=Date.now()-days*86400000;
   const toCached=(r:Row):CachedVec|undefined=>{
    if(!r.text||r.text.startsWith('['))return undefined;
    const e=r.embedding;
    if(!e||e.profile!==cfg.profile||e.model!==cfg.model||e.dimensions!==cfg.dimensions||!Array.isArray(e.vector)||e.vector.length!==cfg.dimensions)return undefined;
    return {id:r.id,chat:r.chat,role:r.role,sender:r.sender,senderId:r.senderId,owner:r.owner,text:redactCredentials(r.text),at:r.at,sequence:r.sequence,vec:Float32Array.from(e.vector)};
   };
   const loadScope=async(cacheKey:string,sel:HistorySelection,cap:number):Promise<CachedVec[]>=>{
    const existing=this.vecCache.get(cacheKey);
    if(existing&&existing.profile===cfg.profile){
     const fresh=await this.repository.select({...sel,from:existing.lastAt+1},'newest',200);
     if(fresh.length){
      const seen=new Set(existing.items.map(x=>`${x.chat}\0${x.sequence}`));
      for(const r of fresh.reverse()){
       const c=toCached(r);
       if(c&&!seen.has(`${c.chat}\0${c.sequence}`)){existing.items.push(c);seen.add(`${c.chat}\0${c.sequence}`);}
       if(r.at>existing.lastAt)existing.lastAt=r.at;
      }
      if(existing.items.length>cap)existing.items=existing.items.slice(-cap);
     }
     return existing.items.filter(x=>x.at>=cutoff);
    }
    const rows=await this.repository.select({...sel,from:cutoff},'newest',cap);
    const items=rows.reverse().map(toCached).filter((x):x is CachedVec=>Boolean(x));
    const lastAt=rows.reduce((m,r)=>Math.max(m,r.at),cutoff);
    this.vecCache.delete(cacheKey);
    this.vecCache.set(cacheKey,{profile:cfg.profile,lastAt,items});
    while(this.vecCache.size>16)this.vecCache.delete(this.vecCache.keys().next().value!);
    return items;
   };
   const candidates:CachedVec[]=[];
   const seenKey=new Set<string>();
   const addCandidate=(c:CachedVec)=>{
    const k=`${c.chat}\0${c.sequence}`;
    if(seenKey.has(k))return;
    seenKey.add(k);candidates.push(c);
   };
   // 1. Current chat older history (guests only get this; owners in groups also get this).
   if(opts.isGroup){
    for(const c of await loadScope(`chat:${opts.currentChat}`,{ns:this.ns,chat:opts.currentChat},1200))addCandidate(c);
   }
   // 2. Owner's cross-chat memory (groups-only when replying in a group; all chats when in DM).
   if(opts.owner){
    for(const c of await loadScope(`owner:${opts.owner}`,{ns:this.ns,owner:opts.owner},1500)){
     if(c.role==='user'&&c.senderId!==opts.owner)continue;
     if(opts.isGroup&&!isGroupChat(c.chat))continue;
     addCandidate(c);
    }
   }
   const isVisible=(c:CachedVec)=>Boolean((c.id&&opts.excludeIds?.has(c.id))||opts.excludeTexts?.has(`${c.chat}\0${c.at}\0${c.text}`));
   const scored:{item:CachedVec;score:number}[]=[];
   for(const item of candidates){
    if(isVisible(item))continue;
    if(item.text.trim().length<4)continue;
    let dot=0;
    for(let i=0;i<qVec.length;i++)dot+=qVec[i]!*item.vec[i]!;
    if(dot>=minScore)scored.push({item,score:dot});
   }
   if(!scored.length)return [];
   scored.sort((a,b)=>b.score-a.score||b.item.at-a.item.at);
   // Deduplicate hits within 3 minutes in the same chat so each exchange appears once, then pull +-1 adjacent reply context.
   const chosen:{item:CachedVec;score:number}[]=[];
   for(const hit of scored){
    if(chosen.some(p=>p.item.chat===hit.item.chat&&Math.abs(p.item.at-hit.item.at)<3*60000))continue;
    chosen.push(hit);
    if(chosen.length>=limit)break;
   }
   // Build per-chat sorted index from candidates to attach immediate adjacent replies (+-3 min) without extra DB reads!
   const byChat=new Map<string,CachedVec[]>();
   for(const c of candidates){const list=byChat.get(c.chat)??[];list.push(c);byChat.set(c.chat,list);}
   for(const list of byChat.values())list.sort((a,b)=>a.at-b.at||a.sequence-b.sequence);
   const out:RecalledExchange[]=[];
   for(const {item,score} of chosen){
    const list=byChat.get(item.chat)??[item];
    const idx=list.findIndex(x=>x.sequence===item.sequence&&x.at===item.at);
    const slice=idx>=0?list.slice(Math.max(0,idx-1),Math.min(list.length,idx+3)):[item];
    const exchange=slice
     .filter(x=>Math.abs(x.at-item.at)<=3*60000)
     .map(x=>({role:x.role,sender:x.sender,senderId:x.senderId,id:x.id,text:x.text.slice(0,240),at:x.at,sourceChat:x.chat}));
    if(exchange.length)out.push({chat:item.chat,score,messages:exchange});
   }
   return out.sort((a,b)=>(a.messages[0]?.at??0)-(b.messages[0]?.at??0));
  }catch{return [];}
 }
 /** The chats the owner and she have talked in lately, newest first, each with who else spoke there and its last line. */
 async ownerChats(owner:string,from:number,limit=16):Promise<{chat:string;lastAt:number;people:string[];last:string}[]>{
  try{
   await this.ready();
   const mine=await this.repository.select({ns:this.ns,owner,from},'newest',800);
   const seen=new Map<string,number>();for(const r of mine)if(!seen.has(r.chat))seen.set(r.chat,r.at);
   const out:{chat:string;lastAt:number;people:string[];last:string}[]=[];
   for(const [chat,lastAt] of [...seen].slice(0,limit)){
    const rows=await this.repository.select({ns:this.ns,chat,from},'newest',30);
    const people=[...new Set(rows.filter(r=>r.role==='user'&&r.senderId!==owner&&r.sender).map(r=>String(r.sender).replace(/\s*\(guest\)$/,'')))].slice(0,6);
    const lastRow=rows.find(r=>!r.text.startsWith('['));
    out.push({chat,lastAt,people,last:lastRow?`${lastRow.role==='assistant'?'you':lastRow.senderId===owner?'the owner':String(lastRow.sender??'someone').replace(/\s*\(guest\)$/,'')}: ${redactCredentials(lastRow.text).replace(/\s+/g,' ').slice(0,90)}`:''});
   }
   return out;
  }catch(error){if(!isStorageUnavailable(error))throw error;return [];}
 }
 /** GIF and picture links the owner posted in any of their chats lately, newest last: "send the one i sent in the other chat". */
 async ownerPostedLinks(owner:string,from:number,pick:(text:string)=>string[],groupsOnly:boolean,limit=8):Promise<{link:string;at:number;said:string}[]>{
  try{await this.ready();const rows=await this.repository.select({ns:this.ns,owner,role:'user',from},'newest',600);
   const out:{link:string;at:number;said:string}[]=[],seen=new Set<string>();
   // From a group, never a link he posted in a private chat ("no DM to group").
   for(const r of rows){if(r.senderId!==owner||groupsOnly&&!isGroupChat(r.chat))continue;for(const link of pick(r.text)){if(seen.has(link))continue;seen.add(link);out.push({link,at:r.at,said:redactCredentials(r.text.replace(link,'').replace(/^\[replying[^\]]*\]\s*/,'').replace(/\s+/g,' ').trim()).slice(0,80)});if(out.length>=limit)return out.reverse();}}
   return out.reverse();
  }catch(error){if(!isStorageUnavailable(error))throw error;return [];}
 }
 /** One chat's newest lines since `from`, oldest first, without embeddings: her read on the people there is built from these. */
 async chatLines(chat:string,from:number,limit=600):Promise<HistoryLine[]>{await this.ready();return this.repository.lines({ns:this.ns,chat,from},limit);}
 /** Her own newest lines in every chat since `from`, oldest first: what she has said about herself is built from these. */
 /** People's newest lines in every chat since `from`, oldest first: how they show surprise, hype and laughter is learned from these. */
 async peopleLines(from:number,limit=6000):Promise<HistoryLine[]>{await this.ready();return this.repository.lines({ns:this.ns,role:'user',from},limit);}
 async herLines(from:number,limit=400):Promise<HistoryLine[]>{await this.ready();return this.repository.lines({ns:this.ns,role:'assistant',from},limit);}
 async countSince(chat:string,from:number):Promise<number>{await this.ready();return this.repository.count({ns:this.ns,chat,from});}
 async search(key:string,owner:string,query:string,limit=8):Promise<StoredMessage[]>{return (await this.lookup(key,owner,{query,limit})).messages;}
}

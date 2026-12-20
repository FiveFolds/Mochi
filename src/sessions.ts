import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {z} from 'zod';
import {scopeRepository} from './scope-storage.js';
import {hash,namespace} from './keys.js';
import {config} from './config.js';
import {redactStoredCredentials} from './credentials.js';

const sessionSchema=z.object({id:z.string().max(64),title:z.string().max(80),createdAt:z.number().int().nonnegative(),lastAt:z.number().int().nonnegative(),count:z.number().int().nonnegative()}).strict();
const stateSchema=z.object({active:z.string().max(64),sessions:z.array(sessionSchema).max(20)}).strict();
export type Session=z.infer<typeof sessionSchema>;
type State=z.infer<typeof stateSchema>;
interface Row{_id:string;ns:string;scope:string;envelope:{current:{revision:string;data:State}}}
const empty=():State=>({active:'',sessions:[]});
/** Titles are derived from message text, so they cross the same credential-redaction boundary as history. */
const cleanTitle=(raw:string,max:number)=>redactStoredCredentials(raw).replace(/\s+/g,' ').trim().slice(0,max);

/**
 * Owner/chat-scoped index of conversation sessions, stored in the existing `lessons` table under its own
 * namespace (same envelope pattern as habits), so no storage schema change is needed. `active` is the session
 * new messages belong to; the empty string is the conversation held before the first /new.
 */
export class SessionsStore {
 private repo=scopeRepository<Row>('lessons');private ns:string;
 constructor(dir:string){this.ns=namespace(dir);}
 private id(scope:string){return this.ns+':'+hash(scope);}
 private async read(scope:string):Promise<State>{const r=await this.repo.get(this.id(scope));return r?stateSchema.parse(r.envelope.current.data):empty();}
 private async mutate<T>(scope:string,fn:(s:State)=>T):Promise<T>{
  const id=this.id(scope);await this.repo.initialize({_id:id,ns:this.ns,scope:hash(scope),envelope:{current:{revision:randomUUID(),data:empty()}}});
  for(let i=0;i<20;i++){
   const row=await this.repo.get(id);if(!row)throw new Error('Session state unavailable');const data=stateSchema.parse(row.envelope.current.data);const result=fn(data);stateSchema.parse(data);
   if(await this.repo.replace(id,row.envelope.current.revision,{...row,envelope:{current:{revision:randomUUID(),data}}}))return result;
  }throw new Error('Session contention');
 }
 /** Empty string when no session has ever been started for this scope. */
 async active(scope:string):Promise<string>{return (await this.read(scope)).active;}
 async list(scope:string):Promise<Session[]>{return structuredClone((await this.read(scope)).sessions);}
 async start(scope:string,at:number,title:string=''):Promise<string>{
  return this.mutate(scope,s=>{
   const id=randomUUID().slice(0,12);
   s.sessions=[{id,title:cleanTitle(title||'',80),createdAt:at,lastAt:at,count:0},...s.sessions].slice(0,20);
   s.active=id;
   return id;
  });
 }
 async delete(scope:string,id:string):Promise<boolean>{
  return this.mutate(scope,s=>{
   const idx=s.sessions.findIndex(x=>x.id===id);
   if(idx===-1)return false;
   s.sessions.splice(idx,1);
   if(s.active===id){s.active=s.sessions[0]?.id??'';}
   return true;
  });
 }
 async rename(scope:string,id:string,title:string):Promise<boolean>{
  return this.mutate(scope,s=>{const x=s.sessions.find(x=>x.id===id);if(!x)return false;x.title=cleanTitle(title,80);return true;});
 }
 /** Create a session without making it active (used by dashboard import). */
 async add(scope:string,at:number,title:string,count:number):Promise<string>{
  return this.mutate(scope,s=>{
   const id=randomUUID().slice(0,12);
   s.sessions=[{id,title:cleanTitle(title,80),createdAt:at,lastAt:at,count},...s.sessions].slice(0,20);
   return id;
  });
 }
 async switch(scope:string,id:string):Promise<boolean>{
  return this.mutate(scope,s=>{if(id!==''&&!s.sessions.some(x=>x.id===id))return false;s.active=id;return true;});
 }
 /** Record that a message landed in `id`, creating the entry (so the pre-/new conversation is resumable). */
 async touch(scope:string,id:string,at:number,title?:string):Promise<void>{
  await this.mutate(scope,s=>{
   let x=s.sessions.find(x=>x.id===id);
   if(!x){x={id,title:'',createdAt:at,lastAt:at,count:0};s.sessions=[x,...s.sessions].slice(0,20);}
   x.count++;if(at>x.lastAt)x.lastAt=at;
   if(!x.title&&title)x.title=cleanTitle(title,60);
  });
 }
}

export const sessions=new SessionsStore(join(config.dataDir,'sessions'));

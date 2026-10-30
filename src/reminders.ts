import type {Routine} from './routines.js';
import {reminderRepository} from './reminder-storage.js';
import {storageBackend,sqlite} from './sqlite.js';
import {randomUUID} from 'node:crypto';
import { preventCredentialStorage } from './credentials.js';
import Database from 'better-sqlite3';
import { existsSync, lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { errorType, logger } from './logger.js';
import { collection,hash,namespace,migrate,nextSequence } from './mongo.js';
export interface Reminder {id:number;transport:string;chat:string;owner:string;text:string;due:number;state:string;leaseUntil?:number;claim?:string;kind?:'task';depth?:number;attempts?:number;tier?:'quick'|'deep';routine?:Routine;}
/** Thrown by a task delivery that could not start yet (busy workers, destination not ready): retry later, never drop. */
export class DeferDelivery extends Error {constructor(readonly delayMs=300000){super('Delivery deferred');this.name='DeferDelivery';}}
const maxDeferrals=6;
// Follow-up text is worker instructions, never read back to the owner; the scheduled time identifies it.
const scheduledAgo=(due:number)=>{const minutes=Math.max(0,Math.round((Date.now()-due)/60000));return minutes<2?'just now':minutes<120?`${minutes} minutes ago`:`${Math.round(minutes/60)} hours ago`;};
export const uncertainTaskNotice=(due:number)=>`a scheduled check-back (due ${scheduledAgo(due)}) may not have run. tell me if you want it run.`;
// The task is worker instructions (commands, aliases, job ids), not something to read back to the owner.
export const followupStartNotice=(_task:string)=>`checking back on that now. I'll report when it's done.`;
export const failedTaskNotice=(due:number)=>`a scheduled check-back (due ${scheduledAgo(due)}) couldn't start after several tries. tell me if you want it run.`;
interface Bucket {_id:string;ns:string;chat:string;items:Reminder[];}
// At most 100 pending and the 100 highest-ID non-pending records per chat are retained.
// Terminal audit retention follows scheduling order, not completion time; legacy backups are untouched.
// Legacy claimed records remain uncertain and are never replayed. New sending records
// use renewable work leases. Crash/send-ACK uncertainty may cause duplicates, not exactly-once.
const terminalLimit=100;
const retention=[{$set:{items:{$concatArrays:[{$filter:{input:'$items',as:'r',cond:{$in:['$$r.state',['pending','sending']]}}},{$slice:[{$sortArray:{input:{$filter:{input:'$items',as:'r',cond:{$not:[{$in:['$$r.state',['pending','sending']]}]}}},sortBy:{id:1}}},-terminalLimit]}]}}}];
export type ReminderAuthorization=(reminder:Reminder)=>boolean;
// One chat document makes the 100-pending limit, insertion and claims atomic on standalone Mongo.
export class Reminders {
 private readonly repository=reminderRepository();private readonly ns:string;private timer?:NodeJS.Timeout;private busy=false;private active?:Promise<void>;
 constructor(private readonly path:string){this.ns=namespace(dirname(path));}
 async ready():Promise<void>{if(storageBackend()==='sqlite'){sqlite();return;}await migrate(this.ns,'reminders',async()=>{
  if(!existsSync(this.path))return;if(lstatSync(this.path).isSymbolicLink()||!lstatSync(this.path).isFile())throw new Error('Unsafe legacy reminder file');
  // SQLite exists solely for read-only migration. Never create, change pragmas or update legacy rows.
  const db=new Database(this.path,{readonly:true,fileMustExist:true});let rows:Reminder[];try{rows=db.prepare('SELECT * FROM reminders ORDER BY id').all() as Reminder[];}finally{db.close();}
  const coll=await collection<Bucket>('reminders');let maximum=0;
  for(const row of rows){preventCredentialStorage(row.text);if(!Number.isSafeInteger(row.id)||!Number.isFinite(row.due))throw new Error('Invalid legacy reminder');maximum=Math.max(maximum,row.id);const _id=`${this.ns}:${hash(row.chat)}`;await coll.updateOne({_id},{$setOnInsert:{ns:this.ns,chat:row.chat,items:[]}},{upsert:true});await coll.updateOne({_id,'items.id':{$ne:row.id}},{$push:{items:row}});await coll.updateOne({_id},retention);}
  await(await collection<{_id:string;value:number}>('counters')).updateOne({_id:`${this.ns}:reminders`},{$max:{value:maximum}},{upsert:true});
 });}
 async schedule(transport:string,chat:string,owner:string,text:string,due:number,options:{kind?:'task';depth?:number;tier?:'quick'|'deep';routine?:Routine}={}):Promise<number>{
  if(!Number.isSafeInteger(due)||due<Date.now()+1000||due>Date.now()+366*86400000)throw new Error('Due time must be within the next year');if(!text.trim()||text.length>1200)throw new Error('Reminder must be 1-1200 characters');preventCredentialStorage(text);await this.ready();
  await this.repository.initialize(this.ns,chat);const id=await this.repository.next(this.ns);
  await this.repository.schedule(this.ns,chat,{id,transport,chat,owner,text,due,state:'pending',...(options.kind==='task'?{kind:'task' as const,depth:options.depth??1,tier:options.tier??'quick',...(options.routine?{routine:options.routine}:{})}:{})});return id;
 }
 async list(chat:string,owner:string):Promise<Reminder[]>{await this.ready();return (await this.repository.list(this.ns,chat)).filter(r=>r.owner===owner&&(r.state==='pending'||r.state==='sending')).sort((a,b)=>a.due-b.due);}
 async cancel(chat:string,owner:string,id:number):Promise<boolean>{
  await this.ready();const item=(await this.repository.list(this.ns,chat)).find(r=>r.id===id&&r.owner===owner&&r.state==='pending');
  if(!item)return false;const changed=await this.repository.transition(this.ns+':'+hash(chat),{id,state:'pending'},{state:'cancelled'});await this.repository.retain(this.ns);return changed;
 }
 async tick(deliver:(reminder:Reminder)=>Promise<void>,authorized:ReminderAuthorization=()=>true):Promise<void>{
  if(this.busy)return;this.busy=true;
  try{await this.ready();const repo=this.repository;await repo.retain(this.ns);const now=Date.now();const eligible=(r:Reminder)=>r.due<=now&&(r.state==='pending'||r.state==='sending'&&(r.leaseUntil??0)<=now);
   const buckets=await repo.due(this.ns,now);
   const due=buckets.flatMap(b=>b.items.filter(eligible).map(r=>({bucket:b._id,item:r}))).sort((a,b)=>a.item.due-b.item.due).slice(0,10);
   for(const {bucket,item}of due){
    const match={id:item.id,state:item.state,...(item.state==='sending'?{claim:item.claim,leaseUntil:item.leaseUntil}:{})};
    if(!authorized(item)){await repo.transition(bucket,match,{state:'revoked'});continue;}
    // A task whose lease lapsed mid-start may already have started a worker: report, never run it twice.
    if(item.kind==='task'&&item.state==='sending'){if(await repo.transition(bucket,match,{state:'uncertain'},true))await deliver({...item,kind:undefined,text:uncertainTaskNotice(item.due)}).catch(()=>{});continue;}
    const claim=randomUUID();if(!await repo.transition(bucket,match,{state:'sending',claim,leaseUntil:now+120000}))continue;
    const owned={id:item.id,state:'sending',claim};
    try{
     if(!authorized(item)){await repo.transition(bucket,owned,{state:'revoked'});continue;}
     await deliver(item);
     const committed=await repo.transition(bucket,owned,{state:'sent'},true);
     if(!committed)throw new Error('Reminder delivery commit not acknowledged');
    }catch(error){
     if(error instanceof DeferDelivery&&item.kind==='task'){
      const attempts=(item.attempts??0)+1;
      if(attempts>maxDeferrals){await repo.transition(bucket,owned,{state:'failed'},true);await deliver({...item,kind:undefined,text:failedTaskNotice(item.due)}).catch(()=>{});}
      else await repo.transition(bucket,owned,{state:'pending',due:Date.now()+error.delayMs,attempts},true);
      continue;
     }
     logger.error({err:errorType(error),reminderId:item.id,event:'reminder_delivery_retry_pending'},'Reminder delivery or persistence uncertain; durable lease will retry, duplicate delivery possible');
    }
   }
   await repo.retain(this.ns);
  }finally{this.busy=false;}
 }
 start(deliver:(reminder:Reminder)=>Promise<void>,authorized:ReminderAuthorization=()=>true):void{const run=()=>{if(this.busy)return;this.active=this.tick(deliver,authorized).catch(error=>logger.error({err:errorType(error)},'reminder store unavailable'));};this.timer=setInterval(run,1000);run();}
 stop():void{clearInterval(this.timer);}
 async close():Promise<void>{this.stop();await this.active;}
}

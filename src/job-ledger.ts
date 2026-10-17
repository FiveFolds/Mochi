import {readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {redactCredentials} from './credentials.js';
import {errorType,logger} from './logger.js';

export interface LedgerEntry {id:string;transport:string;chat:string;owner:string;task:string;startedAt:number}
const valid=(e:unknown):e is LedgerEntry=>{const v=e as LedgerEntry;return !!v&&typeof v==='object'&&['id','transport','chat','owner','task'].every(k=>typeof (v as unknown as Record<string,unknown>)[k]==='string')&&Number.isFinite(v.startedAt);};

/** Running worker summaries on disk, so a restart can tell owners what it interrupted. Never replayed. */
export class JobLedger {
 constructor(private readonly path:string){}
 private read():LedgerEntry[]{try{const value:unknown=JSON.parse(readFileSync(this.path,'utf8'));return Array.isArray(value)?value.filter(valid):[];}catch{return [];}}
 private write(entries:LedgerEntry[]){const tmp=this.path+'.tmp';writeFileSync(tmp,JSON.stringify(entries),{mode:0o600});renameSync(tmp,this.path);}
 add(entry:LedgerEntry):void{
  try{this.write([...this.read().filter(e=>e.id!==entry.id),{...entry,task:redactCredentials(entry.task).slice(0,200)}].slice(-64));}
  catch(error){logger.warn({err:errorType(error)},'Worker ledger unavailable');}
 }
 remove(id:string):void{
  try{const all=this.read(),next=all.filter(e=>e.id!==id);if(next.length!==all.length)this.write(next);}
  catch(error){logger.warn({err:errorType(error)},'Worker ledger unavailable');}
 }
 /** Entries left by the previous process; the ledger is cleared so each interruption is reported once. */
 take():LedgerEntry[]{const all=this.read();try{rmSync(this.path,{force:true});}catch{}return all;}
}

export function interruptedNotice(task:string):string{
 return `a restart interrupted a task before it finished: "${task.replace(/\s+/g,' ').trim().slice(0,200)}". some steps may already have run. tell me if you want me to start it again.`;
}

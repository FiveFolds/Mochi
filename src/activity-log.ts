import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {redactCredentials} from './credentials.js';
import {errorType,logger} from './logger.js';
import {recordMoodEvent, moods, MOOD_EVENTS} from './mood.js';

export type ActivityOutcome='done'|'failed'|'timed out'|'step-limited'|'output-limited'|'cancelled'|'interrupted'|'quiet';
export interface ActivityEntry {id:string;owner:string;transport:string;chat:string;task:string;tier?:'quick'|'deep';startedAt:number;endedAt:number;outcome:ActivityOutcome;steps?:number;summary:string;/** Tool names used, so a later worker can tell where the work ran. */tools?:string[]}
const outcomes=new Set<ActivityOutcome>(['done','failed','timed out','step-limited','output-limited','cancelled','interrupted','quiet']);
const valid=(e:unknown):e is ActivityEntry=>{
 const v=e as Record<string,unknown>;
 return !!v&&typeof v==='object'&&['id','owner','transport','chat','task','summary'].every(k=>typeof v[k]==='string')&&Number.isFinite(v.startedAt)&&Number.isFinite(v.endedAt)&&outcomes.has(v.outcome as ActivityOutcome);
};
const PER_OWNER=50,TOTAL=1000;

/** Finished background work per owner: answers "what have you been doing" and grounds continuing unfinished jobs. */
export class ActivityLog {
 constructor(private readonly path:string){}
 private read():ActivityEntry[]{try{const value:unknown=JSON.parse(readFileSync(this.path,'utf8'));return Array.isArray(value)?value.filter(valid):[];}catch{return [];}}
 private write(entries:ActivityEntry[]){const tmp=this.path+'.tmp';writeFileSync(tmp,JSON.stringify(entries),{mode:0o600});renameSync(tmp,this.path);}
 record(entry:ActivityEntry):void{
  try{
   const clean={...entry,task:redactCredentials(entry.task).replace(/\s+/g,' ').trim().slice(0,200),summary:redactCredentials(entry.summary).trim().slice(0,500),...(entry.tools?{tools:[...new Set(entry.tools)].filter(t=>/^[a-z_]{1,40}$/.test(t)).slice(0,20)}:{})};
   const all=[...this.read().filter(e=>e.id!==clean.id),clean];
   const mine=all.filter(e=>e.owner===clean.owner),drop=new Set(mine.slice(0,Math.max(0,mine.length-PER_OWNER)).map(e=>e.id));
   this.write(all.filter(e=>!drop.has(e.id)).slice(-TOTAL));
  }catch(error){logger.warn({err:errorType(error)},'Activity log unavailable');}
  // How the work went colours her mood: a finished job lifts her, a real failure sours her a little. Best-effort; a
  // problem here never touches the log or the job. Cancelled, interrupted and quiet outcomes are not her doing.
  try{
   const pad=entry.outcome==='done'?MOOD_EVENTS.taskDone:(['failed','timed out','step-limited','output-limited'] as const).includes(entry.outcome as 'failed')?MOOD_EVENTS.taskFailed:undefined;
   if(pad&&entry.owner)recordMoodEvent(moods,entry.owner,pad,entry.endedAt||Date.now());
  }catch(error){logger.warn({event:'mood_event_failed',err:errorType(error)},'Mood event skipped');}
 }
 forOwner(owner:string):ActivityEntry[]{return this.read().filter(e=>e.owner===owner).sort((a,b)=>a.startedAt-b.startedAt);}
 recent(owner:string,transport:string,chat:string,limit=10):ActivityEntry[]{
  return this.read().filter(e=>e.owner===owner&&e.transport===transport&&e.chat===chat).sort((a,b)=>b.endedAt-a.endedAt).slice(0,Math.max(1,Math.min(limit,20)));
 }
}

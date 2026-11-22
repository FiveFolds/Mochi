import {sqlite,insert,row,rows} from './sqlite.js';
import type {StoredMessage} from './history.js';
import type {StoredEmbedding} from './embeddings.js';
export interface HistoryRow extends StoredMessage {_id:string;ns:string;chat:string;owner:string;sequence:number;session?:string;embedding?:StoredEmbedding}
export interface HistoryScope {ns:string;chat?:string;owner?:string;verified?:boolean}
export interface HistorySelection extends HistoryScope {id?:string;role?:'user'|'assistant';from?:number;to?:number;session?:string;after?:{at:number;sequence:number};before?:{at:number;sequence:number};highWater?:number}
export type HistoryOrder='oldest'|'newest'|'sequenceAsc'|'sequenceDesc';
export interface HistoryRepository {
 ready():Promise<void>;commit(doc:HistoryRow):Promise<HistoryRow>;select(scope:HistorySelection,order:HistoryOrder,limit?:number):Promise<HistoryRow[]>;count(scope:HistorySelection):Promise<number>;scan(scope:HistorySelection):AsyncIterable<HistoryRow>;
}
class SqliteHistory implements HistoryRepository {
 async ready(){sqlite();}
 async commit(doc:HistoryRow){insert('history',doc._id,doc.ns,doc);return row<HistoryRow>('history',doc._id)!;}
 private eligible(q:HistorySelection){
   return rows<HistoryRow>('history',q.ns).filter(r=>(q.chat===undefined||r.chat===q.chat)&&(q.session===undefined||(r.session??'')===q.session)&&(!q.verified||(r.provenance?.version===1&&r.provenance.owner===r.owner&&r.provenance.chat===r.chat&&r.provenance.channel===r.chat.split(':')[0]))&&(q.owner===undefined||r.owner===q.owner)&&(q.id===undefined||r.id===q.id)&&(!q.role||r.role===q.role)&&(q.from===undefined||r.at>=q.from)&&(q.to===undefined||r.at<=q.to)&&(q.highWater===undefined||r.sequence<=q.highWater)&&(!q.after||r.at>q.after.at||r.at===q.after.at&&r.sequence>q.after.sequence)&&(!q.before||r.at<q.before.at||r.at===q.before.at&&r.sequence<q.before.sequence));
 }
 async select(q:HistorySelection,order:HistoryOrder,limit?:number){
  const direction=order==='newest'||order==='sequenceDesc'?-1:1;
  const result=this.eligible(q).sort((a,b)=>direction*((order==='oldest'||order==='newest'?a.at-b.at:0)||a.sequence-b.sequence||a._id.localeCompare(b._id)));
  return limit===undefined?result:result.slice(0,limit);
 }
 async count(q:HistorySelection){return this.eligible(q).length;}
 async *scan(q:HistorySelection){for(const r of await this.select(q,'sequenceAsc'))yield r;}
}
export const historyRepository=():HistoryRepository=>new SqliteHistory();

import {sqlite,insert,row} from './sqlite.js';
import type {StoredMessage} from './history.js';
import type {StoredEmbedding} from './embeddings.js';
export interface HistoryRow extends StoredMessage {_id:string;ns:string;chat:string;owner:string;sequence:number;session?:string;embedding?:StoredEmbedding}
export interface HistoryScope {ns:string;chat?:string;owner?:string;verified?:boolean}
export interface HistorySelection extends HistoryScope {id?:string;role?:'user'|'assistant';from?:number;to?:number;session?:string;after?:{at:number;sequence:number};before?:{at:number;sequence:number};highWater?:number}
export type HistoryOrder='oldest'|'newest'|'sequenceAsc'|'sequenceDesc';
/** A history row without its embedding or bookkeeping: who said what, when. */
export interface HistoryLine {role:'user'|'assistant';senderId?:string;sender?:string;text:string;at:number}
export interface HistoryRepository {
 ready():Promise<void>;commit(doc:HistoryRow):Promise<HistoryRow>;select(scope:HistorySelection,order:HistoryOrder,limit?:number):Promise<HistoryRow[]>;count(scope:HistorySelection):Promise<number>;scan(scope:HistorySelection):AsyncIterable<HistoryRow>;
 /** The newest `limit` lines in scope, oldest first, reading only the fields named in HistoryLine. */
 lines(scope:HistorySelection,limit:number):Promise<HistoryLine[]>;
}
// Every select used to load and JSON-parse the whole table (each row carries a 1024-number embedding): 6,900 rows and
// 154 MB by Nov 13, on every turn, several times. That was one to two seconds before each reply and half a minute on a
// busy host. The filters, order and limit now run in SQLite over two expression indexes, and only matching rows are parsed.
const F = (path: string) => `json_extract(payload,'$.${path}')`;
const CHANNEL = `CASE WHEN instr(${F('chat')},':')>0 THEN substr(${F('chat')},1,instr(${F('chat')},':')-1) ELSE ${F('chat')} END`;
const indexed = new WeakSet<object>();
class SqliteHistory implements HistoryRepository {
 private db(){
  const db=sqlite();
  if(!indexed.has(db)){
   db.exec(`CREATE INDEX IF NOT EXISTS history_chat_at ON history(ns, ${F('chat')}, ${F('at')}); CREATE INDEX IF NOT EXISTS history_owner_at ON history(ns, ${F('owner')}, ${F('at')});`);
   indexed.add(db);
  }
  return db;
 }
 async ready(){this.db();}
 async commit(doc:HistoryRow){this.db();insert('history',doc._id,doc.ns,doc);return row<HistoryRow>('history',doc._id)!;}
 private where(q:HistorySelection):{sql:string;params:(string|number)[]}{
  const sql=['ns=?'],params:(string|number)[]=[q.ns];
  const add=(clause:string,...values:(string|number)[])=>{sql.push(clause);params.push(...values);};
  if(q.chat!==undefined)add(`${F('chat')}=?`,q.chat);
  if(q.owner!==undefined)add(`${F('owner')}=?`,q.owner);
  if(q.session!==undefined)add(`coalesce(${F('session')},'')=?`,q.session);
  if(q.id!==undefined)add(`${F('id')}=?`,q.id);
  if(q.role)add(`${F('role')}=?`,q.role);
  if(q.from!==undefined)add(`${F('at')}>=?`,q.from);
  if(q.to!==undefined)add(`${F('at')}<=?`,q.to);
  if(q.highWater!==undefined)add(`${F('sequence')}<=?`,q.highWater);
  if(q.after)add(`(${F('at')}>? OR (${F('at')}=? AND ${F('sequence')}>?))`,q.after.at,q.after.at,q.after.sequence);
  if(q.before)add(`(${F('at')}<? OR (${F('at')}=? AND ${F('sequence')}<?))`,q.before.at,q.before.at,q.before.sequence);
  if(q.verified)add(`${F('provenance.version')}=1 AND ${F('provenance.owner')}=${F('owner')} AND ${F('provenance.chat')}=${F('chat')} AND ${F('provenance.channel')}=${CHANNEL}`);
  return {sql:sql.join(' AND '),params};
 }
 /** The same test the SQL makes, kept as the last word on each row (number-versus-text and missing-field edge cases). */
 private eligible(r:HistoryRow,q:HistorySelection){
   return (q.chat===undefined||r.chat===q.chat)&&(q.session===undefined||(r.session??'')===q.session)&&(!q.verified||(r.provenance?.version===1&&r.provenance.owner===r.owner&&r.provenance.chat===r.chat&&r.provenance.channel===r.chat.split(':')[0]))&&(q.owner===undefined||r.owner===q.owner)&&(q.id===undefined||r.id===q.id)&&(!q.role||r.role===q.role)&&(q.from===undefined||r.at>=q.from)&&(q.to===undefined||r.at<=q.to)&&(q.highWater===undefined||r.sequence<=q.highWater)&&(!q.after||r.at>q.after.at||r.at===q.after.at&&r.sequence>q.after.sequence)&&(!q.before||r.at<q.before.at||r.at===q.before.at&&r.sequence<q.before.sequence);
 }
 async select(q:HistorySelection,order:HistoryOrder,limit?:number){
  const direction=order==='newest'||order==='sequenceDesc'?-1:1,dir=direction<0?'DESC':'ASC';
  const by=order==='oldest'||order==='newest'?`${F('at')} ${dir}, ${F('sequence')} ${dir}, key ${dir}`:`${F('sequence')} ${dir}, key ${dir}`;
  const {sql,params}=this.where(q);
  const found=(this.db().prepare(`SELECT payload FROM history WHERE ${sql} ORDER BY ${by}${limit===undefined?'':' LIMIT ?'}`).all(...params,...(limit===undefined?[]:[Math.max(0,Math.floor(limit))])) as {payload:string}[]).map(r=>JSON.parse(r.payload) as HistoryRow).filter(r=>this.eligible(r,q));
  return found.sort((a,b)=>direction*((order==='oldest'||order==='newest'?a.at-b.at:0)||a.sequence-b.sequence||a._id.localeCompare(b._id)));
 }
 async count(q:HistorySelection){
  const {sql,params}=this.where(q);
  return (this.db().prepare(`SELECT count(*) AS n FROM history WHERE ${sql}`).get(...params) as {n:number}).n;
 }
 async *scan(q:HistorySelection){for(const r of await this.select(q,'sequenceAsc'))yield r;}
 async lines(q:HistorySelection,limit:number){
  const {sql,params}=this.where(q);
  const found=this.db().prepare(`SELECT ${F('role')} AS role,${F('senderId')} AS senderId,${F('sender')} AS sender,${F('text')} AS text,${F('at')} AS at FROM history WHERE ${sql} ORDER BY ${F('at')} DESC, ${F('sequence')} DESC LIMIT ?`).all(...params,Math.max(0,Math.floor(limit))) as {role:string;senderId:string|null;sender:string|null;text:string|null;at:number}[];
  return found.reverse().filter(r=>(r.role==='user'||r.role==='assistant')&&typeof r.text==='string').map(r=>({role:r.role as 'user'|'assistant',...(r.senderId?{senderId:r.senderId}:{}),...(r.sender?{sender:r.sender}:{}),text:r.text!,at:Number(r.at)}));
 }
}
export const historyRepository=():HistoryRepository=>new SqliteHistory();

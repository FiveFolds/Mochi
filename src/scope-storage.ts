import {row,insert,put,atomic} from './sqlite.js';
type Document=Record<string,any>;
/** Fixed domain operations: initialization, read and optimistic revision replacement. */
export interface ScopeRepository<T extends Document & {_id:string;ns:string}> {
 get(id:string):Promise<T|null>;initialize(row:T):Promise<void>;replace(id:string,revision:string|number,next:T):Promise<boolean>;
}
export function scopeRepository<T extends Document & {_id:string;ns:string}>(domain:'facts'|'lessons'):ScopeRepository<T> {
 const revision=(doc:T):string|number=>domain==='facts'?doc.revision:doc.envelope.current.revision;
 return {
  async get(id){return row<T>(domain,id);},
  async initialize(doc){insert(domain,doc._id,doc.ns,doc);},
  async replace(id,expected,next){return atomic(()=>{const old=row<T>(domain,id);if(!old||revision(old)!==expected)return false;put(domain,id,old.ns,next);return true;});}
 };
}

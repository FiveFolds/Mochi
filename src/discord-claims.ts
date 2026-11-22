import {atomic,rows,remove,insert} from './sqlite.js';
import {hash,namespace} from './keys.js';
import {config} from './config.js';
export interface DiscordClaims {claim(chat:string,id:string):Promise<boolean>}
/** Claims expire after ten minutes: long enough to drop a duplicate gateway delivery. */
export class StoredDiscordClaims implements DiscordClaims {
 async claim(chat:string,id:string):Promise<boolean>{
  return atomic(()=>{
   const ns=namespace(config.dataDir),now=Date.now(),key=hash(ns+':'+chat+':'+id);
   for(const old of rows<{_id:string;at:number}>('discord_claims',ns))if(old.at+600000<=now)remove('discord_claims',old._id);
   return insert('discord_claims',key,ns,{_id:key,at:now});
  });
 }
}

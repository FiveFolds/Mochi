import {createHash} from 'node:crypto';
import {config} from './config.js';
import {logger} from './logger.js';
import {namespace} from './mongo.js';
import {chatKey,type IncomingMessage} from './types.js';
export const contentHash=(text:string)=>createHash('sha256').update(text).digest('hex').slice(0,32);
export function turnFields(m:IncomingMessage){
 const scope=namespace(config.dataDir).slice(0,32);
 return {namespace:scope,chatHash:contentHash(chatKey(m)),turnId:contentHash(JSON.stringify([scope,chatKey(m),m.id,m.timestamp])),inboundIdHash:contentHash(m.id),transport:m.transport};
}
/** Error class plus a short fixed-vocabulary message. Anything that could carry content stays class-only. */
export function errorCode(error:unknown):string{
 const name=error instanceof Error?error.name:'UnknownError';
 const message=error instanceof Error?error.message:'';
 return /^[A-Za-z][A-Za-z ,'-]{2,59}$/.test(message)?`${name}: ${message}`:name;
}
/** Content-free correlation only, no text, credentials, URLs, media or raw IDs. */
export function traceTurn(m:IncomingMessage,event:string,fields:Record<string,unknown>={}){
 if(m.transport==='discord')logger.info({...turnFields(m),event,...fields},'Discord turn diagnostic');
}

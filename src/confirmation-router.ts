import type {IncomingMessage} from './types.js';
import type {LocalDevices} from './local-devices.js';
import {consumeLocalCommand,localDMScope} from './local-dm-context.js';
import {dangerousConfirmations,DangerousConfirmations} from './dangerous-confirmations.js';
import {localDMControl,LocalDMControl} from './local-device-dm.js';
/** Runs before turn queues, so a waiting action never blocks its own consent. */
export async function handleConfirmation(message:IncomingMessage,devices:LocalDevices|undefined,cloud: DangerousConfirmations=dangerousConfirmations,local:LocalDMControl=localDMControl):Promise<boolean>{
 // A thumb on her approval message is an answer too, and must never reach the chat model as a message.
 if(message.reactionKey){if(!await cloud.handleReaction(message))await local.handleReaction(message,devices);return true;}
 const match=/^\/(confirm|cancel|approve|deny)(?:\s+([a-f0-9-]{36}))?$/i.exec(message.text.trim());if(!match)return false;
 const s=consumeLocalCommand(message);if(!s)return true;
 // Every queue the owner can answer, together: a bare word is ambiguous across all of them, never silently ignores one.
 const candidates=[
  ...cloud.eligible(message).map(p=>({...p,kind:'cloud' as const})),
  ...local.eligible(message,devices).map(p=>({...p,kind:'local' as const})),
  ...local.eligibleTasks(message).map(p=>({...p,kind:'task' as const})),
 ];
 const explicit=match[2];
 const selected=explicit?candidates.find(p=>p.id===explicit):candidates.length===1?candidates[0]:undefined;
 if(!selected){
  if(!localDMScope(message))return true;
  await s.send(explicit?'Unavailable, expired or unauthorized.':candidates.length?'More than one pending request. Use an ID from this DM.\n'+candidates.map(p=>p.id+' '+p.description).join('\n'):'No pending requests in this DM.');
  return true;
 }
 const allow=['confirm','approve'].includes(match[1]!.toLowerCase());
 const accepted=selected.kind==='cloud'?cloud.settle(message,selected.id,allow):await local.settle(message,devices,selected.id,allow);
 if(localDMScope(message))await s.send(accepted?(selected.kind==='task'?(allow?'Approved, starting it now.':'Denied.'):'Recorded for this exact action only.'):'Unavailable, expired or unauthorized.');
 return true;
}

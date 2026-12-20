import {consumeLocalCommand,uploadScope,webOwnerDM,type DMSend} from './local-dm-context.js';
import {ownedGroup} from './whatsapp-groups.js';
import {contextOwner} from './owner-context.js';
import {chatKey,type IncomingMessage} from './types.js';
import {sessions,type SessionsStore} from './sessions.js';

const COMMAND=/^\/(new|resume)(?:\s+(.*))?$/i;

/** A session is scoped like the history it partitions: the authenticated owner across channels, else this chat. */
function scopeOf(message:IncomingMessage):string{const owner=contextOwner(message);return owner?'owner:'+owner:chatKey(message);}

/**
 * `/new` in a joined group: a clean slate for her context in that group only (each group keeps its own sessions; the
 * owner's DM sessions are untouched). Only the owner's own typed message counts; a guest's `/new` is dropped quietly.
 * Returns true when the message was this command, so it never becomes a turn.
 */
export async function handleGroupSessionCommand(message:IncomingMessage,send:(text:string)=>Promise<void>,store:SessionsStore=sessions):Promise<boolean>{
 if(!ownedGroup(message)||!/^\/new\s*$/i.test(message.text.trim()))return false;
 if(message.authenticatedOwner!==true||!uploadScope(message))return true;
 try{await store.start(chatKey(message),Date.now());await send("ok, clean slate in here").catch(()=>{});}
 catch{await send('Session command unavailable.').catch(()=>{});}
 return true;
}

/** Owner-only `/new` and `/resume`. Returns true (consumed) for any matching command so it never reaches the model. */
export async function handleSessionCommand(message:IncomingMessage,store:SessionsStore=sessions,reply?:DMSend):Promise<boolean>{
 const match=COMMAND.exec(message.text.trim());
 if(!match)return false;
 const s=consumeLocalCommand(message);
 // The Web UI has no bound local DM scope; its authenticated owner reply callback is the send path.
 const send=s?.send??(webOwnerDM(message)?reply:undefined);
 if(!send)return true;
 const scope=scopeOf(message);
 const kind=match[1]!.toLowerCase();
 const arg=(match[2]??'').trim();
 try{
  if(kind==='new'){
   await store.start(scope,Date.now());
   await send('Started a new session — clean slate. Your earlier conversations are still here; send /resume to switch back to one.');
   return true;
  }
  const list=await store.list(scope);
  if(!arg){
   if(!list.length){await send('No earlier sessions yet. Everything so far is one continuous conversation.');return true;}
   const active=await store.active(scope);
   const lines=list.map((x,i)=>`${i+1}. ${x.title||'(untitled)'} — ${x.count} message${x.count===1?'':'s'}${x.id===active?'  ← current':''}`);
   await send(`Sessions (newest first):\n${lines.join('\n')}\n\nSend /resume <number> to switch.`);
   return true;
  }
  const index=Number(arg);
  if(!Number.isInteger(index)||index<1||index>list.length){await send(`No session ${arg}.`);return true;}
  const target=list[index-1]!;
  const ok=await store.switch(scope,target.id);
  await send(ok?`Switched to "${target.title||'(untitled)'}".`:'Could not switch to that session.');
  return true;
 }catch{
  await send('Session command unavailable.').catch(()=>{});
  return true;
 }
}

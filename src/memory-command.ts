import {consumeLocalCommand,webOwnerDM,type DMSend} from './local-dm-context.js';
import {contextOwner} from './owner-context.js';
import {chatKey,type IncomingMessage} from './types.js';
import {facts} from './brain.js';
import {lessons} from './learning-runtime.js';
import {learningScope,type Lesson} from './learning.js';

type Ref={kind:'fact';value:string}|{kind:'lesson';value:Lesson};
const COMMAND=/^\/(memories|memory)(?:\s+(.*))?$/i;
const USAGE='Usage: /memories · /memories forget <F1|L1> · /memories edit <F1|L1> <new text>';

function render(allFacts:string[],allLessons:Lesson[]):string{
 if(!allFacts.length&&!allLessons.length)return 'I have no stored memories for you yet.';
 const lines=[`Things I remember (${allFacts.length} fact${allFacts.length===1?'':'s'}, ${allLessons.length} lesson${allLessons.length===1?'':'s'}):`];
 allFacts.forEach((fact,i)=>lines.push(`F${i+1}  ${fact}`));
 allLessons.forEach((lesson,i)=>lines.push(`L${i+1}  (${lesson.kind}) ${lesson.text}`));
 lines.push('',USAGE);
 return lines.join('\n');
}

function resolve(ref:string,allFacts:string[],allLessons:Lesson[]):Ref|undefined{
 const fact=/^f(\d+)$/i.exec(ref);
 if(fact){const i=Number(fact[1]);return i>=1&&i<=allFacts.length?{kind:'fact',value:allFacts[i-1]!}:undefined;}
 const lesson=/^l(\d+)$/i.exec(ref);
 if(lesson){const item=allLessons[Number(lesson[1])-1];return item?{kind:'lesson',value:item}:undefined;}
 return undefined;
}

async function forget(ref:Ref,message:IncomingMessage,scope:string):Promise<void>{
 if(ref.kind==='fact'){await facts.forget(ref.value,message);return;}
 await lessons.remove(scope,ref.value.id);
}

async function edit(ref:Ref,text:string,message:IncomingMessage,scope:string):Promise<void>{
 if(ref.kind==='fact'){await facts.replace(ref.value,text,message);return;}
 await lessons.remove(scope,ref.value.id);
 await lessons.add(scope,ref.value.kind,text,'teaching');
}

/** Owner-only `/memories`. Lists facts and learned lessons, and forgets or rewrites one by its listing number. */
export async function handleMemoryCommand(message:IncomingMessage,reply?:DMSend):Promise<boolean>{
 const match=COMMAND.exec(message.text.trim());
 if(!match)return false;
 const s=consumeLocalCommand(message);
 // The Web UI has no bound local DM scope; its authenticated owner reply callback is the send path.
 const send=s?.send??(webOwnerDM(message)?reply:undefined);
 if(!send)return true;
 try{
  if(!contextOwner(message)){await send('Memories can only be viewed and edited from your own private chat.');return true;}
  const scope=learningScope(message);
  const chatFacts=await facts.read(chatKey(message));
  const allFacts=[...new Set([...chatFacts,...(await facts.readUser(message))])];
  const allLessons=await lessons.list(scope);
  const [action='',refToken='',...rest]=((match[2]??'').trim()).split(/\s+/).filter(Boolean);
  if(!action){await send(render(allFacts,allLessons));return true;}
  const verb=action.toLowerCase();
  if(verb!=='forget'&&verb!=='edit'){await send(USAGE);return true;}
  const ref=resolve(refToken,allFacts,allLessons);
  if(!ref){await send(`No memory "${refToken}". Send /memories to list them.`);return true;}
  if(verb==='forget'){await forget(ref,message,scope);await send('Forgotten.');return true;}
  const text=rest.join(' ').trim();
  if(!text){await send('Usage: /memories edit <F1|L1> <new text>');return true;}
  if(ref.kind==='fact'&&text.length>500){await send('A fact is at most 500 characters.');return true;}
  if(ref.kind==='lesson'&&text.length>600){await send('A lesson is at most 600 characters.');return true;}
  await edit(ref,text,message,scope);
  await send('Updated.');
  return true;
 }catch{
  await send('Memory command unavailable.');
  return true;
 }
}

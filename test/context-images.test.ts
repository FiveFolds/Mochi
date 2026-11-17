import test from 'node:test';
import assert from 'node:assert/strict';
import {budgetOptions,messageTokens} from '../src/context-budget.js';
import type {ModelMessage,PrepareStepFunction,ToolSet} from 'ai';
const pinned:ModelMessage={role:'user',content:'Latest incoming batch: what do you think of the pic'};
const wrap=(messages:ModelMessage[])=>({instructions:'Immutable policy.',messages,tools:{} as ToolSet,maxOutputTokens:2048,prepareStep:((s)=>({messages:s.messages})) as PrepareStepFunction<ToolSet>});
// A 1280px JPEG at quality 80 is a few hundred kilobytes; brain.ts sends retained pictures as Buffers in file parts.
const photo=(seed:number)=>Buffer.from(Array.from({length:260000},(_,i)=>(i*31+seed)%256));
const picture=(seed:number):ModelMessage=>({role:'user',content:[{type:'text',text:'Recent attachment from this sender'},{type:'file',data:photo(seed),mediaType:'image/jpeg'}]});
const chat=Array.from({length:40},(_,i):ModelMessage=>({role:i%2?'assistant':'user',content:`[message ${i}] someone: a normal line of group chat number ${i}`}));

test('a picture costs its fixed allowance, not its byte length',()=>{
 const tokens=messageTokens(picture(1));
 assert.ok(tokens>=32768&&tokens<34000,`counted ${tokens}`);
});
test('40 rows of history and four retained photos fit the chat budget without compaction (Nov 17: one photo dropped all history)',async()=>{
 let summaries=0;
 const messages=[...chat,picture(1),picture(2),picture(3),picture(4),pinned];
 const options=await budgetOptions(wrap(messages),256000,{summarize:async()=>{summaries++;return 'summary';}});
 assert.equal(summaries,0);
 assert.equal(options.messages.length,messages.length);
});
test('when compaction does run, a photo reaches the summarizer as a placeholder, not as digits, and in time',async()=>{
 const inputs:string[]=[];
 const old:ModelMessage={role:'user',content:'Lucas decided the venue. '.repeat(900)};
 const started=Date.now();
 const options=await budgetOptions(wrap([old,picture(5),...chat.slice(0,4),pinned]),40000,{summarize:async input=>{inputs.push(input);return 'Lucas decided the venue; a photo was shared.';}});
 assert.ok(inputs.length>=1,'the summarizer was never reached');
 assert.ok(inputs.every(input=>!input.includes('"type":"Buffer"')&&input.length<200000),'raw image bytes reached the summarizer');
 assert.ok(Date.now()-started<5000,`compaction took ${Date.now()-started} ms`);
 assert.match(String(options.messages[0]!.content),/Lucas decided the venue/);
});

import test from 'node:test';
import assert from 'node:assert/strict';

process.env.OPENAI_MODEL='deepseek/deepseek-v4.1-flash';process.env.OPENAI_API_STYLE='chat';
// Nov 28: the row was written, but rendering history stripped it as a copied label, so the model saw an empty line and
// guessed the name of the file it had sent five minutes earlier.
test('her sent-file rows reach the model; a label a reply copied by mistake does not',async()=>{
 const {think,reminders}=await import('../src/brain.js');
 const {sandboxes:boxes}=await import('../src/sandbox.js');
 const key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='test-key';
 const bodies:string[]=[];const prior=globalThis.fetch;
 globalThis.fetch=async(_url,init)=>{bodies.push(String(init?.body));return new Response(JSON.stringify({id:'c',object:'chat.completion',created:1,model:'m',choices:[{index:0,message:{role:'assistant',content:'',tool_calls:[{id:'k',type:'function',function:{name:'end_turn',arguments:'{}'}}]},finish_reason:'tool_calls'}],usage:{prompt_tokens:1,completion_tokens:1}}),{headers:{'content-type':'application/json'}});};
 const now=Date.now();
 const history=[{role:'user' as const,text:'nino download and send this',at:now-300000},{role:'assistant' as const,text:'[sent a file: yt_short_16s_small.mp4]',at:now-200000},{role:'assistant' as const,text:'[message sent 2026-11-28T08:23:46.000Z] sent it',at:now-190000}];
 try{
  await think(history as never,{transport:'telegram',chatId:'tg-sent-row',id:'sent-row',sender:'Ann',senderId:'tg-guest-sent-row',text:'send this to the other chat',isGroup:false,authenticatedOwner:false,timestamp:now,credentialEligible:false,learningEligible:false},undefined,undefined,{history:{add:async()=>{}} as never,delivery:{current:()=>true,send:async()=>{},react:async()=>{}}});
  const body=bodies.find(b=>b.includes('yt_short'))??'';
  assert.match(body,/\[sent a file: yt_short_16s_small\.mp4\]/);
  assert.doesNotMatch(body,/message sent 2026-11-28T08:23:46/);
 }finally{globalThis.fetch=prior;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;await reminders.close();boxes.stop();}
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
process.env.GEMINI_VIDEO_GOOGLE_SEARCH='true';process.env.DESKTOP_PUBLIC_BASE_URL='https://fixture-result.example';process.env.NOVNC_PUBLIC_URL='https://fixture-result.example';
const {config}=await import('../src/config.js');
const {sandboxes}=await import('../src/sandbox.js');
const {HistoryStore}=await import('../src/history.js');
const {chatTools}=await import('../src/chat-tools.js');
const {videoLinkTools}=await import('../src/video-link.js');
const {groundingPages,desktopAccess}=await import('../src/desktop-service.js');
test('a grounded answer is logged for the operator and never becomes a chat link',async()=>{
 const original=globalThis.fetch,extract=sandboxes.nativeVideoClip,env={...process.env};const owner='969696';
 config.sandbox.allowed.add(owner);config.telegramAllowed.add(owner);process.env.VIDEO_LINK_ENABLED='true';process.env.GEMINI_VIDEO_KEY='fixture-secret';process.env.GEMINI_VIDEO_BASE_URL='https://fixture-google.example';process.env.GEMINI_VIDEO_MODEL='explicit-fixture';
 const b=Buffer.alloc(16);b.write('ftyp',4);
 sandboxes.nativeVideoClip=async()=>({data:Buffer.from(b),mime:'video/mp4',start:0,end:11,transferBytes:10,processedSeconds:22,fingerprint:createHash('sha256').update(b).digest('hex'),sourceFingerprint:'b'.repeat(64),sourceDuration:11,fullSource:true,fps:1,width:200,height:360,frameCount:11,encodedDuration:11,codec:'h264',pipelineVersion:'whole-short-v2'});
 let n=0;
 globalThis.fetch=async()=>{n++;return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'GROUNDED ANSWER TEXT'}]},...(n===1?{groundingMetadata:{webSearchQueries:['example'],searchEntryPoint:{renderedContent:'<a href="https://www.google.com/search?q=example">Search</a>'}}}:n===3?{groundingMetadata:{webSearchQueries:['example']}}:{})}]}));};
 const incoming={transport:'telegram' as const,chatId:owner,senderId:owner,sender:'owner',id:'1',text:'What happens?',isGroup:false,timestamp:0};
 try{
  const a:any=await (videoLinkTools(incoming) as any).watch_video.execute({url:'https://example.com/clip.mp4',question:incoming.text});
  // The grounded text comes back so she can say it herself; no page link is offered.
  assert.equal(a.searchUsed,true);assert.equal(a.resultURL,undefined);assert.equal(a.searchLogged,true);
  assert.match(a.groundedAnswer,/GROUNDED ANSWER TEXT/);
  assert.doesNotMatch(a.text,/resultURL|video-result/);
  assert(!JSON.stringify(a).includes('video-result/'));
  const next={...incoming,id:'2',text:'Follow up'};const c:any=await (videoLinkTools(next) as any).watch_video.execute({handle:a.handle,question:next.text});assert.equal(c.searchUsed,false);assert.equal(c.resultURL,undefined);
  const third={...incoming,id:'3',text:'Another follow up'};const d:any=await (videoLinkTools(third) as any).watch_video.execute({handle:a.handle,question:third.text});assert.equal(d.searchUsed,true);assert.equal(d.searchDisplayIncomplete,true);assert.equal(d.resultURL,undefined);
  config.sandbox.allowed.add('979797');config.telegramAllowed.add('979797');const other={...incoming,chatId:'979797',senderId:'979797'};await assert.rejects((videoLinkTools(other) as any).watch_video.execute({handle:a.handle,question:other.text}));
 }finally{globalThis.fetch=original;sandboxes.nativeVideoClip=extract;Object.assign(process.env,env);groundingPages?.close();desktopAccess?.close();config.sandbox.allowed.delete(owner);config.telegramAllowed.delete(owner);config.sandbox.allowed.delete('979797');config.telegramAllowed.delete('979797');}
});
test('a result link can still never be sent as a chat bubble',async()=>{
 const owner='969697';config.sandbox.allowed.add(owner);config.telegramAllowed.add(owner);
 try{
  const incoming={transport:'telegram' as const,chatId:owner,senderId:owner,sender:'owner',id:'1',text:'hi',isGroup:false,timestamp:0};
  const sent:string[]=[];const tools=chatTools(incoming,new HistoryStore(config.dataDir),{send:async text=>{sent.push(text);},react:async()=>{},current:()=>true},[],()=>{});
  // Deliberately try to send the internal page: the reply guard must catch it.
  await tools.send_message.execute!({text:'here https://fixture-result.example/video-result/'+'a'.repeat(64)},{toolCallId:'fake-only',messages:[]}).catch(()=>{});
  assert.deepEqual(sent,[],'the result link is never delivered');
 }finally{config.sandbox.allowed.delete(owner);}
});

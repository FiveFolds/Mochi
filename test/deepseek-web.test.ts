import test from 'node:test';
import assert from 'node:assert/strict';
import type {ModelMessage} from 'ai';
import {config} from '../src/config.js';
import {searchDeepSeek,readDeepSeek,unescapeMarkdown,cleanResultUrl,NOT_CHECKED} from '../src/deepseek-web.js';
import {webSearchTools,webToolNames} from '../src/web-tools.js';
import {withoutRawFetch} from '../src/worker.js';
import {elideOldToolOutputs} from '../src/tool-elision.js';

config.webTools.apiKey='ds-web-test-key';
type Sent={url:string;auth:string|null;body:Record<string,unknown>};
function fake(handler:(body:Record<string,unknown>,url:string)=>Response){
 const sent:Sent[]=[];
 const send=(async(url:string|URL,init?:RequestInit)=>{const body=JSON.parse(String(init?.body));sent.push({url:String(url),auth:new Headers(init?.headers).get('authorization'),body});return handler(body,String(url));}) as typeof fetch;
 return {send,sent};
}
const ok=(value:unknown)=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});

test('search sends only to the configured base URL with the web key, asks for summaries not full content, and cleans results',async()=>{
 const {send,sent}=fake(()=>ok({results:[
  {title:'DeepSeek V4 Preview \\- Release',url:'https://api-docs.deepseek.com/news/news260424/#1',site_name:'DeepSeek',date:'2026-04-23T16:00:00+00:00',summary:'V4 is live\\. 1M context\\!',snippet:'short',content:''},
  {title:'dup',url:'https://api-docs.deepseek.com/news/news260424/#2',summary:'duplicate page'},
  {title:'pypi',url:'https://pypi.org/project/x/0.1.0/#files#1',snippet:'only a snippet'},
  {title:'bad scheme',url:'javascript:alert(1)#1',summary:'x'},
  {nonsense:true},
 ]}));
 const {results}=await searchDeepSeek('deepseek v4',5,undefined,send);
 assert.equal(sent.length,1);assert.equal(sent[0]!.url,'https://api.deepseek.com/v1/tools/search');
 assert.equal(sent[0]!.auth,'Bearer ds-web-test-key');assert.deepEqual(sent[0]!.body,{query:'deepseek v4',count:5,need_content:false});
 assert.deepEqual(results.map(r=>r.url),['https://api-docs.deepseek.com/news/news260424/','https://pypi.org/project/x/0.1.0/#files']);
 assert.equal(results[0]!.title,'DeepSeek V4 Preview - Release');assert.equal(results[0]!.snippet,'V4 is live. 1M context!');assert.equal(results[0]!.site,'DeepSeek');
 assert.equal(results[1]!.snippet,'only a snippet');
});

test('provider failures never surface provider bodies',async()=>{
 const {send}=fake(()=>new Response('{"error":{"message":"secret internal detail"}}',{status:500}));
 await assert.rejects(searchDeepSeek('q',3,undefined,send),(error:Error)=>error.message===NOT_CHECKED&&/NOT checked/.test(error.message)&&!error.message.includes('secret'));
 await assert.rejects(readDeepSeek('https://example.com/500',0,undefined,send),/Web read unavailable/);
});

test('blocked and missing pages are reported honestly as either, never as definitely nonexistent',async()=>{
 const {send}=fake(()=>new Response('{"error":{"message":"failed to fetch URL"}}',{status:404}));
 await assert.rejects(readDeepSeek('https://www.reddit.com/r/LocalLLaMA/',0,undefined,send),/blocked or missing/);
});

test('page reads are unescaped, paged by offset, and cached so paging does not re-bill',async()=>{
 const original=config.webTools.pageChars;config.webTools.pageChars=1000;
 const body='\\# Title\n\n'+'word\\, '.repeat(400);
 const {send,sent}=fake(()=>ok({title:'Long \\- page',content:body}));
 try{
  const first=await readDeepSeek('https://example.com/long',0,undefined,send);
  assert.equal(first.title,'Long - page');assert.ok(first.text.startsWith('# Title'));assert.ok(!first.text.includes('\\'));
  assert.equal(first.text.length,1000);assert.equal(first.nextOffset,1000);assert.equal(first.totalChars,unescapeMarkdown(body).length);
  const second=await readDeepSeek('https://example.com/long',first.nextOffset!,undefined,send);
  assert.equal(second.offset,1000);assert.equal(second.nextOffset,2000);
  const last=await readDeepSeek('https://example.com/long',2000,undefined,send);assert.equal(last.nextOffset,null);
  assert.equal(sent.length,1,'one billed fetch for all pages');assert.deepEqual(sent[0]!.body,{url:'https://example.com/long'});
 }finally{config.webTools.pageChars=original;}
});

test('only public http(s) URLs without credentials are read; nothing is sent otherwise',async()=>{
 const {send,sent}=fake(()=>ok({content:'x'}));
 for(const url of ['file:///etc/passwd','ftp://example.com/x','https://user:pass@example.com/','not a url'])await assert.rejects(readDeepSeek(url,0,undefined,send));
 assert.equal(sent.length,0);
});

test('unconfigured key fails closed without a network call',async()=>{
 const key=config.webTools.apiKey;config.webTools.apiKey='';const {send,sent}=fake(()=>ok({results:[]}));
 try{await assert.rejects(searchDeepSeek('q',3,undefined,send),/unavailable/);assert.equal(sent.length,0);}finally{config.webTools.apiKey=key;}
});

test('helpers strip the search chunk index and CommonMark escapes only',()=>{
 assert.equal(cleanResultUrl('https://a.example/x/#1'),'https://a.example/x/');
 assert.equal(cleanResultUrl('https://a.example/x#files#1'),'https://a.example/x#files');
 assert.equal(cleanResultUrl('https://a.example/x#section'),'https://a.example/x#section');
 assert.equal(unescapeMarkdown('a\\.b\\_c\\# d \\n'),'a.b_c# d \\n');
});

test('provider dispatch: every backend has web_read, and workers lose the raw 2 KB sandbox web_fetch then',()=>{
 const before={webSearch:config.webSearch,provider:config.webSearchProvider};
 try{
  config.webSearch=false;assert.deepEqual(webToolNames(),[]);assert.deepEqual(Object.keys(webSearchTools()),[]);
  config.webSearch=true;config.webSearchProvider='searxng';assert.deepEqual(webToolNames(),['web_search','web_read']);assert.deepEqual(Object.keys(webSearchTools()).sort(),['web_read','web_search']);
  config.webSearchProvider='deepseek';assert.deepEqual(webToolNames(),['web_search','web_read']);
  assert.deepEqual(Object.keys(webSearchTools()).sort(),['web_read','web_search']);
  assert.deepEqual(Object.keys(withoutRawFetch({run_command:1,web_fetch:2},webToolNames())),['run_command']);
  assert.deepEqual(Object.keys(withoutRawFetch({run_command:1,web_fetch:2},['web_search'])),['run_command','web_fetch']);
 }finally{config.webSearch=before.webSearch;config.webSearchProvider=before.provider;}
});

test('old completed web_read pages are elided even when the page mentions errors; paged reads stay',()=>{
 const fixture=(value:Record<string,unknown>):ModelMessage[]=>[{role:'assistant',content:[{type:'tool-call',toolCallId:'r',toolName:'web_read',input:{url:'https://example.test'}}]},
  {role:'tool',content:[{type:'tool-result',toolCallId:'r',toolName:'web_read',output:{type:'json',value:value as never}}]},
  ...Array.from({length:8},()=>({role:'user' as const,content:'recent'}))];
 const done=fixture({url:'https://example.test',title:'Docs',text:'Common error codes and how to confirm a retry. '.repeat(200),offset:0,nextOffset:null,totalChars:9000});
 assert.match(JSON.stringify(elideOldToolOutputs(done)[1]),/elided/);assert.match(JSON.stringify(elideOldToolOutputs(done)[1]),/example\.test/);
 const paged=fixture({url:'https://example.test',title:'Docs',text:'ordinary '.repeat(800),offset:0,nextOffset:6000,totalChars:20000});
 assert.deepEqual(elideOldToolOutputs(paged),paged);
});

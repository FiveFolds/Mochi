import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {voiceConfig} from '../src/discord-voice-config.js';
import {createVoiceBackend} from '../src/discord-voice-service.js';

const env={DISCORD_VOICE_ENABLED:'true',DISCORD_VOICE_PROVIDER:'gemini',DISCORD_VOICE_SELF_ID:'222222222222222222',DISCORD_VOICE_USER_TOKEN:'offline-discord',SANDBOX_ALLOWED_USERS:'1',DISCORD_VOICE_ALLOWED_USERS:'111111111111111111',DISCORD_VOICE_OWNER_IDS:'{"111111111111111111":"1"}',GEMINI_LIVE_API_KEY:'offline-gemini',DISCORD_VOICE_BACKEND_PROVIDER:'gemini',DISCORD_VOICE_BACKEND_BASE_URL:'https://generativelanguage.googleapis.com/v1beta/openai',DISCORD_VOICE_BACKEND_API_KEY:'offline-backend',DISCORD_VOICE_BACKEND_MODEL:'gemini-3.5-flash-lite'};

test('gemini voice backend uses the independent chat-completions triplet',async()=>{
 const requests:Array<{url:string;authorization:string|undefined;body:any}>=[];const server=createServer((req,res)=>{
  let body='';req.on('data',chunk=>{body+=String(chunk);});req.on('end',()=>{
   requests.push({url:req.url!,authorization:req.headers.authorization,body:JSON.parse(body)});
   res.setHeader('content-type','application/json');
   res.end(JSON.stringify({id:'offline',object:'chat.completion',created:1,model:'gemini-3.5-flash-lite',choices:[{index:0,message:{role:'assistant',content:'backend answer'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));
  });
 });await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try{
  const cfg=voiceConfig({...env,DISCORD_VOICE_BACKEND_BASE_URL:'http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1'});
  assert.equal(cfg.backendProvider,'gemini');
  assert.equal(await createVoiceBackend(cfg)('offline prompt',new AbortController().signal),'backend answer');
  assert.equal(requests.length,1);assert.equal(requests[0]!.url,'/v1/chat/completions');
  assert.equal(requests[0]!.authorization,'Bearer offline-backend');assert.equal(requests[0]!.body.model,'gemini-3.5-flash-lite');
  assert.equal(JSON.stringify(requests).includes('offline-gemini'),false);
 }finally{await new Promise<void>(r=>server.close(()=>r()));}
});

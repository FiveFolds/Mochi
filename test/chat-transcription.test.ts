import test from 'node:test';
import assert from 'node:assert/strict';
import {sttConfig,transcribeVoiceNote,VoiceNoteError} from '../src/voice-note.js';
import {transcribeWav} from '../src/transcription.js';
import {chatCompletionsUrl,CHAT_AUDIO_MAX_BASE64} from '../src/chat-transcription.js';

const env={STT_URL:'https://api.xiaomimimo.com/v1',STT_KEY:'mimo-test',STT_MODEL:'mimo-v2.5-asr',STT_API_STYLE:'chat'};
const reply=(content:unknown)=>new Response(JSON.stringify({choices:[{message:{role:'assistant',content}}]}),{status:200,headers:{'content-type':'application/json'}});

test('chat-style STT targets chat completions; default stays /audio/transcriptions; bad styles fail by field name',()=>{
 assert.equal(sttConfig(env).url,'https://api.xiaomimimo.com/v1/chat/completions');
 assert.equal(sttConfig({...env,STT_API_STYLE:''}).url,'https://api.xiaomimimo.com/v1/audio/transcriptions');
 assert.throws(()=>sttConfig({...env,STT_API_STYLE:'grpc'}),/STT_API_STYLE/);
 assert.equal(chatCompletionsUrl('https://h.example'),'https://h.example/v1/chat/completions');
 assert.equal(chatCompletionsUrl('https://h.example/v1/chat/completions/'),'https://h.example/v1/chat/completions');
});

test('voice notes go to MiMo ASR as one input_audio WAV and the transcript is read from the chat reply',async()=>{
 const wav=Buffer.from('RIFF....WAVEfixture');let sent:{url:string;headers:Headers;body:Record<string,any>}|undefined;
 const request=(async(url:string|URL,init?:RequestInit)=>{sent={url:String(url),headers:new Headers(init?.headers),body:JSON.parse(String(init?.body))};return reply('  remind me to stretch at six  ');}) as typeof fetch;
 const result=await transcribeVoiceNote({data:wav,duration:3,sourceBytes:wav.length},sttConfig(env),()=>true,new AbortController().signal,request);
 assert.equal(result.text,'remind me to stretch at six');
 assert.equal(sent!.url,'https://api.xiaomimimo.com/v1/chat/completions');
 assert.equal(sent!.headers.get('authorization'),'Bearer mimo-test');assert.equal(sent!.headers.get('content-type'),'application/json');
 assert.equal(sent!.body.model,'mimo-v2.5-asr');assert.equal(sent!.body.asr_options,undefined,'language left to auto-detection');
 assert.equal(sent!.body.messages[0].content[0].input_audio.data,'data:audio/wav;base64,'+wav.toString('base64'));
});

test('audio over the MiMo base64 cap is refused before any request; empty or malformed replies are not transcripts',async()=>{
 let calls=0;const request=(async()=>{calls++;return reply('x');}) as typeof fetch;
 const huge=Buffer.alloc(Math.ceil(CHAT_AUDIO_MAX_BASE64*3/4)+3);
 await assert.rejects(transcribeVoiceNote({data:huge,duration:300,sourceBytes:huge.length},sttConfig(env),()=>true,new AbortController().signal,request),(e:VoiceNoteError)=>e.code==='audio_duration_limit');
 assert.equal(calls,0);
 const audio={data:Buffer.from('RIFF....WAVE'),duration:1,sourceBytes:12};
 await assert.rejects(transcribeVoiceNote(audio,sttConfig(env),()=>true,new AbortController().signal,(async()=>reply('   ')) as typeof fetch),(e:VoiceNoteError)=>e.code==='stt_no_speech');
 await assert.rejects(transcribeVoiceNote(audio,sttConfig(env),()=>true,new AbortController().signal,(async()=>reply(null)) as typeof fetch),(e:VoiceNoteError)=>e.code==='stt_response_invalid');
});

test('video audio uses the same chat-style ASR when OPENAI_TRANSCRIBE_API_STYLE=chat',async()=>{
 const original=globalThis.fetch,prior=process.env.OPENAI_TRANSCRIBE_API_STYLE;let url='';let body:Record<string,any>={};
 process.env.OPENAI_TRANSCRIBE_API_STYLE='chat';
 globalThis.fetch=(async(input:string|URL,init?:RequestInit)=>{url=String(input);body=JSON.parse(String(init?.body));return reply(' video words ');}) as typeof fetch;
 try{
  assert.equal(await transcribeWav(Buffer.from('RIFF....WAVEvideo')),'video words');
  assert.match(url,/\/v1\/chat\/completions$/);assert.equal(body.messages[0].content[0].type,'input_audio');
 }finally{globalThis.fetch=original;if(prior===undefined)delete process.env.OPENAI_TRANSCRIBE_API_STYLE;else process.env.OPENAI_TRANSCRIBE_API_STYLE=prior;}
});

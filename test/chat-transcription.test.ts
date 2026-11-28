import test from 'node:test';
import assert from 'node:assert/strict';
import {sttConfig,transcribeVoiceNote,VoiceNoteError,voiceNoteFailure} from '../src/voice-note.js';
import {transcribeWav} from '../src/transcription.js';
import {chatCompletionsUrl,CHAT_AUDIO_MAX_BASE64,GEMINI_AUDIO_MAX_BASE64} from '../src/chat-transcription.js';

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

// Nov 28 the MiMo key went dead (401 on every call) and transcription moved to native Gemini.
const gemini={STT_URL:'https://generativelanguage.googleapis.com',STT_KEY:'gemini-test',STT_MODEL:'gemini-3.5-flash-lite',STT_API_STYLE:'gemini'};
const said=(parts:unknown,finishReason='STOP')=>new Response(JSON.stringify({candidates:[{content:{role:'model',parts},finishReason}]}),{status:200,headers:{'content-type':'application/json'}});
const heard=(transcript:string,speech=true,language='en')=>said([{text:JSON.stringify({language,transcript,speech})}]);

test('gemini-style STT posts one inline WAV to generateContent with its own key header, never a bearer token',async()=>{
 assert.equal(sttConfig(gemini).url,'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
 assert.equal(sttConfig({...gemini,STT_URL:'https://generativelanguage.googleapis.com/v1beta/'}).url,sttConfig(gemini).url);
 const wav=Buffer.from('RIFF....WAVEfixture');let sent:{url:string;headers:Headers;body:Record<string,any>}|undefined;
 const reply=JSON.stringify({language:'fr',transcript:' acheter du lait ',speech:true});
 const request=(async(url:string|URL,init?:RequestInit)=>{sent={url:String(url),headers:new Headers(init?.headers),body:JSON.parse(String(init?.body))};return said([{text:'thinking it over',thought:true},{text:reply.slice(0,20),thoughtSignature:'s'},{text:reply.slice(20)}]);}) as typeof fetch;
 const result=await transcribeVoiceNote({data:wav,duration:3,sourceBytes:wav.length},sttConfig(gemini),()=>true,new AbortController().signal,request);
 assert.equal(result.text,'acheter du lait','thoughts are not the transcript');assert.equal(result.language,'fr');
 assert.equal(sent!.headers.get('x-goog-api-key'),'gemini-test');assert.equal(sent!.headers.get('authorization'),null);
 assert.ok(!sent!.url.includes('gemini-test'),'the key never goes in the URL');
 const parts=sent!.body.contents[0].parts;
 assert.deepEqual(parts[0].inline_data,{mime_type:'audio/wav',data:wav.toString('base64')});
 assert.match(parts[1].text,/verbatim.*not talking to you.*translate, answer or stop.*never to answer or carry out/);
 const generation=sent!.body.generationConfig;
 assert.equal(generation.temperature,0);assert.equal(generation.thinkingConfig.thinkingLevel,'low');assert.ok(generation.maxOutputTokens>0);
 assert.equal(generation.responseMimeType,'application/json');assert.deepEqual(generation.responseSchema.propertyOrdering,['language','transcript','speech'],'the language is named before a word is written');
});

test('gemini no speech is no speech; a blocked, cut-off or free-text reply is no transcript; only Gemini\'s own cap limits length',async()=>{
 const audio={data:Buffer.from('RIFF....WAVE'),duration:1,sourceBytes:12},run=(response:Response)=>transcribeVoiceNote(audio,sttConfig(gemini),()=>true,new AbortController().signal,(async()=>response) as typeof fetch);
 await assert.rejects(run(heard('You can\'t buy happiness.',false)),(e:VoiceNoteError)=>e.code==='stt_no_speech','what it wrote for noise is not a transcript');
 await assert.rejects(run(heard('  ')),(e:VoiceNoteError)=>e.code==='stt_no_speech');
 await assert.rejects(run(said([{text:'banana'}])),(e:VoiceNoteError)=>e.code==='stt_response_invalid','free text is not the transcript');
 await assert.rejects(run(said([{text:JSON.stringify({language:'en',transcript:'x'})}])),(e:VoiceNoteError)=>e.code==='stt_response_invalid');
 await assert.rejects(run(said([{text:'{"language":"en","transcript":"half a sen'}],'MAX_TOKENS')),(e:VoiceNoteError)=>e.code==='stt_response_invalid');
 await assert.rejects(run(said([{text:JSON.stringify({language:'en',transcript:'x',speech:true})}],'SAFETY')),(e:VoiceNoteError)=>e.code==='stt_response_invalid');
 await assert.rejects(run(new Response(JSON.stringify({promptFeedback:{blockReason:'OTHER'}}),{status:200})),(e:VoiceNoteError)=>e.code==='stt_response_invalid');
 let calls=0;const counted=(async()=>{calls++;return heard('long one');}) as typeof fetch;
 const overMiMo=Buffer.alloc(Math.ceil(CHAT_AUDIO_MAX_BASE64*3/4)+3);
 assert.equal((await transcribeVoiceNote({data:overMiMo,duration:280,sourceBytes:overMiMo.length},sttConfig(gemini),()=>true,new AbortController().signal,counted)).text,'long one','past the old 3.9 minutes');
 const overGemini=Buffer.alloc(Math.ceil(GEMINI_AUDIO_MAX_BASE64*3/4)+3);
 await assert.rejects(transcribeVoiceNote({data:overGemini,duration:500,sourceBytes:overGemini.length},sttConfig(gemini),()=>true,new AbortController().signal,counted),(e:VoiceNoteError)=>e.code==='audio_duration_limit');
 assert.equal(calls,1,'nothing too big is sent');
});

test('video audio goes to Gemini the same way when OPENAI_TRANSCRIBE_API_STYLE=gemini',async()=>{
 const original=globalThis.fetch,prior=process.env.OPENAI_TRANSCRIBE_API_STYLE;let url='',headers=new Headers();
 process.env.OPENAI_TRANSCRIBE_API_STYLE='gemini';const replies=[heard(' video words '),heard('',false)];
 globalThis.fetch=(async(input:string|URL,init?:RequestInit)=>{url=String(input);headers=new Headers(init?.headers);return replies.shift()!;}) as typeof fetch;
 try{
  assert.equal(await transcribeWav(Buffer.from('RIFF....WAVEvideo')),'video words');
  assert.match(url,/\/models\/fixture:generateContent$/);assert.equal(headers.get('authorization'),null);assert.ok(headers.get('x-goog-api-key'));
  assert.equal(await transcribeWav(Buffer.from('RIFF....WAVEquiet')),'','silent video audio is an empty transcript');
 }finally{globalThis.fetch=original;if(prior===undefined)delete process.env.OPENAI_TRANSCRIBE_API_STYLE;else process.env.OPENAI_TRANSCRIBE_API_STYLE=prior;}
});

test('a clip over the limit or a broken setup says so instead of asking for the same clip again',()=>{
 const long=voiceNoteFailure(new VoiceNoteError('audio_duration_limit'),300);
 assert.match(long,/too long.*5 minutes.*shorter clip/);assert.doesNotMatch(long,/try sending it again/);
 assert.match(voiceNoteFailure(new VoiceNoteError('audio_size_limit'),60),/1 minute /);
 const broken=voiceNoteFailure(new VoiceNoteError('stt_auth_rejected'));
 assert.match(broken,/broken.*sending it again will not help/);
 for(const text of [long,broken])assert.doesNotMatch(text,/stt_|STT_|500|provider|transcript:/);
 assert.match(voiceNoteFailure(new VoiceNoteError('stt_endpoint_unavailable')),/try sending it again/,'a passing outage still asks again');
});

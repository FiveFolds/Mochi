import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import type {ClientEvent} from 'openai/resources/live/live';
import type {VoiceConfig} from './discord-voice-config.js';
import {frameBytes} from './discord-voice-protocol.js';

/**
 * Gemini Live (BidiGenerateContent) to the existing bounded voice session. Wire shapes were recorded from gemini-3.8-live
 * on 2026-11-18: setupComplete, voiceActivity, serverContent {inputTranscription, modelTurn audio/pcm;rate=24000,
 * outputTranscription, interrupted, generationComplete, turnComplete}, toolCall and toolCallCancellation.
 * No reconnect or session resumption. The one function is non-blocking: she keeps talking while the main agent works,
 * and its answer is spoken when she is idle.
 */
export class GeminiVoiceLive extends EventEmitter {
 readonly socket:{on:(event:string,listener:(...args:any[])=>void)=>unknown;platformSocket:WebSocket};
 locallyClosed=false;
 private ws:WebSocket;private configured=false;private active=false;private stopping=false;private failed=false;
 private deadline?:ReturnType<typeof setTimeout>;private origin=performance.now();
 private calls=new Set<string>();private replies=new Set<string>();private cancelled=new Set<string>();private fragments=0;
 // Gemini sends the caller's words as one transcription at the end of their turn and her own words in pieces with the
 // audio; each side becomes one fragment, and the caller's always lands before a delegation that depends on it.
 private user={text:'',start:-1,end:-1};private assistant={text:'',start:-1};private speechStart=-1;private speechEnd=-1;private dropping=false;
 // Gemini sends a whole answer in a few hundred milliseconds. The session plays 20 ms a tick, holds at most 200 ms and
 // drops bytes older than 250 ms, so a burst passed straight through flushed itself and the first call was silent
 // (Nov 18). Audio is paced on a 20 ms deadline schedule with catch-up: coarse or delayed timers emit the due frames
 // instead of stretching the stream slower than real time.
 private pending:Buffer[]=[];private pendingBytes=0;private pacer?:ReturnType<typeof setInterval>;private nextDue=0;
 constructor(private cfg:VoiceConfig){
  super();
  this.ws=new WebSocket(cfg.endpoint,{headers:{'x-goog-api-key':cfg.apiKey},followRedirects:false,maxPayload:1048576,perMessageDeflate:false,handshakeTimeout:10000});
  this.socket={on:(event,listener)=>this.ws.on(event,listener),platformSocket:this.ws};
  this.ws.on('error',()=>{this.failed=true;this.emit('error',new Error('GEMINI_VOICE_CONNECTION'));});
  // Gemini frames JSON as binary as well as text messages.
  this.ws.on('message',raw=>{
   if(this.stopping)return;
   try{
    const event:unknown=JSON.parse(raw.toString());
    if(!event||typeof event!=='object'||Array.isArray(event))throw new Error('event');
    this.receive(event as Record<string,any>);
   }catch{this.fail();}
  });
  this.ws.on('close',code=>{
   clearTimeout(this.deadline);this.dropAudio();this.locallyClosed=this.stopping&&!this.failed&&code===1000;
   this.calls.clear();this.replies.clear();this.cancelled.clear();
   this.emit('close');
  });
 }
 private now(){return Math.max(0,Math.round(performance.now()-this.origin));}
 private write(event:Record<string,unknown>,budget=16384){
  if(this.ws.readyState!==WebSocket.OPEN||this.ws.bufferedAmount>16384)throw new Error('GEMINI_VOICE_UNAVAILABLE');
  const json=JSON.stringify(event);if(Buffer.byteLength(json)>budget)throw new Error('GEMINI_VOICE_EVENT_BUDGET');
  this.ws.send(json);
 }
 private fail(){this.failed=true;this.emit('event',{type:'error',error:{code:'invalid_request_error'}});this.close();}
 send(event:ClientEvent){
  if(event.type==='session.close'){this.close();return;}
  if(this.stopping)throw new Error('GEMINI_VOICE_CLOSED');
  switch(event.type){
   case 'session.start':
    if(this.configured)throw new Error('GEMINI_VOICE_DUPLICATE_START');
    this.configured=true;
    // The persona alone is ~20 KB, so setup gets its own budget.
    this.write({setup:{
     model:'models/'+this.cfg.model,
     generationConfig:{responseModalities:['AUDIO'],speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName:this.cfg.voice}}}},
     systemInstruction:{parts:[{text:event.session.instructions??''}]},
     tools:[{functionDeclarations:[{name:'delegate_current_request',description:'Ask the authorized main agent about the current captured user request. No arguments and no action authority. Ask the user to repeat if transcription is missing.',parameters:{type:'OBJECT',properties:{}},behavior:'NON_BLOCKING'}]}],
     inputAudioTranscription:{},outputAudioTranscription:{},
    }},262144);
    break;
   case 'session.input_audio.append':
    if(!this.active)throw new Error('GEMINI_VOICE_NOT_READY');
    this.write({realtimeInput:{audio:{data:event.audio,mimeType:'audio/pcm;rate=24000'}}});break;
   // The caller talked over her: what is still queued here is the old answer. Gemini notices the barge-in itself from
   // the audio and reports it as interrupted, so nothing is sent.
   case 'session.instructions.append':this.dropAudio();break;
   case 'session.commentary.append':{
    const id=event.delegation_id??'';
    if(this.replies.has(id))throw new Error('GEMINI_VOICE_DUPLICATE_REPLY');
    if(!this.calls.has(id))throw new Error('GEMINI_VOICE_UNKNOWN_CALL');
    this.replies.add(id);
    // A call Gemini already cancelled takes no answer; the late one is dropped, not an error.
    if(this.cancelled.has(id))break;
    this.write({toolResponse:{functionResponses:[{id,name:'delegate_current_request',response:{output:event.content,scheduling:'WHEN_IDLE'}}]}});break;
   }
   default:throw new Error('GEMINI_VOICE_UNSUPPORTED_CLIENT_EVENT');
  }
 }
 private id(value:unknown):value is string{return typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value);}
 private fragment(role:'user'|'assistant',text:string,start:number,end:number){
  if(!text.trim())return;
  if(text.length>4000||this.fragments>=4096)throw new Error('transcript budget');
  this.fragments++;
  this.emit('event',{type:role==='user'?'session.input_transcript.delta':'session.output_transcript.delta',event_id:randomUUID(),delta:text.trim(),start_ms:start,end_ms:Math.max(start,end)});
 }
 private flushUser(){
  const {text,start,end}=this.user;this.user={text:'',start:-1,end:-1};
  this.fragment('user',text,start<0?this.now():start,end<0?this.now():end);
 }
 private flushAssistant(){
  const {text,start}=this.assistant;this.assistant={text:'',start:-1};
  this.fragment('assistant',text,start<0?this.now():start,this.now());
 }
 private receive(e:Record<string,any>){
  if(e.setupComplete!==undefined){
   if(!this.configured||this.active)throw new Error('session state');
   this.active=true;this.emit('event',{type:'session.started'});return;
  }
  if(!this.active)return;
  if(e.voiceActivity){
   // Timing is local receive time, not invented provider audio offsets.
   // The transcription arrives just before ACTIVITY_END, so the end of speech is filled in afterwards.
   if(e.voiceActivity.type==='ACTIVITY_START'){this.speechStart=this.now();this.speechEnd=-1;this.dropping=false;}
   else if(e.voiceActivity.type==='ACTIVITY_END'){this.speechEnd=this.now();if(this.user.text)this.user.end=Math.max(this.user.start,this.speechEnd);}
  }
  const content=e.serverContent;
  if(content&&typeof content==='object'){
   const heard=content.inputTranscription?.text;
   if(heard!==undefined){
    if(typeof heard!=='string'||heard.length>4000)throw new Error('transcript');
    if(this.user.start<0)this.user.start=this.speechStart>=0?this.speechStart:this.now();
    this.user.text+=heard;this.user.end=Math.max(this.user.start,this.speechEnd>=0?this.speechEnd:this.now());
   }
   if(content.interrupted===true){this.flushUser();this.flushAssistant();this.dropping=true;this.dropAudio();}
   const parts=content.modelTurn?.parts;
   if(parts!==undefined){
    if(!Array.isArray(parts)||parts.length>64)throw new Error('parts');
    for(const part of parts){
     const media=part?.inlineData;
     if(!media)continue;// thoughts and text parts are not spoken
     if(media.mimeType!=='audio/pcm;rate=24000'||typeof media.data!=='string'||media.data.length>1048576||!/^[A-Za-z0-9+/]*={0,2}$/.test(media.data))throw new Error('audio');
     const bytes=Buffer.from(media.data,'base64');
     if(!bytes.length||bytes.length%2||bytes.toString('base64')!==media.data)throw new Error('audio');
     if(this.dropping)continue;
     this.flushUser();
     this.queueAudio(bytes);
    }
   }
   const said=content.outputTranscription?.text;
   if(said!==undefined&&!this.dropping){
    if(typeof said!=='string'||said.length>4000)throw new Error('transcript');
    if(this.assistant.start<0)this.assistant.start=this.now();
    this.assistant.text+=said;
   }
   if(content.turnComplete===true){this.flushUser();this.flushAssistant();this.dropping=false;}
  }
  const functionCalls=e.toolCall?.functionCalls;
  if(functionCalls!==undefined){
   if(!Array.isArray(functionCalls)||functionCalls.length>8)throw new Error('function');
   this.flushUser();
   for(const call of functionCalls){
    if(!this.id(call?.id)||call.name!=='delegate_current_request')throw new Error('function');
    if(call.args!==undefined&&(!call.args||typeof call.args!=='object'||Array.isArray(call.args)||Object.keys(call.args).length))throw new Error('arguments');
    if(this.calls.has(call.id))continue;
    if(this.calls.size>=512)throw new Error('call budget');
    this.calls.add(call.id);
    this.emit('event',{type:'session.delegation.created',offset_ms:this.now(),delegation:{id:call.id,target:'client'}});
   }
  }
  const cancelled=e.toolCallCancellation?.ids;
  if(Array.isArray(cancelled))for(const id of cancelled)if(this.id(id)&&this.calls.has(id))this.cancelled.add(id);
 }
 private queueAudio(bytes:Buffer){
  if(this.pendingBytes+bytes.length>48000*120)throw new Error('audio backlog');
  this.pending.push(bytes);this.pendingBytes+=bytes.length;
  if(this.pacer)return;
  this.nextDue=performance.now();
  this.pace();
  if(this.pendingBytes)this.pacer=setInterval(()=>this.pace(),20);
 }
 private pace(){
  const now=performance.now();
  if(!this.pendingBytes){this.stopPacer();return;}
  if(!this.nextDue||this.nextDue<now-200)this.nextDue=now;
  let slots=0;
  while(this.nextDue<=now&&slots<12&&this.pendingBytes){this.nextDue+=20;slots++;}
  for(let i=0;i<slots&&this.pendingBytes;i++){
   let left=frameBytes;
   while(left>0&&this.pendingBytes){
    const head=this.pending[0]!,piece=head.subarray(0,Math.min(left,head.length));
    if(piece.length===head.length)this.pending.shift();else this.pending[0]=head.subarray(piece.length);
    this.pendingBytes-=piece.length;left-=piece.length;
    // The session still applies its own stale, backlog and barge-in gates.
    this.emit('event',{type:'session.output_audio.delta',delta:piece.toString('base64')});
   }
  }
  if(!this.pendingBytes)this.stopPacer();
 }
 private stopPacer(){if(this.pacer){clearInterval(this.pacer);this.pacer=undefined;}}
 private dropAudio(){this.pending=[];this.pendingBytes=0;this.nextDue=0;this.stopPacer();}
 close(){
  if(this.stopping)return;this.stopping=true;this.dropAudio();
  if(this.ws.readyState===WebSocket.CLOSED)return;
  if(this.ws.readyState===WebSocket.OPEN)this.ws.close(1000);else this.ws.terminate();
  this.deadline=setTimeout(()=>this.ws.terminate(),500);this.deadline.unref();
 }
}

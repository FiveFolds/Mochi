import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import type {ClientEvent} from 'openai/resources/live/live';
import type {VoiceConfig} from './discord-voice-config.js';
import {frameBytes} from './discord-voice-protocol.js';

/**
 * Gemini Live Interactions API (v1beta) over WebSocket for models that are only served there,
 * such as gemini-live-duplex-1 (BidiGenerateContent rejects them with "only supports Interactions API").
 * Wire events: interaction.create / created, input.audio.append (16 kHz PCM), output.audio.append
 * (24 kHz PCM), output.transcript.*, function_call / function_result, interaction.complete / completed.
 * Duplex requires continuous input audio, so zero-PCM silence is streamed during pauses and tool calls.
 */
const INPUT_MIME='audio/pcm;rate=16000';
const OUTPUT_MIME='audio/pcm;rate=24000';
const SILENCE_20MS=Buffer.alloc(640).toString('base64'); // 20 ms of 16 kHz 16-bit mono PCM
type Transcript={source:'user'|'model';start:number;text:string};

/** Convert 24 kHz mono 16-bit PCM (the bridge's internal rate) to 16 kHz for the Interactions API. */
export function resample24to16Pcm(input:Buffer):Buffer{
 const samples=Math.floor(input.length/2);
 if(!samples)return Buffer.alloc(0);
 const outSamples=Math.floor(samples*2/3);
 if(!outSamples)return Buffer.alloc(0);
 const out=Buffer.alloc(outSamples*2);
 for(let k=0;k<outSamples;k++){
  const pos=k*1.5,i=Math.floor(pos),frac=pos-i;
  const a=input.readInt16LE(Math.min(i,samples-1)*2);
  const b=frac?input.readInt16LE(Math.min(i+1,samples-1)*2):a;
  out.writeInt16LE(Math.round(a+(b-a)*frac),k*2);
 }
 return out;
}

export function interactionsEndpoint(cfg:VoiceConfig):string{
 try{
  const custom=new URL(cfg.endpoint);
  if(custom.pathname.replace(/\/+$/,'').endsWith('/interactions/live'))return cfg.endpoint;
 }catch{}
 const url=new URL(cfg.baseUrl);
 url.protocol=url.protocol==='https:'?'wss:':url.protocol==='http:'?'ws:':url.protocol;
 const base=url.pathname.replace(/\/+$/,'');
 url.pathname=(base.endsWith('/v1beta')?base:`${base}/v1beta`)+'/interactions/live';
 url.search='';url.hash='';
 return url.toString();
}

export class GeminiInteractionsVoiceLive extends EventEmitter {
 readonly socket:{on:(event:string,listener:(...args:any[])=>void)=>unknown;platformSocket:WebSocket};
 locallyClosed=false;
 private ws:WebSocket;private configured=false;private active=false;private stopping=false;private failed=false;
 private deadline?:ReturnType<typeof setTimeout>;private origin=performance.now();
 private calls=new Set<string>();private replies=new Set<string>();private fragments=0;
 private transcripts=new Map<string,Transcript>();
 private pending:Buffer[]=[];private pendingBytes=0;private pacer?:ReturnType<typeof setInterval>;private nextDue=0;
 private keepalive?:ReturnType<typeof setInterval>;private lastRealInput=0;
 constructor(private cfg:VoiceConfig){
  super();
  this.ws=new WebSocket(interactionsEndpoint(cfg),{headers:{'x-goog-api-key':cfg.apiKey},followRedirects:false,maxPayload:1048576,perMessageDeflate:false,handshakeTimeout:10000});
  this.socket={on:(event,listener)=>this.ws.on(event,listener),platformSocket:this.ws};
  this.ws.on('error',()=>{this.failed=true;this.emit('error',new Error('GEMINI_VOICE_CONNECTION'));});
  this.ws.on('message',raw=>{
   if(this.stopping)return;
   try{
    const event:unknown=JSON.parse(raw.toString());
    if(!event||typeof event!=='object'||Array.isArray(event))throw new Error('event');
    this.receive(event as Record<string,any>);
   }catch{this.fail();}
  });
  this.ws.on('close',code=>{
   this.clearTimers();this.stopKeepalive();this.dropAudio();
   this.locallyClosed=this.stopping&&!this.failed&&code===1000;
   this.calls.clear();this.replies.clear();this.transcripts.clear();
   this.emit('close');
  });
 }
 private now(){return Math.max(0,Math.round(performance.now()-this.origin));}
 private clearTimers(){if(this.deadline){clearTimeout(this.deadline);this.deadline=undefined;}}
 private write(event:Record<string,unknown>,budget=16384){
  if(this.ws.readyState!==WebSocket.OPEN||this.ws.bufferedAmount>16384)throw new Error('GEMINI_VOICE_UNAVAILABLE');
  const json=JSON.stringify(event);if(Buffer.byteLength(json)>budget)throw new Error('GEMINI_VOICE_EVENT_BUDGET');
  this.ws.send(json);
 }
 private fail(){this.failed=true;this.emit('event',{type:'error',error:{code:'invalid_request_error'}});this.close();}
 private startKeepalive(){
  this.stopKeepalive();
  this.keepalive=setInterval(()=>{
   if(!this.active||this.stopping||this.ws.readyState!==WebSocket.OPEN)return;
   if(performance.now()-this.lastRealInput<25)return;
   try{this.write({event_type:'input.audio.append',data:SILENCE_20MS});}catch{this.fail();}
  },20);
  this.keepalive.unref?.();
 }
 private stopKeepalive(){if(this.keepalive){clearInterval(this.keepalive);this.keepalive=undefined;}}
 send(event:ClientEvent){
  if(event.type==='session.close'){this.close();return;}
  if(this.stopping)throw new Error('GEMINI_VOICE_CLOSED');
  switch(event.type){
   case 'session.start':
    if(this.configured)throw new Error('GEMINI_VOICE_DUPLICATE_START');
    this.configured=true;
    // The persona alone is ~20 KB, so setup gets its own budget.
    this.write({
     event_type:'interaction.create',
     model:this.cfg.model,
     store:false,
     system_instruction:String(event.session?.instructions??''),
     generation_config:{
      thinking_level:'low',
      speech_config:[{voice:this.cfg.voice,language:'en-US'}],
      audio_config:{input_stream:INPUT_MIME,vad_mode:'auto'},
     },
     tools:[{type:'function',name:'delegate_current_request',description:'Ask the authorized main agent about the current captured user request. No arguments and no action authority. Ask the user to repeat if transcription is missing.',parameters:{type:'object',properties:{}}}],
    },262144);
    break;
   case 'session.input_audio.append':{
    if(!this.active)throw new Error('GEMINI_VOICE_NOT_READY');
    const audio=event.audio;
    if(typeof audio!=='string'||audio.length>16384||!/^[A-Za-z0-9+/]*={0,2}$/.test(audio))throw new Error('GEMINI_VOICE_AUDIO');
    const pcm=Buffer.from(audio,'base64');
    if(!pcm.length||pcm.length%2||pcm.toString('base64')!==audio)throw new Error('GEMINI_VOICE_AUDIO');
    const out=resample24to16Pcm(pcm);
    if(!out.length)break;
    this.lastRealInput=performance.now();
    this.write({event_type:'input.audio.append',data:out.toString('base64')});
    break;
   }
   // Duplex handles overlap itself and has no manual interruption event or mid-session text turns.
   case 'session.instructions.append':this.dropAudio();break;
   case 'session.commentary.append':{
    const id=event.delegation_id??'';
    if(this.replies.has(id))throw new Error('GEMINI_VOICE_DUPLICATE_REPLY');
    if(!this.calls.has(id))throw new Error('GEMINI_VOICE_UNKNOWN_CALL');
    this.replies.add(id);
    this.write({event_type:'function_result',call_id:id,name:'delegate_current_request',is_error:false,result:event.content});
    break;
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
 private flushTranscript(id:string){
  const t=this.transcripts.get(id);if(!t)return;
  this.transcripts.delete(id);
  this.fragment(t.source==='user'?'user':'assistant',t.text,t.start,this.now());
 }
 private flushTranscripts(){
  for(const id of [...this.transcripts.keys()])this.flushTranscript(id);
 }
 private receive(e:Record<string,any>){
  const type=e.event_type;
  if(type==='interaction.created'){
   if(!this.configured||this.active)throw new Error('session state');
   const id=typeof e.interaction_id==='string'?e.interaction_id:typeof e.interaction?.id==='string'?e.interaction.id:'';
   if(!id||id.length>256)throw new Error('interaction id');
   this.active=true;this.lastRealInput=performance.now();
   this.emit('event',{type:'session.started'});
   this.startKeepalive();
   return;
  }
  if(!this.active)return;
  switch(type){
   case 'output.audio.append':{
    if(typeof e.mime_type==='string'&&e.mime_type!==OUTPUT_MIME)throw new Error('audio');
    const data=e.data;
    if(typeof data!=='string'||data.length>1048576||!/^[A-Za-z0-9+/]*={0,2}$/.test(data))throw new Error('audio');
    const bytes=Buffer.from(data,'base64');
    if(!bytes.length||bytes.length%2||bytes.toString('base64')!==data)throw new Error('audio');
    this.queueAudio(bytes);
    return;
   }
   case 'output.transcript.start':{
    const tid=e.transcript_id,source=e.source;
    if(typeof tid!=='string'||!tid||tid.length>128||(source!=='user'&&source!=='model'))throw new Error('transcript');
    if(this.transcripts.size>=512)throw new Error('transcript budget');
    this.transcripts.set(tid,{source,start:this.now(),text:''});
    return;
   }
   case 'output.transcript.delta':{
    const tid=e.transcript_id;
    if(typeof tid!=='string')throw new Error('transcript');
    const entry=this.transcripts.get(tid);if(!entry)return;
    if(e.transcription_type==='interim')return;
    if(typeof e.text!=='string'||e.text.length>4000)throw new Error('transcript');
    entry.text+=e.text;
    if(entry.text.length>8000)throw new Error('transcript budget');
    return;
   }
   case 'output.transcript.stop':{
    if(typeof e.transcript_id!=='string')throw new Error('transcript');
    this.flushTranscript(e.transcript_id);
    return;
   }
   case 'function_call':{
    this.flushTranscripts();
    const callId=e.call_id,name=e.name;
    if(!this.id(callId)||name!=='delegate_current_request')throw new Error('function');
    const args=e.arguments;
    if(args!==undefined&&args!==null&&(typeof args!=='object'||Array.isArray(args)||Object.keys(args).length))throw new Error('arguments');
    if(this.calls.has(callId))return;
    if(this.calls.size>=512)throw new Error('call budget');
    this.calls.add(callId);
    this.emit('event',{type:'session.delegation.created',offset_ms:this.now(),delegation:{id:callId,target:'client'}});
    return;
   }
   case 'interaction.completed':
   case 'interaction.cancelled':
    this.flushTranscripts();
    if(this.stopping)this.finishClose();
    return;
   case 'error':{
    this.fail();
    return;
   }
   default:
    // interaction.connected/status_update/requires_reconnection, output.audio.start/stop, step.*, usage_update.
    return;
  }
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
    this.emit('event',{type:'session.output_audio.delta',delta:piece.toString('base64')});
   }
  }
  if(!this.pendingBytes)this.stopPacer();
 }
 private stopPacer(){if(this.pacer){clearInterval(this.pacer);this.pacer=undefined;}}
 private dropAudio(){this.pending=[];this.pendingBytes=0;this.nextDue=0;this.stopPacer();}
 private finishClose(){
  this.clearTimers();
  if(this.ws.readyState===WebSocket.OPEN)this.ws.close(1000);
  else if(this.ws.readyState!==WebSocket.CLOSED)this.ws.terminate();
  this.deadline=setTimeout(()=>{try{this.ws.terminate();}catch{}},500);
  this.deadline.unref?.();
 }
 close(){
  if(this.stopping)return;this.stopping=true;this.stopKeepalive();this.dropAudio();
  if(this.ws.readyState===WebSocket.CLOSED)return;
  if(this.failed){this.finishClose();return;}
  if(this.active&&this.ws.readyState===WebSocket.OPEN){
   try{this.write({event_type:'interaction.complete'});}catch{this.finishClose();return;}
   this.deadline=setTimeout(()=>this.finishClose(),1200);this.deadline.unref?.();
   return;
  }
  this.finishClose();
 }
}

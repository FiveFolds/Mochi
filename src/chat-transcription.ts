/** Speech recognition over chat completions (Xiaomi MiMo ASR): one WAV as an input_audio part. */
// MiMo caps the base64 audio string at 10 MB, about 3.9 minutes of 16 kHz mono PCM.
export const CHAT_AUDIO_MAX_BASE64=10_000_000;
export class ChatAudioTooLarge extends Error {constructor(){super('audio_size_limit');this.name='ChatAudioTooLarge';}}

export function chatCompletionsUrl(base:string):string {
 const u=new URL(base);let p=u.pathname.replace(/\/+$/,'');
 if(!p.endsWith('/chat/completions'))p+=(p.endsWith('/v1')?'':'/v1')+'/chat/completions';
 u.pathname=p;return u.toString();
}
export function chatTranscriptionBody(model:string,wav:Buffer):string {
 const audio=wav.toString('base64');if(audio.length>CHAT_AUDIO_MAX_BASE64)throw new ChatAudioTooLarge();
 // Language is omitted: automatic detection is cleanest; a forced language can add tags to the transcript.
 return JSON.stringify({model,messages:[{role:'user',content:[{type:'input_audio',input_audio:{data:'data:audio/wav;base64,'+audio}}]}]});
}
export function chatTranscriptionText(raw:unknown):string|undefined {
 const content=(raw as {choices?:{message?:{content?:unknown}}[]}|null)?.choices?.[0]?.message?.content;
 return typeof content==='string'?content:undefined;
}
export type TranscriptionApiStyle='transcriptions'|'chat';
export function transcriptionApiStyle(value:string|undefined,field:string,fail:(field:string)=>Error):TranscriptionApiStyle {
 const style=value?.trim()||'transcriptions';if(style!=='transcriptions'&&style!=='chat')throw fail(field);return style;
}

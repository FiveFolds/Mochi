import {commandcodeSessionId} from './provider-session.js';
/** Configuration errors contain operator field names only, never supplied values. */
export class ProviderConfigError extends Error {
 constructor(field:string){super(field);this.name='ProviderConfigError';}
}
export interface ProviderSettings {baseUrl:string;apiKey:string;model:string;apiStyle?:string}
export const providerNames={chat:'OPENAI',fast:'FAST',worker:'OPENAI_WORKER',summary:'OPENAI_SUMMARY',learning:'OPENAI_LEARNING',review:'OPENAI_REVIEW',live:'OPENAI_LIVE',voiceBackend:'DISCORD_VOICE_BACKEND',embedding:'EMBEDDING',transcription:'OPENAI_TRANSCRIBE',speech:'SPEECH_TTS'} as const;
export type ProviderPart=keyof typeof providerNames;
export function readProvider(part:ProviderPart,env:NodeJS.ProcessEnv=process.env):ProviderSettings {
 const prefix=providerNames[part],apiStyle=env[prefix+'_API_STYLE']?.trim();
 // Optional wire API: responses (default), chat (for providers whose Responses API mishandles multi-step tool calls) or anthropic (Claude models on a Messages endpoint).
 return {baseUrl:env[prefix+'_BASE_URL']??'',apiKey:env[prefix+'_API_KEY']??'',model:env[prefix+'_MODEL']??'',...(apiStyle?{apiStyle}:{})};
}
export function providerUrl(value:string,field:string,websocket=false):string {
 let url:URL;try{url=new URL(value);}catch{throw new ProviderConfigError(field);}
 if(value!==value.trim()||/[\x00-\x20\x7f\\]/.test(value)||!['http:','https:',...(websocket?['ws:','wss:']:[])].includes(url.protocol)||!url.hostname||url.username||url.password||value.includes('?')||value.includes('#'))throw new ProviderConfigError(field);
 if(websocket)url.protocol=['http:','ws:'].includes(url.protocol)?'ws:':'wss:';
 return websocket?url.toString():url.toString().replace(/\/$/,'');
}
export function validateProvider(part:ProviderPart,settings:ProviderSettings):ProviderSettings {
 const prefix=providerNames[part];
 for(const [name,value] of [['BASE_URL',settings.baseUrl],['API_KEY',settings.apiKey],['MODEL',settings.model]])if(!value?.trim())throw new ProviderConfigError(prefix+'_'+name);
 const baseUrl=providerUrl(settings.baseUrl,prefix+'_BASE_URL');
 if(/[\x00-\x1f\x7f]/.test(settings.apiKey)||settings.apiKey!==settings.apiKey.trim())throw new ProviderConfigError(prefix+'_API_KEY');
 if(settings.model.length>200||/[\x00-\x20\x7f]/.test(settings.model))throw new ProviderConfigError(prefix+'_MODEL');
 if(settings.apiStyle!==undefined&&!['responses','chat','anthropic'].includes(settings.apiStyle))throw new ProviderConfigError(prefix+'_API_STYLE');
 return {...settings,baseUrl};
}
export function providerConfigured(settings:ProviderSettings):boolean {return Object.values(settings).some(value=>Boolean(value.trim()));}
export function rejectLegacyProviderKey(env:NodeJS.ProcessEnv=process.env):void {if(env.PROVIDER_API_KEY?.trim())throw new ProviderConfigError('PROVIDER_API_KEY');}
/** Never follow redirects carrying a part's credential, including same-origin redirects. */
/**
 * commandcode spells "no thinking" as off; the SDK sends none. Measured on deepseek-v4.1-flash: 0 reasoning tokens, about a
 * second faster. GLM 5.3 (deep and flash) cannot turn thinking off and rejects "off" with a 400, which failed every no-thinking
 * call to a GLM role (agent-session summaries, Nov 2026); "low" there measures 0-14 reasoning tokens, so it gets "low".
 */
export function providerBody(url:string,body:unknown):unknown{
 if(typeof body!=='string'||!body.includes('"reasoning_effort":"none"'))return body;
 try{
  if(new URL(url).hostname!=='api.commandcode.ai')return body;
  const model=/"model":"([^"]*)"/.exec(body)?.[1]??'';
  return body.replace('"reasoning_effort":"none"',`"reasoning_effort":"${/glm/i.test(model)?'low':'off'}"`);
 }catch{return body;}
}
/** Command Code requires a CommandCode-Session-Id header on Provider API requests; one per conversation. */
export function commandcodeHeaders(input:RequestInfo|URL,headers:HeadersInit|undefined):HeadersInit|undefined{
 let url:string;try{url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url).href;}catch{return headers;}
 if(new URL(url).hostname!=='api.commandcode.ai')return headers;
 const out=new Headers(headers??(input instanceof Request?input.headers:undefined));
 if(!out.has('CommandCode-Session-Id'))out.set('CommandCode-Session-Id',commandcodeSessionId());
 return out;
}
export const providerFetch:typeof fetch=(input,init)=>{
 const url=String(input instanceof Request?input.url:input),headers=commandcodeHeaders(input,init?.headers);
 return globalThis.fetch(input,{...init,...(headers?{headers}:{}),...(init?.body!==undefined?{body:providerBody(url,init.body) as BodyInit}:{}),redirect:'error'});
};

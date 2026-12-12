import {logger} from './logger.js';
import {cachedGenerationFetch} from './cost-cache.js';
import {createOpenAI} from '@ai-sdk/openai';
import {createAnthropic} from '@ai-sdk/anthropic';
import {anthropicMiddleware} from './anthropic-model.js';
import {wrapLanguageModel} from 'ai';
import {withUsage} from './model-usage.js';
import {fallbackFor} from './self-healing.js';
import {toolImagesFor} from './tool-images.js';
import {config} from './config.js';
import {providerFetch,validateProvider,rejectLegacyProviderKey,type ProviderSettings} from './provider-settings.js';
import {builderModel} from './builder-model.js';
import {validateBuilder,generationContext,generationOutputConfig,generationParts,type GenerationPart} from './generation-config.js';
export type {GenerationPart} from './generation-config.js';
export const usesBuilder=(part:GenerationPart)=>config.generation[part].provider==='builder';
/**
 * DeepSeek sometimes returns a call to a tool that takes no arguments (end_turn) without the "arguments" field. The SDK
 * rejects the whole response for that, and the owner got "something broke on my end" (Nov 9 and Nov 12). The call is
 * unambiguous, so the missing field is filled with an empty object before the SDK reads it.
 */
export function repairToolCalls(send:typeof fetch):typeof fetch {
 return async(input,init)=>{
  const response=await send(input,init);
  const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
  if(!response.ok||!/\/chat\/completions(?:\?|$)/.test(url)||!/json/i.test(response.headers.get('content-type')??''))return response;
  let body:{choices?:{message?:{tool_calls?:{function?:{name?:unknown;arguments?:unknown}}[]}}[]};
  try{body=await response.clone().json();}catch{return response;}
  let repaired=false;
  for(const choice of Array.isArray(body?.choices)?body.choices:[])for(const call of Array.isArray(choice?.message?.tool_calls)?choice.message!.tool_calls!:[]){
   if(call?.function&&typeof call.function.name==='string'&&typeof call.function.arguments!=='string'){call.function.arguments=call.function.arguments&&typeof call.function.arguments==='object'?JSON.stringify(call.function.arguments):'{}';repaired=true;}
  }
  if(!repaired)return response;
  const headers=new Headers(response.headers);headers.delete('content-length');headers.delete('content-encoding');
  return new Response(JSON.stringify(body),{status:response.status,statusText:response.statusText,headers});
 };
}
export function validateGeneration(part:GenerationPart){if(usesBuilder(part))return validateBuilder(part,config.generation[part]);return generationSettings(part);}
export function validateBuilderFeatures(){for(const part of generationParts)if(usesBuilder(part)){validateGeneration(part);}}
export function generationSettings(part:GenerationPart):ProviderSettings {
 if(usesBuilder(part))throw new Error('Builder does not expose an OpenAI Responses provider');
 if(part==='chat'){rejectLegacyProviderKey();return validateProvider(part,{...config.provider,model:config.model});}
 return validateProvider(part,{...config[`${part}Provider`],model:config[`${part}Model`]});
}
export function isolatedProvider(settings:ProviderSettings,part?:GenerationPart){
 return createOpenAI({baseURL:settings.baseUrl,apiKey:settings.apiKey,fetch:repairToolCalls(cachedGenerationFetch(settings,part,providerFetch))});
}
/** Chat-completions models get tool-result images as real images (see tool-images.ts); Responses carries them natively. */
function chatOrResponses(settings:ProviderSettings,part:GenerationPart,visionModel?:string,role:string=part){
 // A role its provider keeps refusing runs on the chat model until self-healing sees the original work again.
 if(fallbackFor(role)&&!usesBuilder('chat')){const chat=generationSettings('chat');return withUsage(rawModel(chat,'chat'),role,chat.model);}
 return withUsage(rawModel(settings,part,visionModel),role,settings.model);
}
function rawModel(settings:ProviderSettings,part:GenerationPart,visionModel?:string){
 // Claude via an Anthropic-compatible /messages endpoint (commandcode: same base URL, x-api-key auth).
 if(settings.apiStyle==='anthropic')return wrapLanguageModel({model:createAnthropic({baseURL:settings.baseUrl,apiKey:settings.apiKey,fetch:cachedGenerationFetch(settings,part,providerFetch)})(settings.model),middleware:anthropicMiddleware});
 const provider=isolatedProvider(settings,part);return settings.apiStyle==='chat'?wrapLanguageModel({model:provider.chat(settings.model),middleware:toolImagesFor(settings.model,model=>logger.warn({event:'model_text_only',part,model,vision:visionModel??null},'Model rejected images; image steps go to the vision model or lose their images'),visionModel&&visionModel!==settings.model?provider.chat(visionModel):undefined)}):provider.responses(settings.model);}
/** A model that takes images, on the same provider, for steps a text-only model cannot read (workers: the quick model unless WORKER_VISION_MODEL says otherwise). */
const visionFor=(part:GenerationPart)=>part==='worker'?(config.workerVisionModel||config.workerQuickModel||undefined):undefined;
export function modelFor(part:GenerationPart){if(usesBuilder(part))return builderModel(part,config.generation[part]);return chatOrResponses(generationSettings(part),part,visionFor(part));}
/** textVerbosity is an OpenAI Responses setting; OpenAI-compatible chat APIs may reject `verbosity` (Azure GLM does). */
export function lowVerbosity(part:GenerationPart):{textVerbosity?:'low'}{if(usesBuilder(part))return {textVerbosity:'low'};const style=generationSettings(part).apiStyle;return style==='chat'||style==='anthropic'?{}:{textVerbosity:'low'};}
/** vLLM / Token Lab Qwen chat endpoints reject trailing `system` messages ("System message must be at the beginning."). */
export function allowsTrailingSystem(part:GenerationPart):boolean{
 if(process.env.ALLOW_TRAILING_SYSTEM==='false')return false;
 if(process.env.ALLOW_TRAILING_SYSTEM==='true')return true;
 if(usesBuilder(part))return true;
 const s=generationSettings(part);
 return !/tokenlab/i.test(s.baseUrl)&&!/^qwen/i.test(s.model);
}
export type WorkerTier='quick'|'deep';
/** Deep uses the configured worker model; quick swaps in WORKER_QUICK_MODEL on the same provider, key and wire API. */
export function workerModelFor(tier:WorkerTier){
 if(tier==='deep'||!config.workerQuickModel||usesBuilder('worker'))return modelFor('worker');
 return chatOrResponses(validateProvider('worker',{...generationSettings('worker'),model:config.workerQuickModel}),'worker',undefined,'worker-quick');
}
/** A different model on the review provider (same base URL, key and wire API), e.g. a fast one for the claim check. */
export function reviewModelWith(model:string){
 if(!model||usesBuilder('review'))return modelFor('review');
 return chatOrResponses(validateProvider('review',{...generationSettings('review'),model}),'review',undefined,'review:'+model);
}
/** The supervisor runs on the worker's provider, key and wire API; WORKER_SUPERVISOR_MODEL picks a different model there. */
export function supervisorModel(){
 if(usesBuilder('worker'))return modelFor('worker');
 const settings=generationSettings('worker');
 return chatOrResponses(config.workerSupervisorModel?validateProvider('worker',{...settings,model:config.workerSupervisorModel}):settings,'worker',undefined,'supervisor');
}
/** The role's own model, never its fallback, for the self-healing probe. */
export function roleModel(role:string){
 if(role==='worker-quick')return workerModelFor('quick');
 if(role==='supervisor')return supervisorModel();
 if(role.startsWith('review:'))return reviewModelWith(role.slice('review:'.length));
 return modelFor(role as GenerationPart);
}
export function toolsFor(part:GenerationPart){if(usesBuilder(part))throw new Error('Builder does not support OpenAI hosted tools');return isolatedProvider(generationSettings(part),part).tools;}

export function contextLimitFor(part:GenerationPart,configured:number){return generationContext(config.generation[part],configured);}
export function outputLimitFor(part:GenerationPart,configured:number){
 // Fast uses the chat pipeline, but a different provider must retain its own defaults.
 if(part==='fast')return generationOutputConfig(config.generation.fast.provider,process.env.MAX_OUTPUT_TOKENS,2048,64,4096,'MAX_OUTPUT_TOKENS');
 return configured;
}

/** SDK itself never retries; generation policy must not retry Builder failures either. */
export const generationRetries=(part:GenerationPart,openaiRetries:number)=>usesBuilder(part)?0:openaiRetries;

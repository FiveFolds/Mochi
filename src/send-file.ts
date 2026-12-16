import {currentOriginDestination} from './destination-policy.js';
import {randomBytes} from 'node:crypto';
import {tool,type ToolSet} from 'ai';
import {z} from 'zod';
import {localDMScope,localUploadUntil,uploadScope} from './local-dm-context.js';
import {sandboxes} from './sandbox.js';
import {transferStore} from './transfer-store.js';
import {transferPath} from './workspace-bytes.js';
import type {IncomingMessage} from './types.js';
type Artifact={scope:NonNullable<ReturnType<typeof localDMScope>>;path:string;sha256:string;box:string;bytes:number;expires:number;used:boolean};
const artifacts=new Map<string,Artifact>();
/** Single-use claim: delete synchronously before any await so parallel calls cannot both consume the handle. */
function claimArtifact(handle:string,scope:Artifact['scope']):Artifact|undefined{
 const a=artifacts.get(handle);
 if(!a||a.scope!==scope||a.used||a.expires<=Date.now())return undefined;
 artifacts.delete(handle);
 return a;
}
/** An unconsumed handle is restored only after a failure before delivery; a completed send keeps it deleted. */
function restoreArtifact(handle:string,a:Artifact):void{
 if(!a.used&&a.expires>Date.now())artifacts.set(handle,a);
}
const blankAsMissing=(value:unknown)=>value===''||value===null?undefined:value;
/**
 * A sent file goes into the history of the chat it landed in. An upload into a group asked for from the DM left no trace
 * there, so "send the song you sent here yesterday" in that group got "i dont think i sent a song" (Nov 17).
 */
let recordSentFile:((key:string,owner:string,text:string)=>Promise<void>)|undefined;
export function registerSentFileHistory(record:(key:string,owner:string,text:string)=>Promise<void>):void{recordSentFile=record;}
/** Image type from the bytes actually sent, never the file name. */
export function sentImageType(data:Uint8Array):string|undefined{
 const b=data.subarray(0,12);
 if(b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47)return 'image/png';
 if(b[0]===0xff&&b[1]===0xd8&&b[2]===0xff)return 'image/jpeg';
 if(String.fromCharCode(...b.subarray(0,4))==='RIFF'&&String.fromCharCode(...b.subarray(8,12))==='WEBP')return 'image/webp';
 if(String.fromCharCode(...b.subarray(0,4))==='GIF8')return 'image/gif';
}
type SendResult={sent:boolean;bytes:number;receipt:string;to?:string;image?:{mediaType:string;data:string}};
export async function executionArtifacts(m:IncomingMessage,started:number){
 const scope=localDMScope(m);if(!scope||Date.now()-scope.at>120000||m.text!==scope.original)return [];
 for(const [key,value] of artifacts)if(value.expires<=Date.now()||value.used)artifacts.delete(key);
 if(artifacts.size>=128)return [];
 const paths=await sandboxes.changedWorkspaceFiles(scope.owner,started);
 const found:Array<{artifact_handle:string;path:string;bytes:number}>=[];
 let bytes=0;
 for(const path of paths){
  if(found.length>=4)break;
  try{
   const file=await sandboxes.workspaceBytes(scope.owner,path,8*1024*1024-bytes);
   if(localDMScope(m)!==scope||Date.now()-scope.at>120000)return [];
   bytes+=file.bytes;
   const handle=randomBytes(24).toString('hex');
   artifacts.set(handle,{scope,path:file.path,sha256:file.sha256,box:file.box,bytes:file.bytes,expires:Date.now()+120000,used:false});
   found.push({artifact_handle:handle,path:file.path,bytes:file.bytes});
  }catch{}
 }
 return found;
}
export async function consumeArtifact(m:IncomingMessage,handle:string,expectedPath:string){
 const scope=localDMScope(m);
 if(!scope)throw new Error('Current same-file artifact required');
 const path=transferPath(expectedPath),a=claimArtifact(handle,scope);
 if(!a||path!==a.path){if(a)restoreArtifact(handle,a);throw new Error('Current same-file artifact required');}
 try{
  const file=await sandboxes.workspaceBytes(scope.owner,a.path);
  if(localDMScope(m)!==scope||a.expires<=Date.now()||file.sha256!==a.sha256||file.box!==a.box||file.bytes!==a.bytes)throw new Error('Artifact changed or expired');
  return file;
 }catch(error){restoreArtifact(handle,a);throw error;}
}
export function sendFileTools(m:IncomingMessage,signal?:AbortSignal):ToolSet{
 const scope=uploadScope(m);if(!scope?.upload)return {};
 const check=()=>{signal?.throwIfAborted();currentOriginDestination(m);if(uploadScope(m)!==scope||m.text!==scope.original||m.id!==scope.id||Date.now()>(localUploadUntil(m)??scope.at+120000))throw new Error('Current owner origin DM expired');};
 return {send_file:tool({description:'Upload one nonsecret regular file from your owner sandbox /work workspace to THIS authenticated immutable origin chat only (the owner DM, or the group where the owner asked). No host access; never claim file sending is unsupported. With group, a DM request may target another joined Discord group the owner enabled; otherwise upload to the origin chat. Never use their computer, their Discord window, local_cua/local_shell, a browser or their account to upload a file. Existing media cap or 8 MiB, whichever smaller. Symlinks, nested mounts, secret-like names and recognizable credentials are denied. This current-owner DM delivery does not need generic external-send confirmation. Delivery failures and ambiguous SDK acknowledgements must NOT be retried automatically. For a learned followup use ONLY the current successful execution artifact_handle, never a historical path or substituted file. Handles expire after two minutes and are bound to this exact owner DM turn.',inputSchema:z.object({
  // Models fill unused fields with "" or null: treat those as left out rather than failing the call.
  path:z.preprocess(blankAsMissing,z.string().min(1).max(240).optional()).describe('The file in /work to send, e.g. reel_audio.mp3 or /work/out/report.pdf. Use this for files you made.'),
  artifact_handle:z.preprocess(blankAsMissing,z.string().regex(/^[a-f0-9]{48}$/).optional()).describe('Leave this out. Only for a handle a learned follow-up tool just returned in this turn.'),
  group:z.preprocess(blankAsMissing,z.string().trim().min(1).max(120).optional()).describe('Optional joined Discord group name or chat id for a DM request; only a group she has joined and the owner enabled. Leave empty for the origin chat.'),
 }).strict(),execute:async({path,artifact_handle,group})=>{
  check();if(!!path===!!artifact_handle)throw new Error('Choose exactly one path or fresh artifact handle');
  if(group&&m.isGroup)throw new Error('Group target is only available from a DM');
  const target=group?scope.groupTargets?.(group):undefined;
  if(group&&!target)throw new Error('Unknown or unauthorized group; use a group she has joined');
  const upload=target?.upload??scope.upload;
  if(!upload)throw new Error('File upload unavailable');
  const destination=target?.chat??scope.chat;
  // Claim before the first await: two parallel calls can never both read one single-use handle.
  const a=artifact_handle?claimArtifact(artifact_handle,scope):undefined;
  if(artifact_handle&&!a)throw new Error('Artifact expired or foreign');
  let file: Awaited<ReturnType<typeof sandboxes.workspaceBytes>>;
  try{file=await sandboxes.workspaceBytes(scope.owner,transferPath(a?.path??path!));}
  catch(error){if(a)restoreArtifact(artifact_handle!,a);throw error;}
  try{
   check();
   if(a&&(file.sha256!==a.sha256||file.bytes!==a.bytes||file.box!==a.box))throw new Error('Artifact changed');
  }catch(error){if(a)restoreArtifact(artifact_handle!,a);throw error;}
  if(!await transferStore.claim(scope.owner,['send_file',m.transport,destination,scope.account,m.id,file.box,file.path,file.sha256]))throw new Error('File upload already attempted, do not retry');
  check();const sent=await upload({data:file.data,filename:file.path.split('/').at(-1)!});check();
  if(!sent?.receipt)throw new Error('File upload unconfirmed, do not retry');
  await recordSentFile?.(`${m.transport}:${destination}`,scope.owner,`[sent a file: ${file.path.split('/').at(-1)!}]`).catch(()=>{});
  // Whoever sends a picture sees it, so it never describes what it sent from someone else's report.
  const mediaType=file.bytes<=3*1024*1024?sentImageType(file.data):undefined;
  // Where it went, in her words: a worker reported "sent to the team group, though the result doesn't confirm the group
  // name" (Nov 19) because the result never said.
  const to=group?`the ${group} group`:m.isGroup?'this group':'this chat';
  return {sent:true,bytes:file.bytes,receipt:sent.receipt,to,...(mediaType?{image:{mediaType,data:Buffer.from(file.data).toString('base64')}}:{})} satisfies SendResult;
 },toModelOutput:({output}:{output:SendResult})=>({type:'content' as const,value:[
  // The receipt stays in the result for the checks that read it; she only needs to know it landed, or she quotes the hash.
  {type:'text' as const,text:JSON.stringify({sent:output.sent,to:output.to,bytes:output.bytes,delivered:Boolean(output.receipt),...(output.image?{image:'This is the image you just sent. Describe it only from what you see here.'}:{})})},
  ...(output.image?[{type:'file' as const,mediaType:output.image.mediaType,data:{type:'data' as const,data:output.image.data}}]:[]),
 ]})})};
}

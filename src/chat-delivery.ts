import {traceTurn,contentHash} from './turn-trace.js';
import {outgoingText} from './outgoing-text.js';
import {DeliveryPreflightError,DeliveryRefusedError} from './delivery-preflight.js';
import type {IncomingMessage,Transport} from './types.js';
import type {ChatDelivery} from './chat-tools.js';
export function chatDelivery(transport:Transport,message:IncomingMessage,hooks:{current():boolean;deliveryStarted():void;/** The platform said nothing was sent: that attempt no longer blocks a failure notice. */deliveryRefused?():void;pace(text:string):Promise<void>;delivered(text?:string):Promise<void>;startTyping?():()=>void;voice?:{synthesize(text:string):Promise<Buffer>}}):ChatDelivery {
 const preflight=(kind:'send'|'react'|'voice',id?:string)=>{try{if(!hooks.current())throw new Error('Turn superseded');transport.preflight?.(message.chatId,kind,id);}catch(error){throw new DeliveryPreflightError(error);}};
 const refusedAware=async<T>(run:()=>Promise<T>):Promise<T>=>{try{return await run();}catch(error){if(error instanceof DeliveryRefusedError)hooks.deliveryRefused?.();throw error;}};
 return {
  current:hooks.current,preflight,
  ...(hooks.startTyping?{startTyping:hooks.startTyping}:{}),
  send:async(text,replyTo)=>{text=outgoingText(text);if(!text)return;preflight('send',replyTo);await hooks.pace(text);preflight('send',replyTo);traceTurn(message,'turn_send_start',{textHash:contentHash(text),current:hooks.current()});hooks.deliveryStarted();await refusedAware(()=>transport.send(message.chatId,text,{replyTo}));traceTurn(message,'turn_send_confirmed',{textHash:contentHash(text),current:hooks.current()});await hooks.delivered(text);},
  // A picture or GIF as a reply bubble: paced like text, and remembered in history by what it shows.
  ...(transport.uploadFile?{image:async(file:{data:Buffer;filename:string},label:string)=>{preflight('send');await hooks.pace(label);preflight('send');hooks.deliveryStarted();await refusedAware(()=>transport.uploadFile!(message.chatId,file));await hooks.delivered(label);},lateImage:async(file:{data:Buffer;filename:string},label:string)=>{transport.preflight?.(message.chatId,'send');await transport.uploadFile!(message.chatId,file);await hooks.delivered(label);}}:{}),
  // A sticker goes out as a sticker, not as a photo of one. Same pacing, remembered the same way.
  ...(transport.sendSticker?{sticker:async(file:{data:Buffer;filename:string},label:string)=>{preflight('send');await hooks.pace(label);preflight('send');hooks.deliveryStarted();await refusedAware(()=>transport.sendSticker!(message.chatId,file));await hooks.delivered(label);}}:{}),
  ...(transport.unsend?{unsend:async(count:number,contains?:string)=>{if(!hooks.current())throw new Error('Turn superseded');await transport.unsend!(message.chatId,{count,...(contains?{contains}:{})});}}:{}),
  react:async(emoji,id)=>{preflight('react',id??message.id);if(!transport.react)throw new Error('Reactions unavailable');hooks.deliveryStarted();await refusedAware(()=>transport.react!({...message,id:id??message.id},emoji));await hooks.delivered();},
  ...(message.transport==='telegram'&&hooks.voice&&transport.sendVoice?{voice:async(text:string,replyTo?:string)=>{text=outgoingText(text);if(!text)return;preflight('voice',replyTo);const audio=await hooks.voice!.synthesize(text);await hooks.pace(text);preflight('voice',replyTo);traceTurn(message,'turn_send_start',{textHash:contentHash(text),current:hooks.current()});hooks.deliveryStarted();await transport.sendVoice!(message.chatId,audio,{replyTo});await hooks.delivered(text);}}:{}),
 };
}

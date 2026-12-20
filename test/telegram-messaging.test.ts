import test from 'node:test';import assert from 'node:assert/strict';import {TelegramTransport} from '../src/transports/telegram.js';
test('Telegram reply parameters, voice note and reactions preserve explicit destinations and propagate failures',async()=>{
 const transport=new TelegramTransport('123456789:test_token');let captured:unknown;
 transport.bot.api.sendMessage=async(chat,text,options)=>{captured={chat,text,options};return {} as never;};await transport.send('123','**kamakura**',{replyTo:'42'});const sent=captured as {chat:string;text:string;options:{reply_parameters:{message_id:number};entities:{type:string}[]}};assert.equal(sent.chat,'123');assert.equal(sent.text,'kamakura');assert.equal(sent.options.reply_parameters.message_id,42);assert.equal(sent.options.entities[0].type,'bold');
 transport.bot.api.sendVoice=async(chat,_voice,options)=>{captured={chat,options};return {} as never;};await transport.sendVoice('123',Buffer.from('OggSdummy'),{replyTo:'42'});assert.equal((captured as {options:{reply_parameters:{message_id:number}}}).options.reply_parameters.message_id,42);
 transport.bot.api.setMessageReaction=async()=>{throw new Error('disabled');};await assert.rejects(()=>transport.react({transport:'telegram',chatId:'123',senderId:'123',sender:'owner',id:'42',text:'x',timestamp:0,isGroup:false},'👍'),/disabled/);
 let tries=0;transport.bot.api.sendVoice=async()=>{tries++;throw new Error('network');};await assert.rejects(()=>transport.sendVoice('123',Buffer.from('OggSdummy')));assert.equal(tries,1);
});

test('Telegram learning eligibility requires owner identity and direct content', async t => {
 const {config}=await import('../src/config.js');
 const owner=100111, guest=100112, group=-100113;
 const priorMode=config.groupMode;
 config.groupMode='ambient';
 config.telegramAllowed.add(String(group)).add(String(owner));
 config.sandbox.allowed.add(String(owner));
 t.after(()=>{
  config.groupMode=priorMode;
  config.telegramAllowed.delete(String(group));
  config.telegramAllowed.delete(String(owner));
  config.sandbox.allowed.delete(String(owner));
 });
 const transport=new TelegramTransport('123456789:test_token');
 transport.bot.botInfo={id:555,is_bot:true,first_name:'Mochi',username:'mochi_bot',
  can_join_groups:true,can_read_all_group_messages:true,supports_inline_queries:false,
  can_connect_to_business:false,has_main_web_app:false,has_topics_enabled:false,
  allows_users_to_create_topics:false,can_manage_bots:false,supports_guest_queries:false};
 t.mock.method(transport.bot,'start',async()=>{});
 const eligible:boolean[]=[];
 await transport.start(incoming=>eligible.push(incoming.learningEligible===true));
 const base={message_id:1,date:1,chat:{id:group,type:'group' as const,title:'Test'},text:'Hello there.'};
 const sender=(id:number)=>({id,is_bot:false,first_name:'Person'});
 await transport.bot.handleUpdate({update_id:1,message:{...base,from:sender(guest)}});
 await transport.bot.handleUpdate({update_id:2,message:{...base,from:sender(owner)}});
 await transport.bot.handleUpdate({update_id:3,message:{...base,from:sender(owner),
  chat:{id:owner,type:'private',first_name:'Person'}}});
 await transport.bot.handleUpdate({update_id:4,message:{...base,from:sender(owner),
  reply_to_message:{...base,from:sender(guest)}}});
 assert.deepEqual(eligible,[false,true,true,false]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../src/config.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import {localDeviceTools} from '../src/local-device-tools.js';
import type {LocalDevices} from '../src/local-devices.js';
import type {IncomingMessage} from '../src/types.js';
const owner='discord-333333333333333333',account='333333333333333333';
function trusted(text:string):IncomingMessage{
 const m:IncomingMessage={transport:'discord',chatId:'dm:'+account,senderId:owner,sender:owner,authenticatedOwner:true,authenticatedAccountId:account,isGroup:false,id:randomUUID(),text,timestamp:Date.now()};
 bindLocalDM(m,()=>true,async()=>{});return m;
}

// Nov 16: a GLM worker sent {"args":{...},"operation":"hotkey","tool":"hotkey"} and get_window_state calls without risk or
// purpose a dozen times in a row; each failed schema validation and the job gave up.
test('local_cua reads work without risk or purpose; other actions must still say their risk',async()=>{
 config.sandbox.allowed.add(owner);
 const calls:{action:string;args:Record<string,unknown>}[]=[];
 const devices={list:async()=>[{deviceId:'33333333-3333-4333-8333-333333333333',name:'mac',platform:'darwin',createdAt:0,connected:true}],execute:async(_o:string,_d:string,action:string,args:Record<string,unknown>)=>{calls.push({action,args});return {content:[{type:'text',text:'ok'}]};}} as unknown as LocalDevices;
 try{
  const tools=localDeviceTools(trusted('look at the discord window'),devices,()=>true) as Record<string,{inputSchema:{safeParse:(v:unknown)=>{success:boolean}};execute:(input:unknown,o:unknown)=>Promise<unknown>}>;
  const o={toolCallId:'t',messages:[]};
  const read={args:{pid:443,window_id:66,include_screenshot:false},operation:'get_window_state'};
  assert.ok(tools.local_cua!.inputSchema.safeParse(read).success,'the schema rejected a read without risk/purpose');
  assert.ok(tools.local_cua!.inputSchema.safeParse({args:{keys:['control','u'],pid:443},operation:'hotkey',tool:'hotkey'}).success);
  await tools.local_cua!.execute({...read,args:read.args},o);
  assert.deepEqual(calls.at(-1),{action:'cua',args:{tool:'get_window_state',args:read.args,risk:'normal'}});
  await assert.rejects(tools.local_cua!.execute({tool:'hotkey',args:{keys:['control','u'],pid:443}},o),/Pass risk/);
  assert.equal(calls.length,1);
  await tools.local_cua!.execute({tool:'click',args:{element_token:'s1:4'},risk:'destructive',purpose:'send the message'},o);
  assert.deepEqual(calls.at(-1)!.args,{tool:'click',args:{element_token:'s1:4'},risk:'destructive',purpose:'send the message'});
  assert.ok(tools.local_shell!.inputSchema.safeParse({command:'df -h'}).success,'local_shell still demands risk/purpose');
 }finally{config.sandbox.allowed.delete(owner);}
});

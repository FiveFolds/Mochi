import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {config} from '../src/config.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import {registerSentFileHistory,sendFileTools} from '../src/send-file.js';
import {stripHistoryLabels} from '../src/outgoing-text.js';
import {sandboxes} from '../src/sandbox.js';
import type {IncomingMessage} from '../src/types.js';
const owner='987654326';const data=Buffer.from('a song, honest'),sha256=createHash('sha256').update(data).digest('hex');

// Nov 16-17: she uploaded good-song.mp3 into the China group from the owner's DM; the next day, asked in that group for
// "the song you sent here yesterday", she said she had not sent one, because the group's history never saw the upload.
test('a file sent from the DM into a group is remembered in that group, and an origin upload in its own chat',async()=>{
 config.sandbox.allowed.add(owner);
 const original=sandboxes.workspaceBytes;sandboxes.workspaceBytes=async(_o,p)=>({data,sha256,bytes:data.length,path:p,box:'fixture-owner-box'});
 const recorded:{key:string;owner:string;text:string}[]=[];
 registerSentFileHistory(async(key,who,text)=>{recorded.push({key,owner:who,text});});
 try{
  const groupTargets=(target:string)=>target==='China'?{chat:'channel:900000000000000014',upload:async()=>({receipt:'group'})}:undefined;
  const m:IncomingMessage={id:'history-dm',text:'send good-song.mp3 to the china group',transport:'discord',chatId:'dm:811',sender:owner,senderId:owner,isGroup:false,authenticatedOwner:true,timestamp:Date.now()};
  bindLocalDM(m,()=>true,async()=>{},async()=>({receipt:'dm'}),groupTargets);
  const tools=sendFileTools(m),opts={toolCallId:'h1',messages:[]};
  assert.equal((await tools.send_file!.execute!({path:'good-song.mp3',group:'China'},opts) as any).sent,true);
  assert.deepEqual(recorded,[{key:'discord:channel:900000000000000014',owner,text:'[sent a file: good-song.mp3]'}]);
  const d:IncomingMessage={...m,id:'history-dm-2',text:'send it here'};
  bindLocalDM(d,()=>true,async()=>{},async()=>({receipt:'dm'}));
  assert.equal((await sendFileTools(d).send_file!.execute!({path:'out/report.pdf'},{toolCallId:'h2',messages:[]}) as any).sent,true);
  assert.deepEqual(recorded.at(-1),{key:'discord:dm:811',owner,text:'[sent a file: out/report.pdf]'});
  // The row is memory, not something to say: a reply copying its format loses the label.
  assert.equal(stripHistoryLabels('[sent a file: report.pdf]\nthere you go'),'there you go');
  // Memory is best effort: a failing history write never turns a delivered file into a failure.
  registerSentFileHistory(async()=>{throw new Error('storage down');});
  const e:IncomingMessage={...m,id:'history-dm-3',text:'send it again here'};
  bindLocalDM(e,()=>true,async()=>{},async()=>({receipt:'dm'}));
  assert.equal((await sendFileTools(e).send_file!.execute!({path:'again.txt'},{toolCallId:'h3',messages:[]}) as any).sent,true);
 }finally{sandboxes.workspaceBytes=original;}
});


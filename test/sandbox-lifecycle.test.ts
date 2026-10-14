import test from 'node:test';
import assert from 'node:assert/strict';
import {config} from '../src/config.js';
import {SandboxManager} from '../src/sandbox.js';
function fixture(idleMs=21600000, allowed=new Set(['42'])){
 let now=100000000;
 const calls:string[]=[];
 const state={Running:true,Paused:false};
 const labels={'kamakura.sandbox':'fixture','kamakura.owner':'42'};
 const box={inspect:async()=>({Id:'owner-id',Config:{Labels:labels},State:state}),stop:async()=>{calls.push('stop');state.Running=false;},unpause:async()=>{calls.push('unpause');state.Paused=false;},remove:async()=>{throw Error('Owner deletion forbidden');},pause:async()=>{throw Error('Idle pause forbidden');}};
 const docker={listContainers:async()=>[{Id:'owner-id',Labels:labels}],getContainer:()=>box};
 const manager=new SandboxManager({...config.sandbox,instance:'fixture',allowed,idleMs},docker as never,undefined,()=>now);
 const internal=manager as any;
 return {manager,internal,calls,state,labels,advance:(n:number)=>{now+=n;},setTime:(n:number)=>{now=n;},box};
}
test('default six-hour window stops at boundary, keeps exact container, never removes or pauses',async()=>{
 const f=fixture();await f.manager.cleanup();f.advance(21599999);await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(1);await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
 await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
});
test('zero disables idle stopping for authenticated owner',async()=>{
 const f=fixture(0);await f.manager.cleanup();f.advance(1000000000);await f.manager.cleanup();assert.deepEqual(f.calls,[]);
});
test('custom timeout applies, activity completion resets it',async()=>{
 const f=fixture(60000);await f.manager.cleanup();f.advance(59000);
 await f.internal.serial('42',async()=>{});f.advance(59000);await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(1000);await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
});
test('active command and cleanup serialize; completion establishes fresh activity',async()=>{
 const f=fixture(60000);await f.manager.cleanup();f.advance(60000);
 let entered!:()=>void,release!:()=>void;
 const started=new Promise<void>(r=>{entered=r;});const barrier=new Promise<void>(r=>{release=r;});
 const command=f.internal.serial('42',async()=>{entered();await barrier;});
 await started;await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(60000);release();await command;await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(60000);await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
});
test('fresh activity during inspect prevents idle stop',async()=>{
 const f=fixture(60000);await f.manager.cleanup();f.advance(60000);
 const original=f.box.inspect;f.box.inspect=async()=>{f.internal.lastUsed.set('42',160000000);f.setTime(160000000);return original();};
 await f.manager.cleanup();assert.deepEqual(f.calls,[]);
});
test('paused old boxes unpause solely to stop, retaining files',async()=>{
 const f=fixture(60000);f.state.Paused=true;await f.manager.cleanup();f.advance(60000);await f.manager.cleanup();assert.deepEqual(f.calls,['unpause','stop']);
});
test('revoked owner stops rather than deletes, even with idle disabled',async()=>{
 const f=fixture(0,new Set());await f.manager.cleanup();await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
});
test('foreign labels never stop or delete a box',async()=>{
 const f=fixture(60000);await f.manager.cleanup();f.advance(60000);f.labels['kamakura.sandbox']='foreign';await f.manager.cleanup();assert.deepEqual(f.calls,[]);
});
test('unknown and future timestamps never immediately stop on startup',async()=>{
 const f=fixture(60000);await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.internal.lastUsed.set('42',200000000);await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(60000);await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
});

test('configuration defaults to six hours, supports zero/custom, rejects negative/fractional',async()=>{
 const {spawnSync}=await import('node:child_process');
 const run=(value?:string)=>{
  const env={...process.env,DOTENV_CONFIG_PATH:'/nonexistent-box-policy'};delete env.SANDBOX_IDLE_SECONDS;
  if(value!==undefined)env.SANDBOX_IDLE_SECONDS=value;
  return spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',"import {config} from './src/config.ts';console.log(config.sandbox.idleMs)"],{env,encoding:'utf8'});
 };
 for(const [value,expected] of [[undefined,21600000],['0',0],['7200',7200000]] as const){
  const r=run(value);assert.equal(r.status,0,r.stderr);assert.equal(Number(r.stdout.trim()),expected);
 }
 for(const value of ['-1','1.5'])assert.notEqual(run(value).status,0);
});

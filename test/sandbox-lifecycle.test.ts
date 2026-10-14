import test from 'node:test';
import assert from 'node:assert/strict';
import {config} from '../src/config.js';
import {SandboxManager} from '../src/sandbox.js';
const minute=60000;
function fixture(pause=30*minute,stop=360*minute,allowed=new Set(['42'])){
 let now=100000000;
 const calls:string[]=[];
 const state={Running:true,Paused:false};
 const labels={'kamakura.sandbox':'fixture','kamakura.owner':'42'};
 const box={inspect:async()=>({Id:'owner-id',Config:{Labels:labels},State:state}),pause:async()=>{calls.push('pause');state.Paused=true;},stop:async()=>{calls.push('stop');state.Running=false;state.Paused=false;},unpause:async()=>{throw Error('Timer must not unpause');},remove:async()=>{throw Error('Owner deletion forbidden');}};
 const docker={listContainers:async()=>[{Id:'owner-id',Labels:labels}],getContainer:()=>box};
 const manager=new SandboxManager({...config.sandbox,instance:'fixture',allowed,idleMs:pause,stopIdleMs:stop},docker as never,undefined,()=>now);
 const internal=manager as any;
 return {manager,internal,calls,state,labels,advance:(n:number)=>{now+=n;},setTime:(n:number)=>{now=n;},box};
}
test('29m running, 30m paused, 5h59m still paused, 6h stopped from original last activity',async()=>{
 const f=fixture();await f.manager.cleanup();f.advance(29*minute);await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(minute);await f.manager.cleanup();assert.deepEqual(f.calls,['pause']);
 f.advance(329*minute);await f.manager.cleanup();assert.deepEqual(f.calls,['pause']);
 f.advance(minute);await f.manager.cleanup();assert.deepEqual(f.calls,['pause','stop']);
 await f.manager.cleanup();assert.deepEqual(f.calls,['pause','stop']);
});
test('waking at six hours stops directly without pause first',async()=>{
 const f=fixture();await f.manager.cleanup();f.advance(360*minute);await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
});
test('stop shorter than pause has precedence',async()=>{
 const f=fixture(30*minute,10*minute);await f.manager.cleanup();f.advance(10*minute);await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
});
test('each zero disables independently, both zero disables both stages',async()=>{
 for(const [pause,stop,expected] of [[0,360*minute,['stop']],[30*minute,0,['pause']],[0,0,[]]] as const){
  const f=fixture(pause,stop);await f.manager.cleanup();f.advance(400*minute);await f.manager.cleanup();assert.deepEqual(f.calls,expected);
 }
});
test('pause never resets activity; actual next use resets BOTH clocks',async()=>{
 const f=fixture();await f.manager.cleanup();f.advance(30*minute);await f.manager.cleanup();
 // next use has already unpaused the same container via the validated execution path
 f.state.Paused=false;await f.internal.serial('42',async()=>{});
 f.advance(29*minute);await f.manager.cleanup();assert.deepEqual(f.calls,['pause']);
 f.advance(minute);await f.manager.cleanup();assert.deepEqual(f.calls,['pause','pause']);
 f.advance(330*minute);await f.manager.cleanup();assert.deepEqual(f.calls,['pause','pause','stop']);
});
test('queued and active commands block both stages; completion establishes fresh activity',async()=>{
 const f=fixture();await f.manager.cleanup();f.advance(360*minute);
 let entered!:()=>void,release!:()=>void;
 const started=new Promise<void>(r=>{entered=r;});const barrier=new Promise<void>(r=>{release=r;});
 const command=f.internal.serial('42',async()=>{entered();await barrier;});
 const queued=f.internal.serial('42',async()=>{});
 await started;await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(360*minute);release();await Promise.all([command,queued]);await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(30*minute);await f.manager.cleanup();assert.deepEqual(f.calls,['pause']);
});
test('actual tracked model/worker lease blocks pause and stop between tools, releases once',async()=>{
 const f=fixture();await f.manager.cleanup();const release=f.manager.retainWork('42');
 f.advance(400*minute);await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 release();release();await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(360*minute);await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
});
test('stale inspect cannot stop newer active or queued work',async()=>{
 for(const kind of ['lease','queue']){
  const f=fixture();await f.manager.cleanup();f.advance(360*minute);
  let release=()=>{};let queued:Promise<void>|undefined;
  const original=f.box.inspect;
  f.box.inspect=async()=>{
   if(kind==='lease')release=f.manager.retainWork('42');
   else queued=f.internal.serial('42',async()=>{});
   return original();
  };
  await f.manager.cleanup();assert.deepEqual(f.calls,[]);release();await queued;
 }
});
test('shutdown invalidates stale asynchronous cleanup before it mutates a container',async()=>{
 const f=fixture();await f.manager.cleanup();f.advance(360*minute);
 const original=f.box.inspect;f.box.inspect=async()=>{f.manager.stop();return original();};
 await f.manager.cleanup();assert.deepEqual(f.calls,[]);
});
test('revoked owner stops rather than deletes, even with both idle stages disabled',async()=>{
 const f=fixture(0,0,new Set());await f.manager.cleanup();await f.manager.cleanup();assert.deepEqual(f.calls,['stop']);
});
test('foreign inspect labels or ID never pause/stop/remove any box',async()=>{
 const f=fixture();await f.manager.cleanup();f.advance(360*minute);f.labels['kamakura.sandbox']='foreign';await f.manager.cleanup();assert.deepEqual(f.calls,[]);
});
test('safe boot handles unknown/future timestamps without immediate pause or stop',async()=>{
 const f=fixture();await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.internal.lastUsed.set('42',200000000);await f.manager.cleanup();assert.deepEqual(f.calls,[]);
 f.advance(30*minute);await f.manager.cleanup();assert.deepEqual(f.calls,['pause']);
});
test('configuration independently defaults to 30m pause / 6h stop, zeros/custom accepted, invalid values rejected',async()=>{
 const {spawnSync}=await import('node:child_process');
 const run=(pause?:string,stop?:string)=>{
  const env={...process.env,DOTENV_CONFIG_PATH:'/nonexistent-box-policy'};delete env.SANDBOX_IDLE_SECONDS;delete env.SANDBOX_STOP_IDLE_SECONDS;
  if(pause!==undefined)env.SANDBOX_IDLE_SECONDS=pause;if(stop!==undefined)env.SANDBOX_STOP_IDLE_SECONDS=stop;
  return spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',"import {config} from './src/config.ts';console.log(JSON.stringify([config.sandbox.idleMs,config.sandbox.stopIdleMs]))"],{env,encoding:'utf8'});
 };
 for(const [pause,stop,expected] of [[undefined,undefined,[1800000,21600000]],['0','0',[0,0]],['7200','60',[7200000,60000]],['0','7200',[0,7200000]],['1800','0',[1800000,0]]] as const){
  const r=run(pause,stop);assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout.trim()),expected);
 }
 for(const value of ['-1','1.5','Infinity','NaN','2592001']){
  assert.notEqual(run(value,'0').status,0);assert.notEqual(run('0',value).status,0);
 }
});

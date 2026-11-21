import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {config} from '../src/config.js';
import {SandboxManager,rootPolicy} from '../src/sandbox.js';
function fixture(){
 const calls:string[]=[];const guardId='a'.repeat(64);
 const settings={...config.sandbox,allowed:new Set(['42']),instance:'reuse-test',root:'/workspace',rootView:undefined,idleMs:21600000};
 const m=new SandboxManager(settings,{info:async()=>({}),getContainer:()=>box,getImage:()=>({inspect:async()=>({Id:'image1'})}),createContainer:async()=>{throw Error('Unexpected recreation');}} as never,async()=>({path:'/workspace/42',hard:true}));
 const internal=m as any;
 const state={Running:false,Paused:false};
 const info={Id:'original-owner',Image:'image1',Config:{Labels:{'kamakura.sandbox':settings.instance,'kamakura.owner':'42','kamakura.config':internal.fingerprint('42','stable-policy')}},HostConfig:{NetworkMode:'container:'+guardId},Mounts:[{Type:'bind',Source:'/workspace/42',Destination:'/work'}],State:state};
 const box={inspect:async()=>info,start:async()=>{calls.push('start-original');state.Running=true;},stop:async()=>{calls.push('stop-original');state.Running=false;},unpause:async()=>{calls.push('unpause-original');state.Paused=false;},remove:async()=>{throw Error('Owner removal forbidden');}};
 internal.guards={network:async()=>{calls.push('network');return ['172.30.0.1'];},ready:async()=>{calls.push('verified-policy');return {container:{inspect:async()=>({Id:guardId})},identity:'stable-policy',namespace:'net:[123]',legacyIdentity:'legacy-policy'};}};
 internal.processNetworkNamespace=async()=>{calls.push('namespace-check');return 'net:[123]';};
 return {m,internal,box,info,calls,settings,state};
}
test('idle stopped owner restarts the exact original container after policy and namespace checks',async()=>{
 const f=fixture();assert.equal(await f.internal.container('42'),f.box);
 assert.deepEqual(f.calls,['network','verified-policy','start-original','namespace-check']);
 assert.equal(f.info.Id,'original-owner');
});
test('already running and legacy paused owner also reuse original root and validate namespace',async()=>{
 for(const paused of [false,true]){
  const f=fixture();f.state.Running=true;f.state.Paused=paused;
  assert.equal(await f.internal.container('42'),f.box);
  assert.deepEqual(f.calls,['network','verified-policy',...(paused?['unpause-original']:[]),'namespace-check']);
 }
});
test('namespace mismatch after restart stops the same owner without removal or unsafe admission',async()=>{
 const f=fixture();f.internal.processNetworkNamespace=async()=> 'net:[999]';
 await assert.rejects(f.internal.container('42'),/namespace mismatch/);
 assert.deepEqual(f.calls,['network','verified-policy','start-original','stop-original']);
});
test('policy/namespace failure before start never admits an existing stopped owner',async()=>{
 const f=fixture();f.internal.guards.ready=async()=>{throw Error('enforcement unavailable');};
 await assert.rejects(f.internal.container('42'),/unavailable/);assert.deepEqual(f.calls,['network']);
});
test('changed image, mount, or config fails closed and retains stopped owner',async()=>{
 for(const kind of ['image','mount','config']){
  const f=fixture();f.state.Running=true;
  if(kind==='image')f.info.Image='different';
  if(kind==='mount')f.info.Mounts[0].Source='/foreign';
  if(kind==='config')f.info.Config.Labels['kamakura.config']='foreign-policy';
  await assert.rejects(f.internal.container('42'),/retained/);
  assert.deepEqual(f.calls,['network','verified-policy','stop-original']);
 }
});
test('previous label migrates only for independently verified identical policy, changing idle alone is safe',async()=>{
 const f=fixture();const {allowed:_allowed,stopIdleMs:_stopIdleMs,...legacySettings}=f.settings;
 f.info.Config.Labels['kamakura.config']=createHash('sha256').update('sandbox-runtime-v7-root-desktop-nnp').update('legacy-policy').update(JSON.stringify(rootPolicy())).update(JSON.stringify({...legacySettings,idleMs:1800000})).digest('hex');
 assert.equal(await f.internal.container('42'),f.box);
 assert.deepEqual(f.calls,['network','verified-policy','start-original','namespace-check']);
});

test('namespace probe error never leaves newly resumed owner admitted',async()=>{
 const f=fixture();f.internal.processNetworkNamespace=async()=>{throw Error('probe failure');};
 await assert.rejects(f.internal.container('42'),/namespace mismatch/);
 assert.deepEqual(f.calls,['network','verified-policy','start-original','stop-original']);
});

test('consecutive run() calls within 30s reuse verified container and soft-quota cache instead of re-probing and re-running du every step',async()=>{
 const guardId='a'.repeat(64);
 const calls:string[]=[];
 let now=100000;
 const settings={...config.sandbox,allowed:new Set(['42']),instance:'fast-test',root:'/workspace',rootView:undefined,idleMs:21600000,allowSoftQuota:true,disk:10*1024*1024*1024};
 const state={Running:true,Paused:false};
 const info={Id:'box-1',Image:'image1',Config:{Labels:{'kamakura.sandbox':settings.instance,'kamakura.owner':'42','kamakura.config':''}},HostConfig:{NetworkMode:'container:'+guardId},Mounts:[{Type:'bind',Source:'/workspace/42',Destination:'/work'}],State:state};
 const box={id:'box-1',inspect:async()=>info};
 const guardBox={inspect:async()=>({Id:guardId,State:{Running:true}})};
 const docker={info:async()=>({}),getContainer:(id:string)=>id===guardId?guardBox:box,getImage:()=>({inspect:async()=>({Id:'image1'})})};
 const m=new SandboxManager(settings,docker as never,async()=>({path:'/workspace/42',hard:false}),()=>now);
 const internal=m as any;
 info.Config.Labels['kamakura.config']=internal.fingerprint('42','stable-policy');
 internal.guards={network:async()=>{calls.push('network');return ['172.30.0.1'];},ready:async()=>{calls.push('guard-ready');return {container:guardBox,identity:'stable-policy',namespace:'net:[123]'};}};
 internal.processNetworkNamespace=async()=>{calls.push('netns');return 'net:[123]';};
 internal.execute=async(_c:unknown,cmd:string)=>{calls.push(cmd.startsWith('du ') ? 'du' : 'cmd:'+cmd);return {output:cmd.startsWith('du ')?'1048576\t/work\n':'ok\n',exitCode:0,timedOut:false,truncated:false};};
 await m.run('42','echo 1');
 now+=2000;
 await m.run('42','echo 2');
 assert.deepEqual(calls,['network','guard-ready','netns','du','cmd:echo 1','cmd:echo 2']);
 // After 30s TTL expires, full verification and du run again.
 now+=31000;
 await m.run('42','echo 3');
 assert.deepEqual(calls,['network','guard-ready','netns','du','cmd:echo 1','cmd:echo 2','network','guard-ready','netns','du','cmd:echo 3']);
});

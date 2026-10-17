import {test} from 'node:test';
import assert from 'node:assert/strict';
import {replyFailureGate,failureNotice} from '../src/reply-failure.js';
const deadline = () => new DOMException('sensitive provider details', 'TimeoutError');
test('current deadline before delivery permits only a safe notice',()=>{
 const gate=replyFailureGate(()=>true);
 assert.equal(gate.shouldNotify(deadline()),true);
 assert.equal(gate.shouldNotify(new DOMException('cancelled','AbortError')),true);
 assert.equal(gate.shouldNotify(new Error('unrecognized error')),false);
 assert.equal(gate.shouldNotify({name:'TimeoutError'}),false);
 gate.deliveryStarted();assert.equal(gate.shouldNotify(deadline()),false);
});
for(const kind of ['text','voice','reaction','uncertain transport send'])test(`${kind} attempt excludes timeout notice`,()=>{
 const gate=replyFailureGate(()=>true);gate.deliveryStarted();assert.equal(gate.shouldNotify(deadline()),false);
});
test('superseded or stopped coordinator cannot deliver or notify',()=>{
 let current=true;const gate=replyFailureGate(()=>current);current=false;
 assert.equal(gate.current(),false);assert.equal(gate.shouldNotify(deadline()),false);
 assert.throws(()=>gate.deliveryStarted(),/unavailable/);
 assert.throws(()=>gate.noticeStarted(),/unavailable/);
});
test('closed generation rejects late delivery and permits exactly one current notice',()=>{
 const gate=replyFailureGate(()=>true);gate.close();
 assert.equal(gate.current(),false);
 assert.throws(()=>gate.deliveryStarted(),/unavailable/);
 assert.equal(gate.shouldNotify(deadline()),true);
 gate.noticeStarted();assert.equal(gate.shouldNotify(deadline()),false);
 assert.throws(()=>gate.noticeStarted(),/unavailable/);
});
test('queued late tool cannot deliver after deadline notice',async()=>{
 const gate=replyFailureGate(()=>true);let calls=0;
 let release!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve;});
 const late=(async()=>{await pending;gate.deliveryStarted();calls++;})();
 gate.close();gate.noticeStarted();release();
 await assert.rejects(late,/unavailable/);assert.equal(calls,0);
});
test('a wrapper entered before synthesis or pacing suppresses notice',async()=>{
 const gate=replyFailureGate(()=>true);gate.deliveryStarted();await Promise.resolve();gate.close();
 assert.equal(gate.current(),false);assert.equal(gate.shouldNotify(deadline()),false);
});
test('notice superseded before it begins is never attempted',()=>{
 let current=true;const gate=replyFailureGate(()=>current);gate.close();
 assert.equal(gate.shouldNotify(deadline()),true);current=false;
 assert.throws(()=>gate.noticeStarted(),/unavailable/);
});

test('a current turn that delivered nothing always gets a safe notice kind',()=>{
 const gate=replyFailureGate(()=>true);
 assert.equal(gate.noticeKind(deadline()),'timeout');
 assert.equal(gate.noticeKind(new Error('provider 500 with sensitive body')),'failure');
 assert.equal(gate.noticeKind({name:'TimeoutError'}),'failure');
 gate.deliveryStarted();assert.equal(gate.noticeKind(new Error('late')),undefined);
});
test('superseded turns get no notice kind',()=>{
 let current=true;const gate=replyFailureGate(()=>current);current=false;
 assert.equal(gate.noticeKind(new Error('x')),undefined);
});
test('after a worker handoff the notice never invites a retry that would duplicate the task',()=>{
 for(const kind of ['timeout','failure'] as const){
  assert.match(failureNotice(kind,true),/started that in the background/);assert.doesNotMatch(failureNotice(kind,true),/try again/);
  assert.match(failureNotice(kind,false),/try again/);
 }
});

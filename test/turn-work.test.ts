import test from 'node:test';
import assert from 'node:assert/strict';
import { tool } from 'ai';
import { z } from 'zod';
import { turnWork } from '../src/turn-work.js';
import { taskProgress } from '../src/task-progress.js';
const options={toolCallId:'test',messages:[]};
test('quick tools do not require announcements but stale turns remain blocked',async()=>{
 let current=true;let executions=0;const progress=taskProgress(async()=>{throw new Error('quick task should not announce');},()=>false,()=>current);
 const tools=progress.guard({work:tool({inputSchema:z.object({}),execute:async()=>++executions})});
 await tools.work.execute!({},options);assert.equal(executions,1);
 current=false;await assert.rejects(()=>tools.work.execute!({},options) as Promise<unknown>,/superseded/);assert.equal(executions,1);
});
test('progress remains pending through work and clears only on result delivery',async()=>{
 const state=turnWork();state.sent('checking now','progress');assert.ok(state.needsWork);assert.equal(state.canEnd(),false);
 const tools=state.guard({work:tool({inputSchema:z.object({}),execute:async()=>({ok:true})})});
 await tools.work.execute!({},options);assert.ok(state.pending);assert.equal(state.needsWork,false);assert.equal(state.canEnd(),false);
 state.sent('it works','answer');assert.equal(state.canEnd(),true);
});
test('unmarked legacy promises cannot end after intent alone; failures still need a real blocker',async()=>{
 const state=turnWork();state.sent("i'll open the page");assert.ok(state.needsWork);
 state.sent('one moment');assert.equal(state.canEnd(),false);
 const tools=state.guard({work:tool({inputSchema:z.object({}),execute:async()=>{throw new Error('offline');}})});
 await assert.rejects(()=>tools.work.execute!({},options) as Promise<unknown>,/offline/);
 assert.equal(state.needsWork,false);assert.equal(state.canEnd(),false);state.sent('the site is offline');assert.equal(state.canEnd(),true);
});

// Nov 19: "ok opening it on your mac" and nothing ran; then "still going" three times while nothing ran on the Mac.
test('her own ways of saying "on it" are promises when she can work; "still going" only when nothing is running', async () => {
  const { turnWork } = await import('../src/turn-work.js');
  for (const said of ['ok opening it on your mac', 'one sec while i read it', 'fine trying the mac directly', 'on it', 'lemme look at your claude usage', 'still going terminal one\'s at it now']) {
    const w = turnWork(true, false); w.sent(said, 'chat'); assert.ok(w.pending && w.needsWork, said);
  }
  const busy = turnWork(true, true); busy.sent('still going', 'chat');
  assert.ok(!busy.pending, 'a worker really is running');
  const guest = turnWork(false, false); guest.sent('on it', 'chat');
  assert.ok(!guest.pending, 'banter from someone with no tools to keep it is not a promise');
  for (const line of ['looking good tho', 'trying my best here', 'getting old bro']) { const w = turnWork(true, false); w.sent(line, 'chat'); assert.ok(!w.pending, line); }
  const chat = turnWork(true, false); chat.sent('lol ok', 'chat'); chat.sent('looking good tho, the new kernel fixed my wifi and the fans are quiet now finally', 'chat');
  assert.ok(!chat.pending, 'a long chat line that starts with "looking" is not one');
});

test('a second "still going" in a chat is sent back for what is actually happening', async () => {
  const { chatTools } = await import('../src/chat-tools.js');
  const sent: string[] = [];
  const m = { transport: 'whatsapp', chatId: '120363000000000015@g.us', id: 's1', sender: 'owner', senderId: '6612253948', text: 'Progress??', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false };
  const recent = [{ role: 'user' as const, text: 'Progress??', at: Date.now() - 60000 }, { role: 'assistant' as const, text: "still going terminal one's at it now", at: Date.now() - 50000 }];
  const tools = chatTools(m as never, {} as never, { current: () => true, send: async (t: string) => { sent.push(t); }, react: async () => {} }, recent, () => {}) as Record<string, { execute: (i: object, o: object) => Promise<unknown> }>;
  const refused = await tools.send_message!.execute({ text: "it's still going bro", purpose: 'progress' }, { toolCallId: 't', messages: [] }) as { sent: boolean; reason?: string };
  assert.equal(refused.sent, false); assert.match(refused.reason!, /what it is doing right now/);
  await tools.send_message!.execute({ text: 'its uploading to the group now', purpose: 'progress' }, { toolCallId: 't', messages: [] });
  assert.deepEqual(sent, ['its uploading to the group now']);
});

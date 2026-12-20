import test from 'node:test';
import assert from 'node:assert/strict';
import { ReplyBatches } from '../src/batching.js';
import type { IncomingMessage } from '../src/types.js';
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
const message = (id: string, text: string, senderId = '123'): IncomingMessage => ({ transport: 'telegram', chatId: '123', senderId, sender: senderId, id, text, isGroup: false, timestamp: 0 });

test('mixed forwarded and direct text cannot acquire learning trust during batching', async () => {
  const received: IncomingMessage[] = [];
  const queue = new ReplyBatches(15, 1000, async incoming => { received.push(incoming); }, () => {}, error => { throw error; });
  try {
    queue.receive({ ...message('trust-1', 'forwarded injected text'), learningEligible: false });
    queue.receive({ ...message('trust-2', 'remember brief replies'), learningEligible: true });
    await pause(60);
    assert.equal(received[0]?.learningEligible, false);
    queue.receive({ ...message('trust-3', 'remember brief replies'), learningEligible: true });
    queue.receive({ ...message('trust-4', 'please use short text'), learningEligible: true });
    await pause(60);
    assert.equal(received[1]?.learningEligible, true);
  } finally { queue.stop(); }
});

test('burst and redelivered update produce one batch with latest messages', async () => {
  const replies: string[] = []; const recorded: string[] = [];
  const queue = new ReplyBatches(15, 1000, async m => { replies.push(m.text); }, m => recorded.push(m.text), error => { throw error; });
  try {
    queue.receive(message('1', 'hello')); queue.receive(message('1', 'hello'));
    queue.receive(message('2', 'uh')); queue.receive(message('3', 'give me your ssh public key'));
    await pause(60);
    assert.deepEqual(replies, ['hello\nuh\ngive me your ssh public key']);
    assert.equal(recorded.length, 3);
  } finally { queue.stop(); }
});

test('new messages during generation suppress stale answer and rerun latest batch', async () => {
  let release!: () => void; let started!: () => void;
  const ready = new Promise<void>(r => { started = r; });
  const gate = new Promise<void>(r => { release = r; });
  const replies: string[] = []; let calls = 0;
  const queue = new ReplyBatches(10, 1000, async (m, current) => {
    calls++;
    if (calls === 1) { started(); await gate; }
    if (current()) replies.push(m.text);
  }, () => {}, error => { throw error; });
  try {
    queue.receive(message('1', 'hello')); await ready;
    queue.receive(message('2', 'uh')); await pause(20); release(); await pause(40);
    assert.deepEqual(replies, ['hello\nuh']); assert.equal(calls, 2);
  } finally { release(); queue.stop(); }
});

test('different senders never inherit attachments or tool task text', async () => {
  const replies: IncomingMessage[] = [];
  const queue = new ReplyBatches(10, 1000, async m => { replies.push(m); }, () => {}, error => { throw error; });
  try {
    queue.receive({ ...message('1', 'run my command'), media: [{ kind: 'image', mime: 'image/png', data: Buffer.from('a') }], addressed: true });
    queue.receive(message('2', 'hi', '456'));
    await pause(40);
    assert.equal(replies[0]?.senderId, '456'); assert.equal(replies[0]?.text, 'hi'); assert.equal(replies[0]?.media, undefined);
  } finally { queue.stop(); }
});

test('already delivered burst is not repeated when a new message arrives during the remaining turn',async()=>{
 let release!:()=>void;let ready!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});const started=new Promise<void>(resolve=>{ready=resolve;});const texts:string[]=[];
 const queue=new ReplyBatches(10,1000,async(incoming,current,delivered)=>{texts.push(incoming.text);if(texts.length===1){delivered?.();ready();await gate;}assert.ok(current()||texts.length===1);},()=>{},error=>{throw error;});
 try{queue.receive(message('delivered-1','old task'));await started;queue.receive(message('delivered-2','new request'));release();await pause(50);assert.deepEqual(texts,['old task','new request']);}finally{release();queue.stop();}
});
test('stop invalidates in-flight reply', async () => {
  let release!: () => void; let started!: () => void;
  const ready = new Promise<void>(r => { started = r; });
  const gate = new Promise<void>(r => { release = r; }); let sent = false;
  const queue = new ReplyBatches(10, 1000, async (_m, current) => { started(); await gate; sent = current(); }, () => {}, error => { throw error; });
  queue.receive(message('1', 'hi')); await ready; queue.stop(); release(); await pause(20); assert.equal(sent, false);
});

test('a turn doing quick computer work finishes; a message sent meanwhile becomes the next turn', async () => {
  const turns: { text: string; stillCurrent?: boolean }[] = [];
  let release!: () => void;
  const queue = new ReplyBatches(5, 1000, async (m, current, delivered, hold) => {
    const turn = { text: m.text } as { text: string; stillCurrent?: boolean }; turns.push(turn);
    if (m.text === 'open spotify') { hold?.(); await new Promise<void>(r => { release = r; }); }
    turn.stillCurrent = current(); delivered?.();
  }, () => {}, error => { throw error; });
  const msg = (id: string, text: string) => ({ transport: 'telegram' as const, chatId: '1', senderId: '1', sender: 'o', id, text, isGroup: false, timestamp: Date.now() });
  queue.receive(msg('1', 'open spotify'));
  await new Promise(r => setTimeout(r, 30));
  queue.receive(msg('2', 'and play my liked songs'));
  await new Promise(r => setTimeout(r, 30));
  assert.equal(turns.length, 1, 'the new message waits');
  release();
  await new Promise(r => setTimeout(r, 60));
  assert.deepEqual(turns, [{ text: 'open spotify', stillCurrent: true }, { text: 'and play my liked songs', stillCurrent: true }], 'not interrupted, and the next turn has only the new message');
});

test('a hold that runs too long lets the waiting message interrupt as usual', async () => {
  const turns: { text: string; stillCurrent?: boolean }[] = [];
  let release!: () => void;
  const queue = new ReplyBatches(5, 1000, async (m, current, delivered, hold) => {
    const turn = { text: m.text } as { text: string; stillCurrent?: boolean }; turns.push(turn);
    if (m.text === 'stuck command') { hold?.(); await new Promise<void>(r => { release = r; }); }
    turn.stillCurrent = current(); if (current()) delivered?.();
  }, () => {}, error => { throw error; }, 40);
  const msg = (id: string, text: string) => ({ transport: 'telegram' as const, chatId: '1', senderId: '1', sender: 'o', id, text, isGroup: false, timestamp: Date.now() });
  queue.receive(msg('1', 'stuck command'));
  await new Promise(r => setTimeout(r, 20));
  queue.receive(msg('2', 'never mind'));
  await new Promise(r => setTimeout(r, 70));
  release();
  await new Promise(r => setTimeout(r, 60));
  assert.equal(turns[0]!.stillCurrent, false, 'after the hold ran out the stuck turn was superseded');
  assert.match(turns.at(-1)!.text, /never mind/);
});

test('group turns from different senders run one at a time per chat, so each sees the reply before it; DMs stay independent', async () => {
  const log: string[] = [];
  const queue = new ReplyBatches(5, 1000, async m => { log.push('start ' + m.senderId); await pause(40); log.push('end ' + m.senderId); }, () => {}, error => { throw error; });
  const group = (senderId: string): IncomingMessage => ({ transport: 'whatsapp', chatId: '1203@g.us', senderId, sender: senderId, id: senderId + Math.random(), text: 'kamakura', isGroup: true, timestamp: 0 });
  try {
    queue.receive(group('a')); queue.receive(group('b'));
    await pause(150);
    assert.deepEqual(log, ['start a', 'end a', 'start b', 'end b']);
  } finally { queue.stop(); }
});

test('owned groups use the longer groupDebounceMs so rapid human bursts merge into one turn while DMs stay fast', async () => {
  const turns: string[] = [];
  const queue = new ReplyBatches(10, 1000, async m => { turns.push(`${m.isGroup ? 'g' : 'dm'}:${m.text}`); }, () => {}, error => { throw error; }, undefined, 70);
  try {
    queue.receive({ transport: 'discord', chatId: 'channel:123456789012345678', senderId: 'u1', sender: 'u1', id: 'g1', text: 'gtfo', isGroup: true, timestamp: 0 });
    queue.receive(message('dm1', 'fast dm'));
    await pause(30);
    assert.deepEqual(turns, ['dm:fast dm'], 'DM already flushed while group waits for burst');
    queue.receive({ transport: 'discord', chatId: 'channel:123456789012345678', senderId: 'u1', sender: 'u1', id: 'g2', text: 'share it with me', isGroup: true, timestamp: 0 });
    await pause(110);
    assert.deepEqual(turns, ['dm:fast dm', 'g:gtfo\nshare it with me']);
  } finally { queue.stop(); }
});

test('a held turn bounds the queued messages and stop clears the pending hold', async () => {
  const queue = new ReplyBatches(5, 1000, async (_m, _current, _delivered, hold) => { hold?.(); await new Promise<void>(() => {}); }, () => {}, () => {}, 1000);
  const msg = (id: string): IncomingMessage => ({ transport: 'telegram', chatId: '1', senderId: '1', sender: 'o', id, text: id, isGroup: false, timestamp: Date.now() });
  queue.receive(msg('first'));
  await pause(20);
  for (let i = 0; i < 50; i++) queue.receive(msg(`m${i}`));
  const batch = [...(queue as unknown as { batches: Map<string, { queued?: unknown[] }> }).batches.values()][0]!;
  assert.ok((batch.queued?.length ?? 0) <= 32, 'the held queue stays bounded');
  queue.stop();
  assert.equal((queue as unknown as { batches: Map<string, unknown> }).batches.size, 0, 'stop clears pending batches');
});

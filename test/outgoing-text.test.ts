import assert from 'node:assert/strict';
import {test} from 'node:test';
import {outgoingText,firstSentence,splitMessage} from '../src/outgoing-text.js';
import {chatDelivery} from '../src/chat-delivery.js';
test('strips Unicode and concatenated bare provider citations without changing content',()=>{
 assert.equal(outgoingText('Heater. citeturn0search2turn0search1'),'Heater.');
 assert.equal(outgoingText('Heater. citeturn0search2turn0search1'),'Heater.');
 assert.equal(outgoingText('citeturn12view3citeturn0search2turn0search1'),'');
 const content='[source](https://example.com/citeturn0search2turn0search1?q=1) I²R 中文 👍 `citeturn0search2turn0search1`\n```js\nconst cite = "citeturn0search2";\n```';
 assert.equal(outgoingText(content),content);
});
test('strips echoed history metadata and internal identifiers from a reply',()=>{
 assert.equal(outgoingText('yea. Just confirming I got it, nothing to do. [message A437D0972D18BD0250BF145F9FE9A9E6, source chat whatsapp:900000000000001@lid, sender discord-111111111111111111] discord-111111111111111111'),'yea. Just confirming I got it, nothing to do.');
 assert.equal(outgoingText('hello discord-111111111111111111'),'hello');
 assert.equal(outgoingText('see whatsapp:900000000000001@lid'),'see');
 assert.equal(outgoingText('<tool_call> <function=local_shell> <parameter=command> ls </parameter> </tool_call> on it'),'on it');
 assert.equal(outgoingText('<function=exec_py> done'),'done');
 assert.equal(outgoingText('NOTHING_TO_REPORT'),'');
 assert.equal(outgoingText('<end_turn>'),'');
 assert.equal(outgoingText('end_turn'),'');
 assert.equal(outgoingText('</end_turn>'),'');
 assert.equal(outgoingText('done <end_turn>'),'done');
 assert.equal(outgoingText('use end_turn to finish'),'use end_turn to finish');
 assert.equal(outgoingText('all done. UNAVAILABLE'),'all done.');
 // Code and links keep their own text.
  assert.equal(outgoingText('`[message x]` https://example.com/discord-111111111111111111'),'`[message x]` https://example.com/discord-111111111111111111');
});
test('reply control tags never reach a delivered bubble',()=>{
 assert.equal(outgoingText('<skip>'),'');
 assert.equal(outgoingText('hello<skip>'),'hello');
 assert.equal(outgoingText('<SKIP>'),'');
 assert.equal(outgoingText('<react:👍>'),'');
 assert.equal(outgoingText('done <react:🔥>'),'done');
 assert.equal(outgoingText('<React:ok> done'),'done');
 assert.equal(outgoingText('`<skip>` and ` <react:👍> `'),'`<skip>` and ` <react:👍> `','literal code keeps its text');
});
test('shared delivery strips text and voice before pacing, synthesis and recording; marker-only is silent',async()=>{
 const sent:string[]=[],spoken:string[]=[],recorded:string[]=[];
 const transport:any={send:async(_chat:string,text:string)=>{sent.push(text);},sendVoice:async()=>{}};
 const incoming:any={transport:'telegram',chatId:'1',id:'42'};
 const delivery=chatDelivery(transport,incoming,{current:()=>true,deliveryStarted:()=>{},pace:async()=>{},delivered:async(text)=>{if(text)recorded.push(text);},voice:{synthesize:async(text)=>{spoken.push(text);return Buffer.alloc(0);}}});
 await delivery.send('answer citeturn0search2');
 await delivery.voice!('answer citeturn0search2turn0search1');
 await delivery.send('citeturn0search2');
 await delivery.voice!('citeturn0search2turn0search1');
 assert.deepEqual(sent,['answer']);assert.deepEqual(spoken,['answer']);assert.deepEqual(recorded,['answer','answer']);
});

test('casual chat keeps one sentence and drops an appended reaction',()=>{
  assert.equal(firstSentence('fuck, let it go. barely worth the rage.'),'fuck, let it go.');
  assert.equal(firstSentence('that shit drains you, go crash already.'),'that shit drains you, go crash already.');
  assert.equal(firstSentence('what? no way.'),'what?');
  assert.equal(firstSentence('no. i am not doing that'),'no.');
  assert.equal(firstSentence('one clean thought'),'one clean thought');
});

test('supervisor bookkeeping copied from history is never sent', () => {
  assert.equal(outgoingText("Mac's back up.\n\n[checked against what the worker actually did; not supported: port 22 refused (it timed out)]"), "Mac's back up.");
  assert.equal(outgoingText('[the worker hit its 80-step limit after 80 steps; the supervisor is continuing it (1 of 2)] still going'), 'still going');
  assert.equal(outgoingText('see [the docs](https://example.com) [stopped at the limit]'), 'see [the docs](https://example.com) [stopped at the limit]');
  assert.equal(outgoingText('[i]aegis?[/i]'), 'aegis?');
  assert.equal(outgoingText('`[i]code[/i]` stays'), '`[i]code[/i]` stays');
  assert.equal(outgoingText("yeah i know, thats kind of the problem] i'll watch you two flail instead"), "yeah i know, thats kind of the problem. i'll watch you two flail instead");
  assert.equal(outgoingText('`arr[0]` and [keep me] stay'), '`arr[0]` and [keep me] stay');
});
test('a whole message in quotes goes out without them; a quote inside one stays',()=>{
 assert.equal(outgoingText('"the shower\'s not big enough for me and your ego"'),"the shower's not big enough for me and your ego");
 assert.equal(outgoingText('she said "hi" to me'),'she said "hi" to me');
});

test('long spacing and sentence punctuation complete promptly', () => {
  const spaces = ' '.repeat(24000);
  const punctuation = '!'.repeat(24000);
  const start = performance.now();
  assert.equal(outgoingText(spaces + 'hello'), 'hello');
  assert.equal(firstSentence('hello' + punctuation), 'hello' + punctuation);
  assert.ok(performance.now() - start < 50);
});

test('splitMessage never splits a surrogate pair', () => {
  const text = '😀'.repeat(100);
  const parts = splitMessage(text, 7);
  for (const part of parts) {
    assert.ok(!/[\uD800-\uDBFF]$/.test(part), 'no part ends with a lone high surrogate');
    assert.ok(!/^[\uDC00-\uDFFF]/.test(part), 'no part starts with a lone low surrogate');
  }
  assert.equal(parts.join(''), text, 'no character is lost or duplicated');
});

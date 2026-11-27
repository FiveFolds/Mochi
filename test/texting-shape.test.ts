import test from 'node:test';
import assert from 'node:assert/strict';

process.env.OPENAI_MODEL = 'deepseek/deepseek-v4.1-flash'; process.env.OPENAI_API_STYLE = 'chat';
const {brevityHint} = await import('../src/brain.js');

// Nov 18: 69% of her group replies were one-clause verdicts and 6% asked anything. The casual hints banned questions
// and second clauses outright, so every reply came out as a comment on the last message instead of texting back.
test('casual hints keep the length limits but let her text back instead of passing verdicts', () => {
  const tiny = brevityHint('guess what bro'), casual = brevityHint('man this new kernel broke my wifi again');
  for (const hint of [tiny, casual]) assert.doesNotMatch(hint, /no question|no follow-up question/, 'questions are allowed when she would ask');
  assert.match(tiny, /one to three words/, 'still tiny for a tiny message');
  assert.match(casual, /ask something back|carry the thread/);
  assert.match(casual, /not a verdict on what they said/);
  assert.match(brevityHint('yo'), /exactly one word/, 'a bare greeting is still one word');
});

// Nov 18 screenshot: "The donkey in the back" -> 12 words of correction; "Same thing bruh" -> a comeback built from his words.
test('a casual reply far longer than the message, or made of its words, is sent back for a rewrite', async () => {
  const {casualReplyIssue} = await import('../src/chat-tools.js');
  assert.match(casualReplyIssue('thats an 18th century engraving and the donkey is a horse, pocket', '[replying to Alice] The donkey in the back')!, /they wrote 5 words, you wrote 12/);
  assert.match(casualReplyIssue('same thing to a man who cant tell a horse from a donkey', 'Same thing bruh')!, /Too long|their own words/);
  assert.match(casualReplyIssue('same thing bro', 'Same thing bruh')!, /their own words/);
  for (const [them, her] of [['The donkey in the back', 'thats a horse lmao'], ['Same thing bruh', 'its really not'], ['fr', 'fr'], ['yo', 'yo'], ['man this new kernel broke my wifi again', 'which kernel, the 6.18 one?']])
    assert.equal(casualReplyIssue(her, them), undefined, `"${them}" -> "${her}" is fine`);
});

test('through a real group turn the long reply is bounced and the short rewrite is what goes out', async () => {
  const {think, reminders} = await import('../src/brain.js');
  const {config} = await import('../src/config.js');
  const {sandboxes} = await import('../src/sandbox.js');
  const {whatsappGroups} = await import('../src/whatsapp-groups.js');
  const group = '120363000000000011@g.us', owner = '6612253943';
  const key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  config.sandbox.allowed.add(owner); whatsappGroups().enable(group, owner);
  const reply = (name: string, args: object) => new Response(JSON.stringify({id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{index: 0, message: {role: 'assistant', content: '', tool_calls: [{id: 'k' + Math.random(), type: 'function', function: {name, arguments: JSON.stringify(args)}}]}, finish_reason: 'tool_calls'}], usage: {prompt_tokens: 1, completion_tokens: 1}}), {headers: {'content-type': 'application/json'}});
  let n = 0; const sent: string[] = []; const original = globalThis.fetch;
  globalThis.fetch = async () => {n++; return n === 1 ? reply('send_message', {text: 'thats an 18th century engraving and the donkey is a horse, pocket', finish_turn: true}) : n === 2 ? reply('send_message', {text: 'thats a horse lmao', finish_turn: true}) : reply('end_turn', {});};
  try {
    await think([], {transport: 'whatsapp', chatId: group, id: 'd1', sender: 'owner', senderId: owner, text: 'The donkey in the back', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false}, undefined, undefined, {history: {add: async () => {}, sessionFor: async () => ''} as never, delivery: {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}});
    assert.deepEqual(sent, ['thats a horse lmao']);
  } finally {globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; whatsappGroups().disable(group); await reminders.close(); sandboxes.stop();}
});

// The model collapses into one move (the quip) and cannot keep a mix across turns; the code picks the move.
test('moves follow a human-like mix shaped by the message', async () => {
  const {moveWeights, pickMove, moveLine} = await import('../src/texting-moves.js');
  const sum = (w: Record<string, number>) => Object.values(w).reduce((a, b) => a + b, 0);
  for (const t of ['why', 'bob wants to marry you', "God damn you're stupid", '[replying to Alice] Same thing bruh']) assert.ok(Math.abs(sum(moveWeights(t)) - 1) < 1e-9, t);
  assert.ok(moveWeights('why').plain >= 0.5, 'a question is mostly answered plainly');
  assert.ok(moveWeights("God damn you're stupid").jab > 0.5, 'an insult is mostly bitten back');
  const said = moveWeights('bob wants to marry you');
  assert.ok(said.share + said.ask >= 0.4 && said.huh + said.react >= 0.25, 'a statement mostly gets chatting, often just a bare "??" or reaction');
  assert.match(moveLine('huh'), /"\?\?"/);
  assert.equal(pickMove('bob wants to marry you', 0), 'share');
  assert.equal(pickMove('bob wants to marry you', 0.999), 'react');
  assert.match(moveLine('react'), /bare reaction/);
  // Over many turns the mix is mostly not jabs.
  let jabs = 0; for (let i = 0; i < 1000; i++) if (pickMove('bob wants to marry you', i / 1000) === 'jab') jabs++;
  assert.ok(jabs > 150 && jabs < 250, `about 20% jabs, got ${jabs / 10}%`);
});

test('a reused bit is spent; a short plain message is chat even with "why" in it', async () => {
  const {reusedBit, shortChat} = await import('../src/chat-tools.js');
  const her = (text: string) => ({role: 'assistant' as const, text, at: 0});
  const them = (text: string) => ({role: 'user' as const, text, at: 0});
  const recent = [them('The donkey in the back'), her('the donkey is a horse'), them('Same thing bruh'), her('cant tell a horse from a donkey'), them('kamakura'), her('what'), them('bob wants to marry you'), her('bob can want all he likes'), them('why')];
  assert.match(reusedBit('still a donkey guy either way', 'that was dan tho 💀', recent)!, /"donkey" bit/);
  assert.equal(reusedBit('lucas can sod off too', 'that was dan tho 💀', recent), undefined);
  assert.equal(reusedBit('whats the donkey doing', 'the donkey moved', recent), undefined, 'a word they are still using is the topic, not a bit');
  assert.ok(shortChat('why') && shortChat('[replying to Alice] that was dan tho 💀'));
  assert.ok(!shortChat('can you download the new episode of one piece for me please') && !shortChat('look https://x.com/a'));
});

// Nov 19: the people in her groups put a comma in 5% of messages, she put one in 33% ("bro what is this, homework?").
test('in a group a casual line runs on without the comma; lists, numbers and DMs keep theirs', async () => {
  const {groupCommas} = await import('../src/texting.js');
  assert.equal(groupCommas('bro what is this, homework?'), 'bro what is this homework?');
  assert.equal(groupCommas('then you cant come try one, tragic'), 'then you cant come try one tragic');
  for (const keep of ['cakes, tarts, croissants', '1,000 croissants by 6', 'see https://x.com/a, then', 'a\nb, c', 'x'.repeat(100) + ', ' + 'y'.repeat(30)]) assert.equal(groupCommas(keep), keep);
  const {chatTools} = await import('../src/chat-tools.js');
  for (const [isGroup, want] of [[true, ['bro what is this homework?']], [false, ['bro what is this, homework?']]] as const) {
    const sent: string[] = [];
    const m = {transport: 'whatsapp', chatId: isGroup ? '120363000000000012@g.us' : 'dm', id: 'b1', sender: 'owner', senderId: '6612253944', text: 'what do you make of this one', isGroup, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
    const tools = chatTools(m as never, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, undefined, undefined, true) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
    await tools.send_message!.execute({text: 'bro what is this, homework?', purpose: 'chat'}, {toolCallId: 't', messages: []});
    assert.deepEqual(sent, want, isGroup ? 'group' : 'DMs are as before');
  }
});

test('a reply that describes their message back and comments on it is sent back; talking to them is not', async () => {
  const {casualReplyIssue} = await import('../src/chat-tools.js');
  const them = '[replying to you] i accidentally pressed the base64 button on my keybaord';
  assert.match(casualReplyIssue('a base64 button on a keyboard, sure', them)!, /describes their message back/);
  assert.match(casualReplyIssue('bread falling, groundbreaking', 'look the bread is falling lol')!, /describes their message back/);
  for (const ok of ['theres no base64 button 💀', 'bro what is this, homework?', 'you pressed a base64 button, sure', 'base64 button?? 💀']) assert.equal(casualReplyIssue(ok, them), undefined, ok);
});

test('a message with nothing to talk about gets a reaction or a question, not a take', async () => {
  const {moveWeights} = await import('../src/texting-moves.js');
  for (const junk of ['[replying to you] [a long block of encoded text, not decoded]', '[replying to you] (User tag)', '(DSML tag) (lm_end tag)']) {
    const w = moveWeights(junk); assert.ok(w.react + w.huh >= 0.8 && w.share === 0, junk);
  }
});

// Nov 19: "wtf is that you encoding your keyboard now" to a base64 wall; "wtf is that???" was enough.
test('a reply to nothing is three words at most, and a long message does not buy a long reply', async () => {
  const {casualReplyIssue} = await import('../src/chat-tools.js');
  const wall = '[replying to you] [a long block of encoded text, not decoded]';
  assert.match(casualReplyIssue('wtf is that you encoding your keyboard now', wall)!, /nothing in their message to answer/);
  for (const ok of ['wtf is that???', '??', 'wtf']) assert.equal(casualReplyIssue(ok, wall), undefined, ok);
  assert.match(casualReplyIssue('is that code supposed to mean something', '[replying to you] (User tag)')!, /nothing in their message/);
  const {shortChat} = await import('../src/chat-tools.js');
  assert.ok(shortChat(wall) && shortChat('(DSML tag)') && !shortChat('[media attachment]'), 'a wall or a stray tag is a chat turn');
  const long = 'i accidentally pressed the base64 button on my keyboard yesterday while eating';
  assert.match(casualReplyIssue('you pressed a button that doesnt exist then hell of a keyboard', long)!, /Text back in 8 words or fewer/);
  assert.equal(casualReplyIssue('sure you did', long), undefined);
});

test('a short tease aimed at her mostly gets "??"; a question or a line about someone else does not', async () => {
  const {moveWeights} = await import('../src/texting-moves.js');
  for (const tease of ['kamakura got selective reading', "[replying to you] you're so slow", '[replying to you] cooked'])
    assert.ok(moveWeights(tease, true).huh >= 0.3, tease);
  for (const [text, toHer] of [['you coming tonight?', true], ['bob wants to marry you', false], ['why are you like this', true], ['kamakura this kernel broke my wifi again yesterday', true]] as const)
    assert.ok(moveWeights(text, toHer).huh <= 0.15, text);
});

// Nov 19: "fine" -> "fine". A person lets an exchange end there.
test('a message that only closes the exchange is a closer; a question, an answer to hers or a goodbye is not', async () => {
  const {closer, closesExchange} = await import('../src/texting-moves.js');
  for (const t of ['fine', 'Fine.', 'ok', 'okkk', 'k', 'bet', 'lol ok', 'ok bet', 'fine whatever', '[replying to you] fine', '\u{1F480}', '\u{1F44D}\u{1F3FB}', 'lmaooo'])
    assert.ok(closer(t), t);
  for (const t of ['fine?', 'ok so what now', 'gn', 'bye', 'why', 'fine by me but not him', 'ok send it', ''])
    assert.ok(!closer(t), t);
  const her = (text: string) => [{role: 'user', text: 'x'}, {role: 'assistant', text}];
  assert.ok(closesExchange('ok', her('done, its back up')));
  assert.ok(!closesExchange('ok', her('want me to download it?')), 'an ok to her question is a yes');
  assert.ok(!closesExchange('ok', her('want me to grab it? \u{1F440}')));
});

test('a closer mostly gets no turn at all; when she does answer she cannot send one back', async () => {
  const {think, reminders} = await import('../src/brain.js');
  const {sandboxes} = await import('../src/sandbox.js');
  const {chatTools} = await import('../src/chat-tools.js');
  const key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test-key';
  let calls = 0; const original = globalThis.fetch, random = Math.random;
  globalThis.fetch = async () => {calls++; return new Response(JSON.stringify({id: 'c', object: 'chat.completion', created: 1, model: 'm', choices: [{index: 0, message: {role: 'assistant', content: '', tool_calls: [{id: 'k', type: 'function', function: {name: 'end_turn', arguments: '{}'}}]}, finish_reason: 'tool_calls'}], usage: {prompt_tokens: 1, completion_tokens: 1}}), {headers: {'content-type': 'application/json'}});};
  const m = {transport: 'telegram', chatId: '6612253947', id: 'f1', sender: 'owner', senderId: '6612253947', text: 'fine', isGroup: false, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const conv = {history: {add: async () => {}, sessionFor: async () => ''} as never, delivery: {current: () => true, send: async () => {}, react: async () => {}}};
  try {
    Math.random = () => 0;
    await think([{role: 'assistant', text: 'its done', at: 1}], m as never, undefined, undefined, conv);
    assert.equal(calls, 0, 'left alone without a model call');
    Math.random = () => 0.99;
    await think([{role: 'assistant', text: 'its done', at: 1}], m as never, undefined, undefined, conv);
    assert.ok(calls > 0, 'now and then it still goes to the model');
  } finally {Math.random = random; globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; await reminders.close(); sandboxes.stop();}
  const sent: string[] = [];
  const tools = chatTools({...m, transport: 'whatsapp', chatId: '120363000000000014@g.us', isGroup: true} as never, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, undefined, undefined, true) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
  assert.deepEqual(await tools.send_message!.execute({text: 'fine', purpose: 'chat'}, {toolCallId: 't', messages: []}), {sent: false, reason: 'They closed the exchange ("fine", "ok", "lol"); sending one back is what a bot does. Leave it there: end_turn, or at most one emoji react.'});
  await tools.send_message!.execute({text: 'fine??', purpose: 'chat'}, {toolCallId: 't', messages: []});
  assert.deepEqual(sent, ['fine??'], 'a challenge is not a closer');
});

// Nov 18, the owner's DM: receipts, exit codes and a peer address in what should read like a text.
test('a short report loses its bookkeeping; asked-for output and code keep it', async () => {
  const {plainReport, keepVerbatim} = await import('../src/report-style.js');
  assert.equal(plainReport('done. funny-short.mp4, 908KB, 7s, went through to china (receipt dfa050d0…) and shooting squad (e44a4d18…), both came back sent'),
    'done. funny-short.mp4, 908KB, 7s, went through to china and shooting squad, both came back sent');
  assert.equal(plainReport('sent. taildrop accepted it, went to the `pixel` peer (100.77.188.52) with exit 0 and no errors, should be sitting in the tailscale inbox on your phone'),
    'sent. taildrop accepted it, went to the `pixel` peer, should be sitting in the tailscale inbox on your phone');
  for (const keep of ['your tailscale ip is 100.77.188.52', 'its on the mac', '```\nexit 0\n```']) assert.equal(plainReport(keep), keep);
  assert.ok(keepVerbatim('receipt dfa050d0', 'paste the full log'), 'asked-for output is the caller\'s to keep');
});

// Nov 20 screenshot: "eh" and "well" got 15-word AI aphorisms because neither was a closer, `share` fought the 4-word cap,
// and literary antithesis slipped through.
test('trail-off closers, unpunctuated questions, 1-2 word move weights, AI aphorisms and casual group pacing', async () => {
  const {closer, closesExchange, moveWeights} = await import('../src/texting-moves.js');
  const {casualReplyIssue} = await import('../src/chat-tools.js');
  const {casualGroupDelay, abortablePause} = await import('../src/texting-pace.js');
  for (const t of ['eh', 'well', 'sweet', 'anyways', 'oh', 'hmm', 'welp', 'oof', 'nvm']) assert.ok(closer(t), t);
  const her = (text: string) => [{role: 'user', text: 'x'}, {role: 'assistant', text}];
  assert.ok(closesExchange('eh', her('plagued is rough')));
  assert.ok(!closesExchange('sweet', her('which name are you joining as')), 'unpunctuated question still expects an answer');
  assert.ok(!closesExchange('well', her('worse off how')), 'unpunctuated question still expects an answer');
  assert.equal(moveWeights('eh').share, 0, '1-2 word statements never roll share');
  assert.equal(moveWeights('well').share, 0);
  assert.match(casualReplyIssue('plagued is a generous word for it', 'i implemented a new system on how she learns but its currently plagued')!, /aphorism/);
  assert.match(casualReplyIssue('notes is the easy bit making it stick breaks', 'notes on everyone')!, /aphorism|Too long/);
  const d = casualGroupDelay('hey did you see what happened', 'nah what happened', 1000, 0.5, 0.5);
  assert.ok(d.readMs >= 0 && d.readMs <= 7000 && d.typeMs >= 450 && d.typeMs <= 5000, JSON.stringify(d));
  const beat = casualGroupDelay('yo', 'sup', 0, 0.5, 0.05);
  assert.ok(beat.readMs > d.readMs, 'occasional extra beat adds natural pause');
  let cur = true;
  const p = abortablePause(5000, () => cur);
  setTimeout(() => { cur = false; }, 20);
  assert.equal(await p, false, 'superseded wait cancels promptly');
});

// Nov 20, right after /new: "fine tired", "notes on everyone ..." twice, and a plain-text reply that skipped every check.
test('a tiny line keeps its comma, a line is not run twice, and the plain-text fallback gets the casual checks too', async () => {
  const {groupCommas} = await import('../src/texting.js');
  assert.equal(groupCommas('fine, tired'), 'fine, tired');
  assert.equal(groupCommas('then you cant come try one, tragic'), 'then you cant come try one tragic');
  // Nov 25: never strip a comma between two full multi-word clauses ("always do, caramel one sells out first").
  assert.equal(groupCommas('always do, caramel one sells out first'), 'always do, caramel one sells out first');
  assert.equal(groupCommas('still standing, thanksgiving orders already piling up'), 'still standing, thanksgiving orders already piling up');
  const {reusedBit, chatTools} = await import('../src/chat-tools.js');
  const recent = [{role: 'user' as const, text: 'she still retains memories and notes on everyone tho', at: 1}, {role: 'assistant' as const, text: 'notes on everyone is the easy bit', at: 2}, {role: 'user' as const, text: 'well', at: 3}];
  assert.match(reusedBit('notes on everyone with no idea what to do with them', 'well', recent)!, /You just said "notes on everyone"/);
  assert.equal(reusedBit('cant read either huh', 'well', recent), undefined);
  const sent: string[] = []; let fallback: ((text: string, messages: never[], signal?: AbortSignal) => Promise<boolean>) | undefined;
  const m = {transport: 'whatsapp', chatId: '120363000000000016@g.us', id: 'fb1', sender: 'owner', senderId: '6612253950', text: 'why not', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  chatTools(m as never, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, (deliver: never) => {fallback = deliver;}, undefined, true);
  // Nov 22 reverses the second half of this: a casual group turn used to drop any reply that failed the style check,
  // which left direct asks unanswered (80 tokens generated, nothing sent). A message owed an answer now keeps the
  // first sentence instead of vanishing; an ordinary statement still gets the old drop.
  assert.equal(await fallback!('cause you said a thing and then had nothing behind it at all', []), true);
  const afterAsk = sent.slice();
  assert.deepEqual(afterAsk, ['cause you said a thing and then had nothing behind it at all']);
  // A message that owes no answer is still dropped when its reply fails the checks.
  const quiet = {transport: 'whatsapp', chatId: '120363000000000016@g.us', id: 'fb2', sender: 'owner', senderId: '6612253950', text: 'lol', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  let dropped: ((text: string, messages: never[], signal?: AbortSignal) => Promise<boolean>) | undefined;
  chatTools(quiet as never, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, (deliver: never) => {dropped = deliver;}, undefined, true);
  assert.equal(await dropped!('cause you said a thing and then had nothing behind it at all', []), false);
});

// Nov 20: "not a chance, prick" and "cant open that so its useless as an argument" on a bare Klipy GIF link.
test('bare GIF links stay casual (<=4 words) and stiff movie-villain / debate-club lines are bounced', async () => {
  const {bareGifLink} = await import('../src/image-search.js');
  const {casualReplyIssue} = await import('../src/chat-tools.js');
  assert.ok(bareGifLink('https://klipy.com/gifs/animation-cartoons-GUb'));
  assert.ok(bareGifLink('[replying to you] https://tenor.com/view/cat-stare-gif-123 💀'));
  assert.ok(!bareGifLink('send this gif to china https://tenor.com/view/cat-stare-gif-123'));
  assert.ok(!bareGifLink('https://example.com/article'));
  assert.match(casualReplyIssue('cant open that so its useless as an argument', 'https://klipy.com/gifs/animation-cartoons-GUb')!, /GIF link/);
  for (const ok of ['its not loading', 'cant see it', 'broken link', '??']) assert.equal(casualReplyIssue(ok, 'https://klipy.com/gifs/animation-cartoons-GUb'), undefined, ok);
  assert.match(casualReplyIssue('not a chance, prick', 'come on do it')!, /stiff or scripted/);
  assert.match(casualReplyIssue('useless as an argument', 'look at this proof')!, /stiff or scripted/);
  for (const stock of ['bold words from a hyperos apologist', 'says the guy who cant read', 'keep dreaming', 'then you cant come try one, tragic', 'not happening', 'cope'])
    assert.match(casualReplyIssue(stock, 'you are so mid at baking and you know it')!, /stiff or scripted/, stock);
  for (const plain of ['hell nah', 'fuck no lmao', 'thats tragic about your cat', 'bold move tbh']) assert.equal(casualReplyIssue(plain, 'you are so mid at baking and you know it'), undefined, plain);
  for (const ok of ['hell nah', 'fuck no', 'fuh nah']) assert.equal(casualReplyIssue(ok, 'come on do it'), undefined, ok);
  const {shortChat, reusedBit, stripRepeatedTic} = await import('../src/chat-tools.js');
  for (const ask of ['wdym', 'Kamakura tell him', 'what happened', 'now get to fucking work']) assert.equal(shortChat(ask), false, ask);
  assert.equal(casualReplyIssue('the external drive disconnected earlier so forgejo went down', 'so why did it go down?'), undefined, 'questions get room for a real answer');
  // Nov 25: "bro" hit 31% of replies; repeating bro/man/bruh within 4 replies is bounced or stripped on fallback.
  const recent = [{role: 'assistant' as const, text: '16 gigs is plenty for you bro', at: 1}];
  assert.match(reusedBit('pick a number bro', '40 gb ram', recent)!, /already used "bro"/);
  assert.equal(reusedBit('pick a number', '40 gb ram', recent), undefined);
  assert.equal(stripRepeatedTic('pick a number bro', '40 gb ram', recent), 'pick a number');
  assert.equal(stripRepeatedTic('bro i never said yes', 'you promised', recent), 'i never said yes');
  assert.equal(stripRepeatedTic('bro is cooked', 'look at him', recent), 'bro is cooked', 'grammatical subject stays intact');
  // Nov 25 realism audit: AI antithesis, generous tail, gng tic, trailing then/though/obviously crutches, and "so ..." opener loops.
  assert.match(casualReplyIssue('five days is generous honestly', 'i have 5 days left on my trial')!, /aphorism/);
  assert.match(casualReplyIssue('40x isnt an investment its a coin flip', 'look at this crazy leverage trade')!, /aphorism/);
  const gngRecent = [{role: 'assistant' as const, text: 'do it then gng', at: 1}];
  assert.match(reusedBit('you asked first gng', 'what are you talking about', gngRecent)!, /already used "gng"/);
  assert.equal(stripRepeatedTic('you asked first gng', 'what are you talking about', gngRecent), 'you asked first');
  const crutchRecent = [{role: 'assistant' as const, text: 'so indias beating you on points then', at: 1}, {role: 'assistant' as const, text: 'so youre an import then', at: 2}];
  assert.match(reusedBit('lucas is down bad then', 'he lost 1k', crutchRecent)!, /ended a recent reply with "then"/);
  assert.match(reusedBit('so you just get pinned', 'i train wrestling', crutchRecent)!, /started several recent replies with "so \.\.\."/);
});

test('two-clause commas and two short sentences split into back-to-back bubbles with inter-bubble pacing', async () => {
  const {splitCasualThoughts, textLike, bubbleParts} = await import('../src/texting.js');
  const {interBubbleDelay} = await import('../src/texting-pace.js');
  const {casualReplyIssue} = await import('../src/chat-tools.js');
  // Comma-separated independent clauses split cleanly into 2 bubbles.
  assert.deepEqual(bubbleParts(textLike('always do, caramel one sells out first', false, true)), ['always do', 'caramel one sells out first']);
  assert.deepEqual(bubbleParts(textLike('surviving lol, thanksgiving orders are already piling up', false, true)), ['surviving lol', 'thanksgiving orders are already piling up']);
  // Two short sentences split cleanly into 2 bubbles instead of deleting the second sentence.
  assert.deepEqual(bubbleParts(textLike('Yeah we do. The caramel one sells out first.', false, true)).map(p => textLike(p)), ['yeah we do', 'the caramel one sells out first']);
  assert.deepEqual(bubbleParts(textLike('Oh wait? Since when?', false, true)).map(p => textLike(p)), ['oh wait?', 'since when?']);
  // Single-word tags, lists, tiny lines, and conjunction joins stay one bubble.
  assert.equal(splitCasualThoughts('bro what is this, homework?'), 'bro what is this, homework?');
  assert.equal(splitCasualThoughts('fine, tired'), 'fine, tired');
  assert.equal(splitCasualThoughts('cakes, tarts, croissants'), 'cakes, tarts, croissants');
  assert.equal(splitCasualThoughts('if you want, i can redo it'), 'if you want i can redo it');
  // A natural 2-bubble batch passes casualReplyIssue without getting bounced into telegraphic fragments.
  assert.equal(casualReplyIssue('surviving lol, thanksgiving orders are already piling up', 'hows the shop'), undefined);
  assert.equal(casualReplyIssue('yeah we do. the caramel one sells out first', 'do you guys do apple pie?'), undefined);
  // Inter-bubble typing delay stays within realistic human bounds.
  const gap = interBubbleDelay('the caramel one sells out first', 0.5);
  assert.ok(gap.pauseMs >= 200 && gap.pauseMs <= 600 && gap.typeMs >= 550 && gap.typeMs <= 1600, JSON.stringify(gap));
  // Nov 25 live catches: expanded stiff clichés, trailing "huh" loop, third-person self-reference, and FallbackStyleError.
  const {reusedBit, FallbackStyleError, chatTools} = await import('../src/chat-tools.js');
  const {config} = await import('../src/config.js');
  const bot = config.botName.split(/\s+/)[0] || 'Kamakura';
  for (const cliché of ["that's what i thought", 'owning it is kind of my thing', 'would i now', 'bit dramatic for a chat']) {
    assert.match(casualReplyIssue(cliché, 'whatever man')!, /stiff or scripted/, cliché);
  }
  assert.match(casualReplyIssue("she's right here", `what do you think about ${bot}`)!, /third person/);
  assert.match(reusedBit("mute button's broken huh", 'failed so bad', [{role: 'assistant', text: 'down bad huh', at: 1}])!, /ended a recent reply with "huh"/);
  const sent: string[] = [];
  let fb: ((text: string, messages: never[], signal?: AbortSignal, retry?: boolean) => Promise<boolean>) | undefined;
  const gm = {transport: 'discord', chatId: 'channel:1', id: 'f9', sender: 'owner', senderId: '6612253950', text: 'yes', isGroup: true, addressed: true, authenticatedOwner: true, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  chatTools(gm as never, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, [], () => {}, () => {}, () => true, undefined, (deliver: never) => {fb = deliver;}, undefined, true);
  await assert.rejects(fb!("bold of you to assume i wouldn't", [], undefined, true), FallbackStyleError);
});

// Nov 26-27: "yo" -> "yo", "wsg" -> "sup", "idk" -> "same", "i'm bored asf" -> "nah same", then three questions in a row
// about a visa, and a laugh followed by what was in the screenshot.
test('she does not hand their line back, interview them, or explain the joke after laughing', async () => {
  const {casualReplyIssue, mirrorsThem, interviews} = await import('../src/chat-tools.js');
  const line = (role: string, text: string) => ({role, text, at: 1}) as never;
  assert.match(mirrorsThem('yo', 'yo', [line('assistant', "what's up")])!, /already said hi/);
  assert.match(mirrorsThem('bored', 'bored', [])!, /their own line/);
  assert.match(mirrorsThem('sup', 'wsg', [line('assistant', "what's up"), line('assistant', 'yo')])!, /already said hi/);
  assert.match(mirrorsThem('same', 'idk', [])!, /mirrors/);
  assert.match(mirrorsThem('nah same', "i'm bored asf", [line('assistant', 'same')])!, /mirrors/);
  assert.equal(mirrorsThem('what', 'yo', [line('assistant', "what's up")]), undefined, 'answering a poke is fine');
  assert.equal(mirrorsThem('hey', 'hey', []), undefined, 'a first hello gets one back');
  assert.equal(mirrorsThem('fine??', 'fine', []), undefined, 'a challenge is not a copy');
  const asked = [line('assistant', 'legal where, canada?'), line('user', 'Nigeria 😭'), line('assistant', "wait you're not even legal in nigeria yet??")];
  assert.match(interviews('since when did the visa lapse', asked)!, /interview/);
  assert.equal(interviews('so youre a fugitive now 😭', asked), undefined);
  assert.equal(interviews('since when', [line('assistant', 'which one?'), line('assistant', 'lmao')]), undefined, 'one question is not an interview');
  assert.match(casualReplyIssue('lmaoo "that profile you got white" is such a wild opener 💀', 'i found that 😭')!, /laughed and then explained/);
  assert.match(casualReplyIssue('"the shower\'s not big enough for me and your ego"', 'Nino hop in with me into the shower')!, /quotes what they said/);
  assert.equal(casualReplyIssue('he said "go to bed" lol', 'what exactly did he say'), undefined, 'asked for the words, she can quote them');
  assert.match(casualReplyIssue('no way you actually found that one', 'i found that 😭', {move: 'react'})!, /bare reaction/);
  for (const ok of ['LMAOOO', '😭', 'lmao of course you did']) assert.equal(casualReplyIssue(ok, 'i found that 😭', {move: 'react'}), undefined, ok);
});

test('a video, post or picture shown in a group is chat; a request about one is not', async () => {
  const {sharedToReact} = await import('../src/chat-tools.js');
  assert.ok(sharedToReact('[replying to you] https://youtu.be/V6almbQ3DPw?si=ca1UEmHIIdFy1eqe', 0, true, true));
  assert.ok(!sharedToReact('[replying to you] https://youtu.be/V6almbQ3DPw', 0, true, false), 'a video she cannot watch is not something she saw');
  assert.ok(!sharedToReact('https://www.reddit.com/r/x/comments/y', 0, true, true), 'a post she does not open either');
  assert.ok(sharedToReact('i found that 😭', 1, true));
  assert.ok(sharedToReact('[replying to you] [sticker]', 1, true));
  for (const [text, images, group] of [['summarize this https://youtu.be/V6almbQ3DPw', 0, true], ['what is this https://youtu.be/x', 0, true], ['https://github.com/pystardust/ani-cli', 0, true], ['they revamped the YouTube UI [Attachment not opened.]', 0, true], ['i found that 😭', 1, false], ['can you check this', 1, true], ['lol', 0, true]] as [string, number, boolean][])
    assert.equal(sharedToReact(text, images, group, true), false, text);
});

// Since Nov 25 28% of her turns were two bubbles, nearly all a reaction and then a punchline.
test('right after a two-bubble turn she sends one, keeping the question when the second part is one', async () => {
  const {doubledRecently, onePart, chatTools} = await import('../src/chat-tools.js');
  const line = (role: string, text: string) => ({role, text, at: 1}) as never;
  const doubled = [line('user', 'do you love me'), line('assistant', 'yeah dummy'), line('assistant', 'unfortunately for me'), line('user', 'kiss me')];
  assert.ok(doubledRecently(doubled));
  assert.ok(!doubledRecently([line('user', 'a'), line('assistant', 'b'), line('user', 'c'), line('assistant', 'd')]));
  assert.ok(!doubledRecently([line('user', 'a'), line('assistant', 'b'), line('assistant', '[sent a sticker]')]), 'a sticker is not a bubble');
  assert.equal(onePart('true\nniche feature nobody would build'), 'true');
  assert.equal(onePart('oh\nwhat about drm?'), 'what about drm?');
  const sent: string[] = [];
  const m = {transport: 'whatsapp', chatId: '120363000000000015@g.us', id: 'd1', sender: 'Ann (guest)', senderId: 'wa-guest:1@s.whatsapp.net', text: 'kiss me', isGroup: true, addressed: true, authenticatedOwner: false, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
  const tools = chatTools(m as never, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, doubled, () => {}, () => {}, () => true, undefined, undefined, undefined, true) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
  await tools.send_message!.execute({text: 'ew, go brush your teeth', purpose: 'chat'}, {toolCallId: 't', messages: []});
  assert.deepEqual(sent, ['ew'], 'one bubble, not "ew" and then the punchline');
});

// The owner, Nov 27: "nino hop into the shower with me" should get "bro WHAT??", "😭🙏🏻", then "you couldn't handle all
// of this anyway"; and "LMAO relax 😭 it's 9am" is two messages, "it's 9am" on its own.
test('a reaction goes out on its own before the line, and an emoji mid-line ends the bubble', async () => {
  const {splitCasualThoughts, reactionBubble} = await import('../src/texting.js');
  const {chatTools} = await import('../src/chat-tools.js');
  assert.equal(splitCasualThoughts("LMAO relax 😭 it's 9am"), "LMAO relax 😭\nit's 9am");
  for (const t of ["where'd that come from 💀", '😭 bro']) assert.equal(splitCasualThoughts(t), t, 'an emoji at either end stays');
  for (const t of ['bro WHAT??', '😭🙏🏻', 'LMAO relax 😭', 'WOAH WOAH WOAH']) assert.ok(reactionBubble(t), t);
  for (const t of ['true', 'cool', 'nah get lost 😭', 'you wish']) assert.ok(!reactionBubble(t), t);
  const line = (role: string, text: string) => ({role, text, at: 1}) as never;
  // She just sent two bubbles, so an ordinary second bubble would be held back; a reaction first is not.
  const doubled = [line('user', 'hey nino'), line('assistant', 'hey'), line('assistant', 'whats up'), line('user', 'x')];
  const turn = async (text: string, reply: string) => {
    const sent: string[] = [];
    const m = {transport: 'discord', chatId: 'channel:77', id: 'h' + text.length, sender: 'Ann (guest)', senderId: 'discord-guest:1', text, isGroup: true, addressed: true, authenticatedOwner: false, timestamp: Date.now(), credentialEligible: false, learningEligible: false};
    const tools = chatTools(m as never, {} as never, {current: () => true, send: async (t: string) => {sent.push(t);}, react: async () => {}}, doubled, () => {}, () => {}, () => true, undefined, undefined, undefined, true) as Record<string, {execute: (i: object, o: object) => Promise<unknown>}>;
    await tools.send_message!.execute({text: reply, purpose: 'chat'}, {toolCallId: 't', messages: []});
    return sent;
  };
  assert.deepEqual(await turn('nino hop into the shower with me', "bro WHAT??\n😭🙏🏻\nyou couldn't handle all of this anyway"), ['bro WHAT??', '😭🙏🏻', "you couldn't handle all of this anyway"]);
  assert.deepEqual(await turn('WOAH WOAH WOAH', "LMAO relax 😭 it's 9am"), ['LMAO relax 😭', "it's 9am"]);
  assert.deepEqual(await turn('would be useful but not really', 'true\nniche feature nobody would build'), ['true'], 'a verdict and a punchline still get one');
});

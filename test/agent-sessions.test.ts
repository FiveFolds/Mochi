import test from 'node:test';
import assert from 'node:assert/strict';
import { agentCommand, agentSessionTools, classify, excerpt, parseCapture, sq, sessionStore, startAgentWatch, type AgentSession } from '../src/agent-sessions.js';
import { bindLocalDM } from '../src/local-dm-context.js';
import { config } from '../src/config.js';
import type { LocalDevices } from '../src/local-devices.js';
import type { IncomingMessage } from '../src/types.js';

test('agent commands: resume and modes map to each CLI, ids are quoted', () => {
  assert.equal(agentCommand('claude'), 'claude');
  assert.equal(agentCommand('claude', 'last'), 'claude --continue');
  assert.equal(agentCommand('claude', "abc'1", 'auto_edits'), `claude --resume 'abc'\\''1' --permission-mode acceptEdits`);
  assert.equal(agentCommand('codex', 'last'), 'codex resume --last');
  assert.equal(agentCommand('codex', undefined, 'auto_edits'), 'codex --full-auto');
  assert.equal(agentCommand('gemini', 'last'), 'gemini --resume latest');
  assert.equal(sq("it's"), `'it'\\''s'`);
});

test('state comes from the visible screen: working, waiting, idle, exited', () => {
  assert.equal(classify('doing stuff\n✻ Thinking… (12s · esc to interrupt)\n> ', 'node', 'claude'), 'working');
  assert.equal(classify('Edit main.ts?\nDo you want to proceed?\n❯ 1. Yes\n  2. No', 'node', 'claude'), 'waiting');
  assert.equal(classify('Would you like to run the following command?\n▌ 1. Yes', 'codex', 'codex'), 'waiting');
  assert.equal(classify('Done. Tests pass.\n> \n? for shortcuts', 'node', 'claude'), 'idle');
  assert.equal(classify('bye\n__agent_exited__\n%', 'zsh', 'claude'), 'exited');
  assert.equal(classify('$ ls\nfoo', 'zsh', 'shell'), 'idle', 'a plain shell session never "exits" by being at a shell');
  const c = parseCapture('node\n__VISIBLE__\nvisible part\n__SCREEN__\nold line\nvisible part\n');
  assert.deepEqual([c.foreground, c.visible, c.screen, c.gone], ['node', 'visible part', 'old line\nvisible part', false]);
  assert.equal(parseCapture('__gone__\n__VISIBLE__\n__SCREEN__\n').gone, true);
  assert.equal(excerpt('╭────╮\n│ > │\n╰────╯\nAll done: 3 files changed\n? for shortcuts'), 'All done: 3 files changed');
});

test('the watcher tells the owner once per change: a permission prompt, then done, then exit', async () => {
  const owner = 'agent-owner', name = 'kamakura-claude-t1';
  const base: AgentSession = { name, agent: 'claude', owner, deviceId: 'd1', transport: 'discord', chat: 'dm:1', dir: '~', startedAt: 0, state: 'working', changedAt: 0, sentAt: 1 };
  sessionStore().upsert(base);
  const screens = [
    '✻ Working… (3s · esc to interrupt)', 'Do you want to make this edit to main.ts?\n❯ 1. Yes\n  2. No', 'Do you want to make this edit to main.ts?\n❯ 1. Yes\n  2. No',
    '✻ Working… (9s · esc to interrupt)', 'Edited main.ts; all 12 tests pass.\n> ', 'Edited main.ts; all 12 tests pass.\n> ', 'bye\n__agent_exited__\n%',
  ];
  let i = 0, now = 1000;
  const devices = { execute: async () => { const s = screens[Math.min(i++, screens.length - 1)]!; return { output: `node\n__VISIBLE__\n${s}\n__SCREEN__\n${s}\n`, exitCode: 0 }; } } as unknown as LocalDevices;
  const told: string[] = [];
  const watch = startAgentWatch(devices, { notify: async (_s, text) => { told.push(text); }, now: () => now }, 1e9);
  try {
    for (let k = 0; k < screens.length; k++) { await watch.tick(); now += 70000; }
    assert.equal(told.length, 3, JSON.stringify(told));
    assert.match(told[0]!, /^claude in claude-t1 needs you:[\s\S]*Do you want to make this edit to main\.ts\?[\s\S]*what should i tell it$/);
    assert.match(told[1]!, /^claude's done in claude-t1: /);
    assert.match(told[2]!, /^claude in claude-t1 closed: /);
  } finally { watch.stop(); sessionStore().remove(owner, name); }
});

test('agent_session_start reports a failed tmux start instead of recording a dead session', async () => {
  const owner = 'agent-start-owner';
  config.sandbox.allowed.add(owner);
  const incoming: IncomingMessage = { transport: 'telegram', chatId: owner, senderId: owner, sender: 'owner', authenticatedOwner: true, isGroup: false, id: 'm1', text: 'start', timestamp: Date.now(), learningEligible: false, credentialEligible: true };
  bindLocalDM(incoming, () => true, async () => {});
  const devices = {
    list: async () => [{ deviceId: 'd1', name: 'pc', connected: true, createdAt: 0 }],
    execute: async () => ({ output: 'tmux: create failed', exitCode: 1, structuredContent: { output: 'tmux: create failed', exitCode: 1 } }),
  } as unknown as LocalDevices;
  try {
    const tools = agentSessionTools(incoming, devices, () => true);
    await assert.rejects(() => tools.agent_session_start!.execute!({ agent: 'shell', dir: '~' }, { toolCallId: '1', messages: [] }), /Could not start shell/);
    assert.equal(sessionStore().all().filter(s => s.owner === owner).length, 0, 'no session is recorded');
  } finally {
    config.sandbox.allowed.delete(owner);
  }
});

test('a slow watcher tick is not re-entered by the next interval', async () => {
  const owner = 'agent-owner-3', name = 'kamakura-claude-t3';
  const record: AgentSession = { name, agent: 'claude', owner, deviceId: 'd1', transport: 'discord', chat: 'dm:1', dir: '~', startedAt: 0, state: 'working', changedAt: 0, sentAt: 1 };
  sessionStore().upsert(record);
  let polls = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const screen = 'Edited main.ts; all 12 tests pass.\n> ';
  const devices = { execute: async () => { polls++; await gate; return { output: `node\n__VISIBLE__\n${screen}\n__SCREEN__\n${screen}\n`, exitCode: 0 }; } } as unknown as LocalDevices;
  const watch = startAgentWatch(devices, { notify: async () => {}, now: () => 1000 }, 1e9);
  try {
    const first = watch.tick(), second = watch.tick();
    await second;
    assert.equal(polls, 1, 'the overlapping tick returned without polling');
    release();
    await first;
  } finally {
    watch.stop();
    sessionStore().remove(owner, name);
  }
});

test('the watcher saves state before telling, never re-notifies on a failed notice, skips sessions quiet for 3 hours and backs off failures', async () => {
  const owner = 'agent-owner-2', base: AgentSession = { name: 'kamakura-claude-t2', agent: 'claude', owner, deviceId: 'd1', transport: 'discord', chat: 'dm:1', dir: '~', startedAt: 0, state: 'working', changedAt: 0, sentAt: 1 };
  const stuck: AgentSession = { ...base, name: 'kamakura-claude-stuck', state: 'starting', changedAt: 0, sentAt: 0 };
  sessionStore().upsert(base); sessionStore().upsert(stuck);
  let now = 1000, polls = 0, notices = 0, fail = false;
  const screen = 'Edited main.ts; all 12 tests pass.\n> ';
  const devices = { execute: async (_o: string, _d: string, _a: string, args: { command: string }) => { if (args.command.includes('stuck')) throw new Error('should not poll a stale session'); polls++; if (fail) throw new Error('device offline'); return { output: `node\n__VISIBLE__\n${screen}\n__SCREEN__\n${screen}\n`, exitCode: 0 }; } } as unknown as LocalDevices;
  now = 4 * 3600000; sessionStore().upsert({ ...base, changedAt: now - 1000, sentAt: now - 1000 });
  const watch = startAgentWatch(devices, { notify: async () => { notices++; throw new Error('Due time must be within the next year'); }, now: () => now }, 1e9);
  try {
    await watch.tick(); now += 70000; await watch.tick(); now += 70000; await watch.tick();
    assert.equal(notices, 1, 'one attempt; the failed notice is not retried every poll');
    assert.equal(sessionStore().all().find(s => s.name === base.name)?.told, 'idle');
    fail = true; const before = polls;
    for (let k = 0; k < 6; k++) { now += 130000; await watch.tick(); }
    assert.ok(polls - before < 4, `failures back off (${polls - before} polls in 13 minutes)`);
  } finally { watch.stop(); sessionStore().remove(owner, base.name); sessionStore().remove(owner, stuck.name); }
});

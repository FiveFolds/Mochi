import test from 'node:test';
import assert from 'node:assert/strict';
import { agentCommand, classify, excerpt, parseCapture, sq, sessionStore, startAgentWatch, type AgentSession } from '../src/agent-sessions.js';
import type { LocalDevices } from '../src/local-devices.js';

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
  const owner = 'agent-owner', name = 'mochi-claude-t1';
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
    assert.match(told[0]!, /needs you:[\s\S]*Do you want to make this edit to main\.ts\?[\s\S]*tell me what to answer/);
    assert.match(told[1]!, /is done: /);
    assert.match(told[2]!, /exited/);
  } finally { watch.stop(); sessionStore().remove(owner, name); }
});

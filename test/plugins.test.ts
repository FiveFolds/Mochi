import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tool } from 'ai';
import { z } from 'zod';
import { validatePlugin, selectPlugins, registry } from '../src/plugins/index.js';
import { pluginRuntime } from '../src/plugins/runtime.js';
import { definePlugin, type KamakuraPlugin } from '../src/plugins/types.js';
import type { IncomingMessage } from '../src/types.js';

const message = { transport: 'telegram', chatId: '1', id: 'm1', sender: 'alice', text: 'hi', isGroup: false, timestamp: 1 } as IncomingMessage;

/** Spawn a clean process with only plugin config supplied, so config is read with those values. */
function probe(env: Record<string, string>, body: string) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ENABLE_PLUGINS|ENABLED_PLUGINS)$/.test(key)));
  return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', body], { env: { ...clean, ...env }, encoding: 'utf8' });
}
const state = "const {activePlugins,assertPlugins}=await import('./src/plugins/index.ts');const {pluginTools,pluginContext}=await import('./src/plugins/runtime.ts');assertPlugins();const m={transport:'telegram',chatId:'1',id:'m1',sender:'a',text:'hi',isGroup:false,timestamp:1};console.log(JSON.stringify({names:activePlugins.map(p=>p.name),tools:Object.keys(pluginTools(m)),context:await pluginContext(m)}));";

test('validatePlugin rejects malformed manifests and accepts the shipped registry', () => {
  for (const plugin of registry) validatePlugin(plugin);
  assert.throws(() => validatePlugin({ name: 'Bad', version: '1.0.0', permissions: ['tools'], tools: () => ({}) }), /must match/);
  assert.throws(() => validatePlugin({ name: 'ok', version: '  ', permissions: ['tools'], tools: () => ({}) }), /needs a version/);
  assert.throws(() => validatePlugin({ name: 'ok', version: '1.0.0', permissions: [] }), /no permissions/);
  assert.throws(() => validatePlugin({ name: 'ok', version: '1.0.0', permissions: ['context'], tools: () => ({}) }), /tools without the tools permission/);
  assert.throws(() => validatePlugin({ name: 'ok', version: '1.0.0', permissions: ['tools'] }), /declares the tools permission but provides no tools/);
});

test('selectPlugins honours order, requires and unknown names', () => {
  const alpha: KamakuraPlugin = { name: 'alpha', version: '1.0.0', permissions: ['tools'], tools: () => ({}) };
  const beta: KamakuraPlugin = { name: 'beta', version: '1.0.0', permissions: ['tools'], requires: ['NEEDED_KEY'], tools: () => ({}) };
  const all = selectPlugins([alpha, beta], ['alpha', 'beta'], () => true);
  assert.deepEqual(all.selected.map(p => p.name), ['alpha', 'beta']);
  assert.deepEqual(selectPlugins([alpha, beta], ['beta', 'alpha'], () => true).selected.map(p => p.name), ['beta', 'alpha']);
  const missing = selectPlugins([alpha, beta], ['alpha', 'beta'], key => key !== 'NEEDED_KEY');
  assert.deepEqual(missing.selected.map(p => p.name), ['alpha']);
  assert.deepEqual(missing.skipped.map(p => p.name), ['beta']);
  assert.deepEqual(selectPlugins([alpha], ['alpha', 'nope']).unknown, ['nope']);
});

test('plugins are inactive by default and do nothing', () => {
  const r = probe({ ENABLE_PLUGINS: 'false', ENABLED_PLUGINS: 'example' }, state);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { names: [], tools: [], context: '' });
});

test('enabling the example plugin wires its tool, context and hooks', () => {
  const r = probe({ ENABLE_PLUGINS: 'true', ENABLED_PLUGINS: 'example' }, state);
  assert.equal(r.status, 0, r.stderr);
  const value = JSON.parse(r.stdout) as { names: string[]; tools: string[]; context: string };
  assert.deepEqual(value.names, ['example']);
  assert.deepEqual(value.tools, ['roll_dice']);
  assert.match(value.context, /example plugin is active/);
});

test('assertPlugins throws on an unknown enabled name', () => {
  const body = "const {assertPlugins}=await import('./src/plugins/index.ts');try{assertPlugins();console.log('ok');}catch(error){process.stderr.write(String(error));process.exit(3);}";
  const r = probe({ ENABLE_PLUGINS: 'true', ENABLED_PLUGINS: 'nope' }, body);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /unknown plugin/);
});

test('pluginRuntime merges tools and context in registry order', async () => {
  const first = definePlugin({ name: 'first', version: '1.0.0', permissions: ['tools', 'context'], context: () => 'one', tools: () => ({ alpha: tool({ inputSchema: z.object({}), execute: async () => 'a' }) }) });
  const second = definePlugin({ name: 'second', version: '1.0.0', permissions: ['tools', 'context'], context: async () => 'two', tools: () => ({ beta: tool({ inputSchema: z.object({}), execute: async () => 'b' }) }) });
  const runtime = pluginRuntime([first, second]);
  assert.deepEqual(Object.keys(runtime.tools(message)), ['alpha', 'beta']);
  assert.equal(await runtime.context(message), 'one\ntwo');
});

test('a plugin surface is ignored unless it declares the permission', async () => {
  const plugin = definePlugin({ name: 'gated', version: '1.0.0', permissions: ['tools'], context: () => 'should not appear', tools: () => ({}) });
  const runtime = pluginRuntime([plugin]);
  assert.equal(await runtime.context(message), '');
});

test('a throwing plugin cannot break a turn and later plugins still run', async () => {
  let seen = false;
  const bad = definePlugin({ name: 'bad', version: '1.0.0', permissions: ['context', 'hooks'], context: () => { throw new Error('boom'); }, hooks: { onMessage: () => { throw new Error('boom'); }, onStartup: () => { throw new Error('boom'); } } });
  const good = definePlugin({ name: 'good', version: '1.0.0', permissions: ['context', 'hooks'], context: () => 'fine', hooks: { onMessage: () => { seen = true; } } });
  const runtime = pluginRuntime([bad, good]);
  assert.equal(await runtime.context(message), 'fine');
  assert.doesNotThrow(() => runtime.hooks.message(message));
  assert.equal(seen, true);
  await runtime.hooks.startup();
});

test('a second plugin cannot silently replace a tool another plugin provides', async () => {
  const { pluginRuntime } = await import('../src/plugins/runtime.js');
  const { tool } = await import('ai');
  const { z } = await import('zod');
  const make = (name: string, result: string) => ({ name, version: '1.0.0', permissions: ['tools'] as const, tools: () => ({ shared: tool({ description: name, inputSchema: z.object({}), execute: async () => result }) }) });
  const tools = pluginRuntime([make('first', 'one'), make('second', 'two')] as never).tools({} as never, true);
  assert.equal((tools.shared as { description?: string }).description, 'first');
});

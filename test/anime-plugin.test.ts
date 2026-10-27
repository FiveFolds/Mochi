import test from 'node:test';
import assert from 'node:assert/strict';
import { animeTools, animeSearchCommand, animeGetCommand, animePlugin, type AnimeRun } from '../src/plugins/anime/index.js';
import { pluginRuntime } from '../src/plugins/runtime.js';
import { registry } from '../src/plugins/index.js';
import type { IncomingMessage } from '../src/types.js';

const message = { transport: 'telegram', chatId: '1', id: 'm1', senderId: '1', sender: 'owner', text: 'download', isGroup: false, timestamp: 1 } as IncomingMessage;
const opts = { toolCallId: 'one', messages: [] };
const authorized = { allowed: () => true };

function recorder(result: Partial<AnimeRun> = {}) {
  const commands: string[] = [];
  const run = async (command: string): Promise<AnimeRun> => { commands.push(command); return { output: 'ok', exitCode: 0, timedOut: false, truncated: false, ...result }; };
  return { run, commands };
}

test('animeSearchCommand quotes the query and can route over ssh', () => {
  assert.equal(animeSearchCommand({ query: 'Frieren' }), "anime search 'Frieren'");
  assert.equal(animeSearchCommand({ query: 'Frieren', dub: true }), "anime search 'Frieren' --dub");
  assert.equal(animeSearchCommand({ query: "Bob's Burger" }), "anime search 'Bob'\\''s Burger'");
  const overSsh = animeSearchCommand({ query: 'Frieren', host: 'mac' });
  assert.equal(overSsh, "ssh mac 'anime search '\\''Frieren'\\'''");
  assert.throws(() => animeSearchCommand({ query: 'x', host: 'bad host; rm -rf /' }), /alias/);
});

test('animeGetCommand builds ani-cli -d -e and validates its inputs', () => {
  assert.equal(
    animeGetCommand({ query: 'Frieren', pick: 2, episodes: '1-12', series: 'Frieren', season: 1 }),
    "anime get 'Frieren' --pick 2 --episodes '1-12' --series 'Frieren' --season 1");
  assert.equal(
    animeGetCommand({ query: 'Frieren', pick: 2, episodes: '1 3 5', to: '/work/anime', dub: true, quality: '1080' }),
    "anime get 'Frieren' --pick 2 --episodes '1 3 5' --to '/work/anime' --dub --quality 1080");
  assert.throws(() => animeGetCommand({ query: 'x', pick: 1, episodes: '1-12' }), /series and season/);
  assert.throws(() => animeGetCommand({ query: 'x', pick: 1, episodes: '1-12', series: 'a', season: 1, to: '/d' }), /series and season/);
  assert.throws(() => animeGetCommand({ query: 'x', pick: 1, episodes: 'nope', to: '/d' }), /episodes/);
  assert.throws(() => animeGetCommand({ query: 'x', pick: 1, episodes: '1', series: '../etc', season: 1 }), /folder/);
  assert.throws(() => animeGetCommand({ query: 'x', pick: 1, episodes: '1', series: 'a', season: 1, quality: 'ultra' }), /quality/);
});

test('anime_search runs the built command and returns the result', async () => {
  const { run, commands } = recorder({ output: 'matches for "Frieren":\n1. Frieren\n2. Frieren Something' });
  const tools = animeTools(message, { run, ...authorized });
  const output = await tools.anime_search!.execute!({ query: 'Frieren', dub: false }, opts) as AnimeRun;
  assert.equal(commands[0], "anime search 'Frieren'");
  assert.equal(output.exitCode, 0);
  assert.match(output.output, /1\. Frieren/);
});

test('anime_get passes pick, episode range and series through', async () => {
  const { run, commands } = recorder();
  const tools = animeTools(message, { run, ...authorized });
  await tools.anime_get!.execute!({ query: 'Frieren', pick: 3, episodes: '1-12', series: 'Frieren', season: 1, dub: false }, opts);
  assert.equal(commands[0], "anime get 'Frieren' --pick 3 --episodes '1-12' --series 'Frieren' --season 1");
});

test('an anime_get host routes the whole command over ssh', async () => {
  const { run, commands } = recorder();
  const tools = animeTools(message, { run, ...authorized });
  await tools.anime_get!.execute!({ query: 'Frieren', pick: 1, episodes: '1-2', to: '/work/x', dub: false, host: 'mac' }, opts);
  assert.ok(commands[0]!.startsWith('ssh mac '));
  assert.ok(commands[0]!.includes('--to'));
  assert.ok(commands[0]!.includes('/work/x'));
});

test('a failed command is returned, not hidden', async () => {
  const { run } = recorder({ exitCode: 127, output: 'anime: ani-cli not found (brew install ani-cli)' });
  const tools = animeTools(message, { run, ...authorized });
  const output = await tools.anime_search!.execute!({ query: 'x', dub: false }, opts) as AnimeRun;
  assert.equal(output.exitCode, 127);
  assert.match(output.output, /not found/);
});

test('an unauthorized owner is refused before any command runs', async () => {
  const { run, commands } = recorder();
  const tools = animeTools(message, { run, allowed: () => false });
  await assert.rejects(Promise.resolve(tools.anime_search!.execute!({ query: 'x', dub: false }, opts)));
  assert.equal(commands.length, 0);
});

test('an omitted host falls back to the configured anime host', async () => {
  const { run, commands } = recorder();
  const tools = animeTools(message, { run, allowed: () => true, defaultHost: 'mac' });
  await tools.anime_search!.execute!({ query: 'Frieren', dub: false }, opts);
  assert.equal(commands[0], "ssh mac 'anime search '\\''Frieren'\\'''");

  const other = recorder();
  const explicit = animeTools(message, { run: other.run, allowed: () => true, defaultHost: 'mac' });
  await explicit.anime_get!.execute!({ query: 'Frieren', pick: 1, episodes: '1', to: '/d', dub: false, host: 'other' }, opts);
  assert.ok(other.commands[0]!.startsWith('ssh other '));
});

test('the anime plugin is registered and worker-only', () => {
  assert.ok(registry.some(plugin => plugin.name === 'anime'));
  assert.equal(animePlugin.workerOnly, true);
  const runtime = pluginRuntime([animePlugin]);
  assert.deepEqual(Object.keys(runtime.tools(message)), []);
  assert.deepEqual(Object.keys(runtime.tools(message, true)), ['anime_search', 'anime_get']);
});

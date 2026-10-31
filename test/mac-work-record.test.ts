import test from 'node:test';
import assert from 'node:assert/strict';
import { tool } from 'ai';
import { z } from 'zod';
import { recordMacWork } from '../src/brain.js';

test('computer actions in a chat turn are recorded, failures as possibly run, listing devices is not', async () => {
  const done: string[] = [];
  const tools = recordMacWork({
    list_local_devices: tool({ inputSchema: z.object({}), execute: async () => [] }),
    local_shell: tool({ inputSchema: z.object({ command: z.string() }), execute: async () => ({ text: 'ok', images: [] }) }),
    local_cua: tool({ inputSchema: z.object({ tool: z.string() }), execute: async () => { throw new Error('Request aborted'); } }),
  }, done);
  const opts = { toolCallId: 't', messages: [] };
  await tools.list_local_devices!.execute!({}, opts);
  await tools.local_shell!.execute!({ command: 'open -a Spotify' }, opts);
  await assert.rejects(Promise.resolve(tools.local_cua!.execute!({ tool: 'click' }, opts)));
  assert.deepEqual(done, ['ran "open -a Spotify"', 'click (failed or interrupted; it may have run)']);
});

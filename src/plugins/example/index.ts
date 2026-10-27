import { tool } from 'ai';
import { z } from 'zod';
import { logger } from '../../logger.js';
import { definePlugin } from '../types.js';

/**
 * Reference plugin: demonstrates all three surfaces (tools, context, hooks) with no network
 * access, so it is safe to enable in tests and as a starting point for new plugins.
 */
export const examplePlugin = definePlugin({
  name: 'example',
  version: '1.0.0',
  permissions: ['tools', 'context', 'hooks'],
  context: () => 'The example plugin is active.',
  tools: () => ({
    roll_dice: tool({
      description: 'Roll one six-sided die and return the result.',
      inputSchema: z.object({}),
      execute: async () => ({ roll: 1 + Math.floor(Math.random() * 6) }),
    }),
  }),
  hooks: {
    onToolEnd: (name, _callId, ok) => logger.debug({ event: 'example_tool_end', name, ok }, 'Example plugin observed a tool'),
  },
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {definePlugin} from '../src/plugins/types.js';
import {validatePlugin} from '../src/plugins/index.js';

/**
 * A guest turn is trimmed to a fixed tool set, so a plugin tool a guest is meant to get was silently unreachable:
 * a guest asked "is the git up or down" and she answered "cant look it up rn man ask the owner" while holding the tool.
 * guestTools is the opt-in, and it must never carry something that changes state.
 */
test('a plugin declares which of its tools a guest may keep', () => {
  const plugin = definePlugin({
    name: 'services', version: '1.0.0', permissions: ['tools', 'context'], guestTools: ['services_status'],
    tools: () => ({}), context: () => '',
  });
  assert.deepEqual(plugin.guestTools, ['services_status']);
  validatePlugin(plugin);
});

test('a plugin that declares nothing guest-safe keeps nothing', () => {
  const plugin = definePlugin({name: 'anime', version: '1.0.0', permissions: ['tools'], tools: () => ({})});
  assert.equal(plugin.guestTools, undefined);
  validatePlugin(plugin);
});

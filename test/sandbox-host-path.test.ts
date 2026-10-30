import test from 'node:test';
import assert from 'node:assert/strict';
import { sameHostPath } from '../src/sandbox.js';

test('a macOS workspace path matches regardless of the spelling compose was started with', () => {
  // 2026-10-28: core started from ~/projects/mochi refused the box created from ~/Projects/Mochi.
  assert.equal(sameHostPath('/Users/operator/Projects/Mochi/sandboxes/discord-1', '/Users/operator/projects/mochi/sandboxes/discord-1'), true);
  assert.equal(sameHostPath('/srv/Mochi/sandboxes/a', '/srv/mochi/sandboxes/a'), false, 'case-sensitive Linux paths stay exact');
  assert.equal(sameHostPath('/Users/operator/Projects/Mochi/sandboxes/a', '/Users/operator/Projects/Mochi/sandboxes/b'), false);
  assert.equal(sameHostPath(undefined, '/Users/x'), false);
});

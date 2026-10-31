import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eventFile } from '../src/logger.js';

test('warnings, latency and key events are kept across deploys, routine chatter is not, and the file rotates', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'events-')), 'logs');
  const file = eventFile(dir, 300, 2);
  file.write('{"level":30,"event":"turn_context","msg":"Discord turn diagnostic"}\n');
  file.write('{"level":50,"err":"AI_APICallError","status":400,"msg":"reply failed"}\n');
  file.write('{"level":30,"latency":{"totalMs":5000},"msg":"turn latency"}\n');
  file.write('{"level":30,"event":"worker_finished","steps":3}\n');
  const first = readFileSync(join(dir, 'events.log'), 'utf8');
  assert.doesNotMatch(first, /turn_context/);
  assert.match(first, /reply failed/); assert.match(first, /turn latency/); assert.match(first, /worker_finished/);
  for (let i = 0; i < 20; i++) file.write(`{"level":40,"msg":"warning ${i}"}\n`);
  assert.ok(existsSync(join(dir, 'events.log.1')) && existsSync(join(dir, 'events.log.2')));
  assert.ok(!existsSync(join(dir, 'events.log.3')), 'keeps only two old files');
  assert.match(readFileSync(join(dir, 'events.log'), 'utf8'), /warning 19/);
});

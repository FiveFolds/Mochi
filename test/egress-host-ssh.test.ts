import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { guardOptions } from '../src/egress.js';

test('direct host ssh is opt-in and leaves other guards byte-identical', () => {
  const plain = guardOptions('guard', 'image', 'test', '42', ['172.30.0.1'], []);
  const withSsh = guardOptions('guard', 'image', 'test', '42', ['172.30.0.1'], [], undefined, '0.250.250.254');
  assert.ok(!plain.Env!.some(v => v.startsWith('HOST_SSH=')), 'unset adds nothing, so existing fingerprints do not change');
  assert.ok(withSsh.Env!.includes('HOST_SSH=0.250.250.254'));
  for (const bad of ['fd07::fe', '0.250.250.254,1.2.3.4', 'host.docker.internal', '1.2.3.4; flush ruleset'])
    assert.throws(() => guardOptions('guard', 'image', 'test', '42', ['172.30.0.1'], [], undefined, bad), /Invalid host ssh address/, bad);
});

test('the guard policy gains exactly one TCP 22 rule to the host, ahead of the private-range deny', { skip: (() => { try { execFileSync('python3', ['--version']); return false; } catch { return 'python3 unavailable'; } })() }, () => {
  const render = (host: string) => execFileSync('python3', ['-c', `import importlib.util,sys
spec=importlib.util.spec_from_file_location('g','deploy/egress-guard.py');g=importlib.util.module_from_spec(spec);spec.loader.exec_module(g)
try: print(g.rules('172.30.0.1','',41642,sys.argv[1]))
except ValueError as e: print('REJECTED',e)`, host]).toString();
  const policy = render('0.250.250.254').split('\n');
  const ssh = policy.findIndex(line => line.trim() === 'ip daddr 0.250.250.254 tcp dport 22 accept');
  assert.ok(ssh > 0, 'rule present');
  assert.ok(ssh < policy.findIndex(line => line.includes('@denied4')), 'evaluated before the private-range reject');
  assert.equal(policy.filter(line => line.includes('dport 22')).length, 1);
  assert.doesNotMatch(render(''), /dport 22/, 'no rule when unset');
  for (const bad of ['fd07::fe', 'x; flush ruleset', '0.250.250.254 tcp dport 1-65535']) assert.match(render(bad), /^REJECTED/, bad);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {SessionsStore} from '../src/sessions.js';

test('session index starts, lists, switches and keeps the pre-/new default bucket', async () => {
  const store = new SessionsStore(join(tmpdir(), 'sessions-' + randomUUID()));
  const scope = 'owner:test';
  assert.equal(await store.active(scope), '');
  assert.deepEqual(await store.list(scope), []);

  await store.touch(scope, '', 100, 'first thing said');
  let list = await store.list(scope);
  assert.equal(list.length, 1);
  assert.equal(list[0]!.id, '');
  assert.equal(list[0]!.title, 'first thing said');
  assert.equal(list[0]!.count, 1);

  const id = await store.start(scope, 200);
  assert.notEqual(id, '');
  assert.equal(await store.active(scope), id);
  await store.touch(scope, id, 201, 'a new topic');
  const again = await store.touch(scope, id, 202, 'ignored second title');

  list = await store.list(scope);
  assert.deepEqual(list.map(s => s.id), [id, '']);
  assert.equal(list[0]!.title, 'a new topic');
  assert.equal(list[0]!.count, 2);

  assert.equal(await store.switch(scope, ''), true);
  assert.equal(await store.active(scope), '');
  assert.equal(await store.switch(scope, 'missing'), false);
  assert.equal(await store.active(scope), '');
  assert.equal(again, undefined);
});

test('sessions are isolated by scope', async () => {
  const store = new SessionsStore(join(tmpdir(), 'sessions-' + randomUUID()));
  const a = await store.start('owner:a', 1);
  await store.start('owner:b', 2);
  assert.equal(await store.active('owner:a'), a);
  assert.deepEqual((await store.list('owner:a')).map(s => s.id), [a]);
  assert.equal((await store.list('owner:b')).length, 1);
  assert.deepEqual(await store.list('owner:c'), []);
});

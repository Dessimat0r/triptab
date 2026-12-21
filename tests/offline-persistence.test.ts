import assert from 'node:assert/strict';
import test from 'node:test';
import { requestOfflinePersistence } from '../lib/offline-persistence';

test('requests origin persistence once and distinguishes grant and refusal', async () => {
  let calls = 0;
  const storage = { async persist() { assert.equal(this, storage); return ++calls === 1; } };
  assert.equal(await requestOfflinePersistence(storage), 'granted');
  assert.equal(calls, 1);
  assert.equal(await requestOfflinePersistence(storage), 'not-granted');
  assert.equal(calls, 2);
});

test('unsupported or throwing storage does not break offline opt-in', async () => {
  assert.equal(await requestOfflinePersistence(), 'unavailable');
  assert.equal(await requestOfflinePersistence({ async persist() { throw Error('Unavailable'); } }), 'unavailable');
});

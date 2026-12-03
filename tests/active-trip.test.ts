import assert from 'node:assert/strict';
import test from 'node:test';
import { readActiveTrip, rememberActiveTrip } from '../lib/active-trip';

test('each account keeps only its opaque current-trip identifier', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  rememberActiveTrip(storage, 'local-a', 'local-bill');
  rememberActiveTrip(storage, '', 'unscoped-trip');
  assert.equal(values.size, 1);
  assert.equal(readActiveTrip(storage, 'local-a'), 'local-bill');
  assert.equal(readActiveTrip(storage, 'local-b'), '');
  rememberActiveTrip(storage, 'local-a', '');
  assert.equal(readActiveTrip(storage, 'local-a'), '');
});

test('unavailable or blocked storage never prevents selection', () => {
  const fail = () => { throw new Error('Unavailable'); };
  const storage = { getItem: fail, setItem: fail, removeItem: fail };
  assert.equal(readActiveTrip(undefined, 'local-a'), '');
  assert.equal(readActiveTrip(storage, 'local-a'), '');
  assert.doesNotThrow(() => rememberActiveTrip(storage, 'local-a', 'local-bill'));
  assert.doesNotThrow(() => rememberActiveTrip(storage, 'local-a', ''));
});

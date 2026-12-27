import assert from 'node:assert/strict';
import test from 'node:test';
import { allocate, expenseShares, validateLedger, type Trip } from '../lib/model';
import { absenceNote, followPurchaseDate, wholeBillParticipantIds } from '../lib/default-split';

// Same body as equalPercentages in components/share-split.tsx (that module imports CSS).
const equal = (ids: string[]) => { const values = allocate(10000, ids.map(() => 1)); return Object.fromEntries(ids.map((id, i) => [id, values[i] / 100])); };
const members = [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }, { id: 'cara', name: 'Cara', leftOn: '2026-08-02' }];

function shares(percentages: Record<string, number> | undefined, list = members, date = '2026-08-05') {
  const trip = { id: 't', ownerId: 'o', name: 'F6', currency: 'GBP', members: list, payments: [], drafts: [], expenses: [{
    id: 'e', title: 'Dinner', date, payer: 'alice', currency: 'GBP', tax: 0, tip: 0, discount: 0, ...(percentages ? { percentages } : {}),
    items: [{ id: 'i', name: 'Dinner', amount: 9000, members: list.map(m => m.id) }],
  }] };
  const saved = validateLedger({ trips: [trip] }, { previous: { trips: [] }, source: 'web' } as never).trips[0];
  return Object.fromEntries(expenseShares(saved.expenses[0], saved.members, saved.currency).map((v, i) => [saved.members[i].id, v]));
}

test('F6: Whole bill after a traveller left splits between those present', () => {
  const present = wholeBillParticipantIds({ members: members as Trip["members"] }, '2026-08-05');
  assert.deepEqual(present, ['alice', 'bob']);
  assert.deepEqual(shares(equal(present)), { alice: 4500, bob: 4500, cara: 0 });
});

test('F6: deliberately including the absent traveller splits three ways', () => {
  assert.deepEqual(shares(equal(['alice', 'bob', 'cara'])), { alice: 3000, bob: 3000, cara: 3000 });
});

test('joining and departure dates are inclusive', () => {
  const list = [{ id: 'a', name: 'A' }, { id: 'j', name: 'J', joinedOn: '2026-08-09' }, { id: 'l', name: 'L', leftOn: '2026-08-02' }] as Trip['members'];
  assert.deepEqual(wholeBillParticipantIds({ members: list }, '2026-08-01'), ['a', 'l']);
  assert.deepEqual(wholeBillParticipantIds({ members: list }, '2026-08-02'), ['a', 'l']);
  assert.deepEqual(wholeBillParticipantIds({ members: list }, '2026-08-03'), ['a']);
  assert.deepEqual(wholeBillParticipantIds({ members: list }, '2026-08-08'), ['a']);
  assert.deepEqual(wholeBillParticipantIds({ members: list }, '2026-08-09'), ['a', 'j']);
});

test('nobody present selects nobody instead of falling back to everyone', () => {
  const gone = [{ id: 'a', name: 'A', leftOn: '2026-08-01' }, { id: 'b', name: 'B', joinedOn: '2026-09-01' }] as Trip['members'];
  assert.deepEqual(wholeBillParticipantIds({ members: gone }, '2026-08-15'), []);
});

test('retired travellers are not selected; without a reliable date everyone else is', () => {
  const list = [{ id: 'a', name: 'A' }, { id: 'r', name: 'R', retired: true }, { id: 'c', name: 'C', leftOn: '2026-08-02' }] as Trip['members'];
  assert.deepEqual(wholeBillParticipantIds({ members: list }, '2026-08-01'), ['a', 'c']);
  assert.deepEqual(wholeBillParticipantIds({ members: list }, undefined), ['a', 'c']);
});

test('markers name the reason a traveller is not selected', () => {
  assert.deepEqual(absenceNote({ leftOn: '2026-08-02' }, '2026-08-05'), { kind: 'left', on: '2026-08-02' });
  assert.deepEqual(absenceNote({ joinedOn: '2026-08-09' }, '2026-08-05'), { kind: 'joins', on: '2026-08-09' });
  assert.deepEqual(absenceNote({ retired: true }, '2026-08-05'), { kind: 'retired' });
  assert.equal(absenceNote({ leftOn: '2026-08-02' }, '2026-08-02'), null);
  assert.equal(absenceNote({ leftOn: '2026-08-02' }, undefined), null);
});

test('a stored whole-bill split that includes an absent traveller is accepted and unchanged', () => {
  const stored = { alice: 33.34, bob: 33.33, cara: 33.33 };
  assert.deepEqual(shares(stored), { alice: 3000, bob: 3000, cara: 3000 });
});

test('a purchase date correction updates implicit lines only and never guesses when nobody attended', () => {
  const first = { id: 'i', name: 'Meal', amount: 125, members: ['alice','bob','cara'], splitMode: 'default' as const };
  const custom = { ...first, id: 'j', splitMode: 'custom' as const };
  const entry = { items: [first, custom] };
  const trip = { members };
  const next = followPurchaseDate(entry, trip, '2026-08-05');
  assert.deepEqual(next.items[0].members, ['alice','bob']);
  assert.equal(next.items[1], custom);
  assert.deepEqual(followPurchaseDate(next, { members: [members[2]] }, '2026-08-05').items[0].members, []);
  for (const pinned of [{ ...entry, expenseId: 'e' }, { ...entry, splitMembers: ['cara'] }, { ...entry, percentages: { alice: 100 } }]) {
    assert.equal(followPurchaseDate(pinned, trip, '2026-08-05'), pinned);
  }
});

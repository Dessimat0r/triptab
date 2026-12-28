import assert from 'node:assert/strict';
import test from 'node:test';
import { createReceiptFlowWorker } from './helpers/receipt-flow-worker';

test('native D1 Worker downloads immutable shared snapshots in valid UTF-8 without weakening trip or session permissions', async () => {
  const fixture = await createReceiptFlowWorker();
  try {
    const snapshot = { title: 'Printed line 🥐 '.repeat(20_000), members: [{ id: 'bob', name: 'Bob', email: 'typed-contact@example.test' }] };
    await fixture.db.prepare(`INSERT INTO activity_events(id,trip_id,actor_id,actor_name,created_at,entity_type,entity_id,action,before_data,after_data,revision,source)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind('native-large-entry', fixture.tripId, fixture.owner.id, fixture.owner.displayName,
      '2026-10-05T12:00:00Z', 'expense', 'native-expense', 'update', JSON.stringify(snapshot), JSON.stringify({ ...snapshot, title: snapshot.title + ' amended' }), 1, 'web').run();
    const path = `/api/activity-entry?tripId=${fixture.tripId}&eventId=native-large-entry`;
    const response = await fixture.browserRequest(path);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const event = await response.json() as { id: string; before: typeof snapshot; after: typeof snapshot };
    assert.equal(event.id, 'native-large-entry');
    assert.deepEqual(event.before, snapshot);
    assert.equal(event.after.title, snapshot.title + ' amended');
    assert.equal(event.after.members[0].email, 'typed-contact@example.test', 'explicit shared-history download has the same raw snapshots as the authorized History view');
    assert.equal((await fixture.worker.dispatchFetch(fixture.origin + path)).status, 401);
    assert.equal((await fixture.browserRequest('/api/activity-entry?tripId=other-trip&eventId=native-large-entry')).status, 404);
    assert.equal((await fixture.browserRequest(path, { headers: { origin: 'https://foreign.test' } })).status, 403);
    const stored = await fixture.db.prepare('SELECT after_data FROM activity_events WHERE id=?').bind('native-large-entry').first<{ after_data: string }>();
    assert.equal(JSON.parse(stored!.after_data).title, snapshot.title + ' amended');
    await fixture.db.prepare('DELETE FROM auth_sessions WHERE user_id=?').bind(fixture.owner.id).run();
    assert.equal((await fixture.browserRequest(path)).status, 401);
  } finally { await fixture.dispose(); }
});

test('deleted traveller contacts disappear from pages, streams and both history export formats without rewriting evidence', async () => {
  const fixture = await createReceiptFlowWorker();
  try {
    const { db, tripId, browserRequest } = fixture;
    const email = 'removed@example.test', now = '2026-10-05T12:00:00Z';
    const details = { id: 'bob', name: 'Bob', email, payTo: { paypal: 'private-handle', bank: 'private-bank' }, weight: 2 };
    await db.prepare('INSERT INTO profiles(id,email,display_name,created_at,deleted_at) VALUES(?,?,?,?,?)')
      .bind('former', 'deleted@example.test', 'Deleted traveller', now, now).run();
    for (const [id, actor, name, before, after] of [
      ['earlier', fixture.owner.id, 'Owner', null, details],
      ['removal', 'former', 'Deleted traveller', { ...details, userId: 'former' }, { id: 'bob', name: 'Deleted traveller 2', retired: true }],
    ] as const) {
      await db.prepare(`INSERT INTO activity_events(id,trip_id,actor_id,actor_name,created_at,entity_type,entity_id,action,before_data,after_data,revision,source)
        VALUES(?,?,?,?,?,'member','bob','update',?,?,1,'web')`)
        .bind(id, tripId, actor, name, now, before && JSON.stringify(before), JSON.stringify(after)).run();
    }
    for (const path of ['activity?', 'activity-entry?eventId=earlier&', 'activity-entry?eventId=removal&',
      'export?scope=activity&format=json&', 'export?scope=activity&format=csv&']) {
      const response = await browserRequest('/api/' + path + 'tripId=' + tripId);
      const body = await response.text();
      assert.equal(response.status, 200, body);
      assert.match(body, /Bob/);
      assert.doesNotMatch(body, /removed@example|private-bank|private-handle/, path);
      if (path.startsWith('activity-entry?eventId=earlier')) assert.equal(JSON.parse(body).after.weight, 2);
    }
    const raw = await db.prepare("SELECT after_data FROM activity_events WHERE id='earlier'").first<{ after_data: string }>();
    assert.deepEqual(JSON.parse(raw!.after_data), details);
  } finally { await fixture.dispose(); }
});

test('large retired-member snapshots stream the projected bytes without changing stored evidence', async () => {
  const fixture = await createReceiptFlowWorker();
  try {
    const { db, tripId, browserRequest } = fixture;
    const now = '2026-10-05T12:00:00Z';
    const details = { id: 'bob', name: 'Bob', email: 'deleted@example.test', userId: 'former', notes: 'Shared history 🥐 '.repeat(20_000), payTo: { bank: 'private-bank' }, weight: 2 };
    await db.prepare('INSERT INTO profiles(id,email,display_name,created_at,deleted_at) VALUES(?,?,?,?,?)')
      .bind('former', 'deleted@example.test', 'Deleted traveller', now, now).run();
    await db.prepare(`INSERT INTO activity_events(id,trip_id,actor_id,actor_name,created_at,entity_type,entity_id,action,before_data,after_data,revision,source)
      VALUES(?,?,?,?,?,'member','bob','update',?,?,1,'web')`)
      .bind('large-retired', tripId, fixture.owner.id, 'Owner', now, JSON.stringify(details), JSON.stringify({...details,weight:3})).run();
    const response = await browserRequest('/api/activity-entry?tripId=' + tripId + '&eventId=large-retired');
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.doesNotMatch(body, /deleted@example|private-bank|"userId"|"redacted"/);
    const result = JSON.parse(body);
    assert.deepEqual(result.before, { id:'bob', name:'Bob', notes:details.notes, weight:2 });
    assert.deepEqual(result.after, { id:'bob', name:'Bob', notes:details.notes, weight:3 });
    const raw = await db.prepare("SELECT before_data FROM activity_events WHERE id='large-retired'").first<{before_data:string}>();
    assert.deepEqual(JSON.parse(raw!.before_data), details);
  } finally { await fixture.dispose(); }
});

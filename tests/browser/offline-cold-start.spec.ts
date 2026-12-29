import { sharedRecoveryRecord } from './manual-recovery-storage';
import { createServer, request as forwardRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { OfflineExpense } from '../../lib/offline-store';
import type { Expense, Trip } from '../../lib/model';

// Unlike the warm-tab specs, this exercises the real installed worker against
// the built static-assets router, then opens a fresh tab in the same context.
test.use({ viewport: { width: 390, height: 844 } });

const accountId = 'offline-test-owner';
const title = 'Synthetic offline tickets';
const trip: Trip = {
  id: 'offline-test-trip', ownerId: accountId, name: 'Offline test holiday', currency: 'GBP',
  members: [
    { id: 'alice', name: 'Alice', userId: accountId },
    { id: 'bob', name: 'Bob' },
  ],
  expenses: [], drafts: [], payments: [],
};
const offlineAssets = [
  '/offline',
  '/offline-store.js',
  '/offline-language.js',
  '/offline-capture.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-192.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon.png',
].sort();

const syncFailure = 'Synthetic sync failure (503)';

function syntheticApi(failSync: boolean, malformedAck: boolean, loseUpload: boolean) {
  const current: Trip = structuredClone(trip);
  const posts: { accountId: string; tripId: string; expense: Expense }[] = [];
  const ledgerWrites: string[] = [];
  const receiptRequests: string[] = [];
  const uploads: { key: string | undefined; bytes: string; type: string | undefined }[] = [];
  let revision = 1;
  async function respond(req: IncomingMessage, res: ServerResponse, path: string) {
    let json: unknown = { events: [], notifications: [], items: [] };
    if (path === '/api/offline-expenses' && req.method === 'POST') {
      const parts: Buffer[] = [];
      for await (const chunk of req) parts.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(parts).toString()) as typeof posts[number];
      posts.push(body);
      if (failSync) {
        // Queue reads are ordered by UUID, so either row can be sent first.
        // Keep the control queued without stopping sync before it reaches the photo.
        const photoExpense = body.expense.title === title;
        res.writeHead(photoExpense ? 503 : 409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: photoExpense ? syncFailure
          : 'This queued entry was already saved with different details. Review it before discarding the pending copy.' }));
        return;
      }
      const existing = current.expenses.find(expense => expense.id === body.expense.id);
      if (!existing) {
        current.expenses.push(body.expense);
        revision++;
      }
      json = malformedAck ? { receiptId: 'uploaded-photo' }
        : { saved: true, receiptId: (existing ?? body.expense).receiptId };
    } else if (path === '/api/receipt') {
      if (req.method === 'PUT' || req.method === 'DELETE') receiptRequests.push(req.method);
      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const key = req.headers['x-triptab-receipt-attempt'];
        uploads.push({ key: typeof key === 'string' ? key : undefined,
          bytes: Buffer.concat(chunks).toString('base64'), type: req.headers['content-type'] });
        if (loseUpload && uploads.length === 1) {
          // The fixture accepts the bytes, but the client never receives an ID.
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
          res.end('{"receipt');
          return;
        }
      }
      json = { receiptId: 'uploaded-photo' };
    } else if (path === '/api/ledger') {
      if (req.method !== 'GET') ledgerWrites.push(req.method ?? '');
      json = { data: { trips: [current] }, revision };
    } else if (path === '/api/profile') {
      json = { id: accountId, displayName: 'Alice', email: 'alice@example.invalid',
        authMethod: 'password', hasPassword: true, emailVerified: true, uiLanguage: 'en' };
    } else if (path === '/api/invite') {
      json = { invitations: [], hasMore: false };
    } else if (path === '/api/trip-language') {
      json = { accountId, tripId: trip.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } };
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store',
      ...(path === '/api/ledger' ? { 'X-TripTab-Account': accountId } : {}) });
    res.end(JSON.stringify(json));
  }
  return { posts, ledgerWrites, receiptRequests, uploads, respond, repairAcknowledgement() { malformedAck = false; } };
}

async function disconnectablePreview(baseURL: string, failSync = false, malformedAck = false, loseUpload = false) {
  function localUpstream(url: string) {
    const upstream = new URL(url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(upstream.hostname))
      throw Error('Cold-offline tests can only proxy a local preview.');
    return upstream;
  }
  let upstream = localUpstream(baseURL);
  const api = syntheticApi(failSync, malformedAck, loseUpload);
  const server = createServer((incoming, response) => {
    const target = upstream;
    const pathname = new URL(incoming.url ?? '/', target).pathname;
    // An installed WebKit worker can make network requests that page routing
    // cannot intercept. Serve synthetic private endpoints at the test origin.
    if (pathname.startsWith('/api/')) {
      void api.respond(incoming, response, pathname).catch(() => response.destroy());
      return;
    }
    const forwarded = forwardRequest(target, {
      method: incoming.method,
      path: incoming.url,
      headers: { ...incoming.headers, host: target.host },
    }, upstreamResponse => {
      const headers = { ...upstreamResponse.headers };
      if (headers.location) {
        const destination = new URL(headers.location, target);
        if (destination.origin === target.origin)
          headers.location = destination.pathname + destination.search + destination.hash;
      }
      response.writeHead(upstreamResponse.statusCode ?? 502, headers);
      upstreamResponse.pipe(response);
    });
    forwarded.on('error', () => response.destroy());
    response.on('close', () => forwarded.destroy());
    incoming.pipe(forwarded);
  });
  function start(port: number) {
    return new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => { server.off('listening', onListening); reject(error); };
      const onListening = () => { server.off('error', onError); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
  }
  async function stop() {
    if (!server.listening) return;
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
  await start(0);
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Local preview proxy failed to bind.');
  const port = address.port;
  return {
    selectBundle(url: string) { upstream = localUpstream(url); },
    posts: api.posts,
    ledgerWrites: api.ledgerWrites,
    receiptRequests: api.receiptRequests,
    repairAcknowledgement: api.repairAcknowledgement,
    uploads: api.uploads,
    url: (pathname: string) => `http://127.0.0.1:${port}${pathname}`,
    // Stop the origin and drain its sockets instead of resetting individual
    // requests. This leaves the browser online and the service worker active,
    // but neither a new connection nor a retained socket can reach the origin.
    async setReachable(value: boolean) {
      if (value && !server.listening) await start(port);
      if (!value) await stop();
    },
    close: stop,
  };
}

test('an installed worker cold-opens capture offline and replays one expense without caching private requests', async ({ page, context, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!);
  try {
    const { posts, ledgerWrites } = preview;

    await page.goto(preview.url('/travellers'), { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Enable on this device' }).click();
    const captureLink = page.getByRole('link', { name: 'Open capture form' });
    await expect(captureLink).toBeVisible();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await expect.poll(() => page.evaluate(async () => {
      const keys = await caches.keys();
      return keys.some(key => key.startsWith('triptab-public-'));
    })).toBe(true);

    // Initial app is no longer open; an existing tab or loaded JS cannot hide a
    // cold navigation failure. Keep only the installed worker and local settings.
    await page.close();
    const cold = await context.newPage();
    await preview.setReachable(false);
    await cold.goto(preview.url('/expenses'), { waitUntil: 'domcontentloaded' });
    await expect(cold.getByRole('heading', { name: 'You’re offline' })).toBeVisible();
    await expect(cold.locator('#offline-expense')).toBeVisible();
    // A normal document reload must not depend on the HTTP cache or app bundle.
    // Use the browser's Location API rather than WebKit's automation reload.
    await cold.waitForLoadState('load');
    const firstDocument = await cold.evaluate(() => performance.timeOrigin);
    await Promise.all([
      cold.waitForEvent('framenavigated', frame => frame === cold.mainFrame()),
      cold.evaluate(() => { window.setTimeout(() => window.location.reload(), 0); }),
    ]);
    await expect(cold.locator('#offline-expense')).toBeVisible();
    const reloaded = await cold.evaluate(() => ({
      timeOrigin: performance.timeOrigin,
      navigation: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type,
    }));
    expect(reloaded.timeOrigin).not.toBe(firstDocument);
    expect(reloaded.navigation).toBe('reload');

    const cached = await cold.evaluate(async () => {
      const keys = await caches.keys();
      const workerKeys = keys.filter(key => key.startsWith('triptab-public-'));
      return {
        exactAllowlist: (await Promise.all(workerKeys.map(async key =>
          (await (await caches.open(key)).keys()).map(req => new URL(req.url).pathname),
        ))).flat().sort(),
        redirected: (await caches.match('/offline'))?.redirected,
        anyPrivate: (await Promise.all(['/expenses', '/api/ledger', '/api/profile', '/api/receipt?id=private'].map(path => caches.match(path)))).some(Boolean),
      };
    });
    expect(cached).toEqual({ exactAllowlist: offlineAssets, redirected: false, anyPrivate: false });
    expect(await cold.evaluate(async () => {
      try { await fetch('/api/ledger', { cache: 'no-store' }); return false; }
      catch { return true; }
    })).toBe(true);

    await cold.locator('#capture-title').fill(title);
    await cold.locator('#capture-amount').fill('8.50');
    await cold.getByRole('button', { name: 'Save on this device' }).click();
    await expect(cold.locator('#capture-status')).toContainText('Saved on this device');
    const countQueued = () => cold.evaluate(() => new Promise<number>((resolve, reject) => {
      const open = indexedDB.open('triptab-capture-v1', 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const count = db.transaction('queue').objectStore('queue').count();
        count.onerror = () => { db.close(); reject(count.error); };
        count.onsuccess = () => { db.close(); resolve(count.result); };
      };
    }));
    expect(await countQueued()).toBe(1);
    expect(posts).toEqual([]);

    await preview.setReachable(true);
    await cold.goto(preview.url('/expenses'), { waitUntil: 'domcontentloaded' });
    await expect(cold.getByText(title, { exact: true })).toBeVisible();
    await expect.poll(countQueued).toBe(0);
    await expect(cold.getByRole('status').filter({ hasText: '1 expense synced.' })).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ accountId, tripId: trip.id,
      expense: { title, currency: 'GBP', items: [{ amount: 850 }] } });

    await cold.reload({ waitUntil: 'domcontentloaded' });
    await expect(cold.getByText(title, { exact: true })).toHaveCount(1);
    await expect.poll(countQueued).toBe(0);
    expect(posts).toHaveLength(1);
    expect(ledgerWrites).toEqual([]);
  } finally {
    await preview.close();
  }
});

const photoPath = 'tests/fixtures/receipts/v1/images/unit-price.png';
const photoBytes = readFileSync(photoPath).toString('base64');

async function openOfflineForm(page: Page, preview: Awaited<ReturnType<typeof disconnectablePreview>>) {
  await page.goto(preview.url('/travellers'));
  await page.getByRole('button', { name: 'Enable on this device' }).click();
  // A controller can exist before opt-in has finished writing its context.
  // The capture link appears only after the authorised local context is saved.
  await expect(page.getByRole('link', { name: 'Open capture form' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await preview.setReachable(false);
  await page.goto(preview.url('/expenses'));
  await expect(page.locator('#offline-expense')).toBeVisible();
  await expect(page.locator('#capture-status')).toContainText('waiting to sync');
}

async function fillCapture(page: Page, expenseTitle = title, withPhoto = true) {
  await page.locator('#capture-title').fill(expenseTitle);
  await page.locator('#capture-amount').fill('8.50');
  if (withPhoto) await page.locator('#capture-photo').setInputFiles(photoPath);
}

async function saveCapture(page: Page) {
  await page.getByRole('button', { name: 'Save on this device' }).click();
  await expect(page.locator('#capture-status')).toContainText('Saved on this device');
}

const queued = (page: Page) => page.evaluate(async () => {
  const rows = await window.TripTabOffline!.operation<OfflineExpense[]>('queue', 'getAll');
  return Promise.all(rows.map(async ({ photo, receiptUploadPhoto, ...row }) => {
    const encoded = photo && await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(photo);
    });
    return { ...row, preparedPhotoSize: receiptUploadPhoto?.size, photo: encoded };
  }));
});

async function showFailedQueue(page: Page, preview: Awaited<ReturnType<typeof disconnectablePreview>>) {
  await preview.setReachable(true);
  await page.goto(preview.url('/expenses'));
  await expect(page.getByRole('status').filter({ hasText: syncFailure })).toBeVisible();
  await page.getByText('Review pending entries', { exact: true }).click();
  // The app lazily loads the same storage script as the offline form.
  return page.locator('.offline-capture li').filter({ hasText: title });
}

test('failed offline Try again preserves the draft and the selected receipt photo', async ({ page, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page);
    const documentTime = await page.evaluate(() => performance.timeOrigin);
    await page.getByRole('link', { name: 'Try again' }).click();
    await expect(page.locator('#capture-status')).toContainText('still here');
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentTime);
    await expect(page.locator('#capture-title')).toHaveValue(title);
    await expect(page.locator('#capture-amount')).toHaveValue('8.50');
    await preview.setReachable(true);
    const dismissed = page.waitForEvent('dialog').then(async dialog => {
      expect(dialog.message()).toContain('Discard this unfinished expense');
      await dialog.dismiss();
    });
    await page.getByRole('link', { name: 'Try again' }).click();
    await dismissed;
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentTime);
    await preview.setReachable(false);
    await saveCapture(page);
    expect((await queued(page))[0].photo).toBe(photoBytes);
  } finally {
    await preview.close();
  }
});

test('local save announces its result inside a short viewport', async ({ page, baseURL }, testInfo) => {
  const preview = await disconnectablePreview(baseURL!);
  try {
    await page.setViewportSize({ width: 390, height: 330 });
    await openOfflineForm(page, preview);
    await fillCapture(page);
    // Submit with an input focused, as when using the phone keyboard's action.
    await page.locator('#capture-amount').press('Enter');
    const status = page.getByRole('status').filter({ hasText: 'Saved on this device. Open TripTab when connected to sync it.' });
    await expect(status).toBeFocused();
    if (process.env.TRIPTAB_PACKAGE_11_SCREENSHOTS) {
      await page.screenshot({ path: testInfo.outputPath('offline-save-status.png') });
    }
    await expect(status).toBeInViewport({ ratio: 1 });
    expect(preview.posts).toEqual([]);
    expect((await queued(page))[0].photo).toBe(photoBytes);
  } finally {
    await preview.close();
  }
});

test('malformed successful acknowledgement retains offline expense and photo until a stable-ID retry is confirmed', async ({ page, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!, false, true);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page);
    await saveCapture(page);
    const [original] = await queued(page);
    await preview.setReachable(true);
    await page.goto(preview.url('/expenses'), { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('status').filter({ hasText: 'TripTab didn’t confirm this expense synced.' })).toBeVisible();
    expect(await queued(page)).toEqual([expect.objectContaining({
      id: original.id, photo: photoBytes, receiptId: 'uploaded-photo',
    })]);
    expect(preview.posts[0].expense.id).toBe(original.expense.id);
    expect(preview.receiptRequests).toEqual(['PUT']);

    preview.repairAcknowledgement();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('status').filter({ hasText: '1 expense synced.' })).toBeVisible();
    await expect.poll(() => queued(page)).toEqual([]);
    expect(preview.posts.length).toBeGreaterThanOrEqual(2);
    for (const post of preview.posts) expect(post).toEqual(preview.posts[0]);
    expect(preview.receiptRequests).toEqual(['PUT']);
    await expect(page.getByText(title, { exact: true })).toHaveCount(1);
  } finally {
    await preview.close();
  }
});

test('a tap cannot discard an offline expense or its photo after a sync 503', async ({ page, baseURL }, testInfo) => {
  const preview = await disconnectablePreview(baseURL!, true);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page);
    await saveCapture(page);
    await fillCapture(page, 'Keep this second queued entry', false);
    await saveCapture(page);
    const row = await showFailedQueue(page, preview);
    const before = await queued(page);
    expect(preview.posts.some(post => post.expense.title === title && post.expense.receiptId === 'uploaded-photo')).toBe(true);
    expect(before.find(entry => entry.expense.title === title)?.photo).toBe(photoBytes);
    const button = (name: string) => row.getByRole('button', { name, exact: true });
    const targets = await Promise.all(['Edit pending', 'Review holiday', 'Discard'].map(name => button(name).boundingBox()));
    await button('Discard').click();
    const confirmation = page.getByRole('dialog', { name: 'Discard pending expense?' });
    await expect(confirmation).toContainText(title);
    await expect(confirmation).toContainText('£8.50');
    await expect(confirmation).toContainText('Photo attached');
    await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    for (const box of targets) {
      expect(box?.width).toBeGreaterThanOrEqual(24);
      expect(box?.height).toBeGreaterThanOrEqual(24);
    }
    for (const [index, box] of targets.entries()) {
      if (!box) throw Error('Pending action has no visible bounds');
      for (const other of targets.slice(index + 1)) {
        if (!other) throw Error('Pending action has no visible bounds');
        expect(Math.max(other.x - box.x - box.width, other.y - box.y - box.height)).toBeGreaterThanOrEqual(4);
      }
    }
    if (process.env.TRIPTAB_PACKAGE_11_SCREENSHOTS) {
      await page.screenshot({ path: testInfo.outputPath('pending-discard-confirmation.png') });
    }
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    expect(await queued(page)).toEqual(before);

    // A later upload checkpoint can replace the row while the dialog is
    // showing the earlier revision. Confirming the earlier revision must fail.
    await button('Discard').click();
    await page.evaluate(async expenseTitle => {
      const store = window.TripTabOffline!;
      const rows = await store.operation<OfflineExpense[]>('queue', 'getAll');
      const original = rows.find(entry => entry.expense.title === expenseTitle)!;
      await store.replace(original, { ...original, receiptId: 'new-checkpoint' });
    }, title);
    await confirmation.getByRole('button', { name: 'Discard expense' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'This pending expense changed' })).toBeVisible();
    expect((await queued(page)).find(entry => entry.expense.title === title)?.photo).toBe(photoBytes);

    await button('Discard').click();
    await confirmation.getByRole('button', { name: 'Discard expense' }).click();
    await expect(row).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('1 pending expenses for this account.')).toBeVisible();
    expect((await queued(page)).map(entry => entry.expense.title)).toEqual(['Keep this second queued entry']);
  } finally {
    await preview.close();
  }
});

test('Escape on dirty pending edits retains fields and the original photo when cancelled', async ({ page, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!, true);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page);
    await saveCapture(page);
    const row = await showFailedQueue(page, preview);
    const before = await queued(page);
    await row.getByRole('button', { name: 'Edit pending' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit pending expense' });
    await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Edited tickets');
    await editor.getByRole('textbox', { name: 'Amount', exact: true }).fill('9.25');
    await page.keyboard.press('Escape');
    const confirmation = page.getByRole('dialog', { name: 'Discard pending changes?' });
    await confirmation.getByRole('button', { name: 'Keep editing' }).click();
    await expect(editor.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Edited tickets');
    await expect(editor.getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('9.25');
    await expect(editor.getByRole('checkbox', { name: 'Keep receipt photo' })).toBeChecked();
    expect(await queued(page)).toEqual(before);
    await page.keyboard.press('Escape');
    await confirmation.getByRole('button', { name: 'Discard changes' }).click();
    await expect(editor).toHaveCount(0);
    expect(await queued(page)).toEqual(before);
  } finally {
    await preview.close();
  }
});

test('an open old bundle cannot overwrite or discard recovery after a same-origin upgrade', async ({ page: old, context, baseURL }) => {
  const previous = process.env.TRIPTAB_PREVIOUS_RECOVERY_URL;
  test.skip(!previous, 'Set TRIPTAB_PREVIOUS_RECOVERY_URL to the built a5fca8c client');
  const proxy = await disconnectablePreview(previous!);
  const legacyKey = `triptab:unsaved-entry:v1:${accountId}:${trip.id}`;
  const modernKey = `triptab:unsaved-entry:v2:${accountId}:${trip.id}`;
  const raw = (page: Page, key: string) => page.evaluate(key => localStorage.getItem(key), key);
  const latest = (page: Page) => sharedRecoveryRecord(page, modernKey);
  const expenseName = (page: Page) => page.getByRole('textbox', { name: 'Expense name', exact: true });
  try {
    await old.clock.setFixedTime(new Date('2026-11-06T10:00:00.000Z'));
    await old.goto(proxy.url('/travellers'));
    await old.getByRole('button', { name: 'Enable on this device' }).click();
    await expect.poll(() => old.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await old.goto(proxy.url('/expenses'));
    await old.getByRole('button', { name: 'Add expense', exact: true }).click();
    await expenseName(old).fill('Draft from a previously opened TripTab');
    await old.getByRole('textbox', { name: 'Amount', exact: true }).fill('8.50');
    await expect.poll(() => raw(old, legacyKey)).toContain('Draft from a previously opened TripTab');

    proxy.selectBundle(baseURL!);
    const current = await context.newPage();
    await current.goto(proxy.url('/expenses'));
    await current.locator('.unsaved-entry').getByRole('button', { name: 'Resume' }).click();
    await expect.poll(() => latest(current)).toContain('Draft from a previously opened TripTab');
    await expenseName(current).fill('Current bundle recovery');
    await expect.poll(() => latest(current)).toContain('Current bundle recovery');
    const protectedRecord = await latest(current);

    await expenseName(old).fill('Competing edit from the older bundle');
    await expect.poll(() => raw(old, legacyKey)).toContain('Competing edit from the older bundle');
    expect(await latest(current)).toBe(protectedRecord);
    await current.reload();
    await expect(current.locator('.unsaved-entry').filter({ hasText: 'Current bundle recovery' })).toBeVisible();
    const competing = current.locator('.unsaved-entry').filter({ hasText: 'Competing edit from the older bundle' });
    await expect(competing).toBeVisible();
    const olderRecord = await raw(old, legacyKey);
    await competing.getByRole('button', { name: 'Discard', exact: true }).click();
    await current.getByRole('dialog', { name: 'Discard saved draft?' }).getByRole('button', { name: 'Discard draft' }).click();
    await expect(competing).toHaveCount(0);
    expect(await raw(old, legacyKey)).toBe(olderRecord);
    await current.reload();
    await expect(current.locator('.unsaved-entry')).toHaveCount(1);

    await old.keyboard.press('Escape');
    await old.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard changes' }).click();
    await expect.poll(() => raw(old, legacyKey)).toBeNull();
    expect(await latest(current)).toBe(protectedRecord);

    await current.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update(); });
    await expect.poll(() => current.evaluate(() => caches.keys())).toContain('triptab-public-v18-currency-limits');
    await expect.poll(() => current.evaluate(() => caches.keys())).not.toContain('triptab-public-v11-offline-guards');
    await proxy.setReachable(false);
    const cold = await context.newPage();
    await cold.goto(proxy.url('/expenses'));
    await expect(cold.locator('#offline-expense')).toBeVisible();
    expect(await latest(cold)).toBe(protectedRecord);
  } finally { await proxy.close(); }
});


test('a cold reopen after a missing photo receipt ID replays the same prepared bytes and attempt', async ({ page, context, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!, false, false, true);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page);
    await saveCapture(page);
    await preview.setReachable(true);
    await page.goto(preview.url('/expenses'));
    await expect.poll(() => preview.uploads.length).toBe(1);
    const [first] = preview.uploads;
    expect(first.key).toMatch(/^[0-9]{13}\.[0-9a-f-]{36}$/);
    expect(first.bytes.length).toBeGreaterThan(0);
    const [pending] = await queued(page);
    expect(pending.photo).toBe(photoBytes);
    expect(pending.receiptAttempt).toBe(first.key);
    expect(pending.preparedPhotoSize).toBe(Buffer.from(first.bytes, 'base64').byteLength);
    expect(pending.receiptId).toBeUndefined();
    expect(preview.posts).toHaveLength(0);

    await page.close();
    const reopened = await context.newPage();
    await reopened.goto(preview.url('/expenses'));
    await expect(reopened.getByText(title, { exact: true })).toBeVisible();
    await expect.poll(() => preview.posts.length).toBe(1);
    expect(preview.uploads).toEqual([first, first]);
    expect(preview.posts[0].expense.receiptId).toBe('uploaded-photo');
    await expect.poll(() => queued(reopened).then(rows => rows.length)).toBe(0);
  } finally {
    await preview.close();
  }
});
for (const granted of [true, false]) {
  test(`offline opt-in reports persistence ${granted ? 'granted' : 'refused'} without blocking capture`, async ({ page, baseURL }) => {
    const preview = await disconnectablePreview(baseURL!);
    try {
      await page.addInitScript((result) => {
        const key = '__triptabPersistenceCalls';
        Reflect.set(window, key, 0);
        // Replace the navigator property itself; some engines can return
        // a different or restricted StorageManager through the native getter.
        Object.defineProperty(navigator, 'storage', {
          configurable: true,
          value: { persist: async () => {
            Reflect.set(window, key, Reflect.get(window, key) + 1);
            return result;
          } },
        });
      }, granted);
      await page.goto(preview.url('/travellers'));
      const enable = page.getByRole('button', { name: 'Enable on this device' });
      await expect(enable).toBeVisible();
      const calls = () => page.evaluate(() => Reflect.get(window, '__triptabPersistenceCalls'));
      expect(await calls()).toBe(0);
      await enable.click();
      await expect(page.getByRole('link', { name: 'Open capture form' })).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: granted ? 'granted persistent storage' : 'did not grant persistent storage' })).toBeVisible();
      expect(await calls()).toBe(1);
      await page.getByRole('button', { name: 'Disable on this device' }).click();
      await expect(enable).toBeVisible();
      expect(await calls()).toBe(1);
    } finally {
      await preview.close();
    }
  });
}

test('cold reload retains raw capture and photo, then consumes only the submitted revision', async ({ page, context, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page);
    const saved = () => page.evaluate(async id => {
      const row = await window.TripTabOffline!.operation<{ draft?: { photo?: { size: number } } }>('settings', 'get', 'capture:' + id);
      return row?.draft?.photo?.size ?? 0;
    }, accountId);
    await expect.poll(saved).toBeGreaterThan(0);
    const second = await context.newPage();
    await second.goto(preview.url('/expenses'));
    await expect(second.locator('#capture-title')).toHaveValue(title);
    await expect(second.locator('#capture-amount')).toHaveValue('8.50');
    await saveCapture(second);
    expect(await saved()).toBe(0);
    await page.getByRole('button', { name: 'Save on this device' }).click();
    await expect(page.locator('#capture-status')).toContainText('Offline details changed');
    await expect(page.locator('#capture-title')).toHaveValue(title);
    const rows = await queued(page);
    expect(rows).toHaveLength(1);
    expect(rows[0].photo).toBe(photoBytes);
  } finally { await preview.close(); }
});

test('an account switch fences an open offline form before queue insertion', async ({ page, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page);
    await page.evaluate(() => window.TripTabOffline!.operation('settings', 'put', { key: 'active', accountId: 'other' }));
    await page.getByRole('button', { name: 'Save on this device' }).click();
    await expect(page.locator('#capture-status')).toContainText('Offline details changed');
    await expect(page.locator('#capture-title')).toHaveValue(title);
    expect(await queued(page)).toHaveLength(0);
  } finally { await preview.close(); }
});

test('cancelling a holiday change preserves the original split and a slow save locks input', async ({ page, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page);
    await page.locator('#capture-people input').last().uncheck();
    await page.evaluate(() => {
      const select = document.getElementById('capture-trip');
      if (!(select instanceof HTMLSelectElement)) throw Error('Holiday selector missing');
      select.add(new Option('Another holiday', 'another'));
    });
    page.once('dialog', dialog => void dialog.dismiss());
    await page.locator('#capture-trip').selectOption('another');
    await expect(page.locator('#capture-trip')).toHaveValue(trip.id);
    await expect(page.locator('#capture-people input').last()).not.toBeChecked();
    await page.evaluate(() => {
      const store = window.TripTabOffline as unknown as { submitCapture: (...args: unknown[]) => Promise<unknown> };
      const submit = store.submitCapture;
      store.submitCapture = async (...args) => {
        await new Promise(resolve => window.addEventListener('finish-save', resolve, { once: true }));
        return submit(...args);
      };
    });
    await page.getByRole('button', { name: 'Save on this device' }).click();
    await expect(page.locator('#offline-expense')).toHaveJSProperty('inert', true);
    await expect.poll(() => page.evaluate(() => {
      window.dispatchEvent(new Event('finish-save'));
      return document.querySelector<HTMLFormElement>('#offline-expense')!.inert;
    })).toBe(false);
    const rows = await queued(page);
    expect(rows[0].expense.items[0].members).toEqual(['alice']);
    expect(rows[0].photo).toBe(photoBytes);
  } finally { await preview.close(); }
});

test('a suspended offline form rechecks the opt-in session before revealing typed details', async ({ page, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page);
    const form = page.locator('#offline-expense');
    const status = page.locator('#capture-status');
    const suspend = () => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    const resume = () => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await suspend();
    await expect(form).toBeHidden();
    await expect(status).toBeHidden();
    await resume();
    await expect(form).toBeVisible();
    await expect(page.locator('#capture-title')).toHaveValue(title);
    await suspend();
    await page.evaluate(id => window.TripTabOffline!.operation('settings', 'put',
      { key: 'active', accountId: id, session: 'different-session' }), accountId);
    await resume();
    await expect(status).toContainText('Offline details changed');
    await expect(form).toBeHidden();
    await expect(page.locator('body')).not.toContainText('waiting to sync for Alice');
    expect(await queued(page)).toHaveLength(0);
  } finally { await preview.close(); }
});

test('another tab changing the offline account conceals the open form without submitting it', async ({ page, context, baseURL }) => {
  const preview = await disconnectablePreview(baseURL!);
  try {
    await openOfflineForm(page, preview);
    await fillCapture(page, title, false);
    const other = await context.newPage();
    await other.goto(preview.url('/expenses'));
    await expect(other.locator('#offline-expense')).toBeVisible();
    await other.evaluate(() => window.TripTabOffline!.operation('settings', 'put', { key: 'active', accountId: 'other' }));
    await page.bringToFront();
    await expect(page.locator('#capture-status')).toContainText('Offline details changed');
    await expect(page.locator('#offline-expense')).toBeHidden();
    expect(await queued(page)).toHaveLength(0);
  } finally { await preview.close(); }
});

for (const stage of ['before', 'after'] as const) {
  test('cold capture hides private details when the session changes ' + stage + ' the capture read', async ({ page, baseURL }) => {
    const preview = await disconnectablePreview(baseURL!);
    try {
      await openOfflineForm(page, preview);
      await fillCapture(page, title, false);
      const saved = () => page.evaluate(id => window.TripTabOffline!.operation<{ revision: string; draft: { title: string; amount: string } }>(
        'settings', 'get', 'capture:' + id), accountId);
      await expect.poll(saved).toMatchObject({ draft: { title, amount: '8.50' } });
      const prior = await saved();

      // Hold a genuine capture transaction or its completed response. This also
      // exercises devices without broadcast invalidation; the final read must
      // independently fence the old session.
      await page.addInitScript(when => {
        Object.defineProperty(window, 'BroadcastChannel', { configurable: true, value: undefined });
        Object.defineProperty(window, 'TripTabOffline', {
          configurable: true,
          set(value: NonNullable<Window['TripTabOffline']> & { capture: (scope: unknown, draft?: unknown) => Promise<unknown> }) {
            Object.defineProperty(window, 'TripTabOffline', { configurable: true, writable: true, value });
            const read = value.capture.bind(value);
            value.capture = async (scope, draft) => {
              if (draft !== undefined) return read(scope, draft);
              const hold = () => new Promise<void>(resolve => {
                document.documentElement.dataset.captureHeld = 'yes';
                window.addEventListener('release-capture-read', () => resolve(), { once: true });
              });
              if (when === 'before') await hold();
              const result = await read(scope);
              if (when === 'after') await hold();
              return result;
            };
          },
        });
      }, stage);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.captureHeld)).toBe('yes');
      const form = page.locator('#offline-expense');
      const status = page.locator('#capture-status');
      await expect(form).toBeHidden();
      // innerText excludes hidden form contents. A name is not displayable
      // just because the earlier local read succeeded.
      expect(await page.locator('body').innerText()).not.toContain('waiting to sync for Alice');
      await page.evaluate(async () => {
        await window.TripTabOffline!.operation('settings', 'put',
          { key: 'active', accountId: 'other', session: 'new-session' });
        window.dispatchEvent(new Event('release-capture-read'));
      });
      await expect(status).toContainText('Offline details changed');
      await expect(form).toBeHidden();
      expect(await page.locator('body').innerText()).not.toContain('Alice');
      expect(await saved()).toEqual(prior);
      expect(await queued(page)).toEqual([]);
      expect(preview.posts).toEqual([]);
    } finally { await preview.close(); }
  });
}

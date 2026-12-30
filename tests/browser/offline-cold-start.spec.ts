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
const otherAccountId = 'offline-test-other';
const otherTrip: Trip = {
  ...trip, id: 'offline-other-trip', ownerId: otherAccountId, name: 'Bob synthetic holiday',
  members: [{ id: 'other-member', name: 'Bob', userId: otherAccountId }],
};
type SharedDevice = {
  actor: string | null;
  beforeLogout?: () => Promise<void>;
  logouts: number;
  refused: number;
};

function syntheticApi(failSync: boolean, malformedAck: boolean, loseUpload: boolean, sharedDevice?: SharedDevice) {
  const current: Trip = structuredClone(trip);
  const posts: { accountId: string; tripId: string; expense: Expense }[] = [];
  const ledgerWrites: string[] = [];
  const receiptRequests: string[] = [];
  const uploads: { key: string | undefined; bytes: string; type: string | undefined }[] = [];
  let revision = 1;
  async function respond(req: IncomingMessage, res: ServerResponse, path: string) {
    let json: unknown = { events: [], notifications: [], items: [] };
    const actor = sharedDevice ? sharedDevice.actor : accountId;
    if (sharedDevice && path === '/api/auth' && req.method === 'POST') {
      const parts: Buffer[] = [];
      for await (const chunk of req) parts.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(parts).toString()) as { action?: string };
      if (actor !== accountId || req.headers['x-triptab-account'] !== actor || body.action !== 'logout') {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unexpected synthetic auth request' })); return;
      }
      await sharedDevice.beforeLogout?.();
      sharedDevice.logouts++;
      sharedDevice.actor = null;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', 'X-TripTab-Account': actor });
      res.end(JSON.stringify({ authenticated: false })); return;
    }
    if (sharedDevice && !actor) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
      res.end(JSON.stringify({ error: 'Synthetic account signed out' })); return;
    }
    if (path === '/api/offline-expenses' && req.method === 'POST') {
      const parts: Buffer[] = [];
      for await (const chunk of req) parts.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(parts).toString()) as typeof posts[number];
      posts.push(body);
      if (sharedDevice && (body.accountId !== actor || body.tripId !== (actor === accountId ? trip.id : otherTrip.id))) {
        sharedDevice.refused++;
        res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
        res.end(JSON.stringify({ error: 'Sign in to the account that captured this expense before syncing it.' })); return;
      }
      if (sharedDevice || failSync) {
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
      if (sharedDevice && (req.method === 'PUT' || req.method === 'DELETE')) {
        // Keep A's work queued before logout (synthetic transport outage). Refuse
        // a stale account mismatch before accepting any bytes or assigning an ID.
        const mismatched = req.headers['x-triptab-account'] !== actor;
        if (mismatched) sharedDevice.refused++;
        for await (const _chunk of req) { /* drain only; never retain or upload */ }
        res.writeHead(mismatched ? 409 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
        res.end(JSON.stringify({ error: mismatched ? 'Synthetic account mismatch' : syncFailure })); return;
      }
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
      json = { data: { trips: [actor === accountId ? current : otherTrip] }, revision };
    } else if (path === '/api/profile') {
      json = { id: actor, displayName: actor === accountId ? 'Alice' : 'Bob', email: actor === accountId ? 'alice@example.invalid' : 'bob@example.invalid',
        authMethod: 'password', hasPassword: true, emailVerified: true, uiLanguage: 'en' };
    } else if (sharedDevice && ['/api/receipt/ai-status', '/api/receipt/ai-settings'].includes(path) && req.method === 'GET') {
      json = { configured: false, connected: false, eligible: false, manageable: false, apiConnected: false, provider: 'api', siwcAvailable: false };
    } else if (sharedDevice && path === '/api/account' && req.method === 'GET') {
      json = { sessions: [] };
    } else if (sharedDevice && path === '/api/notification-preferences' && req.method === 'GET') {
      json = { scope: 'none', delivery: 'none', reminders: false, receiptReady: false };
    } else if (sharedDevice && path === '/api/account-activity' && req.method === 'GET') {
      json = { events: [], nextCursor: null };
    } else if (path === '/api/invite') {
      json = { invitations: [], hasMore: false };
    } else if (path === '/api/trip-language') {
      json = { accountId: actor, tripId: actor === accountId ? trip.id : otherTrip.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } };
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store',
      ...(path === '/api/ledger' && actor ? { 'X-TripTab-Account': actor } : {}) });
    res.end(JSON.stringify(json));
  }
  return { posts, ledgerWrites, receiptRequests, uploads, respond, repairAcknowledgement() { malformedAck = false; } };
}

async function disconnectablePreview(baseURL: string, failSync = false, malformedAck = false, loseUpload = false, sharedDevice?: SharedDevice) {
  function localUpstream(url: string) {
    const upstream = new URL(url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(upstream.hostname))
      throw Error('Cold-offline tests can only proxy a local preview.');
    return upstream;
  }
  let upstream = localUpstream(baseURL);
  const api = syntheticApi(failSync, malformedAck, loseUpload, sharedDevice);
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


// OPUS-09 shared-device browser substitute: real built worker/IndexedDB, local
// synthetic authenticated account transitions; no real SSO or device assertion.
// The single-page case exercises actual UI orchestration. The two-page case
// isolates its production IndexedDB transaction boundary from native modal
// automation. Neither substitutes for a real device or SSO acceptance test.
for (const mode of ['ui', 'stale'] as const) {
test(mode === 'ui'
  ? 'OPUS-09 real sign-out warning and photo queue isolate a different account'
  : 'OPUS-09 stale offline form rejects prior account after acknowledged sign-out and switch', async ({ page: accountPage, context, baseURL }) => {
  const session: SharedDevice = { actor: accountId, logouts: 0, refused: 0 };
  const preview = await disconnectablePreview(baseURL!, false, false, false, session);
  const approvedTitle = 'A approved synthetic photo';
  const retainedTitle = 'A concurrent synthetic photo';
  const retainedChanged = 'A newer queued synthetic photo';
  const draftTitle = 'A dirty synthetic photo draft';
  const draftChanged = 'A newer synthetic photo draft';
  let staleScope: { accountId: string; session: string; trips: string; revision: string } | undefined;
  const slot = (page: Page) => page.evaluate(async id => {
    const row = await window.TripTabOffline!.operation<{ revision?: string; draft?: { title?: string; photo?: { bytes: ArrayBuffer; type: string; size: number } } } | undefined>('settings', 'get', 'capture:' + id);
    if (!row?.draft) return null;
    const photo = row.draft.photo;
    const bytes = photo ? await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(new Blob([photo.bytes], { type: photo.type }));
    }) : '';
    return { revision: row.revision, title: row.draft.title, size: photo?.size ?? 0, bytes };
  }, accountId);
  try {
    await openOfflineForm(accountPage, preview);
    const saveAndWaitForCommit = async (label: string, expectedTitles: string[]) => {
      await fillCapture(accountPage, label);
      await saveCapture(accountPage);
      // The success toast may still describe the preceding save. Observe the
      // new IndexedDB commit and actual UI reset before starting another edit.
      await expect.poll(async () => (await queued(accountPage)).map(row => row.expense.title).sort())
        .toEqual([...expectedTitles].sort());
      const rows = await queued(accountPage);
      expect(rows).toHaveLength(expectedTitles.length);
      expect(new Set(rows.map(row => row.id)).size).toBe(expectedTitles.length);
      expect(rows.every(row => row.accountId === accountId && row.photo === photoBytes)).toBe(true);
      await expect(accountPage.locator('#capture-title')).toHaveValue('');
      await expect(accountPage.locator('#capture-amount')).toHaveValue('');
      await expect(accountPage.locator('#capture-photo')).toHaveValue('');
      await expect(accountPage.locator('#offline-expense')).toHaveJSProperty('inert', false);
    };
    await saveAndWaitForCommit(approvedTitle, [approvedTitle]);
    await saveAndWaitForCommit(retainedTitle, [approvedTitle, retainedTitle]);
    await fillCapture(accountPage, draftTitle);
    await expect.poll(() => slot(accountPage)).toMatchObject({ title: draftTitle, bytes: photoBytes });
    const firstDraft = await slot(accountPage);
    expect(firstDraft!.size).toBeGreaterThan(0);
    expect((await queued(accountPage)).map(row => row.expense.title).sort()).toEqual([approvedTitle, retainedTitle].sort());
    expect((await queued(accountPage)).every(row => row.photo === photoBytes)).toBe(true);
    expect(preview.posts).toEqual([]);

    // A real second cold page is required only for the stale-transaction case.
    let stale = accountPage;
    if (mode === 'stale') {
      // Cold-open a second, genuine installed-worker capture while the origin
      // remains unreachable. Keep that recovered A form alive as the stale
      // tab; return the original fixture page to the online account UI.
      stale = await context.newPage();
      await stale.goto(preview.url('/expenses'));
      await expect(stale.locator('#offline-expense')).toBeVisible();
      await expect(stale.locator('#capture-title')).toHaveValue(draftTitle);
      await expect(stale.locator('#capture-amount')).toHaveValue('8.50');
      await expect(stale.locator('#capture-shared')).toBeVisible();
      expect(await slot(stale)).toEqual(firstDraft);
      expect(await queued(stale)).toEqual(await queued(accountPage));
    }
    await preview.setReachable(true);
    await accountPage.bringToFront();
    await accountPage.goto(preview.url('/expenses'));
    await expect(accountPage.locator('main')).toContainText(trip.name);
    await expect(accountPage.getByRole('status').filter({ hasText: syncFailure })).toBeVisible();
    // Positive control: the same online pending UI is populated for A.
    const pendingA = accountPage.locator('.offline-capture');
    await expect(pendingA.getByRole('status').filter({ hasText: '2 pending expenses for this account.' })).toBeVisible();
    await pendingA.getByText('Review pending entries', { exact: true }).click();
    await expect(pendingA.locator('li').filter({ hasText: approvedTitle })).toBeVisible();
    await expect(pendingA.locator('li').filter({ hasText: retainedTitle })).toBeVisible();
    // The failed transport may have checkpointed prepared photo bytes; freeze
    // this actual state, not the pre-sync revision, before testing cancellation.
    // IndexedDB is same-origin; read through the online foreground page
    // while leaving A's stale offline page open. Do not select the background
    // page immediately before opening a native confirmation on this tab.
    await accountPage.bringToFront();
    await expect.poll(() => accountPage.evaluate(() => document.visibilityState)).toBe('visible');
    const queuedBefore = await queued(accountPage);
    expect(queuedBefore).toHaveLength(2);
    expect(queuedBefore.every(row => row.photo === photoBytes)).toBe(true);
    const beforeCancel = await slot(accountPage);
    expect(beforeCancel).toEqual(firstDraft);
    let confirmSignOut: ((accept: boolean) => Promise<void>) | undefined;
    if (mode === 'ui') {
      await accountPage.getByRole('button', { name: 'Profile and app settings', exact: true }).click();
      const settings = accountPage.getByRole('dialog', { name: 'Profile & app settings', exact: true });
      await expect(settings).toBeVisible();
      await expect(settings.getByRole('heading', { name: 'Profile & app settings', exact: true })).toBeVisible();
      const signOut = settings.getByRole('button', { name: 'Sign out', exact: true });
      confirmSignOut = async (accept: boolean) => {
        await signOut.scrollIntoViewIfNeeded();
        await expect(signOut).toBeVisible();
        await expect(signOut).toBeInViewport();
        await expect(signOut).toBeEnabled();
        // Attach an awaited handler before the genuine user click. Dismiss or
        // accept before asserting, so a failed assertion cannot strand a dialog.
        const confirmation = accountPage.waitForEvent('dialog').then(async dialog => {
          const observed = { type: dialog.type(), message: dialog.message() };
          if (accept) await dialog.accept(); else await dialog.dismiss();
          return observed;
        });
        const [observed] = await Promise.all([confirmation, signOut.click()]);
        expect(observed.type).toBe('confirm');
        expect(observed.message).toContain('Unsynced offline expenses, drafts or photos on this device: 3.');
        expect(observed.message).toContain('Continue signing out?');
      };
      await confirmSignOut(false);
      await expect(settings).toBeVisible();
      await expect(signOut).toBeEnabled();
      expect(session.logouts).toBe(0);
      expect(await queued(accountPage)).toEqual(queuedBefore);
      expect(await slot(accountPage)).toEqual(beforeCancel);

    }

    // Simulate a genuine newer storage transaction in A's actual shared store
    // after approval was captured, before synthetic auth acknowledgement.
    // The other approved row is unchanged and must be removed. The race must
    // not silently purge a revision the warning could not have authorised.
    session.beforeLogout = async () => {
      staleScope = await stale.evaluate(async ({ id, retainedTitle, retainedChanged, draftChanged }) => {
        const store = window.TripTabOffline!;
        const rows = await store.operation<OfflineExpense[]>('queue', 'getAll');
        const row = rows.find(value => value.accountId === id && value.expense.title === retainedTitle);
        if (!row) throw Error('Concurrent queue fixture missing');
        await store.replace(row, { ...row, expense: { ...row.expense, title: retainedChanged } });
        const active = await store.operation<{ accountId: string; session: string }>('settings', 'get', 'active');
        const scopeContext = await store.operation<{ trips: unknown[] }>('contexts', 'get', id);
        const current = await store.operation<{ revision: string; draft: { title: string; photo: { bytes: ArrayBuffer; type: string; size: number } } }>('settings', 'get', 'capture:' + id);
        if (active.accountId !== id || !current.draft.photo.size) throw Error('Concurrent capture fixture missing');
        const capture = store as typeof store & { capture: (scope: unknown, draft: unknown) => Promise<{ revision: string }> };
        const scope = { accountId: id, session: active.session, trips: JSON.stringify(scopeContext.trips), revision: current.revision };
        const changed = await capture.capture(scope,
          { ...current.draft, title: draftChanged, photo: new Blob([current.draft.photo.bytes], { type: current.draft.photo.type }) });
        return { ...scope, revision: changed.revision };
      }, { id: accountId, retainedTitle, retainedChanged, draftChanged });
    };
    if (mode === 'ui') {
      await confirmSignOut!(true);
    } else {
      // This separately exercises account-panel's actual clearOfflineContext
      // transaction boundary, not the modal UI. Capture the literal approval
      // before the fixture auth acknowledgement; keep the actual Blob objects
      // and versions in the document (never serialize a substitute row).
      await accountPage.evaluate(async id => {
        const store = window.TripTabOffline!;
        const slot = await store.operation<{ revision?: string; draft?: unknown }>('settings', 'get', 'capture:' + id);
        const entries = (await store.operation<OfflineExpense[]>('queue', 'getAll')).filter(row => row.accountId === id);
        const photos = (await store.operation<{ id: string }[]>('shared', 'getAll')).map(row => row.id);
        if (!slot?.draft || !slot.revision || entries.length !== 2 || photos.length !== 0 || !store.clearCapture)
          throw Error('Exact sign-out approval fixture missing');
        const approved = { revision: slot.revision, entries, photos };
        const response = await fetch('/api/auth', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-TripTab-Account': id },
          body: JSON.stringify({ action: 'logout' }),
        });
        const acknowledgement = await response.json() as { authenticated?: unknown };
        if (!response.ok || response.headers.get('X-TripTab-Account') !== id ||
            acknowledgement?.authenticated !== false) throw Error('Synthetic sign-out acknowledgement missing');
        await store.clearCapture(id, approved);
      }, accountId);
      await accountPage.goto(preview.url('/'));
    }
    await expect.poll(() => session.logouts).toBe(1);
    await expect(accountPage).toHaveURL(/\/$/);
    if (mode === 'ui') {
      // The signed-out document need not load the offline module. Use the
      // exact real store for diagnostic reads only; no application state or
      // session is established by loading this script.
      if (!await accountPage.evaluate(() => Boolean(window.TripTabOffline)))
        await accountPage.addScriptTag({ url: preview.url('/offline-store.js') });
    }
    await expect.poll(() => queued(stale)).toHaveLength(1);
    const retained = await queued(stale);
    expect(retained[0]).toMatchObject({ accountId, expense: { title: retainedChanged }, photo: photoBytes });
    const newerDraft = await slot(stale);
    expect(newerDraft).toMatchObject({ title: draftChanged, size: firstDraft!.size, bytes: firstDraft!.bytes });
    expect(newerDraft!.revision).not.toBe(firstDraft!.revision);
    await expect.poll(() => stale.evaluate(id => window.TripTabOffline!.operation('contexts', 'get', id), accountId)).toBeUndefined();
    await expect.poll(() => stale.evaluate(() => window.TripTabOffline!.operation('settings', 'get', 'active'))).toBeUndefined();
    expect(session.refused).toBe(0);
    expect(preview.posts).toEqual([]);
    expect(preview.uploads).toEqual([]);
    expect(preview.ledgerWrites).toEqual([]);
    // Count before B becomes active, so an attempted A upload/POST during
    // B's very first startup cannot escape the comparison.
    const writesBefore = { posts: preview.posts.length, uploads: preview.uploads.length, receipts: preview.receiptRequests.length, ledger: preview.ledgerWrites.length, refused: session.refused };

    // Model a successful independent B sign-in by the local synthetic fixture;
    // not a real authentication session, and no production request.
    session.actor = otherAccountId;
    await accountPage.goto(preview.url('/expenses'));
    await expect(accountPage.locator('main')).toContainText(otherTrip.name);
    for (const secret of [approvedTitle, retainedTitle, retainedChanged, draftTitle, draftChanged, trip.name]) {
      await expect(accountPage.locator('body')).not.toContainText(secret);
    }
    await accountPage.goto(preview.url('/travellers'));
    const controlsB = accountPage.locator('.offline-capture');
    await expect(controlsB.getByRole('heading', { name: 'Offline expense capture' })).toBeVisible();
    await controlsB.getByRole('button', { name: 'Enable on this device' }).click();
    await expect(controlsB.getByRole('link', { name: 'Open capture form' })).toBeVisible();
    await expect(controlsB.getByRole('button', { name: 'Disable on this device' })).toBeEnabled();
    // This is the actual mounted opt-in/pending panel, after B's opt-in
    // transaction, not a missing element on another page. The cold capture
    // below also positively reports its completed account-filtered count.
    await expect(controlsB.getByText('Review pending entries', { exact: true })).toHaveCount(0);
    await expect(controlsB.getByRole('status').filter({ hasText: /pending expenses for this account/ })).toHaveCount(0);
    await expect(controlsB.getByRole('button', { name: 'Sync pending expenses', exact: true })).toHaveCount(0);
    for (const secret of [approvedTitle, retainedTitle, retainedChanged, draftTitle, draftChanged, trip.name]) {
      await expect(accountPage.locator('body')).not.toContainText(secret);
    }
    await expect.poll(() => stale.evaluate(() => window.TripTabOffline!.operation<{ accountId: string }>('settings', 'get', 'active')))
      .toMatchObject({ accountId: otherAccountId });
    await preview.setReachable(false);
    await accountPage.goto(preview.url('/expenses'));
    await expect(accountPage.locator('#offline-expense')).toBeVisible();
    await expect(accountPage.locator('#capture-title')).toHaveValue('');
    await expect(accountPage.locator('#capture-photo')).toHaveValue('');
    // The app keeps recovered photos in a closure, not the native file input.
    // The indicator exists but must remain hidden for B's fresh capture.
    await expect(accountPage.locator('#capture-shared')).toHaveCount(1);
    await expect(accountPage.locator('#capture-shared')).toBeHidden();
    await expect(accountPage.locator('#capture-status')).toHaveText('0 expenses waiting to sync for Bob.');
    await expect(accountPage.locator('#capture-trip')).toHaveValue(otherTrip.id);
    await preview.setReachable(true);
    if (mode === 'stale') {
      // Reconnect, expose old page as if returning from suspension, and attempt
      // a programmatic stale submit as an extra guard beyond hidden UI controls.
      await stale.bringToFront();
      await stale.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await expect(stale.locator('#capture-status')).toContainText('Offline details changed');
      await expect(stale.locator('#offline-expense')).toBeHidden();
      await expect(stale.getByRole('button', { name: 'Save on this device' })).not.toBeVisible();
      await stale.evaluate(() => document.getElementById('offline-expense')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      // Directly invoke the actual scoped read/submit operations with the exact
      // latest A token captured before logout. This is a negative test of the
      // transaction boundary, not a bypass through the unscoped diagnostic API.
      expect(staleScope).toBeTruthy();
      const denied = await stale.evaluate(async scope => {
        const store = window.TripTabOffline!;
        const guarded = store as typeof store & {
          capture: (scope: unknown) => Promise<unknown>;
          submitCapture: (scope: unknown, row: OfflineExpense) => Promise<unknown>;
        };
        const rows = await store.operation<OfflineExpense[]>('queue', 'getAll');
        const row = rows.find(entry => entry.accountId === scope.accountId);
        if (!row) throw Error('Retained A fixture missing');
        const attempt = { ...row, id: 'forbidden-stale-A', expense: { ...row.expense, id: 'forbidden-stale-A' } };
        const refusal = (action: Promise<unknown>) => action.then(() => 'unexpected success', (error: Error) => error.message);
        return { read: await refusal(guarded.capture(scope)), submit: await refusal(guarded.submitCapture(scope, attempt)) };
      }, staleScope!);
      expect(denied.read).toContain('Offline details changed');
      expect(denied.submit).toContain('Offline details changed');
      expect(await queued(stale)).toEqual(retained);
      expect(await slot(stale)).toEqual(newerDraft);
    } else {
      // A's newer approved-excluded bytes remain unchanged while the B cold
      // UI above exposes neither draft, receipt nor pending queue.
      expect(await queued(accountPage)).toEqual(retained);
      expect(await slot(accountPage)).toEqual(newerDraft);
    }
    await accountPage.goto(preview.url('/expenses'));
    await expect(accountPage.locator('main')).toContainText(otherTrip.name);
    await expect(accountPage.locator('body')).not.toContainText(retainedChanged);
    await expect(accountPage.locator('body')).not.toContainText(draftChanged);
    expect({ posts: preview.posts.length, uploads: preview.uploads.length, receipts: preview.receiptRequests.length, ledger: preview.ledgerWrites.length, refused: session.refused }).toEqual(writesBefore);
    // Retained bytes are still inspectable by same-origin developer tools,
    // intentionally not claimed encrypted/physically erased. Application B
    // neither restores them nor attempts a network mutation.
  } finally { await preview.close(); }
});
}

// TEMPORARY OPUS-09 branch-only diagnostic. No production substitutions:
// use the pinned offline-webkit project, real installed worker/native promise
// operations and synthetic same-origin account fixture. Keep V5 unchanged.
async function notificationCanaryPage(page: Page, preview: Awaited<ReturnType<typeof disconnectablePreview>>, cold: boolean) {
  page.on('console', message => {
    if (message.text().startsWith('OPUS09_NATIVE:')) console.log(message.text());
  });
  if (cold) {
    await openOfflineForm(page, preview);
    await preview.setReachable(true);
  } else {
    await page.goto(preview.url('/travellers'));
    await page.getByRole('button', { name: 'Enable on this device' }).click();
    await expect(page.getByRole('link', { name: 'Open capture form' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  }
  await page.goto(preview.url('/expenses'));
  await expect(page.locator('main')).toContainText(trip.name);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
}

for (const cold of [false, true]) {
  test('OPUS-09 diagnostic actual installed-worker settings modal ' + (cold ? 'after cold reconnect' : 'without cold reconnect'), async ({ page, baseURL }) => {
    const shared: SharedDevice = { actor: accountId, logouts: 0, refused: 0 };
    const preview = await disconnectablePreview(baseURL!, false, false, false, shared);
    try {
      await notificationCanaryPage(page, preview, cold);
      console.log('OPUS09_NATIVE: modal click begin');
      await page.getByRole('button', { name: 'Profile and app settings', exact: true }).click();
      console.log('OPUS09_NATIVE: modal click completed');
      const modal = page.getByRole('dialog', { name: 'Profile & app settings', exact: true });
      await expect(modal).toBeVisible();
      await expect(modal.getByRole('heading', { name: 'Profile & app settings', exact: true })).toBeVisible();
      await modal.getByRole('button', { name: 'Close profile', exact: true }).click();
      await expect(modal).toHaveCount(0);
      expect(shared.logouts).toBe(0);
    } finally { await preview.close(); }
  });
}

for (const operation of ['getRegistration', 'getSubscription', 'getNotifications'] as const) {
  test('OPUS-09 diagnostic actual native ' + operation + ' after cold reconnect', async ({ page, baseURL }) => {
    const shared: SharedDevice = { actor: accountId, logouts: 0, refused: 0 };
    const preview = await disconnectablePreview(baseURL!, false, false, false, shared);
    try {
      await notificationCanaryPage(page, preview, true);
      console.log('OPUS09_NATIVE: evaluate ' + operation);
      const result = await page.evaluate(async operation => {
        // Log the precise last boundary. Promise identity and platform
        // behavior are unmodified. An explicit unsupported/settled/rejected
        // result is evidence, not an installed-device capability claim.
        const observed = async <T>(name: string, invoke: () => Promise<T>) => {
          console.info('OPUS09_NATIVE: before ' + name);
          const pending = invoke();
          console.info('OPUS09_NATIVE: returned ' + name);
          let timer: ReturnType<typeof setTimeout>;
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error('bounded native wait expired: ' + name)), 8000);
          });
          try {
            const value = await Promise.race([pending, timeout]);
            console.info('OPUS09_NATIVE: settled ' + name);
            return value;
          } catch (error) {
            console.info('OPUS09_NATIVE: rejected ' + name);
            throw error;
          } finally { clearTimeout(timer!); }
        };
        const reg = await observed('getRegistration', () => navigator.serviceWorker.getRegistration('/'));
        if (!reg?.active) throw Error('Actual installed worker registration unavailable');
        if (operation === 'getRegistration') return 'settled';
        if (operation === 'getSubscription') {
          if (!reg.pushManager || typeof reg.pushManager.getSubscription !== 'function') return 'unsupported';
          await observed('getSubscription', () => reg.pushManager.getSubscription());
          return 'settled';
        }
        if (typeof reg.getNotifications !== 'function') return 'unsupported';
        await observed('getNotifications', () => reg.getNotifications());
        return 'settled';
      }, operation);
      console.log('OPUS09_NATIVE: result ' + operation + ' ' + result);
      expect(['settled', 'unsupported']).toContain(result);
      if (operation === 'getRegistration') expect(result).toBe('settled');
      expect(shared.logouts).toBe(0);
      expect(preview.posts).toEqual([]);
    } finally { await preview.close(); }
  });
}

import { createServer, request as forwardRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { expect, test } from '@playwright/test';
import type { Expense, Trip } from '../../lib/model';

// Unlike the warm-tab specs, this exercises the real installed worker against
// the built static-assets router, then opens a fresh tab in the same context.
test.use({ serviceWorkers: 'allow', viewport: { width: 390, height: 844 } });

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

function syntheticApi() {
  const current: Trip = structuredClone(trip);
  const posts: { accountId: string; tripId: string; expense: Expense }[] = [];
  const ledgerWrites: string[] = [];
  let revision = 1;
  async function respond(req: IncomingMessage, res: ServerResponse, path: string) {
    let json: unknown = { events: [], notifications: [], items: [] };
    if (path === '/api/offline-expenses' && req.method === 'POST') {
      const parts: Buffer[] = [];
      for await (const chunk of req) parts.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(parts).toString()) as typeof posts[number];
      posts.push(body);
      current.expenses.push(body.expense);
      revision++;
      json = { saved: true };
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
  return { posts, ledgerWrites, respond };
}

async function disconnectablePreview(baseURL: string) {
  const upstream = new URL(baseURL);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(upstream.hostname))
    throw Error('Cold-offline tests can only proxy the local preview.');
  const api = syntheticApi();
  const server = createServer((incoming, response) => {
    const pathname = new URL(incoming.url ?? '/', upstream).pathname;
    // An installed WebKit worker can make network requests that page routing
    // cannot intercept. Serve synthetic private endpoints at the test origin.
    if (pathname.startsWith('/api/')) {
      void api.respond(incoming, response, pathname).catch(() => response.destroy());
      return;
    }
    const forwarded = forwardRequest(upstream, {
      method: incoming.method,
      path: incoming.url,
      headers: { ...incoming.headers, host: upstream.host },
    }, upstreamResponse => {
      const headers = { ...upstreamResponse.headers };
      if (headers.location) {
        const destination = new URL(headers.location, upstream);
        if (destination.origin === upstream.origin)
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
    posts: api.posts,
    ledgerWrites: api.ledgerWrites,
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

importScripts('/offline-store.js');
const CACHE_NAME = 'triptab-public-v8-offline-navigation';
// The static-assets router redirects /offline.html to this canonical URL.
const OFFLINE_URL = '/offline';
const PUBLIC_ASSETS = [
  OFFLINE_URL,
  '/offline-store.js',
  '/offline-language.js',
  '/offline-capture.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/maskable-192.png',
  '/icons/maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // Only public icons and the offline screen are cached. Activate silently
  // after those assets are ready; open pages and their unsaved forms stay put.
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // A followed redirect cannot be returned to a navigation request whose
    // redirect mode is manual. Require public, direct responses for this cache.
    await cache.addAll(PUBLIC_ASSETS.map(path => new Request(
      new URL(path, self.location.origin),
      { credentials: 'omit', redirect: 'error', cache: 'reload' },
    )));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('triptab-public-') && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING' || event.data === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname === '/share-receipt' && event.request.method === 'POST') {
    event.respondWith((async () => {
      try {
        if(event.request.headers.get('sec-fetch-site')==='cross-site') return new Response('Open TripTab to share a photo.',{status:403});
        const origin=event.request.headers.get('origin');
        if(origin && origin!=='null' && origin!==self.location.origin) return new Response('Open TripTab to share a photo.',{status:403});
        const data = await event.request.formData(), files = data.getAll('receipt');
        if (files.length !== 1) throw Error('Share one receipt photo.');
        await self.TripTabOffline.receivePhoto(files[0]);
        return Response.redirect(new URL('/', self.location.origin).href, 303);
      } catch { return new Response('Share one JPEG, PNG or WebP photo under 10 MB.', {status:400,headers:{'Content-Type':'text/plain'}}); }
    })());
    return;
  }
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return await fetch(event.request, { cache: 'no-store' });
      } catch {
        return (await caches.match(OFFLINE_URL, { cacheName: CACHE_NAME })) || new Response(
          'TripTab needs an internet connection. Reconnect and try again.',
          { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
        );
      }
    })());
    return;
  }

  // Only the offline screen and app icons are eligible for local storage.
  // Authenticated pages, APIs, and receipts always use the network.
  if (PUBLIC_ASSETS.includes(url.pathname) && !url.search) {
    event.respondWith(caches.match(url.pathname, { cacheName: CACHE_NAME }).then((cached) => cached || fetch(event.request)));
  }
});

function appUrl(value) {
  try {
    const url = new URL(typeof value === 'string' ? value : '/', self.location.origin);
    if (url.origin === self.location.origin && ['https:', 'http:'].includes(url.protocol)) {
      return `${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    // An invalid or off-site destination falls back to the app home screen.
  }
  return '/';
}

async function refreshOpenClients() {
  try {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      try {
        if (new URL(client.url).origin !== self.location.origin) continue;
        // A wake-up carries no account or receipt contents. Each open app reads
        // through its current session and preserves its unsaved editor state.
        client.postMessage({ type: 'TRIPTAB_REFRESH' });
      } catch {
        // A closing client must not stop other windows or their notification.
      }
    }
  } catch {
    // Window delivery is best effort; visible notifications still work.
  }
}

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let title = 'TripTab update';
    let body = 'Your holiday has an update. Open TripTab to review it.';
    let url = '/';
    let tag = 'triptab-update';
    let owned = false;

    // Push is only a wake-up signal. Fetch account-specific content with the
    // browser session instead of carrying personal details in the payload.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const subscription = await self.registration.pushManager?.getSubscription();
      if (!subscription) return;
      const ownership = await fetch('/api/push', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'status', endpoint: subscription.endpoint }),
        signal: controller.signal,
      });
      if (!ownership.ok || !(await ownership.json()).ownsSubscription) {
        // A previous account's wake-up cannot opt the current account in. Native
        // unsubscribe also invalidates the old browser endpoint at its provider.
        const notifications = await self.registration.getNotifications?.();
        for (const notification of notifications || []) notification.close();
        await subscription.unsubscribe();
        return;
      }
      owned = true;
      const response = await fetch('/api/notifications', {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) return;
      if (response.ok) {
        const data = await response.json();
        const latest = Array.isArray(data.notifications) ? data.notifications[0] : null;
        if (latest) {
          if (typeof latest.title === 'string' && latest.title.trim()) title = latest.title.slice(0, 100);
          if (typeof latest.body === 'string' && latest.body.trim()) body = latest.body.slice(0, 240);
          url = appUrl(latest.url);
          if (typeof latest.id === 'string') tag = `triptab-${latest.id}`;
        }
        // Both ownership and the private inbox must authorize this session
        // before waking open windows. Polling covers offline/revoked sessions.
        await refreshOpenClients();
      }
    } catch {
      if (!owned) return;
      // A visible generic notification is still required when fetching fails.
    } finally {
      clearTimeout(timeout);
    }

    await self.registration.showNotification(title, {
      body,
      tag,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL(appUrl(event.notification.data?.url), self.location.origin).href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      try {
        // Preserve the active form and route. A notification opens a fresh
        // destination only when there is no existing TripTab window.
        client.postMessage({ type: 'TRIPTAB_REFRESH' });
        await client.focus();
        return;
      } catch {
        // If an existing window cannot be focused, try another or open one.
      }
    }
    await self.clients.openWindow(url);
  })());
});

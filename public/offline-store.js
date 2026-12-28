/* Shared by the offline screen, service worker and signed-in app. */
(() => {
  'use strict';
  const name = 'triptab-capture-v1';
  const open = () =>
    new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('settings', { keyPath: 'key' });
        db.createObjectStore('contexts', { keyPath: 'accountId' });
        db.createObjectStore('queue', { keyPath: 'id' });
        db.createObjectStore('shared', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(Error('Local storage is unavailable.'));
    });
  const hydrate = (value) =>
    Array.isArray(value) ? value.map(hydrate) : value?.photo?.bytes || value?.receiptUploadPhoto?.bytes ? {
      ...value,
      ...(value.photo?.bytes ? { photo: new Blob([value.photo.bytes], { type: value.photo.type }) } : {}),
      ...(value.receiptUploadPhoto?.bytes ? {
        receiptUploadPhoto: new Blob([value.receiptUploadPhoto.bytes], { type: value.receiptUploadPhoto.type }),
      } : {}),
    } : value;
  const pack = async (photo) =>
    photo
      ? { bytes: await photo.arrayBuffer(), type: photo.type, size: photo.size }
      : undefined;
  // Broadcast invalidation only, never account IDs, expense data or photos.
  // Pages without BroadcastChannel still recheck IndexedDB when restored.
  let channel;
  function sessionChanges(listener) {
    try {
      channel ??= new BroadcastChannel('triptab-offline-session');
      channel.addEventListener('message', listener);
    } catch { /* unavailable on this device */ }
  }
  function notifySessionChange() {
    try {
      const sender = channel || new BroadcastChannel('triptab-offline-session');
      sender.postMessage('check');
      if (!channel) sender.close();
    } catch { /* best effort after commit */ }
  }
  async function operation(store, method, value) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(
        store,
        ['get', 'getAll'].includes(method) ? 'readonly' : 'readwrite',
      );
      const request = tx.objectStore(store)[method](value);
      let result;
      request.onsuccess = () => {
        result = request.result;
      };
      tx.oncomplete = () => {
        db.close();
        if (store === 'settings' && ((method === 'put' && value.key === 'active') ||
            (method === 'delete' && value === 'active') || method === 'clear')) notifySessionChange();
        resolve(hydrate(result));
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(
          Error('Unable to save on this device. Check its available storage.'),
        );
      };
    });
  }
  // Legacy rows have no revision until their first update. Read and match in
  // the SAME transaction as the write; a network response is not a queue lock.
  function sameVersion(row, expected) {
    return !!row && row.accountId === expected.accountId &&
      row.tripId === expected.tripId && row.revision === expected.revision &&
      row.createdAt === expected.createdAt && row.receiptId === expected.receiptId &&
      row.receiptAttempt === expected.receiptAttempt &&
      row.receiptUploadPhoto?.size === expected.receiptUploadPhoto?.size &&
      row.receiptUploadPhoto?.type === expected.receiptUploadPhoto?.type &&
      JSON.stringify(row.expense) === JSON.stringify(expected.expense) &&
      row.photo?.size === expected.photo?.size && row.photo?.type === expected.photo?.type;
  }
  // A cold capture and its final queue insert use the same compare-and-swap.
  // Keep a vacant revision so an older tab cannot recreate a submitted draft.
  function guardCapture(tx, scope, stop, accept) {
    const settings = tx.objectStore('settings');
    const active = settings.get('active');
    const context = tx.objectStore('contexts').get(scope.accountId);
    const key = 'capture:' + scope.accountId;
    const slot = settings.get(key);
    slot.onsuccess = () => {
      if (active.result?.accountId !== scope.accountId || active.result.session !== scope.session ||
          !context.result || JSON.stringify(context.result.trips) !== scope.trips ||
          (scope.revision !== undefined && scope.revision !== (slot.result?.revision ?? null)))
        return stop('Offline details changed. Reopen TripTab before saving.');
      accept(settings, key, slot.result);
    };
  }
  async function capture(scope, draft) {
    if (draft?.photo?.size > 10 * 1024 * 1024) throw Error('This device’s queue is full. Sync or remove pending expenses first.');
    const packed = draft && { ...draft, photo: await pack(draft.photo) };
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['settings', 'contexts'], draft === undefined ? 'readonly' : 'readwrite');
      let result, error;
      guardCapture(tx, scope, message => { error = message; tx.abort(); }, (settings, key, current) => {
        if (draft === undefined) {
          result = { revision: current?.revision ?? null, draft: hydrate(current?.draft) };
        } else {
          result = { key, revision: crypto.randomUUID(), draft: packed };
          settings.put(result);
        }
      });
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onabort = () => { db.close(); reject(Error(error || 'Unable to save on this device. Check its available storage.')); };
    });
  }
  async function change(expected, entry, sharedId, scope) {
    if (entry && (typeof entry.accountId !== 'string' ||
      typeof entry.tripId !== 'string' || entry.id !== entry.expense?.id ||
      (expected && (entry.id !== expected.id || entry.accountId !== expected.accountId ||
        entry.tripId !== expected.tripId))))
      throw Error('Check the expense before saving.');
    const packed = entry && { ...entry, revision: crypto.randomUUID(), photo: await pack(entry.photo),
      receiptUploadPhoto: await pack(entry.receiptUploadPhoto) };
    const db = await open();
    return new Promise((resolve, reject) => {
      const stores = sharedId ? ['queue', 'shared'] : ['queue'];
      if (scope || !expected) stores.push('settings', 'contexts');
      const tx = db.transaction(stores, 'readwrite');
      const revision = scope && crypto.randomUUID();
      const queue = tx.objectStore('queue');
      let error = 'Unable to save on this device.';
      function stop(message) {
        error = message;
        tx.abort();
      }
      // A cached capture bundle may still call enqueue without a revision.
      // Refuse stale accounts and removed holidays even on that legacy path.
      if (!expected) {
        const active = tx.objectStore('settings').get('active');
        const context = tx.objectStore('contexts').get(entry.accountId);
        context.onsuccess = () => {
          const holiday = Array.isArray(context.result?.trips) && context.result.trips.find(trip => trip.id === entry.tripId);
          if (active.result?.accountId !== entry.accountId || (scope && scope.accountId !== entry.accountId)
            || !holiday || !Array.isArray(holiday.members)
            || (entry.expense.currency !== holiday.currency && !entry.expense.fx)
            || !holiday.members.some(member => member.id === entry.expense.payer)
            || entry.expense.items.some(item => item.members.some(id => !holiday.members.some(member => member.id === id))))
            return stop('Offline details changed. Reopen TripTab before saving.');
        };
      }
      if (scope) guardCapture(tx, scope, stop, (settings, key) => settings.put({ key, revision }));
      const current = queue.getAll();
      current.onsuccess = () => {
        const row = current.result.find(value => value.id === (expected ?? entry).id);
        if (expected ? !sameVersion(row, expected) : !!row)
          return stop('This pending expense changed or was already synced. Review the holiday and pending entries before retrying.');
        if (!packed) {
          queue.delete(expected.id);
          return;
        }
        const other = current.result.filter(value => value.id !== entry.id);
        if (other.length >= 50 || (entry.photo?.size ?? 0) > 10 * 1024 * 1024 ||
          other.reduce((sum, value) => sum + (value.photo?.size ?? 0), 0) +
            (entry.photo?.size ?? 0) > 50 * 1024 * 1024 ||
          (entry.receiptUploadPhoto?.size ?? 0) > 5 * 1024 * 1024 ||
          other.reduce((sum, value) => sum + (value.receiptUploadPhoto?.size ?? 0), 0) +
            (entry.receiptUploadPhoto?.size ?? 0) > 50 * 1024 * 1024)
          return stop('This device’s queue is full. Sync or remove pending expenses first.');
        if (sharedId) {
          const shared = tx.objectStore('shared');
          const photo = shared.get(sharedId);
          photo.onsuccess = () => {
            if (!photo.result) return stop('This shared photo changed or was already saved. Reopen capture before retrying.');
            shared.delete(sharedId);
          };
        }
        queue.put(packed);
      };
      tx.oncomplete = () => {
        db.close();
        resolve(scope ? { revision } : hydrate(packed));
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(Error(error));
      };
    });
  }
  const enqueue = (entry, sharedId) => change(null, entry, sharedId);
  const replace = (expected, entry) => change(expected, entry);
  const remove = (expected) => change(expected, null);
  const isCurrent = async (expected) => sameVersion(await operation('queue', 'get', expected.id), expected);
  async function receivePhoto(file) {
    if (
      !file ||
      !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
      !file.size ||
      file.size > 10 * 1024 * 1024
    )
      throw Error('Share one JPEG, PNG or WebP photo under 10 MB.');
    const entry = {
      id: crypto.randomUUID(),
      photo: await pack(file),
      createdAt: Date.now(),
    };
    const db = await open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('shared', 'readwrite'),
        rows = tx.objectStore('shared');
      rows.clear();
      rows.put(entry);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(Error('The shared photo could not be saved.'));
      };
    });
    return entry.id;
  }
  async function clearCapture(accountId, approved) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['settings', 'contexts', 'shared', 'queue'], 'readwrite');
      const settings = tx.objectStore('settings');
      const active = settings.get('active');
      active.onsuccess = () => {
        const key = 'capture:' + accountId;
        const draft = settings.get(key);
        draft.onsuccess = () => {
          if (!approved || draft.result?.revision === approved.revision) settings.delete(key);
        };
        const queue = tx.objectStore('queue');
        const entries = queue.getAll();
        entries.onsuccess = () => {
          for (const row of entries.result) {
            if (row.accountId === accountId && (!approved ||
                approved.entries.some(entry => entry.id === row.id && sameVersion(row, entry)))) queue.delete(row.id);
          }
        };
        tx.objectStore('contexts').delete(accountId);
        if (!active.result || active.result.accountId === accountId) {
          settings.delete('active');
          const shared = tx.objectStore('shared');
          if (!approved) shared.clear();
          else for (const id of approved.photos) shared.delete(id);
        }
      };
      tx.oncomplete = () => { db.close(); notifySessionChange(); resolve(); };
      tx.onabort = () => { db.close(); reject(Error('Unable to save on this device. Check its available storage.')); };
    });
  }
  globalThis.TripTabOffline = { sessionChanges, clearCapture, operation, capture, submitCapture: (scope, entry, sharedId) => change(null, entry, sharedId, scope), enqueue, replace, remove, isCurrent, receivePhoto, receiptReplay: true };
})();

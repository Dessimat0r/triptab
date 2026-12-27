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
  async function change(expected, entry, sharedId, settlementCurrency) {
    if (entry && (typeof entry.accountId !== 'string' ||
      typeof entry.tripId !== 'string' || entry.id !== entry.expense?.id ||
      (expected && (entry.id !== expected.id || entry.accountId !== expected.accountId ||
        entry.tripId !== expected.tripId))))
      throw Error('Check the expense before saving.');
    const packed = entry && { ...entry, revision: crypto.randomUUID(), photo: await pack(entry.photo),
      receiptUploadPhoto: await pack(entry.receiptUploadPhoto) };
    const db = await open();
    return new Promise((resolve, reject) => {
      const creating = !expected;
      // The active capture context and queue write must be checked under the
      // same transaction. A stale tab must not enqueue for a signed-out or
      // different account after asynchronous photo packing.
      const stores = ['queue', ...(sharedId ? ['shared'] : []), ...(creating ? ['settings', 'contexts'] : [])];
      const tx = db.transaction(stores, 'readwrite');
      const queue = tx.objectStore('queue');
      let error = 'Unable to save on this device.';
      function stop(message) {
        error = message;
        tx.abort();
      }
      function writeQueue() {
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
      }
      if (creating) {
        const active = tx.objectStore('settings').get('active');
        active.onsuccess = () => {
          if (active.result?.accountId !== entry.accountId)
            return stop('Offline capture changed accounts. Your details have not been saved.');
          const ctx = tx.objectStore('contexts').get(entry.accountId);
          ctx.onsuccess = () => {
            const holiday = Array.isArray(ctx.result?.trips) && ctx.result.trips.find(trip => trip.id === entry.tripId);
            if (!holiday || !Array.isArray(holiday.members) || (settlementCurrency !== undefined && settlementCurrency !== holiday.currency)
              || (entry.expense.currency !== holiday.currency && !entry.expense.fx)
              || !holiday.members.some(member => member.id === entry.expense.payer)
              || entry.expense.items.some(item => item.members.some(id => !holiday.members.some(member => member.id === id))))
              return stop('Offline holiday details changed. Your details have not been saved.');
            writeQueue();
          };
        };
      } else writeQueue();
      tx.oncomplete = () => {
        db.close();
        resolve(hydrate(packed));
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(Error(error));
      };
    });
  }
  const enqueue = (entry, sharedId, settlementCurrency) => change(null, entry, sharedId, settlementCurrency);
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
  globalThis.TripTabOffline = { operation, enqueue, replace, remove, isCurrent, receivePhoto, receiptReplay: true };
})();

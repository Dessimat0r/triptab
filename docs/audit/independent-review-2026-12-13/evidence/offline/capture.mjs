// O1, O2, O3 — offline capture form, pending queue, Discard, pending editor.
// Real local Worker + real service worker + real IndexedDB in a persistent Chromium profile.
// Offline = L.goOffline (route abort 'internetdisconnected' for page+SW requests, plus setOffline). Only the 503 in phase 4 is SIMULATED.
import * as L from './lib.mjs';
import { syntheticPng } from './png.mjs';
const log = L.logger('capture');
const a = await L.accountWithTrip('Alice', { others: ['Bob'], expenses: [L.expense({ title: 'Breakfast', amount: 400, payer: 'm-alice', members: ['m-alice', 'm-bob'] })] });
log('account', a.accountId, 'trip', a.tripId);
const png = syntheticPng(240, 360, 3);
let { context, page, dir } = await L.launch();
let dialogs = L.watch(page, log);
await context.addCookies(L.cookiesFor(a.session));

// Phase 1: provision while online.
await L.gotoApp(page, '/travellers');
await page.getByRole('button', { name: 'Enable on this device', exact: true }).click();
await page.getByRole('link', { name: 'Open capture form' }).waitFor();
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });
log('sw controller', await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL));
log('caches', await page.evaluate(async () => Promise.all((await caches.keys()).map(async k => [k, (await (await caches.open(k)).keys()).length]))));
log('persisted storage?', await page.evaluate(async () => navigator.storage?.persisted ? await navigator.storage.persisted() : 'n/a'));
await context.close();

// Phase 2: cold start with the network disabled.
({ context, page } = await L.launch(dir));
dialogs = L.watch(page, log);
await L.goOffline(context);
await page.goto(L.BASE + '/expenses').catch(e => log('goto error', e.message));
await page.locator('#offline-expense').waitFor();
log('offline cold start h1:', await page.locator('h1').textContent(), 'onLine=', await page.evaluate(() => navigator.onLine));
log('status:', await page.locator('#capture-status').textContent());

// O3 (domestic): save, then where is the confirmation?
await page.fill('#capture-title', 'Sled hire');
await page.fill('#capture-amount', '12.50');
await page.setInputFiles('#capture-photo', { name: 'receipt.png', mimeType: 'image/png', buffer: png });
const buttonBox = await page.locator('#offline-expense button[type=submit]').boundingBox();
await page.locator('#offline-expense button[type=submit]').click();
await page.waitForFunction(() => /Saved on this device/.test(document.querySelector('#capture-status').textContent));
const vp = page.viewportSize();
const statusBox = await page.evaluate(() => { const r = document.querySelector('#capture-status').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; });
const submitBox = await page.evaluate(() => { const r = document.querySelector('#offline-expense button[type=submit]').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; });
log('O3 domestic: viewport', vp, 'status rect', statusBox, 'submit rect', submitBox, 'status visible in viewport =', statusBox.bottom > 0 && statusBox.top < vp.height);
log('O3 domestic: fields after save', await page.evaluate(() => ({ title: document.querySelector('#capture-title').value, amount: document.querySelector('#capture-amount').value, photo: document.querySelector('#capture-photo').files.length })));
await L.shot(page, 'o3-domestic-saved-viewport');
log('queue after save', await L.queue(page));

// O3 (FX): conversion preview and checkbox after save.
await page.fill('#capture-title', 'Lunch');
await page.selectOption('#capture-currency', 'EUR');
await page.fill('#capture-amount', '10');
await page.fill('#capture-rate', '0.845');
log('O3 fx preview before save:', await page.locator('#capture-converted').textContent());
await page.check('#capture-rate-checked');
await page.locator('#offline-expense button[type=submit]').click();
await page.waitForFunction(() => document.querySelector('#capture-title').value === '');
const fxAfter = await page.evaluate(() => ({ title: document.querySelector('#capture-title').value, amount: document.querySelector('#capture-amount').value, currency: document.querySelector('#capture-currency').value, rate: document.querySelector('#capture-rate').value,
  preview: document.querySelector('#capture-converted').textContent, checked: document.querySelector('#capture-rate-checked').checked, statusTop: Math.round(document.querySelector('#capture-status').getBoundingClientRect().top) }));
log('O3 fx after save:', fxAfter);
await L.shot(page, 'o3-fx-after-save', true);
// Can the stale approval be submitted for a different amount without a fresh check? Type a new amount and save immediately.
await page.fill('#capture-title', 'Dinner');
await page.fill('#capture-amount', '20');
log('O3 after typing a new amount: checked =', await page.locator('#capture-rate-checked').isChecked(), 'preview =', await page.locator('#capture-converted').textContent());
await page.locator('#offline-expense button[type=submit]').click();
await page.waitForTimeout(300);
log('O3 submit without re-check ->', await page.locator('#capture-status').textContent());
await page.fill('#capture-title', ''); await page.fill('#capture-amount', ''); await page.selectOption('#capture-currency', 'GBP');

// O2 (part 1): an unsaved form and the "Try again" link.
await page.fill('#capture-title', 'Unsaved bus');
await page.fill('#capture-amount', '7');
const layout = await page.evaluate(() => {
  const s = document.querySelector('#offline-expense button[type=submit]').getBoundingClientRect(), t = document.querySelector('main > a').getBoundingClientRect();
  const style = (el) => { const c = getComputedStyle(el); return { bg: c.backgroundColor, color: c.color, height: Math.round(el.getBoundingClientRect().height), width: Math.round(el.getBoundingClientRect().width) }; };
  return { save: { top: Math.round(s.top), bottom: Math.round(s.bottom), ...style(document.querySelector('#offline-expense button[type=submit]')) }, tryAgain: { top: Math.round(t.top), bottom: Math.round(t.bottom), ...style(document.querySelector('main > a')) }, gapPx: Math.round(t.top - s.bottom) };
});
log('O2 layout (Save vs Try again):', layout);
await page.locator('#offline-expense button[type=submit]').scrollIntoViewIfNeeded();
await L.shot(page, 'o2-save-and-try-again');
const before = dialogs.length;
await page.getByRole('link', { name: 'Try again' }).click();
await page.locator('#offline-expense').waitFor();
await page.waitForTimeout(800);
log('O2 after Try again (still offline): form values', await page.evaluate(() => ({ title: document.querySelector('#capture-title').value, amount: document.querySelector('#capture-amount').value })), 'new dialogs', dialogs.length - before, 'queue', await L.queue(page));

// Second cold restart, still offline: queue survives.
await context.close();
({ context, page } = await L.launch(dir));
dialogs = L.watch(page, log);
await L.goOffline(context);
await page.goto(L.BASE + '/').catch(() => {});
await page.locator('#offline-expense').waitFor();
await page.waitForTimeout(500);
log('second offline restart: status', await page.locator('#capture-status').textContent(), 'queue', await L.queue(page));

// Phase 3: reconnect to the REAL Worker, but the holiday was archived meanwhile (real 409 refusal).
const arch = await L.apiCall(a.session, '/api/trip', { method: 'POST', body: { action: 'archive', tripId: a.tripId } });
log('archive holiday via API ->', arch.status);
// Reconnect = close the offline browser and reopen the same profile with the network available
// (setOffline(false) after an offline relaunch did not reliably reach the service worker target).
await context.close();
({ context, page } = await L.launch(dir));
dialogs = L.watch(page, log);
const seen = L.traffic(page, log);
await L.gotoApp(page, '/travellers');
await page.waitForTimeout(3000);
log('after reconnect (archived): offline-capture panel', (await page.locator('.offline-capture').innerText({ timeout: 8000 }).catch(() => '<none>')).replace(/\n+/g, ' | '));
await L.shot(page, 'o1-archived-pending');
log('queue', await L.queue(page));
// Restore so the next phase has a usable holiday.
const rest = await L.apiCall(a.session, '/api/trip', { method: 'POST', body: { action: 'restore', tripId: a.tripId } });
log('restore holiday via API ->', rest.status);

// Phase 4: SIMULATED 503 from /api/offline-expenses (mirrors Astra) so the pending list stays populated with an available holiday.
await page.route('**/api/offline-expenses', route => { log('SIMULATED 503 /api/offline-expenses'); return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated outage' }) }); });
await L.gotoApp(page, '/travellers');
await page.waitForTimeout(4000);
const panel = page.locator('.offline-capture');
log('panel after failed sync:', (await panel.innerText()).replace(/\n+/g, ' | '));
log('queue (photo bytes + receiptId after upload)', await L.queue(page));
await panel.locator('summary', { hasText: 'Review pending entries' }).click();
const rows = await panel.locator('li').evaluateAll(lis => lis.map(li => {
  const buttons = [...li.querySelectorAll('button')].map(b => { const r = b.getBoundingClientRect(); return { text: b.textContent, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), height: Math.round(r.height), color: getComputedStyle(b).color, border: getComputedStyle(b).borderStyle }; });
  const gaps = buttons.slice(1).map((b, i) => b.top === buttons[i].top ? b.left - buttons[i].right : 'wrapped');
  return { text: li.innerText.replace(/\n/g, ' '), buttons, gaps };
}));
log('O1 pending rows + button geometry:', rows);
await panel.scrollIntoViewIfNeeded();
await L.shot(page, 'o1-pending-before-discard');

// O2 (part 2): Edit pending, change the name, Escape, reopen.
const sled = panel.locator('li', { hasText: 'Sled hire' });
await sled.getByRole('button', { name: 'Edit pending' }).click();
const dlg = page.getByRole('dialog', { name: 'Edit pending expense' });
await dlg.waitFor();
await dlg.getByRole('textbox', { name: 'Name' }).fill('Sled hire (2 people, corrected)');
await L.shot(page, 'o2-pending-edit-dirty');
const d0 = dialogs.length;
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
log('O2 Escape on dirty pending editor: dialog still open =', await dlg.isVisible(), 'confirm prompts =', dialogs.length - d0, 'confirmation dialog visible =', await page.getByRole('alertdialog').isVisible().catch(() => false));
await sled.getByRole('button', { name: 'Edit pending' }).click();
log('O2 reopened name =', await page.getByRole('dialog', { name: 'Edit pending expense' }).getByRole('textbox', { name: 'Name' }).inputValue());
await page.getByRole('dialog', { name: 'Edit pending expense' }).getByRole('button', { name: 'Close' }).click();

// O1: one tap on Discard.
const q0 = await L.queue(page);
const d1 = dialogs.length;
await panel.locator('li', { hasText: 'Sled hire' }).getByRole('button', { name: 'Discard' }).click();
await page.waitForTimeout(800);
log('O1 after one tap on Discard: native dialogs', dialogs.length - d1, 'app confirmation visible', await page.locator('.confirmation-dialog, [role=alertdialog]').count(), 'undo control', await page.getByRole('button', { name: /Undo/ }).count());
log('O1 queue before', q0.map(q => q.title), 'after', (await L.queue(page)).map(q => q.title));
await L.shot(page, 'o1-pending-after-discard');
await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(2500);
log('O1 after reload: queue', (await L.queue(page)).map(q => q.title), 'server titles', (await L.tripFromServer(a.session, a.tripId)).trip.expenses.map(e => e.title));
log('history lists a discarded pending entry?', JSON.stringify((await L.apiCall(a.session, `/api/activity?tripId=${a.tripId}`)).body).includes('Sled hire'));
await page.unroute('**/api/offline-expenses');

// The remaining Lunch entry now syncs for real.
await L.gotoApp(page, '/travellers');
await page.waitForTimeout(4000);
log('real sync of remaining entry: queue', await L.queue(page), 'server titles', (await L.tripFromServer(a.session, a.tripId)).trip.expenses.map(e => [e.title, e.items[0].amount, e.currency, e.fx?.rate]));
log('non-GET API requests seen', seen);
await context.close();
log('done');

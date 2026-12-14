// O7 (new-expense draft erased by an unrelated blank form / resume+Escape) and O6 (receipt-linked edit not recoverable).
// Real Worker, real localStorage, persistent profile. The receipt image is a synthetic PNG uploaded to the real /api/receipt.
import * as L from './lib.mjs';
import { syntheticPng } from './png.mjs';
const log = L.logger('recovery');
const a = await L.accountWithTrip('Alice', { others: ['Bob'], expenses: [L.expense({ title: 'Breakfast', amount: 1246, payer: 'm-alice', members: ['m-alice', 'm-bob'] })] });
// Upload a receipt image and add a receipt-linked expense through the real API.
const up = await fetch(`${L.BASE}/api/receipt?tripId=${a.tripId}`, { method: 'POST', headers: { 'content-type': 'image/png', origin: L.BASE, cookie: a.session.cookie }, body: syntheticPng(200, 300, 5) });
const receiptId = (await up.json()).receiptId;
const cur = await L.tripFromServer(a.session, a.tripId);
const linked = L.expense({ title: 'Lunch', amount: 1800, payer: 'm-alice', members: ['m-alice', 'm-bob'], extra: { receiptId } });
const w = await L.postLedger(a.session, { trips: [{ ...cur.trip, expenses: [linked, ...cur.trip.expenses] }] }, cur.revision);
log('receipt upload', up.status, 'receipt-linked expense saved', w.status);
const { context, page } = await L.launch();
const dialogs = L.watch(page, log);
await context.addCookies(L.cookiesFor(a.session));
const dlg = () => page.getByRole('dialog', { name: /Add an expense|Edit expense|Edit/ }).first();
const banners = async () => (await page.locator('.unsaved-entry').allInnerTexts()).map(t => t.replace(/\n+/g, ' '));
const keys = async () => (await L.storageKeys(page)).filter(([k]) => /unsaved-entry|expense-edit:v1/.test(k));
async function draft(title, amount) {
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await dlg().getByRole('textbox', { name: 'Expense name' }).fill(title);
  await dlg().getByRole('textbox', { name: 'Amount' }).fill(amount);
  await page.waitForTimeout(800);
  await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(2000);
}
await L.gotoApp(page, '/expenses');
// O7 sequence 1: banner, then an unrelated blank form closed with Escape.
await draft('Car hire', '124.50');
log('O7-1 after reload: banners', await banners(), 'keys', await keys());
await L.shot(page, 'o7-draft-banner');
await page.getByRole('button', { name: 'Add expense', exact: true }).click();
await dlg().waitFor();
log('O7-1 new blank form title =', JSON.stringify(await dlg().getByRole('textbox', { name: 'Expense name' }).inputValue()));
await page.keyboard.press('Escape'); await page.waitForTimeout(600);
log('O7-1 after Escape on untouched blank form: banners', await banners(), 'keys', await keys(), 'prompts', dialogs.length);
await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(2000);
log('O7-1 after another reload: banners', await banners(), 'keys', await keys());
await L.shot(page, 'o7-draft-gone');
// O7 sequence 2: Resume, then Escape immediately.
await draft('Bus pass', '30.00');
log('O7-2 banners', await banners());
await page.locator('.unsaved-entry').getByRole('button', { name: 'Resume' }).click();
await dlg().waitFor();
log('O7-2 resumed title =', await dlg().getByRole('textbox', { name: 'Expense name' }).inputValue());
await page.keyboard.press('Escape'); await page.waitForTimeout(600);
log('O7-2 after Resume+Escape: discard prompt shown =', await page.locator('.confirmation-sheet').isVisible().catch(() => false), 'editor open', await dlg().isVisible().catch(() => false), 'banners', await banners(), 'keys', await keys());
if (await page.locator('.confirmation-sheet').isVisible().catch(() => false)) await page.locator('.confirmation-sheet').getByRole('button', { name: 'Discard changes' }).click();
// O6: manual existing expense edit vs receipt-linked expense edit, each followed by a reload.
for (const [title, changed] of [['Breakfast', 'Brunch'], ['Lunch', 'Photo changes']]) {
  await L.gotoApp(page, '/expenses');
  await page.getByRole('button', { name: new RegExp('Actions for ' + title) }).first().click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await dlg().waitFor();
  await dlg().getByRole('textbox', { name: 'Expense name' }).fill(changed);
  await page.waitForTimeout(800);
  const d = dialogs.length;
  await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(2000);
  log(`O6 ${title} -> ${changed}: beforeunload ${dialogs.length - d}; banners`, await banners(), 'keys', await keys());
}
log('O6 server titles', (await L.tripFromServer(a.session, a.tripId)).trip.expenses.map(e => e.title));
await context.close();
log('done');

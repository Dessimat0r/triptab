// U10 (two tabs rename the same expense) and OFF-NEW-5 (what explicit sign-out leaves in localStorage). Real Worker, no faults.
import * as L from './lib.mjs';
const log = L.logger('u10-signout');
const a = await L.accountWithTrip('Alice', { others: ['Bob'], expenses: [L.expense({ title: 'Coffee', amount: 1200, payer: 'm-alice', members: ['m-alice', 'm-bob'] })] });
const { context, page } = await L.launch();
const d1 = L.watch(page, log, 'tab1 ');
await context.addCookies(L.cookiesFor(a.session));
const page2 = await context.newPage(); const d2 = L.watch(page2, log, 'tab2 ');
async function openCoffee(p, name) {
  await p.goto(L.BASE + '/expenses', { waitUntil: 'load' }); await p.waitForTimeout(1500);
  await p.getByRole('button', { name: /Actions for Coffee/ }).first().click();
  await p.getByRole('menuitem', { name: 'Edit' }).click();
  const dlg = p.getByRole('dialog').filter({ has: p.getByRole('button', { name: 'Save expense' }) }).first();
  await dlg.getByRole('textbox', { name: 'Expense name' }).fill(name);
  return dlg;
}
const t1 = await openCoffee(page, 'First tab');
const t2 = await openCoffee(page2, 'Second tab');
await t1.getByRole('button', { name: 'Save expense' }).click(); await page.waitForTimeout(2000);
log('after tab1 save: server title', (await L.tripFromServer(a.session, a.tripId)).trip.expenses[0].title);
await page2.bringToFront(); await page2.waitForTimeout(6500); // tab2 background refresh sees the newer copy
log('tab2 before saving: dialog text', (await t2.innerText()).replace(/\n+/g, ' ').slice(0, 900));
await L.shot(page2, 'u10-tab2-conflict');
const decisionButtons = await t2.getByRole('button').allInnerTexts();
log('tab2 buttons', decisionButtons.filter(t => /their|mine|keep|use/i.test(t)));
const theirs = t2.getByRole('button', { name: /their/i });
log('tab2 count of "their version" choices', await theirs.count());
if (await theirs.count()) { await theirs.first().click(); await page2.waitForTimeout(800); }
log('tab2 after first choice: remaining choices', await t2.getByRole('button', { name: /their/i }).count().catch(() => 0), 'name field', await t2.getByRole('textbox', { name: 'Expense name' }).inputValue().catch(() => '?'));
while (await t2.getByRole('button', { name: /their/i }).count().catch(() => 0)) { await t2.getByRole('button', { name: /their/i }).first().click(); await page2.waitForTimeout(500); log('tab2 had another "their" decision'); }
await page2.keyboard.press('Escape'); await page2.waitForTimeout(800);
log('tab2 Escape after accepting their version: discard prompt =', (await page2.locator('.confirmation-sheet').innerText().catch(() => '<none>')).replace(/\n+/g, ' '));
await L.shot(page2, 'u10-tab2-after-keep-theirs');
if (await page2.locator('.confirmation-sheet').isVisible().catch(() => false)) await page2.locator('.confirmation-sheet').getByRole('button', { name: 'Discard changes' }).click();
log('server after U10', (await L.tripFromServer(a.session, a.tripId)).trip.expenses.map(e => e.title), 'tab2 native dialogs', d2);
await page2.close();
// OFF-NEW-5: unsaved new-expense draft, then explicit sign-out through the account panel.
await page.goto(L.BASE + '/expenses', { waitUntil: 'load' }); await page.waitForTimeout(1500);
await page.getByRole('button', { name: 'Add expense', exact: true }).click();
const dlg = page.getByRole('dialog', { name: 'Add an expense' });
await dlg.getByRole('textbox', { name: 'Expense name' }).fill('Private taxi');
await dlg.getByRole('textbox', { name: 'Amount' }).fill('20');
await page.waitForTimeout(800);
await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(2000);
log('before sign-out: keys', await L.storageKeys(page));
await page.getByRole('button', { name: 'Profile and app settings' }).click();
await page.getByRole('button', { name: /Sign out/ }).last().click();
await page.waitForTimeout(3000);
log('after explicit sign-out: url', page.url(), 'keys', await L.storageKeys(page));
await context.close();
log('done');

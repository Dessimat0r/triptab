// Part B(1): the server COMMITS a write but the browser never receives the response.
// SIMULATED with Playwright: route.fetch() forwards the real request to the local Worker (which commits),
// then route.abort('connectionreset') drops the response. Everything else is real.
import * as L from './lib.mjs';
const log = L.logger('lost-response');
const a = await L.accountWithTrip('Alice', { others: ['Bob'], expenses: [L.expense({ title: 'Breakfast', amount: 1246, payer: 'm-alice', members: ['m-alice', 'm-bob'] })] });
const { context, page } = await L.launch();
const dialogs = L.watch(page, log); L.traffic(page, log);
await context.addCookies(L.cookiesFor(a.session));
const server = async () => (await L.tripFromServer(a.session, a.tripId)).trip;
let lose = 0;
await page.route('**/api/ledger', async route => {
  if (route.request().method() !== 'POST' || lose <= 0) return route.continue();
  lose--;
  const response = await route.fetch();
  log(`SIMULATED: server answered ${response.status()} (committed=${response.ok()}), response dropped before reaching the page`);
  await route.abort('connectionreset');
});
const dlg = () => page.getByRole('dialog', { name: /Add an expense|Edit expense/ });
const sheet = page.locator('.confirmation-sheet');

async function addExpense(title, amount) {
  await L.gotoApp(page, '/expenses');
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await dlg().waitFor();
  await dlg().getByRole('textbox', { name: 'Expense name' }).fill(title);
  await dlg().getByRole('textbox', { name: 'Amount' }).fill(amount);
  await page.waitForTimeout(600); // let the unsaved-entry recovery write happen
}
const editorError = async () => (await dlg().locator('.error, [role=alert]').allInnerTexts().catch(() => [])).filter(Boolean).join(' | ');

// LR1a: new expense, response lost, Save pressed again immediately (before the 5 s background refresh).
await addExpense('Taxi A', '9.00');
lose = 1;
await dlg().getByRole('button', { name: 'Save expense' }).click();
await page.waitForTimeout(800);
log('LR1a after lost response: editor open', await dlg().isVisible(), 'error:', await editorError(), 'server titles', (await server()).expenses.map(e => e.title));
await L.shot(page, 'lr1-lost-response-error');
await dlg().getByRole('button', { name: 'Save expense' }).click();
await page.waitForTimeout(2500);
log('LR1a after immediate re-Save: editor open', await dlg().isVisible().catch(() => false), 'error:', await editorError(), 'sheet', await sheet.innerText().catch(() => ''), 'server titles', (await server()).expenses.map(e => e.title));
if (await sheet.isVisible().catch(() => false)) { await sheet.getByRole('button').first().click(); }
if (await dlg().isVisible().catch(() => false)) { await dlg().getByRole('button', { name: 'Close editor' }).click(); if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button', { name: 'Discard changes' }).click(); }

// LR1b: response lost, user waits for the background refresh, then presses Save again.
await addExpense('Taxi B', '11.00');
lose = 1;
await dlg().getByRole('button', { name: 'Save expense' }).click();
await page.waitForTimeout(7000);
log('LR1b after lost response + 7 s: editor open', await dlg().isVisible(), 'error:', await editorError(), 'list shows Taxi B', await page.locator('main').getByText('Taxi B').count());
await dlg().getByRole('button', { name: 'Save expense' }).click();
await page.waitForTimeout(2500);
log('LR1b after re-Save: editor open', await dlg().isVisible().catch(() => false), 'sheet', (await sheet.innerText().catch(() => '')).replace(/\n+/g, ' '), 'server titles', (await server()).expenses.map(e => e.title));
if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button').first().click();
if (await dlg().isVisible().catch(() => false)) { await dlg().getByRole('button', { name: 'Close editor' }).click(); if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button', { name: 'Discard changes' }).click(); }

// LR1c: response lost, user gives up (closes, discards) and types the purchase again as a new expense.
await addExpense('Taxi C', '13.00');
lose = 1;
await dlg().getByRole('button', { name: 'Save expense' }).click();
await page.waitForTimeout(800);
log('LR1c error shown:', await editorError());
await dlg().getByRole('button', { name: 'Close editor' }).click();
log('LR1c discard prompt:', (await sheet.innerText().catch(() => '<none>')).replace(/\n+/g, ' '));
if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button', { name: 'Discard changes' }).click();
await page.waitForTimeout(6000);
await page.getByRole('button', { name: 'Add expense', exact: true }).click();
await dlg().getByRole('textbox', { name: 'Expense name' }).fill('Taxi C');
await dlg().getByRole('textbox', { name: 'Amount' }).fill('13.00');
await dlg().getByRole('button', { name: 'Save expense' }).click();
await page.waitForTimeout(1500);
log('LR1c re-entry: duplicate prompt =', (await sheet.innerText().catch(() => '<none>')).replace(/\n+/g, ' '));
if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button', { name: 'Open existing' }).click();
await page.waitForTimeout(800);
if (await dlg().isVisible().catch(() => false)) { await dlg().getByRole('button', { name: 'Close editor' }).click(); if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button', { name: 'Discard changes' }).click(); }
log('LR1c server titles', (await server()).expenses.map(e => e.title));

// LR2: new payment, response lost.
const pay = page.locator('.payment-editor');
async function recordPayment(amount) {
  await L.gotoApp(page, '/balances');
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  await pay.waitFor();
  await pay.getByRole('textbox', { name: /Amount/ }).fill(amount);
  await pay.getByRole('button', { name: 'Review payment' }).click();
}
await recordPayment('4.00');
lose = 1;
await pay.getByRole('button', { name: 'Confirm payment' }).click();
await page.waitForTimeout(800);
log('LR2a after lost response: editor', await pay.isVisible(), 'error', await pay.locator('.error').textContent().catch(() => ''), 'server payments', (await server()).payments.map(p => p.amount));
await L.shot(page, 'lr2-payment-lost-response');
await pay.getByRole('button', { name: 'Confirm payment' }).click();
await page.waitForTimeout(2500);
log('LR2a immediate re-Confirm: editor', await pay.isVisible().catch(() => false), 'error', await pay.locator('.error').textContent().catch(() => ''), 'server payments', (await server()).payments.map(p => p.amount));
if (await pay.isVisible().catch(() => false)) await pay.getByRole('button', { name: 'Close payment editor' }).click();

await recordPayment('5.00');
lose = 1;
await pay.getByRole('button', { name: 'Confirm payment' }).click();
await page.waitForTimeout(7000);
await pay.getByRole('button', { name: 'Confirm payment' }).click();
await page.waitForTimeout(2000);
log('LR2b re-Confirm after refresh: editor', await pay.isVisible().catch(() => false), 'error', await pay.locator('.error').textContent().catch(() => ''), 'server payments', (await server()).payments.map(p => p.amount));
if (await pay.isVisible().catch(() => false)) await pay.getByRole('button', { name: 'Close payment editor' }).click();
if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button', { name: 'Discard changes' }).click();

// LR2c: user abandons and records the same transfer again.
await recordPayment('6.00');
lose = 1;
await pay.getByRole('button', { name: 'Confirm payment' }).click();
await page.waitForTimeout(800);
await pay.getByRole('button', { name: 'Close payment editor' }).click();
if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button', { name: 'Discard changes' }).click();
await page.waitForTimeout(6000);
await recordPayment('6.00');
log('LR2c re-recording the same transfer: review warning =', await pay.locator('.payment-warning').innerText().catch(() => '<none>'));
await pay.getByRole('button', { name: 'Close payment editor' }).click();
if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button', { name: 'Discard changes' }).click();

// LR3: edit an EXISTING payment, response lost, then retry after the background refresh.
await L.gotoApp(page, '/balances');
await page.getByRole('group', { name: 'payments' }).getByRole('button', { name: 'Edit', exact: true }).first().click();
await pay.waitFor();
await pay.getByRole('textbox', { name: /Note/ }).fill('Corrected note');
await pay.getByRole('button', { name: 'Review payment' }).click();
lose = 1;
await pay.getByRole('button', { name: 'Confirm payment' }).click();
await page.waitForTimeout(7000);
await pay.getByRole('button', { name: 'Confirm payment' }).click();
await page.waitForTimeout(1500);
log('LR3 retry of a committed payment edit: prompt =', (await sheet.innerText().catch(() => '<none>')).replace(/\n+/g, ' '));
if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button').last().click();
await page.waitForTimeout(1500);
log('LR3 final: editor', await pay.isVisible().catch(() => false), 'server payments', (await server()).payments.map(p => `${p.amount}/${p.note ?? ''}`));
log('native dialogs', dialogs);
await context.close();
log('done');

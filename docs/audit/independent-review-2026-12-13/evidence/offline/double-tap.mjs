// OFF-NEW candidate check: two quick taps at the same point on "Review payment" / "Save expense".
import * as L from './lib.mjs';
const log = L.logger('double-tap');
const a = await L.accountWithTrip('Alice', { others: ['Bob'], expenses: [L.expense({ title: 'Breakfast', amount: 1246, payer: 'm-alice', members: ['m-alice', 'm-bob'] })] });
const { context, page } = await L.launch();
L.watch(page, log); L.traffic(page, log);
await context.addCookies(L.cookiesFor(a.session));
const count = async (k) => (await L.tripFromServer(a.session, a.tripId)).trip[k].length;
for (const gap of [60, 150, 300]) {
  await L.gotoApp(page, '/balances');
  const before = await count('payments');
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  const ed = page.locator('.payment-editor'); await ed.waitFor();
  await ed.getByRole('textbox', { name: /Amount/ }).fill('2.00');
  const box = await ed.getByRole('button', { name: 'Review payment' }).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.touchscreen.tap(x, y); await page.waitForTimeout(gap); await page.touchscreen.tap(x, y);
  await page.waitForTimeout(2500);
  const confirmBox = await ed.getByRole('button', { name: /Confirm payment|Saving/ }).boundingBox().catch(() => null);
  log(`payment: two taps ${gap} ms apart on Review: payments ${before} -> ${await count('payments')}; editor open ${await ed.isVisible()}; review button y=${Math.round(y)} confirm button y=${confirmBox ? Math.round(confirmBox.y + confirmBox.height / 2) : 'gone'}`);
  if (await ed.isVisible()) await ed.getByRole('button', { name: 'Close payment editor' }).click().catch(() => {});
  const discard = page.locator('.confirmation-sheet').getByRole('button', { name: 'Discard changes' });
  if (await discard.isVisible().catch(() => false)) await discard.click();
}
for (const gap of [60, 150, 300]) {
  await L.gotoApp(page, '/expenses');
  const before = await count('expenses');
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Add an expense' }); await dlg.waitFor();
  await dlg.getByRole('textbox', { name: 'Expense name' }).fill('Taxi ' + gap);
  await dlg.getByRole('textbox', { name: 'Amount' }).fill('9.00');
  const box = await dlg.getByRole('button', { name: 'Save expense' }).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.touchscreen.tap(x, y); await page.waitForTimeout(gap); await page.touchscreen.tap(x, y);
  await page.waitForTimeout(2500);
  const dup = page.locator('.confirmation-sheet');
  log(`expense: two taps ${gap} ms apart on Save expense: expenses ${before} -> ${await count('expenses')}; duplicate prompt ${await dup.isVisible().catch(() => false)}; editor open ${await dlg.isVisible().catch(() => false)}`);
  if (await dup.isVisible().catch(() => false)) await dup.getByRole('button').first().click();
}
// Enter twice in the expense amount field.
await L.gotoApp(page, '/expenses');
const b = await count('expenses');
await page.getByRole('button', { name: 'Add expense', exact: true }).click();
const dlg = page.getByRole('dialog', { name: 'Add an expense' }); await dlg.waitFor();
await dlg.getByRole('textbox', { name: 'Expense name' }).fill('Ferry');
await dlg.getByRole('textbox', { name: 'Amount' }).fill('31.00');
await dlg.getByRole('textbox', { name: 'Amount' }).press('Enter');
await page.keyboard.press('Enter');
await page.waitForTimeout(2500);
log(`expense: Enter, Enter: expenses ${b} -> ${await count('expenses')}; titles ${(await L.tripFromServer(a.session, a.tripId)).trip.expenses.map(e => e.title)}`);
await context.close();

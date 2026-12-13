// R05 + "failed read -> manual entry" interaction count + retry behaviour.
// The provider is SIMULATED to fail (HTTP 500 -> TripTab 503) on the first call.
// Then: (1) observe the error state, (2) press Add item and record what happens,
// (3) finish a two-item manual entry (Bread £5.00, Milk £2.00) and save, counting actions,
// (4) check that no duplicate image/draft was created by the failure.
import { withHarness, transcription, Counter, scanFromExpenses, saveButton, geometry, logger } from './harness.mts';
import { expenseShares } from '../../../../../lib/model.ts';

const log = logger('r05-failed-read');
await withHarness(async h => {
  await h.setProvider(transcription({ items: [['Bread', 500]], printedTotal: 500 }), { fail: 1 });
  const c = new Counter();
  await scanFromExpenses(h, 'blurry-amount.png', c);
  const a = h.alice;
  await a.locator('.receipt-chat-error, .error[role=alert]').first().waitFor({ timeout: 20000 });
  await a.waitForTimeout(500);
  log('error texts', await a.locator('.receipt-chat-error, .error[role=alert]').allInnerTexts());
  log('geometry', await geometry(a));
  const buttons = await a.locator('.editor button:visible').allInnerTexts();
  log('visible editor buttons', buttons.map(b => b.trim()).filter(Boolean));
  await h.shot(a, 'R05-failed-read');
  const t0 = await h.trip();
  log('after failure: drafts', t0.drafts.map((d: any) => ({ id: d.id, status: d.status, items: d.items.length, receiptId: d.receiptId })));
  log('receipt rows', (await h.f.database.prepare('SELECT id,state FROM receipts').all()).results);
  // Manual recovery.
  const add = a.getByRole('button', { name: 'Add item', exact: true });
  log('Add item visible before', await add.isVisible());
  await add.scrollIntoViewIfNeeded(); await add.click(); c.tap('Add item');
  await a.waitForTimeout(500);
  log('after Add item: Add item still visible?', await add.isVisible().catch(() => false), 'active element', await a.evaluate('document.activeElement && (document.activeElement.getAttribute("aria-label") || document.activeElement.tagName)'));
  log('after Add item: item rows', await a.locator('.items > .item').count(), 'quick amount field', await a.locator('#expense-quick-amount').count());
  await h.shot(a, 'R05-after-add-item');
  // Fill the single line that the UI now shows.
  const amount = a.locator('#expense-quick-amount');
  if (await amount.count()) {
    await amount.fill('5.00'); c.fill('Amount 5.00');
    const nameField = a.locator('.receipt-line input[required]').first();
    await nameField.fill('Bread'); c.fill('Item name Bread');
    // Second item: the person needs "By item" from the split methods to get Add item back.
    const byItem = a.getByRole('button', { name: 'By item', exact: true });
    log('"By item" visible without opening anything?', await byItem.isVisible().catch(() => false));
    if (!await byItem.isVisible().catch(() => false)) {
      await a.locator('#expense-quick-shared .split-method > summary').click(); c.tap('Split equally: Change');
    }
    await byItem.click(); c.tap('By item');
    await a.waitForTimeout(300);
    await a.getByRole('button', { name: 'Add item', exact: true }).click(); c.tap('Add item (2nd)');
    await a.waitForTimeout(300);
    const rows = a.locator('.items > .item');
    log('rows after second Add item', await rows.count());
    const second = rows.nth(1);
    if (!(await second.locator('input[required]').isVisible().catch(() => false))) { await second.locator('.item-edit > summary').click(); c.tap('open item 2'); }
    await second.locator('input[required]').fill('Milk'); c.fill('Item 2 name');
    await second.getByRole('textbox', { name: /Item 2 total/ }).fill('2.00'); c.fill('Item 2 total');
  }
  await h.shot(a, 'R05-manual-filled');
  log('footer', await saveButton(a).innerText(), 'checklist', await a.locator('.save-checklist').innerText().catch(() => '(none)'));
  await saveButton(a).click(); c.tap('Footer: Save');
  await a.waitForTimeout(1200);
  if (await a.locator('.editor').count()) {
    log('still open; checklist', await a.locator('.save-checklist').innerText().catch(() => '(none)'), 'errors', await a.locator('.error[role=alert]').allInnerTexts());
    await h.shot(a, 'R05-save-blocked');
    const nameBlocker = a.locator('.save-checklist').getByRole('button', { name: /Add an expense name/ });
    if (await nameBlocker.count()) {
      await nameBlocker.click(); c.tap('Checklist: Add an expense name');
      await a.waitForTimeout(300);
      await a.locator('#expense-name-field input, input#expense-name-field, #expense-name-field').first().fill('Corner shop'); c.fill('Expense name');
    }
    log('label before second save', await saveButton(a).innerText());
    await saveButton(a).click(); c.tap('Footer: second save');
    await a.locator('.editor').waitFor({ state: 'detached', timeout: 15000 }).catch(() => log('editor still open after second save'));
  }
  const t = await h.trip();
  log('expenses', t.expenses.map((e: any) => ({ title: e.title, items: e.items.map((i: any) => [i.name, i.amount]), receiptId: e.receiptId, scan: e.receiptScan?.status ?? null })));
  if (t.expenses[0]) log('shares', expenseShares(t.expenses[0], t.members, 'GBP'));
  log('drafts left', t.drafts.length, 'receipt rows', (await h.f.database.prepare('SELECT id,state FROM receipts').all()).results);
  log('provider calls', (await h.provider()).calls, 'process calls', h.calls.filter(x => x.path === '/api/receipt/process').map(x => x.status));
  log('interactions', c.summary());
});

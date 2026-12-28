import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { expenseShares, settlements, validateLedger, type Draft, type Trip } from '../../lib/model';
import { applyReceiptQuestion } from '../../lib/receipt-assistant';

// Audit fixture R1: two £3.00 Pringles, £1.50 milk, "BOGOF PRINGLES -3.00", total £4.50.
const photo = path.resolve('tests/fixtures/receipts/v1/images/long-receipt.png');
const members = [{ id: 'alice', name: 'Alice', userId: 'owner' }, { id: 'bob', name: 'Bob' }];
const base: Trip = { id: 'r1-trip', ownerId: 'owner', name: 'Groceries', currency: 'GBP', members, expenses: [], drafts: [], payments: [] };
const r1 = (): Draft => ({ id: 'r1-draft', receiptId: 'photo', title: 'Tesco', date: '2026-11-06', time: '12:00', timezone: 'Europe/London',
  currency: 'GBP', payer: 'bob', source: 'ai', status: 'review', tax: 0, tip: 0, discount: 0,
  fieldSources: { title: 'ai', currency: 'ai' },
  items: [{ id: 'p1', name: 'Pringles', amount: 300, members: ['alice'] }, { id: 'p2', name: 'Pringles', amount: 300, members: ['alice'] },
    { id: 'milk', name: 'Milk', amount: 150, members: ['alice', 'bob'] }],
  receiptScan: { version: 1, printedCurrency: 'GBP', printedTotal: 450, status: 'needs-review', warnings: [],
    sourceLines: [{ lineIndex: 3, observedText: 'BOGOF PRINGLES -3.00', amount: -300, kind: 'adjustment', mappedTo: 'unmapped' }] } });

async function fixtures(page: Page, start: Trip = { ...structuredClone(base), drafts: [r1()] }, answer?: (trip: Trip, draft: Draft, questionId: string) => Draft) {
  let current: Trip = start, revision = 1, posts = 0, attempts = 0;
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (pathname === '/api/ledger' && request.method() === 'POST') {
      attempts++;
      const body = request.postDataJSON();
      try { current = validateLedger(body.data, { source: 'web', previous: { trips: [current] } }).trips[0]; }
      catch (error) { return route.fulfill({ status: 400, json: { error: String(error) } }); }
      posts++;
      return route.fulfill({ json: { data: { trips: [current] }, revision: ++revision }, headers: { 'X-TripTab-Account': 'owner' } });
    }
    if (pathname === '/api/receipt' && request.method() === 'GET') return route.fulfill({ contentType: 'image/png', path: photo });
    if (pathname === '/api/receipt/process' && request.method() === 'POST' && answer) {
      const { draftId, questionId } = request.postDataJSON();
      const next = { ...current, drafts: current.drafts.map(draft => draft.id === draftId ? answer(current, draft, questionId) : draft) };
      // The real processing route calls writeLedger before returning a
      // proposal. Use its validator so the draft receives the calculation
      // rule that posting an unchanged financial snapshot will preserve.
      current = validateLedger({ trips: [next] }, { source: 'web', previous: { trips: [current] } }).trips[0];
      return route.fulfill({ json: { data: { trips: [current] }, revision: ++revision }, headers: { 'X-TripTab-Account': 'owner' } });
    }
    const json = pathname === '/api/ledger' ? { data: { trips: [current] }, revision }
      : pathname === '/api/receipt/offer-rules' ? []
      : pathname === '/api/profile' ? { id: 'owner', displayName: 'Alice', email: 'alice@example.invalid', authMethod: 'password' }
      : pathname === '/api/receipt/ai-status' ? { configured: true, connected: true, provider: 'api', eligible: true, manageable: false, siwcAvailable: false }
      : pathname === '/api/trip-language' ? { accountId: 'owner', tripId: base.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: pathname === '/api/ledger' ? { 'X-TripTab-Account': 'owner' } : {} });
  });
  return { get trip() { return current; }, get posts() { return posts; }, get attempts() { return attempts; } };
}
const save = (page: Page) => page.locator('.editor-footer').getByRole('button', { name: /^(Confirm & save expense|Save expense)$/ });
async function open(page: Page) {
  await page.goto('/expenses?receiptDraft=r1-draft&receiptTrip=r1-trip');
  await expect(page.locator('.editor')).toBeVisible();
}
const discounts = (page: Page) => page.locator('#expense-discounts');
async function auditScreenshot(page: Page, name: string, outputPath: (name: string) => string) {
  if (process.env.TRIPTAB_OFFER_VISUAL_AUDIT !== '1') return;
  await page.screenshot({ path: outputPath(`offer-audit-${name}.png`), animations: 'disabled' });
}

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('receipt chat compares two mains offers against the bill in one question on mobile', async ({ page }, testInfo) => {
  const draft = r1();
  draft.title = 'Restaurant';
  draft.receiptScan = { version: 1, printedCurrency: 'GBP', printedSubtotal: 5600, printedTotal: 4900, status: 'needs-review', warnings: [] };
  draft.items = [1800, 1600, 1000, 800, 400].map((amount, index) => ({
    id: `line-${index}`, name: ['Main A', 'Main B', 'Main C', 'Main D', 'Tea'][index], amount, members: ['alice', 'bob'],
  }));
  const question = 'Was the cheaper main a quid or free? We used the deal once. See which fits the bill.';
  const state = await fixtures(page, { ...structuredClone(base), drafts: [draft] }, (trip, saved, id) => {
    expect(saved.conversation?.find(message => message.id === id)?.text).toBe(question);
    // The production ledger stamps the signed-in author's member ID. Supply
    // the same trusted attribution in this synthetic account's server fixture.
    const authored = { ...saved, conversation: saved.conversation?.map(message => message.id === id
      ? { ...message, authorMemberId: 'alice' } : message) };
    return applyReceiptQuestion(trip, authored, { summary: 'Compare the two offers.',
      changes: { metadata: null, items: [], removeItemIds: [], clear: [], remember: null, aliases: [] },
      offerComparison: {
        target: { adjustmentId: null, group: null, sourceLineIndex: null, maxUses: 1, split: null, stacking: null,
          items: draft.items.slice(0, 4).map(item => ({ itemId: item.id, itemIndex: null, portions: null })) },
        alternatives: [
          { preset: 'bogof', presetValue: null, savedRule: null, custom: null },
          { preset: 'secondPrice', presetValue: 100, savedRule: null, custom: null },
        ],
      } }, id);
  });
  await open(page);
  const chat = page.getByRole('textbox', { name: 'Receipt question', exact: true });
  if (!(await chat.isVisible())) {
    await page.locator('details.expense-more-options').filter({ has: page.locator('.receipt-chat:not([data-item-id])') }).locator(':scope > summary').click();
  }
  await chat.fill(question);
  const receiptLanguage = page.getByRole('combobox', { name: 'Receipt language' });
  await receiptLanguage.scrollIntoViewIfNeeded();
  await auditScreenshot(page, 'mobile-receipt-language', name => testInfo.outputPath(name));
  const ask = page.getByRole('button', { name: 'Ask assistant', exact: true });
  await ask.scrollIntoViewIfNeeded();
  await auditScreenshot(page, 'mobile-chat', name => testInfo.outputPath(name));
  await ask.click();
  const review = page.getByRole('button', { name: 'Review offer', exact: true });
  await expect(review).toBeVisible();
  await expect(page.locator('.receipt-chat:not([data-item-id])')).toContainText('matches the printed total of £49.00');
  await review.scrollIntoViewIfNeeded();
  await auditScreenshot(page, 'mobile-chat-reply', name => testInfo.outputPath(name));
  expect(state.trip.expenses).toHaveLength(0);
  await review.click();
  await expect(discounts(page).locator('.adjustment-row')).toContainText('1 pair');
  await expect(discounts(page).locator('.adjustment-row')).toContainText('4 eligible items');
  await expect(discounts(page).locator('.adjustment-row')).toContainText('−£7.00');
  await expect(discounts(page)).toContainText('Main D £8.00 → £1.00');
  await expect(discounts(page)).not.toContainText('Main A £18.00 → £18.00');
  await expect(page.locator('summary .item-offer-badges button[aria-label="Group A"]')).toHaveCount(4);
  await discounts(page).locator('.adjustment-row').scrollIntoViewIfNeeded();
  await auditScreenshot(page, 'mobile-offer-review', name => testInfo.outputPath(name));
  await page.setViewportSize({ width: 1280, height: 900 });
  await discounts(page).locator('.adjustment-row').scrollIntoViewIfNeeded();
  await auditScreenshot(page, 'wide-offer-review', name => testInfo.outputPath(name));
  expect(state.trip.expenses).toHaveLength(0);
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.trip.expenses[0]?.adjustments?.[0]).toMatchObject({ rule: { value: 100, limit: 1, pairing: 'highest-lowest' } });
});

test('discount choices keep readable item names and prices on a 320px phone', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const draft = r1();
  draft.items[0].name = 'Clipper Earl Grey Tea';
  await fixtures(page, { ...structuredClone(base), drafts: [draft] });
  await open(page);
  await page.getByRole('button', { name: 'Apply as discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  const row = form.locator('.adjustment-items label').filter({ hasText: 'Clipper Earl Grey Tea' });
  const width = async (selector: string) => row.locator(selector).evaluate(node => node.getBoundingClientRect().width);
  expect(await width('input')).toBeLessThan(28);
  expect(await width('span')).toBeGreaterThan(90);
  expect(await row.locator('small').evaluate(node => getComputedStyle(node).whiteSpace)).toBe('nowrap');
  expect((await form.getByRole('radio', { name: 'Discount', exact: true }).boundingBox())?.width).toBeLessThan(28);
  await row.getByRole('checkbox').check();
  await expect(row.getByRole('checkbox')).toBeChecked();
  await auditScreenshot(page, '320px-dark-items', name => testInfo.outputPath(name));
});

test('a BOGOF offer adds badges only to the selected portions and previews an independent equal split', async ({ page }, testInfo) => {
  const draft = r1();
  draft.items[0] = { ...draft.items[0], name: 'First main', amount: 1500 };
  draft.items[1] = { ...draft.items[1], name: 'Second main', amount: 1000, members: ['bob'] };
  draft.receiptScan = { version: 1, status: 'needs-review', warnings: [], printedTotal: 1650 };
  await fixtures(page, { ...structuredClone(base), drafts: [draft] });
  await open(page);
  await expect(page.locator('.item-offer-badges')).toHaveCount(0);
  await discounts(page).getByRole('button', { name: 'Add discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('radio', { name: 'Offer rule' }).check();
  const offerRule = form.getByRole('combobox', { name: 'Offer rule' });
  await offerRule.selectOption('bogof');
  await expect(offerRule).toHaveCSS('appearance', 'none');
  await expect(offerRule).toHaveCSS('padding-top', '0px');
  const limit = form.getByText('Offer limit · all complete groups', { exact: true });
  await expect(form.getByRole('textbox', { name: 'Maximum uses (optional)' })).not.toBeVisible();
  await limit.click();
  await expect(form.getByRole('textbox', { name: 'Maximum uses (optional)' })).toBeVisible();
  await auditScreenshot(page, 'mobile-offer-limit', name => testInfo.outputPath(name));
  await limit.click();
  await form.getByRole('checkbox', { name: /First main/ }).check();
  await form.getByRole('checkbox', { name: /Second main/ }).check();
  await form.getByText('Change split', { exact: true }).click();
  await form.getByRole('combobox', { name: 'Split method' }).selectOption('equal');
  await expect(form.locator('.offer-person label').first()).toHaveCSS('display', 'flex');
  await expect(form.locator('.adjustment-preview')).toContainText('New total £16.50');
  await expect(form.locator('.adjustment-preview')).toContainText('Alice −£5.00');
  await expect(form.locator('.adjustment-preview')).toContainText('Bob −£5.00');
  await form.locator('.adjustment-preview').scrollIntoViewIfNeeded();
  await auditScreenshot(page, 'mobile-manual-preview', name => testInfo.outputPath(name));
  await save(page).click();
  const apply = form.getByRole('button', { name: 'Add', exact: true });
  await expect(apply).toBeFocused();
  await expect(apply).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => {
    const action = await apply.boundingBox();
    const footer = await page.locator('.editor-footer').boundingBox();
    return !!action && !!footer && action.y + action.height <= footer.y;
  }).toBe(true);
  await apply.click();
  await expect(page.locator('.item-offer-badges button')).toHaveCount(2);
  const badge = page.locator('summary .item-offer-badges button[aria-label="Group A"]').first();
  await expect(badge).toBeVisible();
  await badge.click();
  await expect(discounts(page).locator('.offer-highlight')).toContainText('−£10.00');
});

test('scan R1: the BOGOF line becomes a discount on both Pringles, reconciles, and stores the correct shares', async ({ page }) => {
  const state = await fixtures(page);
  await open(page);
  await expect(page.locator('#expense-receipt-difference')).toContainText('£3.00 difference to explain');
  await page.getByRole('button', { name: 'Apply as discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await expect(form).toBeVisible();
  await expect(form.getByRole('textbox', { name: 'Discount amount' })).toHaveValue('3.00');
  const add = form.getByRole('button', { name: 'Add', exact: true });
  await expect(add).toBeDisabled();
  await expect(form).toContainText('Choose the items it applies to');
  for (const box of await form.locator('.adjustment-items').getByRole('checkbox').all()) {
    if ((await box.locator('xpath=..').textContent())?.includes('Pringles')) await box.check();
  }
  await expect(form).toContainText('Pringles £1.50, Pringles £1.50');
  await expect(form.locator('.adjustment-preview')).toContainText('New total £4.50');
  await expect(form.locator('.adjustment-preview')).toContainText('Alice −£3.00');
  await expect(page.locator('.editor').locator('.editor-review-totals')).toContainText('Preview only: £4.50');
  await expect(page.locator('.editor-footer-total')).toContainText('£7.50');
  await save(page).click();
  await expect(add).toBeFocused();
  await expect(page.locator('.editor').getByRole('group', { name: 'Before you can save' }))
    .toContainText('Apply or cancel the discount before saving');
  expect(state.posts).toBe(0);
  await add.click();
  await expect(discounts(page).locator('.adjustment-row')).toContainText('−£3.00');
  await expect(discounts(page)).toContainText('Pringles £3.00 → £1.50');
  await expect(page.locator('#expense-receipt-difference')).toHaveCount(0);
  await expect(page.locator('.receipt-scan-totals')).toContainText('£4.50');
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  const expense = state.trip.expenses[0];
  expect(expense.items.map(item => item.amount)).toEqual([300, 300, 150]);
  // A person applied the printed line and chose its items, so the record is
  // theirs (R05) and keeps the line as evidence.
  expect(expense.adjustments).toEqual([expect.objectContaining({ group: 'A', kind: 'discount', amount: 300, sourceLineIndex: 3, source: 'user',
    scope: { type: 'items', itemIds: ['p1', 'p2'] } })]);
  expect(expense.adjustmentAllocation).toBe('receipt-offers');
  expect(expense.receiptScan?.status).toBe('matched');
  expect(expense.receiptScan?.acknowledgement).toBeUndefined();
  expect(expenseShares(expense, members, 'GBP')).toEqual([375, 75]);
  expect(settlements(state.trip)).toEqual([{ from: 'alice', to: 'bob', amount: 375 }]);
});

test('a missed discount added by hand as 50% of the Pringles, then removed, blocks Save again', async ({ page }) => {
  const state = await fixtures(page);
  await open(page);
  await page.getByRole('button', { name: 'Apply as discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('radio', { name: 'Percent' }).check();
  await form.getByRole('textbox', { name: 'Discount percent' }).fill('50');
  for (const box of await form.locator('.adjustment-items').getByRole('checkbox').all()) {
    if ((await box.locator('xpath=..').textContent())?.includes('Pringles')) await box.check();
  }
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('#expense-receipt-difference')).toHaveCount(0);
  await discounts(page).getByRole('button', { name: /^Remove / }).click();
  await expect(page.locator('#expense-receipt-difference')).toContainText('£3.00 difference to explain');
  await save(page).click();
  expect(state.posts).toBe(0);
  // Add it again with a manual split giving the whole saving to the second bag.
  await page.getByRole('button', { name: 'Apply as discount', exact: true }).click();
  for (const box of await form.locator('.adjustment-items').getByRole('checkbox').all()) {
    if ((await box.locator('xpath=..').textContent())?.includes('Pringles')) await box.check();
  }
  await form.getByRole('checkbox', { name: 'Split between items manually' }).check();
  const parts = form.locator('.adjustment-split input[inputmode=decimal]');
  await parts.nth(0).fill('0.00'); await parts.nth(1).fill('3.00');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.trip.expenses[0].adjustments?.[0].sourceLineIndex).toBe(3);
  expect(state.trip.expenses[0].adjustments?.[0].allocation).toEqual({ p1: 0, p2: 300 });
  expect(expenseShares(state.trip.expenses[0], members, 'GBP')).toEqual([375, 75]);
});

test('R03: editing the first of two discounts previews, saves and stores the same total', async ({ page }) => {
  // Two £5 lines; a £1 coupon then 50% off. Editing the coupon to £2 keeps it
  // first: £10 − £2 = £8, then 50% → £4.00. Appending it would show £3.00.
  const coupon = { id: 'coupon', kind: 'discount' as const, label: 'Coupon', amount: 100, scope: { type: 'receipt' as const }, source: 'user' as const };
  const half = { id: 'half', kind: 'discount' as const, label: 'Half price', percent: 50, scope: { type: 'receipt' as const }, source: 'user' as const };
  const draft: Draft = { id: 'r3-draft', title: 'Lunch', date: '2026-11-06', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'bob',
    status: 'review', tax: 0, tip: 0, discount: 0, adjustments: [coupon, half],
    items: [{ id: 'a', name: 'Soup', amount: 500, members: ['alice'] }, { id: 'b', name: 'Salad', amount: 500, members: ['bob'] }] };
  const state = await fixtures(page, { ...structuredClone(base), drafts: [draft] });
  await page.goto('/expenses?receiptDraft=r3-draft&receiptTrip=r1-trip');
  await expect(page.locator('.editor')).toBeVisible();
  await discounts(page).getByRole('button', { name: 'Edit Coupon' }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('textbox', { name: 'Discount amount' }).fill('2.00');
  await expect(form.locator('.adjustment-preview')).toContainText('New total £4.00');
  await expect(form.locator('.adjustment-preview')).toContainText('Alice −£0.25');
  await expect(form.locator('.adjustment-preview')).toContainText('Bob −£0.25');
  // Pressing Enter in the adjustment also reaches the parent form's Save gate.
  await form.getByRole('textbox', { name: 'Discount amount' }).press('Enter');
  const apply = form.getByRole('button', { name: 'Save changes' });
  await expect(apply).toBeFocused();
  expect(state.posts).toBe(0);
  await apply.click();
  await expect(discounts(page).locator('.adjustment-row').first()).toContainText('Coupon');
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  const expense = state.trip.expenses[0];
  expect(expense.adjustments?.map(value => [value.id, value.amount ?? value.percent])).toEqual([['coupon', 200], ['half', 50]]);
  expect(expense.adjustmentAllocation).toBe('scoped-adjustments');
  expect(expenseShares(expense, members, 'GBP').reduce((sum, share) => sum + share, 0)).toBe(400);
});

test('an untouched charge form does not block Save, and an invalid charge can be cancelled', async ({ page }) => {
  const draft = r1();
  delete draft.receiptScan;
  const state = await fixtures(page, { ...structuredClone(base), drafts: [draft, { ...structuredClone(draft), id: 'untouched-charge', title: 'Second receipt', receiptId: 'second-photo' }] });
  await open(page);
  await discounts(page).getByRole('button', { name: 'Add charge', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('textbox', { name: 'Label (optional)' }).fill('Service');
  await save(page).click();
  await expect(page.locator('.editor').getByRole('group', { name: 'Before you can save' }))
    .toContainText('Apply or cancel the charge before saving');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  expect(state.posts).toBe(0);
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.trip.expenses[0].adjustments ?? []).toEqual([]);
  expect(expenseShares(state.trip.expenses[0], members, 'GBP').reduce((sum, share) => sum + share, 0)).toBe(750);

  await page.goto('/expenses?receiptDraft=untouched-charge&receiptTrip=r1-trip');
  await expect(page.locator('.editor')).toBeVisible();
  await discounts(page).getByRole('button', { name: 'Add charge', exact: true }).click();
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.trip.expenses).toHaveLength(2);
  expect(state.trip.expenses[1].adjustments ?? []).toEqual([]);
});

test('a pending edit of a saved discount guards Repeat and unload until cancelled', async ({ page }) => {
  const trip = structuredClone(base);
  trip.expenses = [{
    id: 'saved-lunch', title: 'Lunch', date: '2026-11-06', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'bob',
    tax: 0, tip: 0, discount: 0,
    items: [{ id: 'a', name: 'Soup', amount: 500, members: ['alice'] }, { id: 'b', name: 'Salad', amount: 500, members: ['bob'] }],
    adjustments: [{ id: 'coupon', kind: 'discount', label: 'Coupon', amount: 100, scope: { type: 'receipt' }, source: 'user' }],
  }];
  const state = await fixtures(page, trip);
  await page.goto('/expenses');
  const openExpense = page.locator('.expense-open').first();
  const repeatButton = page.locator('.editor-footer').getByRole('button', { name: 'Repeat', exact: true });
  const repeat = page.getByRole('dialog', { name: 'Repeat “Lunch”', exact: true });
  const unloadPrevented = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await openExpense.click();
  await expect(page.locator('.editor')).toBeVisible();
  expect(await unloadPrevented()).toBe(false);
  await repeatButton.click();
  await expect(repeat).toHaveCount(1);
  await expect(page.locator('.editor')).toHaveCount(0);
  await repeat.getByRole('button', { name: 'Close', exact: true }).click();

  await openExpense.click();
  await discounts(page).getByRole('button', { name: 'Edit Coupon' }).click();
  const form = discounts(page).locator('.adjustment-form');
  const amount = form.getByRole('textbox', { name: 'Discount amount' });
  await amount.fill('2.00');
  await expect(form.locator('.adjustment-preview')).toContainText('New total £8.00');
  expect(await unloadPrevented()).toBe(true);
  await repeatButton.click();
  await expect(repeat).toHaveCount(0);
  await expect(page.locator('.editor div.error[role="alert"]'))
    .toHaveText('Save or discard your changes first. Repeat copies the saved expense.');
  await expect(amount).toHaveValue('2.00');
  expect(state.posts).toBe(0);

  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(await unloadPrevented()).toBe(false);
  await repeatButton.click();
  await expect(repeat).toHaveCount(1);
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.posts).toBe(0);
});

test('R04: a change to discounts alone is unsaved work on Close, Escape and unload', async ({ page }) => {
  const coupon = { id: 'coupon', kind: 'discount' as const, label: 'Coupon', amount: 100, scope: { type: 'receipt' as const }, source: 'user' as const };
  const draft: Draft = { id: 'r4-draft', title: 'Lunch', date: '2026-11-06', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'bob',
    status: 'review', tax: 0, tip: 0, discount: 0, adjustments: [coupon],
    items: [{ id: 'a', name: 'Soup', amount: 500, members: ['alice'] }, { id: 'b', name: 'Salad', amount: 500, members: ['bob'] }] };
  const state = await fixtures(page, { ...structuredClone(base), drafts: [draft] });
  await page.goto('/expenses?receiptDraft=r4-draft&receiptTrip=r1-trip');
  await expect(page.locator('.editor')).toBeVisible();
  const discard = page.getByRole('dialog').filter({ hasText: 'Discard unsaved changes?' });
  // Opening alone is not a change.
  await page.getByRole('button', { name: 'Close editor' }).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  await page.goto('/expenses?receiptDraft=r4-draft&receiptTrip=r1-trip');
  for (const change of ['edit', 'remove', 'add'] as const) {
    if (change === 'edit') {
      await discounts(page).getByRole('button', { name: 'Edit Coupon' }).click();
      await discounts(page).locator('.adjustment-form').getByRole('textbox', { name: 'Discount amount' }).fill('2.00');
      await discounts(page).locator('.adjustment-form').getByRole('button', { name: 'Save changes' }).click();
    } else if (change === 'remove') {
      await discounts(page).getByRole('button', { name: 'Remove Coupon' }).click();
    } else {
      await discounts(page).getByRole('button', { name: 'Add discount' }).click();
      const form = discounts(page).locator('.adjustment-form');
      await form.getByRole('radio', { name: 'Whole receipt' }).check();
      await form.getByRole('textbox', { name: 'Discount amount' }).fill('1.00');
      await form.getByRole('button', { name: 'Add', exact: true }).click();
    }
    await page.getByRole('button', { name: 'Close editor' }).click();
    await expect(discard).toBeVisible();
    await discard.getByRole('button', { name: 'Keep editing' }).click();
    await page.keyboard.press('Escape');
    await expect(discard).toBeVisible();
    await discard.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.locator('.editor')).toBeVisible();
  }
  // Leaving the page asks first, and nothing was saved behind the person's back.
  let unloadPrompt = '';
  page.on('dialog', dialog => { unloadPrompt = dialog.type(); void dialog.dismiss(); });
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => unloadPrompt).toBe('beforeunload');
  expect(state.posts).toBe(0);
});

test('receipt shortcuts replace untouched fields but never overwrite a pending discount', async ({ page }) => {
  const state = await fixtures(page);
  await open(page);
  const section = discounts(page);
  const form = section.locator('.adjustment-form');
  await section.getByRole('button', { name: 'Add charge', exact: true }).click();
  await expect(form.getByRole('textbox', { name: 'Charge amount' })).toBeVisible();
  await page.getByRole('button', { name: 'Apply as discount', exact: true }).click();
  const amount = form.getByRole('textbox', { name: 'Discount amount' });
  await expect(amount).toHaveValue('3.00');
  await page.getByRole('button', { name: 'Add a missing charge' }).click();
  await expect(amount).toHaveValue('3.00');
  await expect(form.getByRole('radio', { name: 'Discount', exact: true })).toBeFocused();
  await form.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Add a missing charge' }).click();
  await expect(form.getByRole('radio', { name: 'Whole receipt' })).toBeChecked();
  await form.getByRole('radio', { name: 'Percent', exact: true }).check();
  await expect(form.getByRole('textbox', { name: 'Charge percent' })).toBeVisible();
  expect(state.posts).toBe(0);
});

test('invalid printed savings cannot silently fall back to a scan or calculated offer', async ({ page }) => {
  const state = await fixtures(page);
  await open(page);
  await page.getByRole('button', { name: 'Apply as discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('radio', { name: 'Offer rule' }).check();
  await form.getByRole('combobox', { name: 'Offer rule' }).selectOption('bogof');
  for (const box of await form.getByRole('checkbox', { name: /Pringles/ }).all()) await box.check();
  const printed = form.getByLabel('Printed saving (optional)');
  const add = form.getByRole('button', { name: 'Add', exact: true });
  await expect(add).toBeEnabled();
  for (const value of ['£5', '5.000', '0', '.']) {
    await printed.fill(value);
    await expect(printed).toHaveAttribute('aria-invalid', 'true');
    await expect(add).toBeDisabled();
    await expect(form.locator('.adjustment-preview')).toHaveCount(0);
  }
  await printed.fill('2,00');
  await expect(form.locator('.adjustment-preview')).toContainText('New total £5.50');
  await printed.fill('');
  await expect(form.locator('.adjustment-preview')).toContainText('New total £4.50');
  await add.click();
  await discounts(page).getByRole('button', { name: 'Edit group A' }).click();
  await expect(discounts(page).getByRole('button', { name: /^Remove / })).toBeDisabled();
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(discounts(page).getByRole('button', { name: /^Remove / })).toBeEnabled();
  expect(state.posts).toBe(0);
});

test('a repeated legacy discount is visible, editable and requires no automatic removal', async ({ page }) => {
  const draft = r1();
  delete draft.receiptScan;
  draft.discount = 200;
  draft.adjustments = [{ id: 'voucher', label: 'Voucher', kind: 'discount', amount: 200, scope: { type: 'receipt' } }];
  const state = await fixtures(page, { ...structuredClone(base), drafts: [draft] });
  await open(page);
  await expect(discounts(page).locator('.adjustment-row')).toHaveCount(2);
  await expect(discounts(page)).toContainText('Two discounts have the same amount');
  await discounts(page).getByRole('button', { name: 'Edit discount', exact: true }).click();
  const field = page.locator('#expense-discount-amount');
  await expect(field).toBeFocused();
  await field.fill('1.00');
  await field.blur();
  await expect(discounts(page)).not.toContainText('Two discounts have the same amount');
  await expect(discounts(page)).toContainText('−£1.00');
  expect(state.posts).toBe(0);
});

test('unreadable item and member shares cannot be applied as zero even if the other share balances', async ({ page }) => {
  const state = await fixtures(page);
  await open(page);
  await page.getByRole('button', { name: 'Apply as discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  for (const box of await form.locator('.adjustment-items').getByRole('checkbox').all()) {
    if ((await box.locator('xpath=..').textContent())?.includes('Pringles')) await box.check();
  }
  await form.getByRole('checkbox', { name: 'Split between items manually' }).check();
  const parts = form.locator('.adjustment-split input[inputmode=decimal]');
  const add = form.getByRole('button', { name: 'Add', exact: true });
  await parts.nth(0).fill('3.00');
  await parts.nth(1).fill('.');
  await expect(parts.nth(1)).toHaveValue('.');
  await expect(add).toBeDisabled();
  await expect(form).toContainText('This amount is not finished');
  await parts.nth(1).fill('0.00');
  await expect(add).toBeEnabled();
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await discounts(page).getByRole('button', { name: 'Add charge', exact: true }).click();
  await form.getByRole('radio', { name: 'Whole receipt' }).check();
  await form.getByRole('textbox', { name: 'Charge amount' }).fill('3.00');
  await form.getByText('Change who pays the charge', { exact: true }).click();
  await form.getByRole('combobox', { name: 'Split method' }).selectOption('exact');
  const alice = form.getByRole('textbox', { name: 'Amount for Alice', exact: true });
  const bob = form.getByRole('textbox', { name: 'Amount for Bob', exact: true });
  await alice.fill('3.00');
  await bob.fill('1000001');
  await expect(bob).toHaveValue('1000001');
  await expect(bob).toHaveAttribute('aria-invalid', 'true');
  await expect(add).toBeDisabled();
  await expect(form).toContainText('Too large to record');
  await bob.fill('0.00');
  await expect(add).toBeEnabled();
  expect(state.posts).toBe(0);
  await expect(discounts(page).locator('[data-adjustment-id]')).toHaveCount(0);
});

test('D5: a new expense has one discount entry path while a named discount is retained', async ({ page }) => {
  const state = await fixtures(page, structuredClone(base));
  await page.goto('/expenses');
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Synthetic groceries');
  await page.locator('#expense-quick-amount').fill('10.00');
  await page.getByRole('button', { name: 'Tip, tax or discount', exact: true }).click();
  await expect(page.locator('#expense-discount-amount')).toHaveCount(0);
  await expect(page.locator('#expense-tip-amount')).toBeVisible();
  const widths = await page.locator('#expense-adjustments').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' '));
  expect(widths).toHaveLength(2);
  await discounts(page).getByRole('button', { name: 'Add discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('textbox', { name: 'Label (optional)' }).fill('Voucher');
  await form.getByRole('textbox', { name: 'Discount amount' }).fill('2.00');
  await form.getByRole('radio', { name: 'Whole receipt', exact: true }).check();
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(discounts(page).locator('.adjustment-row')).toHaveCount(1);
  await expect(discounts(page)).toContainText('Voucher');
  await expect(discounts(page)).toContainText('−£2.00');
  await expect(page.locator('#expense-discount-amount')).toHaveCount(0);
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.trip.expenses).toHaveLength(1);
  const expense = state.trip.expenses[0];
  expect(expense.discount).toBe(0);
  expect(expense.adjustments).toMatchObject([{ label: 'Voucher', kind: 'discount', amount: 200 }]);
  expect(expenseShares(expense, members, 'GBP').reduce((sum, amount) => sum + amount, 0)).toBe(800);
});

test('D3: changing a price to make an exact named coupon invalid blocks save with reachable correction', async ({ page }) => {
  const draft = r1();
  delete draft.receiptScan;
  draft.items = [{ id: 'tea', name: 'Tea', amount: 300, members: ['alice'] }, { id: 'meal', name: 'Meal', amount: 500, members: ['bob'] }];
  draft.adjustments = [{ id: 'exact-voucher', label: 'Alice voucher', kind: 'discount', amount: 200, scope: { type: 'receipt' }, memberSplit: { mode: 'exact', amounts: { alice: 200 } } }];
  // This receipt was already processed and persisted before opening it.
  // The actual server stamps its calculation rule; returning a raw fixture
  // would make the unchanged corrected receipt invalid on the next write.
  const seeded = validateLedger({ trips: [{ ...structuredClone(base), drafts: [draft] }] },
    { source: 'web', previous: { trips: [structuredClone(base)] } }).trips[0];
  expect(seeded.drafts[0].adjustmentAllocation).toBe('receipt-offers');
  const state = await fixtures(page, seeded);
  await open(page);
  await expect(save(page)).toBeEnabled();
  const tea = page.locator('#expense-item-tea');
  await tea.locator('.item-edit > summary').click();
  await expect(tea.getByRole('textbox', { name: 'Item 1 total', exact: true })).toBeVisible();
  await tea.getByRole('textbox', { name: 'Item 1 total', exact: true }).fill('1.00');
  const checklist = page.getByRole('group', { name: 'Before you can save' });
  const problem = checklist.getByRole('button', { name: 'A discount exceeds someone’s share. Choose a different split.' });
  await expect(problem).toBeVisible();
  // The accessible Save control remains clickable to announce and focus
  // blocking errors; the submission handler must refuse the actual write.
  await save(page).click();
  await expect(page.locator('.expense-save-announcement')).toContainText('A discount exceeds someone’s share');
  await expect(discounts(page).getByRole('button', { name: 'Edit Alice voucher' })).toBeFocused();
  expect(state.attempts).toBe(0);
  expect(state.posts).toBe(0);
  await problem.click();
  await expect(discounts(page).getByRole('button', { name: 'Edit Alice voucher' })).toBeFocused();
  await tea.getByRole('textbox', { name: 'Item 1 total', exact: true }).fill('3.00');
  await expect(checklist).toHaveCount(0);
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.attempts).toBe(1);
  expect(state.posts).toBe(1);
  expect(state.trip.expenses).toHaveLength(1);
  expect(expenseShares(state.trip.expenses[0], members, 'GBP')).toEqual([100, 500]);
});

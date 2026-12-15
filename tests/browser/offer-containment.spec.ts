import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { expenseShares, validateLedger, type Draft, type Trip } from '../../lib/model';

// Package 1.6: neutral offer selection, refusal of pooled multi-use offers, honest whole-bill copy.
const photo = path.resolve('tests/fixtures/receipts/v1/images/long-receipt.png');
const members = [{ id: 'alice', name: 'Alice', userId: 'owner' }, { id: 'bob', name: 'Bob' }];
const base: Trip = { id: 'r1-trip', ownerId: 'owner', name: 'Groceries', currency: 'GBP', members, expenses: [], drafts: [], payments: [] };
const draft = (extra: Partial<Draft> = {}): Draft => ({ id: 'r1-draft', receiptId: 'photo', title: 'Shop', date: '2026-11-06', time: '12:00', timezone: 'Europe/London',
  currency: 'GBP', payer: 'bob', source: 'ai', status: 'review', tax: 0, tip: 0, discount: 0,
  items: [350, 300, 280, 250].map((amount, i) => ({ id: `i${i}`, name: `Item ${i}`, amount, members: [i < 2 ? 'alice' : 'bob'] })), ...extra });

async function fixtures(page: Page, start: Trip) {
  let current = start, revision = 1;
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (pathname === '/api/ledger' && request.method() === 'POST') {
      try { current = validateLedger(request.postDataJSON().data, { source: 'web', previous: { trips: [current] } }).trips[0]; }
      catch (error) { return route.fulfill({ status: 400, json: { error: String(error) } }); }
      return route.fulfill({ json: { data: { trips: [current] }, revision: ++revision }, headers: { 'X-TripTab-Account': 'owner' } });
    }
    if (pathname === '/api/receipt' && request.method() === 'GET') return route.fulfill({ contentType: 'image/png', path: photo });
    const json = pathname === '/api/ledger' ? { data: { trips: [current] }, revision }
      : pathname === '/api/receipt/offer-rules' ? []
      : pathname === '/api/profile' ? { id: 'owner', displayName: 'Alice', email: 'alice@example.invalid', authMethod: 'password' }
      : pathname === '/api/receipt/ai-status' ? { configured: true, connected: true, provider: 'api', eligible: true, manageable: false, siwcAvailable: false }
      : pathname === '/api/trip-language' ? { accountId: 'owner', tripId: base.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: pathname === '/api/ledger' ? { 'X-TripTab-Account': 'owner' } : {} });
  });
}
async function open(page: Page) {
  await page.goto('/expenses?receiptDraft=r1-draft&receiptTrip=r1-trip');
  await expect(page.locator('.editor')).toBeVisible();
}
const discounts = (page: Page) => page.locator('#expense-discounts');
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('the offer selector starts neutral, lists presets first, and a pooled custom offer cannot be added', async ({ page }, testInfo) => {
  await fixtures(page, { ...structuredClone(base), drafts: [draft()] });
  await open(page);
  await discounts(page).getByRole('button', { name: 'Add discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('radio', { name: 'Offer rule' }).check();
  const select = form.getByRole('combobox', { name: 'Offer rule' });
  await expect(select).toHaveValue('');
  await expect(select.locator('option').first()).toHaveText('Choose an offer…');
  await expect(select.locator('option').last()).toHaveText('Custom rule…');
  await expect(form.getByRole('spinbutton', { name: 'Portions per offer' })).toHaveCount(0);
  await expect(form.getByText('Choose an offer to continue')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('offer-select-neutral.png') });
  // A preset still works from the same select.
  await select.selectOption('bogof');
  await expect(form.getByText('Choose an offer to continue')).toHaveCount(0);
  // Custom "2 for £5" over two deals is refused, with the alternatives.
  await select.selectOption('custom');
  await form.getByLabel('Portions per offer').fill('2');
  await form.getByLabel('Cheapest portions discounted').fill('');
  await form.getByLabel('Saving type').selectOption('price');
  await form.getByRole('textbox', { name: 'Offer price' }).fill('5');
  for (let i = 0; i < 4; i++) await form.getByRole('checkbox', { name: new RegExp(`Item ${i}`) }).check();
  await expect(form.getByRole('status').filter({ hasText: 'can’t yet share that saving' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('offer-refused-custom.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // One deal (two items) is a single use and is accepted.
  await form.getByRole('checkbox', { name: /Item 2/ }).uncheck();
  await form.getByRole('checkbox', { name: /Item 3/ }).uncheck();
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
});

test('a named credit with a whole-bill split says the credit applies first and matches the shares', async ({ page }, testInfo) => {
  const entry = draft({ items: [{ id: 'main', name: 'Meal', amount: 1500, members: [] }, { id: 'wine', name: 'Wine', amount: 500, members: [] }],
    percentages: { alice: 50, bob: 50 },
    adjustments: [{ id: 'coupon', kind: 'discount', label: 'Coupon', amount: 400, scope: { type: 'items', itemIds: ['main'] }, memberSplit: { mode: 'exact', amounts: { alice: 400 } } }] });
  await fixtures(page, { ...structuredClone(base), drafts: [entry] });
  await open(page);
  const note = page.locator('[data-named-credits]');
  await expect(note).toContainText('Named credits apply first and affect only the people named: Coupon −£4.00 for Alice.');
  await expect(note).not.toContainText('These shares apply to the whole receipt');
  await note.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('whole-bill-named-credit.png') });
  expect(expenseShares({ ...entry, id: 'x' } as never, members, 'GBP')).toEqual([600, 1000]);
});

test('without named credits the concise whole-bill sentence is unchanged', async ({ page }) => {
  await fixtures(page, { ...structuredClone(base), drafts: [draft({ percentages: { alice: 50, bob: 50 } })] });
  await open(page);
  await expect(page.getByText('These shares apply to the whole receipt, including tax, tip, discounts and any bank charge.')).toBeVisible();
  await expect(page.locator('[data-named-credits]')).toHaveCount(0);
});

test('customising a preset while it keeps its pairing tag cannot pool savings across pairs', async ({ page }) => {
  await fixtures(page, { ...structuredClone(base), drafts: [draft()] });
  await open(page);
  await discounts(page).getByRole('button', { name: 'Add discount', exact: true }).click();
  const form = discounts(page).locator('.adjustment-form');
  await form.getByRole('radio', { name: 'Offer rule' }).check();
  await form.getByRole('combobox', { name: 'Offer rule' }).selectOption('secondPrice');
  for (let i = 0; i < 4; i++) await form.getByRole('checkbox', { name: new RegExp(`Item ${i}`) }).check();
  // As chosen (saving on the discounted portions) the preset is allocated per pair and is accepted.
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
  // Following item shares instead would pool the savings of both pairs.
  await form.getByText('Change split', { exact: true }).click();
  await form.getByRole('combobox', { name: 'Split method' }).selectOption('items');
  await expect(form.getByRole('status').filter({ hasText: 'can’t yet share that saving' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await form.getByRole('combobox', { name: 'Split method' }).selectOption('cheapest');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
});

import { expect, test, type Page } from '@playwright/test';

// Package 1.5 follow-up: an unresolved over-limit amount is not lost, and the
// earlier smaller amount does not become saveable, when the editor changes
// shape, is closed, is refreshed or is recovered. Every write the app attempts
// is captured, and none may carry the invalid text or a substituted amount.
const owner = 'lifecycle-owner';
const OVER = '1500000';
const MAX_TEXT = '₫1,000,000';
const saved = {
  id: 'saved', title: 'Villa', date: '2026-10-04', time: '09:00', timezone: 'Asia/Ho_Chi_Minh', currency: 'VND', payer: 'ana',
  tax: 0, tip: 0, discount: 0, source: 'manual', adjustmentAllocation: 'native-settlement-v2',
  items: [{ id: 'saved-item', name: 'Villa', amount: 25000000, members: ['ana', 'binh'] }],
};
const baseTrip = {
  id: 'lifecycle-trip', ownerId: owner, name: 'Da Nang', currency: 'VND',
  members: [{ id: 'ana', name: 'Ana', userId: owner }, { id: 'binh', name: 'Binh' }],
  expenses: [saved], payments: [], drafts: [],
};
type Trip = typeof baseTrip;
type Posted = { data: { trips: Trip[] } };

async function fixtures(page: Page, trip: Trip = baseTrip) {
  const posted: Posted[] & { server?: { trip: Trip } } = [];
  let revision = 1;
  const server = { trip: structuredClone(trip) };
  posted.server = server;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/ledger' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Posted;
      posted.push(body);
      server.trip = body.data.trips[0];
      return route.fulfill({ json: { data: body.data, revision: ++revision }, headers: { 'X-TripTab-Account': owner } });
    }
    if (path === '/api/receipt' && route.request().method() === 'POST') return route.fulfill({ json: { receiptId: 'receipt-1' } });
    const json = path === '/api/ledger' ? { data: { trips: [server.trip] }, revision }
      : path === '/api/profile' ? { id: owner, displayName: 'Ana', email: 'ana@example.invalid', authMethod: 'password' }
      : path === '/api/trip-language' ? { accountId: owner, tripId: baseTrip.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : path === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: path === '/api/ledger' ? { 'X-TripTab-Account': owner } : {} });
  });
  // The ledger changes under the editor: a revision bump is what the editor's refresh notices.
  Object.assign(posted, { change(edit: (value: Trip) => void) { edit(server.trip); revision++; } });
  return posted as Posted[] & { server: { trip: Trip }; change(edit: (value: Trip) => void): void };
}
const refreshNow = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const quickAmount = (page: Page) => page.getByRole('textbox', { name: 'Amount', exact: true });
const itemAmount = (page: Page) => page.getByRole('textbox', { name: 'Item 1 total', exact: true });
const save = (page: Page) => page.getByRole('button', { name: 'Save expense', exact: true });
const name = (page: Page) => page.getByRole('textbox', { name: 'Expense name', exact: true });
async function newExpense(page: Page, validFirst = '150000') {
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await name(page).fill('Beach hotel');
  // A valid amount first, so there is a smaller stored value to be substituted.
  await quickAmount(page).fill(validFirst);
  await quickAmount(page).fill(OVER);
  await expect(quickAmount(page)).toHaveAttribute('aria-invalid', 'true');
}
async function byItem(page: Page) {
  const button = page.getByRole('button', { name: 'By item', exact: true }).first();
  if (!await button.isVisible()) await page.locator('.split-method > summary').first().click();
  await button.tap();
}
async function useOneAmount(page: Page) {
  await page.getByRole('button', { name: 'Use one amount', exact: true }).tap();
  const dialog = page.getByRole('dialog', { name: 'Use one amount?' });
  if (await dialog.isVisible().catch(() => false)) await dialog.getByRole('button', { name: 'Use one amount', exact: true }).tap();
}
// Nothing that was sent may contain the typed amount (1,500,000 VND is 150000000 hundredths) or a substitute.
const neverInvalid = (posted: Posted[]) => expect(JSON.stringify(posted)).not.toContain('150000000');
const invalidAndBlocked = async (page: Page, field: ReturnType<typeof quickAmount>) => {
  await expect(field).toHaveValue(OVER);
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeDisabled();
};

test('1. over-limit text survives switching to By item and cannot be saved as the earlier amount', async ({ page }) => {
  const posted = await fixtures(page);
  await newExpense(page);
  await byItem(page);
  await invalidAndBlocked(page, itemAmount(page));
  await expect(page.locator('.editor-footer-total')).toContainText('Incomplete');
  await itemAmount(page).press('Enter');
  expect([...posted]).toEqual([]);
});

test('2. returning to a single amount keeps the same protection', async ({ page }) => {
  const posted = await fixtures(page);
  await newExpense(page);
  await byItem(page);
  await invalidAndBlocked(page, itemAmount(page));
  await useOneAmount(page);
  await invalidAndBlocked(page, quickAmount(page));
  expect([...posted]).toEqual([]);
});

test('3. a refresh does not turn the invalid amount into the earlier one: the text is recovered and still blocks Save', async ({ page }) => {
  const posted = await fixtures(page);
  await newExpense(page);
  await page.waitForTimeout(700);
  await page.reload();
  const banner = page.locator('.unsaved-entry');
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Resume' }).click();
  await invalidAndBlocked(page, quickAmount(page));
  expect([...posted]).toEqual([]);
});

test('3b. recovering an edit to a saved expense keeps the invalid text', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.locator('.expense-open').first().click();
  await name(page).fill('Villa (renamed)');
  await quickAmount(page).fill('2500000');
  await expect(quickAmount(page)).toHaveAttribute('aria-invalid', 'true');
  await page.waitForTimeout(300);
  await page.reload();
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume' }).click();
  await expect(quickAmount(page)).toHaveValue('2500000');
  await expect(quickAmount(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeDisabled();
  expect([...posted]).toEqual([]);
});

test('4. correcting the amount restores normal saving and sends only the corrected amount', async ({ page }) => {
  const posted = await fixtures(page);
  await newExpense(page);
  await byItem(page);
  await itemAmount(page).fill('900000');
  await expect(itemAmount(page)).not.toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].data.trips[0].expenses.find(value => value.title === 'Beach hotel')!.items[0].amount).toBe(90000000);
  neverInvalid(posted);
});

test('5. explicitly discarding an invalid edit asks first, then closes cleanly with nothing written or recovered', async ({ page }) => {
  const posted = await fixtures(page);
  await newExpense(page);
  await byItem(page);
  await page.getByRole('button', { name: 'Close editor', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep editing' }).click();
  await invalidAndBlocked(page, itemAmount(page));
  await page.getByRole('button', { name: 'Close editor', exact: true }).click();
  await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.locator('.unsaved-entry')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await expect(quickAmount(page)).not.toHaveAttribute('aria-invalid', 'true');
  await expect(quickAmount(page)).not.toHaveValue(OVER);
  expect([...posted]).toEqual([]);
});

test('6. the message still names the maximum after a mode switch', async ({ page }) => {
  await fixtures(page);
  await newExpense(page);
  await byItem(page);
  await expect(page.locator('.editor .amount-limit-error').first()).toContainText(MAX_TEXT);
});

test('7. over-limit tax text survives a mode switch and re-opens its section; the stored tax cannot be saved in its place', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await name(page).fill('Beach hotel');
  await quickAmount(page).fill('100000');
  await page.getByRole('button', { name: 'Tip, tax or discount', exact: true }).tap();
  const tax = page.getByRole('textbox', { name: 'tax', exact: true });
  await tax.fill('5000');
  await tax.fill(OVER);
  await expect(tax).toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeDisabled();
  await byItem(page);
  await expect(page.getByRole('textbox', { name: 'tax', exact: true })).toHaveValue(OVER);
  await expect(save(page)).toBeDisabled();
  await useOneAmount(page);
  await expect(page.getByRole('textbox', { name: 'tax', exact: true })).toHaveValue(OVER);
  await expect(page.getByRole('textbox', { name: 'tax', exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeDisabled();
  expect([...posted]).toEqual([]);
  await page.getByRole('textbox', { name: 'tax', exact: true }).fill('5000');
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].data.trips[0].expenses.find(value => value.title === 'Beach hotel')).toMatchObject({ tax: 500000 });
  neverInvalid(posted);
});


// ---- review findings on 5a62415 ----
test('8. a refresh straight after typing (before any delayed write) still recovers the unresolved text', async ({ page }) => {
  const posted = await fixtures(page);
  await newExpense(page);
  await page.reload();
  await page.locator('.unsaved-entry').getByRole('button', { name: 'Resume' }).click();
  await invalidAndBlocked(page, quickAmount(page));
  expect([...posted]).toEqual([]);
});

test('9. a 401-digit paste is kept, not dropped, by both recovery stores', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await name(page).fill('Beach hotel');
  await quickAmount(page).fill('150000');
  await quickAmount(page).fill('9'.repeat(401));
  await page.reload();
  await page.locator('.unsaved-entry').getByRole('button', { name: 'Resume' }).click();
  await expect(quickAmount(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Close editor', exact: true }).click();
  await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard changes' }).click();
  await page.locator('.expense-open').first().click();
  await quickAmount(page).fill('9'.repeat(401));
  await page.waitForTimeout(300);
  await page.reload();
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume' }).click();
  await expect(quickAmount(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeDisabled();
  expect([...posted]).toEqual([]);
});

test('10. a long item identifier does not stop an unresolved amount being recovered', async ({ page }) => {
  const id = 'long-item-' + 'x'.repeat(46); // 56 characters
  const trip: Trip = { ...structuredClone(baseTrip), expenses: [{ ...saved, items: [{ ...saved.items[0], id }] }] };
  const posted = await fixtures(page, trip);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.locator('.expense-open').first().click();
  await quickAmount(page).fill('2500000');
  await page.reload();
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume' }).click();
  await expect(quickAmount(page)).toHaveValue('2500000');
  await expect(save(page)).toBeDisabled();
  expect([...posted]).toEqual([]);
});

test('11. "Save as a new expense" after a remote delete cannot save the earlier amount', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.locator('.expense-open').first().click();
  await quickAmount(page).fill('1500000');
  await expect(quickAmount(page)).toHaveAttribute('aria-invalid', 'true');
  posted.change(value => { value.expenses = []; });
  await refreshNow(page);
  await page.getByRole('button', { name: 'Save as a new expense', exact: true }).click();
  await invalidAndBlocked(page, quickAmount(page));
  await quickAmount(page).press('Enter');
  expect([...posted]).toEqual([]);
  await quickAmount(page).fill('120000');
  await expect(save(page)).toBeEnabled();
});

test('12. a remote price change never silently resolves unresolved input', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.locator('.expense-open').first().click();
  await quickAmount(page).fill('1500000');
  posted.change(value => { value.expenses[0].items[0].amount = 30000000; });
  await refreshNow(page);
  await page.waitForTimeout(500);
  await invalidAndBlocked(page, quickAmount(page));
  expect([...posted]).toEqual([]);
});

test('13. attaching a receipt to a manual expense with an unresolved amount does not erase it', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await quickAmount(page).fill(OVER);
  await expect(quickAmount(page)).toHaveAttribute('aria-invalid', 'true');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') });
  await page.waitForTimeout(800);
  await expect(page.locator('.editor [aria-invalid="true"]').first()).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await expect(page.locator('.editor .amount-limit-error').first()).toBeVisible();
  neverInvalid(posted);
});

test('14. replacing over-limit text with a bare decimal point keeps Save refused', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.locator('.expense-open').first().click();
  await quickAmount(page).fill('1500000');
  await quickAmount(page).fill('.');
  await expect(quickAmount(page)).toHaveValue('.');
  await expect(quickAmount(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeDisabled();
  await quickAmount(page).blur();
  await expect(quickAmount(page)).toHaveValue('.');
  await expect(save(page)).toBeDisabled();
  await quickAmount(page).press('Enter');
  expect([...posted]).toEqual([]);
  await quickAmount(page).fill('120000');
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].data.trips[0].expenses[0].items[0].amount).toBe(12000000);
});

async function storedNewExpense(page: Page) {
  await fixtures(page);
  await page.addInitScript(({ key, entry }) => {
    if (sessionStorage.getItem('seeded-recovery')) return;
    sessionStorage.setItem('seeded-recovery', 'yes');
    localStorage.setItem(key, JSON.stringify({ savedAt: '2026-11-06T10:00:00.000Z', entry }));
  }, { key: `triptab:unsaved-entry:v1:${owner}:${baseTrip.id}`,
    entry: { ...saved, id: 'recoverable', title: 'Recoverable lunch' } });
  await page.goto('/expenses');
  return page.locator('.unsaved-entry').filter({ hasText: 'Recoverable lunch' });
}

test('closing an untouched new expense leaves the previous draft recoverable', async ({ page }) => {
  const banner = await storedNewExpense(page);
  await expect(banner).toBeVisible();
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(banner).toBeVisible();
  await page.reload();
  await expect(banner).toBeVisible();
});

test('Escape asks before discarding a resumed new-expense draft', async ({ page }) => {
  const banner = await storedNewExpense(page);
  await banner.getByRole('button', { name: 'Resume' }).click();
  await expect(name(page)).toHaveValue('Recoverable lunch');
  await page.keyboard.press('Escape');
  const confirmation = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await confirmation.getByRole('button', { name: 'Keep editing' }).click();
  await expect(name(page)).toHaveValue('Recoverable lunch');
  await page.keyboard.press('Escape');
  await confirmation.getByRole('button', { name: 'Discard changes' }).click();
  await expect(name(page)).toHaveCount(0);
  await page.reload();
  await expect(banner).toHaveCount(0);
});

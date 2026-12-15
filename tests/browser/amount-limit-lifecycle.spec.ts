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

async function fixtures(page: Page) {
  const posted: Posted[] = [];
  let revision = 1;
  let current = structuredClone(baseTrip);
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/ledger' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Posted;
      posted.push(body);
      current = body.data.trips[0];
      return route.fulfill({ json: { data: body.data, revision: ++revision }, headers: { 'X-TripTab-Account': owner } });
    }
    const json = path === '/api/ledger' ? { data: { trips: [current] }, revision }
      : path === '/api/profile' ? { id: owner, displayName: 'Ana', email: 'ana@example.invalid', authMethod: 'password' }
      : path === '/api/trip-language' ? { accountId: owner, tripId: baseTrip.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : path === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: path === '/api/ledger' ? { 'X-TripTab-Account': owner } : {} });
  });
  return posted;
}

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
  expect(posted).toEqual([]);
});

test('2. returning to a single amount keeps the same protection', async ({ page }) => {
  const posted = await fixtures(page);
  await newExpense(page);
  await byItem(page);
  await invalidAndBlocked(page, itemAmount(page));
  await useOneAmount(page);
  await invalidAndBlocked(page, quickAmount(page));
  expect(posted).toEqual([]);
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
  expect(posted).toEqual([]);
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
  expect(posted).toEqual([]);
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
  expect(posted).toEqual([]);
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
  expect(posted).toEqual([]);
  await page.getByRole('textbox', { name: 'tax', exact: true }).fill('5000');
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].data.trips[0].expenses.find(value => value.title === 'Beach hotel')).toMatchObject({ tax: 500000 });
  neverInvalid(posted);
});

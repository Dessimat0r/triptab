import { expect, test, type Page } from '@playwright/test';

// Package 1.5: an amount above the limit is explained, never changed. The
// synthetic VND holiday has one existing valid expense; every write the app
// attempts is captured so the tests can prove what was (not) sent.
const owner = 'limit-owner';
const MAX_TEXT = '₫1,000,000';
const expense = (id: string, amount: number) => ({
  id, title: `Villa ${id}`, date: '2026-10-04', time: '09:00', timezone: 'Asia/Ho_Chi_Minh', currency: 'VND', payer: 'binh',
  tax: 0, tip: 0, discount: 0, source: 'manual', adjustmentAllocation: 'native-settlement-v2',
  items: [{ id: `${id}-item`, name: `Villa ${id}`, amount, members: ['ana', 'binh'] }],
});
const baseTrip = {
  id: 'limit-trip', ownerId: owner, name: 'Da Nang', currency: 'VND',
  members: [{ id: 'ana', name: 'Ana', userId: owner }, { id: 'binh', name: 'Binh' }],
  expenses: [expense('first', 25000000)], payments: [] as { id: string; from: string; to: string; amount: number; date: string }[], drafts: [],
};
type Trip = typeof baseTrip;
type Posted = { data: { trips: Trip[] } };

async function fixtures(page: Page, trip: Trip = baseTrip) {
  const posted: Posted[] = [];
  let revision = 1;
  let current = structuredClone(trip);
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
      : path === '/api/trip-language' ? { accountId: owner, tripId: trip.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : path === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: path === '/api/ledger' ? { 'X-TripTab-Account': owner } : {} });
  });
  return posted;
}

test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

const amountField = (page: Page) => page.getByRole('textbox', { name: 'Amount', exact: true });
const save = (page: Page) => page.getByRole('button', { name: 'Save expense', exact: true });
async function openNew(page: Page) {
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await expect(page.locator('.editor')).toBeVisible();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Beach hotel');
}
// The message must be readable on a phone: inside the viewport, no horizontal scroll.
async function expectReadable(page: Page, locator: ReturnType<Page['locator']>) {
  await expect(locator).toBeVisible();
  const box = (await locator.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('VND: 1500000 stays visible, is marked invalid, names the limit, and cannot be saved', async ({ page }, info) => {
  const posted = await fixtures(page);
  await openNew(page);
  const amount = amountField(page);
  await amount.pressSequentially('1500000');
  await expect(amount).toHaveValue('1500000');
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  const message = page.locator('.editor .amount-limit-error').first();
  await expect(message).toContainText(MAX_TEXT);
  await expectReadable(page, message);
  await expect(save(page)).toBeDisabled();
  // No stale total from an earlier prefix (150000) sits beside the invalid entry.
  await expect(page.locator('.editor-footer-total')).not.toContainText('150,000');
  await expect(page.locator('.editor-footer-total')).toContainText('Incomplete');
  await page.screenshot({ path: info.outputPath(`vnd-invalid-amount-${info.project.name}.png`) });
  // The keyboard route to submit meets the same refusal.
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).press('Enter');
  await expect(amount).toHaveValue('1500000');
  expect(posted).toEqual([]);
  // Leaving the field must not revert or reformat it.
  await amount.blur();
  await expect(amount).toHaveValue('1500000');
  // Correct it: the field is normal again and only the corrected amount is sent.
  await amount.fill('150000');
  await expect(amount).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.editor .amount-limit-error')).toHaveCount(0);
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect.poll(() => posted.length).toBe(1);
  const saved = posted[0].data.trips[0].expenses.find(value => value.title === 'Beach hotel')!;
  expect(saved.items[0].amount).toBe(15000000);
  expect(posted[0].data.trips[0].expenses.find(value => value.id === 'first')).toEqual(baseTrip.expenses[0]);
});

test('VND boundary: exactly the limit saves, one unit above does not; a large paste is kept whole', async ({ page }) => {
  const posted = await fixtures(page);
  await openNew(page);
  const amount = amountField(page);
  await amount.fill('1000000');
  await expect(amount).not.toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeEnabled();
  await amount.fill('1000001');
  await expect(amount).toHaveValue('1000001');
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(save(page)).toBeDisabled();
  const pasted = '9'.repeat(60);
  await amount.fill(pasted);
  await expect(amount).toHaveValue(pasted);
  await expect(save(page)).toBeDisabled();
  expect(posted).toEqual([]);
  await amount.fill('1000000');
  await save(page).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].data.trips[0].expenses.find(value => value.title === 'Beach hotel')!.items[0].amount).toBe(100000000);
});

test('editing a saved expense into an over-limit amount cannot re-save the stored one', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.getByText('Villa first', { exact: true }).first().click();
  await expect(page.locator('.editor')).toBeVisible();
  const amount = amountField(page);
  await expect(amount).toHaveValue('250000');
  await expect(amount).toHaveAttribute('placeholder', '0');
  await amount.fill('2500000');
  await expect(amount).toHaveValue('2500000');
  await expect(save(page)).toBeDisabled();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).press('Enter');
  expect(posted).toEqual([]);
  await amount.fill('250000');
  await expect(save(page)).toBeEnabled();
});

test('payment entry above the limit keeps its text, explains the maximum and writes nothing', async ({ page }, info) => {
  const posted = await fixtures(page);
  await page.goto('/balances', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Record payment', exact: true }).click();
  const dialog = page.locator('.payment-editor');
  const amount = dialog.getByRole('textbox', { name: 'Amount (VND)', exact: true });
  await dialog.getByLabel('Paid by').selectOption('ana');
  await dialog.getByLabel('Paid to').selectOption('binh');
  await amount.fill('1500000');
  await expect(amount).toHaveValue('1500000');
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  const message = dialog.locator('.amount-limit-error');
  await expect(message).toContainText(MAX_TEXT);
  await expectReadable(page, message);
  await expect(dialog.getByRole('button', { name: 'Review payment' })).toBeDisabled();
  await amount.press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Record a payment' })).toBeVisible();
  await page.screenshot({ path: info.outputPath(`vnd-invalid-payment-${info.project.name}.png`) });
  await amount.fill('120000');
  await dialog.getByRole('button', { name: 'Review payment' }).click();
  await dialog.getByRole('button', { name: 'Confirm payment' }).click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].data.trips[0].payments.map((payment: { amount: number }) => payment.amount)).toEqual([12000000]);
});

test('a ₫1,200,000 debt stays visible and requires separate confirmation for each payment', async ({ page }, info) => {
  const trip: Trip = { ...structuredClone(baseTrip), expenses: ['a', 'b', 'c'].map(id => expense(id, 80000000)) };
  const posted = await fixtures(page, trip);
  await page.goto('/balances', { waitUntil: 'domcontentloaded' });
  const row = page.locator('.settlement').first();
  await expect(row).toContainText('₫1,200,000');
  const record = row.getByRole('button', { name: 'Record next payment' });
  await expect(record).toBeEnabled();
  const note = row.locator('.settlement-limit');
  await expect(note).toContainText('₫1,000,000 + ₫200,000');
  await expectReadable(page, note);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`vnd-settlement-over-limit-${info.project.name}.png`) });
  expect(posted).toEqual([]);
  for (const [index, value] of ['1000000', '200000'].entries()) {
    if (!index) await record.click();
    else {
      await expect(row.locator('b').first()).toHaveText('₫200,000');
      await row.getByRole('button', { name: /Record paid/ }).click();
    }
    const dialog = page.locator('.payment-editor');
    await expect(dialog.getByRole('textbox', { name: 'Amount (VND)' })).toHaveValue(value);
    await dialog.getByRole('button', { name: 'Review payment' }).click();
    expect(posted).toHaveLength(index);
    await dialog.getByRole('button', { name: 'Confirm payment' }).click();
    await expect(dialog).toHaveCount(0);
    expect(posted).toHaveLength(index + 1);
  }
  expect(posted[1].data.trips[0].payments.map(p => p.amount)).toEqual([100000000, 20000000]);
  await expect(page.getByText('All square', { exact: true })).toBeVisible();
});

test.describe('offline capture', () => {
  async function seedOffline(page: Page, wider = false) {
    await page.goto('/offline');
    await page.evaluate(async (wide) => {
      const store = (globalThis as unknown as { TripTabOffline: { operation(store: string, method: string, value?: unknown): Promise<unknown> } }).TripTabOffline;
      await store.operation('settings', 'put', { key: 'active', accountId: 'limit-owner' });
      await store.operation('contexts', 'put', { accountId: 'limit-owner', name: 'Ana', currencies: [{ code: 'VND', name: 'Vietnamese dong', ...(wide ? { limit: 100_000_000_000 } : {}) }, { code: 'GBP', name: 'Pound sterling', ...(wide ? { limit: 100_000_000 } : {}) }],
        trips: [{ id: 'limit-trip', name: 'Da Nang', currency: 'VND', members: [{ id: 'ana', name: 'Ana', userId: 'limit-owner' }, { id: 'binh', name: 'Binh' }] }] });
    }, wider);
    await page.reload();
    await expect(page.locator('#offline-expense')).toBeVisible();
  }
  const queued = (page: Page) => page.evaluate(async () => (await (globalThis as unknown as { TripTabOffline: { operation(s: string, m: string): Promise<unknown[]> } }).TripTabOffline.operation('queue', 'getAll')).length);

  test('over-limit VND is explained specifically, kept as typed, and never queued', async ({ page }, info) => {
    await seedOffline(page);
    await page.locator('#capture-title').fill('Beach hotel');
    const amount = page.locator('#capture-amount');
    await amount.pressSequentially('1500000');
    await expect(amount).toHaveValue('1500000');
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
    const message = page.locator('#capture-amount-error');
    await expect(message).toContainText(MAX_TEXT);
    await expect(message).not.toContainText('positive amount');
    await expectReadable(page, message);
    await expect(page.getByRole('button', { name: 'Save on this device' })).toBeDisabled();
    await page.screenshot({ path: info.outputPath(`offline-over-limit-${info.project.name}.png`) });
    await amount.press('Enter');
    await expect(amount).toHaveValue('1500000');
    expect(await queued(page)).toBe(0);
    // A browser that cannot disable the button still meets the same refusal.
    await page.evaluate(() => { (document.querySelector('#offline-expense button') as HTMLButtonElement).disabled = false; });
    await page.getByRole('button', { name: 'Save on this device' }).click();
    await expect(page.locator('#capture-status')).toContainText(MAX_TEXT);
    expect(await queued(page)).toBe(0);
    // Recovery keeps the exact unresolved text rather than truncating it or
    // substituting an earlier valid amount. It must remain unsaveable.
    await expect.poll(() => page.evaluate(async () => (await window.TripTabOffline!.operation<{ draft?: { amount: string } }>('settings', 'get', 'capture:limit-owner'))?.draft?.amount)).toBe('1500000');
    await page.reload();
    await expect(page.locator('#capture-amount')).toHaveValue('1500000');
    await expect(page.locator('#capture-amount-error')).toContainText(MAX_TEXT);
    await expect(page.getByRole('button', { name: 'Save on this device' })).toBeDisabled();
    expect(await queued(page)).toBe(0);
  });

  test('a wider authorised context accepts VND but not the same amount in GBP after reload', async ({ page }) => {
    await seedOffline(page, true);
    await page.locator('#capture-title').fill('VND hotel');
    const amount = page.locator('#capture-amount');
    await amount.fill('1500000');
    await expect(amount).toHaveAttribute('aria-invalid', 'false');
    await page.locator('#capture-currency').selectOption('GBP');
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('button', { name: 'Save on this device' })).toBeDisabled();
    await page.locator('#capture-currency').selectOption('VND');
    await expect(amount).toHaveAttribute('aria-invalid', 'false');
    await expect.poll(() => page.evaluate(async () => (await window.TripTabOffline!.operation<{ draft?: { amount: string } }>('settings', 'get', 'capture:limit-owner'))?.draft?.amount)).toBe('1500000');
    await page.reload();
    await expect(amount).toHaveValue('1500000');
    await page.getByRole('button', { name: 'Save on this device' }).click();
    await expect.poll(() => queued(page)).toBe(1);
    const row = await page.evaluate(async () => (await window.TripTabOffline!.operation<{ expense: { currency: string; items: { amount: number }[] } }[]>('queue', 'getAll'))[0]);
    expect(row.expense.currency).toBe('VND');
    expect(row.expense.items[0].amount).toBe(150_000_000);
  });

  test('correcting to the exact limit queues exactly that amount', async ({ page }) => {
    await seedOffline(page);
    await page.locator('#capture-title').fill('Beach hotel');
    const amount = page.locator('#capture-amount');
    await amount.fill('1000001');
    await expect(page.getByRole('button', { name: 'Save on this device' })).toBeDisabled();
    await amount.fill('1000000');
    await expect(amount).toHaveAttribute('aria-invalid', 'false');
    await expect(page.locator('#capture-amount-error')).toBeHidden();
    await page.getByRole('button', { name: 'Save on this device' }).click();
    await expect.poll(() => queued(page)).toBe(1);
    const row = await page.evaluate(async () => (await (globalThis as unknown as { TripTabOffline: { operation(s: string, m: string): Promise<{ expense: { items: { amount: number }[] } }[]> } }).TripTabOffline.operation('queue', 'getAll'))[0].expense.items[0].amount);
    expect(row).toBe(100000000);
  });
});

test('the last payment slot leaves the remaining VND debt visible without another payment action', async ({ page }) => {
  const trip = { ...structuredClone(baseTrip), expenses: ['a', 'b', 'c'].map(id => expense(id, 80000000)),
    payments: Array.from({ length: 999 }, (_, i) => ({
      id: 'payment-' + i, from: i % 2 ? 'ana' : 'binh', to: i % 2 ? 'binh' : 'ana',
      amount: 100, date: '2026-10-04',
    })) };
  const posted = await fixtures(page, trip);
  await page.goto('/balances', { waitUntil: 'domcontentloaded' });
  const row = page.locator('.settlement').first();
  await expect(row).toContainText('₫1,200,001');
  await expect(row).toContainText('Next payment: ₫1,000,000');
  await expect(page.getByText(/Remaining payment slots: 1/)).toBeVisible();
  await row.getByRole('button', { name: 'Record next payment' }).click();
  const dialog = page.locator('.payment-editor');
  await dialog.getByRole('button', { name: 'Review payment' }).click();
  await dialog.getByRole('button', { name: 'Confirm payment' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toContainText('₫200,001');
  await expect(row.getByRole('button', { name: /Record paid/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Record payment', exact: true })).toBeDisabled();
  await expect(page.getByText(/reached the payment limit/)).toBeVisible();
  expect(posted).toHaveLength(1);
  expect(posted[0].data.trips[0].payments).toHaveLength(1000);
});

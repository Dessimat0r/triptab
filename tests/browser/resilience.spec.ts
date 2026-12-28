import { observeReceiptBytes, receiptRequestBytes } from './receipt-request-body';
import { expect, test, type Page } from '@playwright/test';
import { sharedRecoveryRecord } from './manual-recovery-storage';
import { validateLedger, type Expense, type Trip } from '../../lib/model';

// R13: the duplicate rule (lib/duplicates.ts) compares the same day, and a new
// entry defaults to the browser's today. Every case runs on the fixture's
// date, so the result never depends on when the suite runs. Midday UTC keeps
// it the same calendar day in any browser timezone within ±11 hours.
const FIXTURE_DAY = '2026-11-06';
const FIXTURE_NOW = new Date(`${FIXTURE_DAY}T12:00:00Z`);
const members = [{ id: 'gary', name: 'Gary', userId: 'owner' }, { id: 'sam', name: 'Sam' }];
const pizza: Expense = { id: 'pizza', title: 'Pizza Express', date: FIXTURE_DAY, time: '19:00', timezone: 'Europe/London', currency: 'GBP', payer: 'sam',
  tax: 0, tip: 0, discount: 0, items: [{ id: 'pizza-item', name: 'Pizza Express', amount: 4520, members: ['gary', 'sam'] }] };
const base: Trip = { id: 'res-trip', ownerId: 'owner', name: 'London', currency: 'GBP', members, expenses: [pizza], drafts: [], payments: [] };

async function fixtures(page: Page, trip: Trip = base, options: { raw?: boolean; postOutcome?: "committed-no-response" | "unconfirmed" } = {}) {
  let current = options.raw ? structuredClone(trip) : validateLedger({ trips: [trip] }).trips[0], revision = 1, posts = 0;
  let session = true;
  const profile = { id: 'owner', displayName: 'Gary', email: 'gary@example.invalid', authMethod: 'password' };
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), pathname = url.pathname;
    if (pathname === '/api/auth' && request.method() === 'POST' && request.postDataJSON().action === 'chatgpt_login') {
      session = true;
      return route.fulfill({ json: { profile } });
    }
    if (!session && (pathname === '/api/ledger' || pathname === '/api/profile'))
      return route.fulfill({ status: 401, json: { error: 'Session expired' } });
    if (pathname === '/api/ledger' && request.method() === 'POST') {
      if (options.postOutcome === "unconfirmed") { posts++; return route.abort('failed'); }
      try { current = validateLedger(request.postDataJSON().data, { source: 'web', previous: { trips: [current] } }).trips[0]; }
      catch (error) { return route.fulfill({ status: 400, json: { error: String(error) } }); }
      posts++;
      if (options.postOutcome === "committed-no-response") { revision++; return route.abort('failed'); }
      return route.fulfill({ json: { data: { trips: [current] }, revision: ++revision }, headers: { 'X-TripTab-Account': 'owner' } });
    }
    const json = pathname === '/api/ledger' ? { data: { trips: [current] }, revision }
      : pathname === '/api/profile' ? profile
      : pathname === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : pathname === '/api/expense-creator' ? { accountId: 'owner', tripId: url.searchParams.get('tripId'), expenseId: url.searchParams.get('expenseId'), name: url.searchParams.get('expenseId') === 'pizza' ? 'Gary' : null }
      : pathname === '/api/trip-language' ? { accountId: 'owner', tripId: trip.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: pathname === '/api/ledger' ? { 'X-TripTab-Account': 'owner' } : {} });
  });
  return { get trip() { return current; }, get posts() { return posts; },
    replace(trip: Trip) { current = validateLedger({ trips: [trip] }).trips[0]; revision++; },
    expireSession() { session = false; },
  };
}
async function enter(page: Page, name: string, amount: string) {
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill(name);
  await page.getByRole('textbox', { name: 'Amount', exact: true }).fill(amount);
}

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
// Only the clock's reading is set; timers keep running normally.
test.beforeEach(async ({ page }) => { await page.clock.setSystemTime(FIXTURE_NOW); });

test('F-09: entering the same restaurant bill again warns; Open existing saves nothing, Save anyway saves', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  await enter(page, 'Pizza Express', '45.20');
  await page.getByRole('button', { name: 'Save expense', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Possible duplicate' });
  await expect(dialog).toContainText('“Pizza Express” for £45.20');
  await expect(dialog).toContainText('paid by Sam');
  await dialog.getByRole('button', { name: 'Open existing' }).click();
  expect(state.posts).toBe(0);
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Pizza Express');
  await page.getByRole('button', { name: 'Close editor', exact: true }).click();
  await enter(page, 'Pizza Express', '45.20');
  await page.getByRole('button', { name: 'Save expense', exact: true }).click();
  await page.getByRole('dialog', { name: 'Possible duplicate' }).getByRole('button', { name: 'Save anyway' }).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.trip.expenses).toHaveLength(2);
});

test('F-09 control: the same bill entered on another day is not a duplicate and saves directly', async ({ page }) => {
  // The rule stays same-day (lib/duplicates.ts); the warning above is not a broadened match.
  await page.clock.setSystemTime(new Date(FIXTURE_NOW.getTime() + 24 * 60 * 60 * 1000));
  const state = await fixtures(page);
  await page.goto('/expenses');
  await enter(page, 'Pizza Express', '45.20');
  await page.getByRole('button', { name: 'Save expense', exact: true }).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Possible duplicate' })).toHaveCount(0);
  expect(state.posts).toBe(1);
  expect(state.trip.expenses.map(value => value.date).sort()).toEqual([FIXTURE_DAY, '2026-11-07']);
});

test('F-18: an unsaved expense survives a reload and can be resumed once', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  await enter(page, 'Late taxi', '18.00');
  const record = () => sharedRecoveryRecord(page, 'triptab:unsaved-entry:v2:owner:res-trip');
  await expect.poll(record).toContain('Late taxi');
  await page.reload();
  const banner = page.locator('.unsaved-entry');
  await expect(banner).toContainText('Unsaved expense “Late taxi”');
  await banner.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Late taxi');
  await expect(page.getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('18.00');
  const save = page.getByRole('button', { name: 'Save expense', exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel('Enter the total from your records', { exact: false }).fill('18.00');
  await save.click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.trip.expenses.map(value => value.title)).toContain('Late taxi');
  await expect.poll(record).toBeNull();
  await page.reload();
  await expect(page.locator('.unsaved-entry')).toHaveCount(0);
});

test('F-20: one invalid legacy expense is named with an Open button; settlement suggestions stay hidden', async ({ page }) => {
  const broken = { ...pizza, id: 'old', title: 'Old euro receipt', currency: 'EUR' as const, items: [{ ...pizza.items[0], id: 'old-item' }] };
  await fixtures(page, { ...base, expenses: [pizza, broken] }, { raw: true });
  await page.goto('/expenses');
  const alert = page.locator('.calculation-health');
  await expect(alert).toContainText('One expense can’t be calculated');
  await expect(alert).toContainText('Old euro receipt');
  await expect(alert).toContainText('Total of the other expenses: £45.20 (incomplete)');
  await alert.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Old euro receipt');
});

test('D05: a saved expense says who added it (from history) and who paid; one older than history says nothing', async ({ page }) => {
  await fixtures(page, { ...base, expenses: [pizza, { ...pizza, id: 'legacy', title: 'Old taxi', items: [{ ...pizza.items[0], id: 'legacy-item' }] }] });
  await page.goto('/expenses');
  await page.locator('.expense-open', { hasText: 'Pizza Express' }).click();
  await expect(page.locator('.expense-provenance')).toHaveText('Added by Gary · paid by Sam');
  await page.getByRole('button', { name: 'Close editor', exact: true }).click();
  await page.locator('.expense-open', { hasText: 'Old taxi' }).click();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Old taxi');
  await expect(page.locator('.expense-provenance')).toHaveCount(0);
});

test('TT-07: editing a saved expense survives reload; Resume never posts, explicit Save keeps one record', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  await page.locator('.expense-open', { hasText: 'Pizza Express' }).click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Dinner with friends');
  await page.reload();
  const banner = page.locator('.saved-expense-recovery');
  await expect(banner).toContainText('Unsaved edits to “Pizza Express”');
  await banner.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Dinner with friends');
  expect(state.posts).toBe(0);
  const save = page.getByRole('button', { name: 'Save expense', exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel('Enter the total from your records', { exact: false }).fill('45.20');
  await save.click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.posts).toBe(1);
  expect(state.trip.expenses.map(value => [value.id, value.title])).toEqual([['pizza', 'Dinner with friends']]);
  await page.reload();
  await expect(banner).toHaveCount(0);
});

test('TT-07: a remote field conflict is explicit after reload; keeping latest drops recovery', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  await page.locator('.expense-open', { hasText: 'Pizza Express' }).click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Mine');
  state.replace({ ...base, expenses: [{ ...pizza, title: 'Their name' }] });
  await page.reload();
  const banner = page.locator('.saved-expense-recovery');
  await banner.getByRole('button', { name: 'Resume' }).click();
  const conflict = page.getByRole('region', { name: 'Expense changed' });
  await expect(conflict).toContainText('Mine');
  await expect(conflict).toContainText('Their name');
  expect(state.posts).toBe(0);
  await conflict.getByRole('button', { name: 'Keep their version' }).click();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Their name');
  await page.keyboard.press('Escape');
  await expect(page.locator('.editor')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Discard unsaved changes?' })).toHaveCount(0);
  await page.reload();
  await expect(banner).toHaveCount(0);
});

test('TT-07: an expired session keeps the saved manual edit for same-account sign-in', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  await page.locator('.expense-open', { hasText: 'Pizza Express' }).click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Name kept after sign-in');
  state.expireSession();
  await page.reload();
  const panel = page.locator('.auth-panel');
  await expect(panel).toBeVisible();
  await expect(page.locator('.saved-expense-recovery')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Sign in with ChatGPT' }).click();
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Name kept after sign-in');
  expect(state.posts).toBe(0);
});

test('TT-07: Resume rereads permission and refuses an expense removed after the banner appeared', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  await page.locator('.expense-open', { hasText: 'Pizza Express' }).click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Unposted change');
  await page.reload();
  const banner = page.locator('.saved-expense-recovery');
  await expect(banner).toBeVisible();
  state.replace({ ...base, expenses: [] });
  await banner.getByRole('button', { name: 'Resume' }).click();
  await expect(banner).toHaveCount(0);
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.posts).toBe(0);
});

test('TT-07: opening and closing the saved original without Resume does not discard a pending edit', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  const original = page.locator('.expense-open', { hasText: 'Pizza Express' });
  await original.click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Pending draft');
  await page.reload();
  const banner = page.locator('.saved-expense-recovery');
  await expect(banner).toBeVisible();
  await original.click();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Pizza Express');
  await expect(page.getByText('Local recovery is unavailable for this form', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Close editor', exact: true }).click();
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Pending draft');
  expect(state.posts).toBe(0);
});

test('TT-07: a previously authenticated tab cannot recreate drafts by opening an editor after sibling logout', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  const original = page.locator('.expense-open', { hasText: 'Pizza Express' });
  await original.click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Before logout');
  const draftKey = 'triptab:expense-edit:v1:owner:res-trip:pizza';
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), draftKey)).toContain('Before logout');
  await page.getByRole('button', { name: 'Close editor', exact: true }).click();
  await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  // Emulate the storage changes from a sibling tab's successful logout while
  // this tab is still displaying the old authenticated profile.
  await page.evaluate(key => {
    localStorage.setItem('triptab:expense-edit-logout:v1:owner', crypto.randomUUID());
    localStorage.removeItem(key);
  }, draftKey);
  await original.click();
  await page.getByRole('textbox', { name: 'Expense name', exact: true }).fill('Stale tab must not persist this');
  expect(await page.evaluate(key => localStorage.getItem(key), draftKey)).toBeNull();
  expect(state.posts).toBe(0);
});

test('OPUS-08: a lost response after commit confirms the saved expense without a second POST', async ({ page }) => {
  const state = await fixtures(page, base, { postOutcome: "committed-no-response" });
  await page.goto('/expenses');
  await enter(page, 'Late train', '18.00');
  await page.getByRole('button', { name: 'Save expense', exact: true }).click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.posts).toBe(1);
  expect(state.trip.expenses.filter(value => value.title === 'Late train')).toHaveLength(1);
  await expect(page.getByText('Couldn’t confirm whether this saved.', { exact: false })).toHaveCount(0);
});

test('OPUS-08: an unconfirmed write preserves the entered values and is not automatically replayed', async ({ page }) => {
  const state = await fixtures(page, base, { postOutcome: "unconfirmed" });
  await page.goto('/expenses');
  await enter(page, 'Late train', '18.00');
  await page.getByRole('button', { name: 'Save expense', exact: true }).click();
  await expect(page.locator('.editor').getByRole('alert').filter({ hasText: 'Couldn’t confirm whether this saved.' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toHaveValue('Late train');
  await expect(page.getByRole('textbox', { name: 'Amount', exact: true })).toHaveValue('18.00');
  expect(state.posts).toBe(1);
});

test('a saved manual expense with a photo retains edits and the live attachment through recovery', async ({ page }) => {
  const state = await fixtures(page, { ...base, expenses: [{ ...pizza, receiptId: 'dinner-photo' }] });
  await page.goto('/expenses');
  await page.locator('.expense-open', { hasText: 'Pizza Express' }).click();
  const title = page.getByRole('textbox', { name: 'Expense name', exact: true });
  await title.fill('Dinner with a receipt');
  await page.reload();
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume' }).click();
  await expect(title).toHaveValue('Dinner with a receipt');
  expect(state.posts).toBe(0);
  const save = page.getByRole('button', { name: 'Save expense', exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel('Enter the total from your records', { exact: false }).fill('45.20');
  await save.click();
  await expect(page.locator('.editor')).toHaveCount(0);
  expect(state.trip.expenses).toMatchObject([{ id: pizza.id, receiptId: 'dinner-photo', title: 'Dinner with a receipt' }]);
});

test('a saved expense resumes the same photo after a lost upload response without a duplicate draft', async ({ page }) => {
  const state = await fixtures(page);
  await observeReceiptBytes(page);
  const attempts: string[] = [];
  const bytes: Buffer[] = [];
  const receiptId = '10000000-0000-4000-8000-000000000008';
  await page.route('**/api/receipt?*', async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ path: 'tests/fixtures/receipts/v1/images/long-receipt.png' });
    expect(request.method()).toBe('PUT');
    expect(request.headers()['x-triptab-account']).toBe('owner');
    attempts.push(request.headers()['x-triptab-receipt-attempt']);
    bytes.push(await receiptRequestBytes(request));
    if (attempts.length === 1) return route.abort('failed');
    return route.fulfill({ json: { receiptId } });
  });
  await page.goto('/expenses');
  const open = page.locator('.expense-open', { hasText: 'Pizza Express' });
  await open.click();
  await page.locator('.editor .receipt-capture-inputs input[type=file]').last().setInputFiles('tests/fixtures/receipts/v1/images/long-receipt.png');
  const resume = page.getByRole('button', { name: 'Resume receipt upload', exact: true });
  await expect(resume).toBeEnabled();
  expect(attempts).toHaveLength(1);
  await page.reload();
  // The upload chooser appears after its IndexedDB read and can shift the
  // expense list. Wait for the persisted photo to be visible before tapping.
  await expect(page.getByRole('region', { name: 'Pending editor receipt photos' })).toBeVisible();
  await open.click();
  await expect(resume).toBeEnabled();
  expect(attempts).toHaveLength(1);
  expect(state.posts).toBe(0);
  await resume.click();
  await expect.poll(() => state.trip.drafts).toMatchObject([{ expenseId: 'pizza', receiptId }]);
  await expect(resume).toHaveCount(0);
  expect(attempts[0]).toBeTruthy();
  expect(attempts).toEqual([attempts[0], attempts[0]]);
  expect(bytes[0].length).toBeGreaterThan(0);
  expect(bytes[1].equals(bytes[0])).toBe(true);
  expect(state.posts).toBe(1);
  expect(state.trip.expenses[0].receiptId).toBeUndefined();
});

test('a photo for a changed expense stays isolated until explicit discard', async ({ page }) => {
  const state = await fixtures(page);
  let sends = 0;
  await page.route('**/api/receipt?*', route => {
    sends++;
    return route.abort('failed');
  });
  await page.goto('/expenses');
  await page.locator('.expense-open', { hasText: 'Pizza Express' }).click();
  await page.locator('.editor .receipt-capture-inputs input[type=file]').last().setInputFiles('tests/fixtures/receipts/v1/images/long-receipt.png');
  const resume = page.getByRole('button', { name: 'Resume receipt upload', exact: true });
  await expect(resume).toBeEnabled();
  expect(sends).toBe(1);
  state.replace({ ...state.trip, expenses: [{ ...state.trip.expenses[0], title: 'Someone else changed dinner' }] });
  await page.reload();
  // The trace showed the async chooser arriving between pointer input and
  // the click completing. Assert the real recovery state, not a timed sleep.
  await expect(page.getByRole('region', { name: 'Pending editor receipt photos' })).toBeVisible();
  await page.locator('.expense-open', { hasText: 'Someone else changed dinner' }).click();
  await expect(resume).toBeEnabled();
  await resume.click();
  await expect(page.locator('.editor')).toContainText('Restore its saved edits before resuming the pending photo.');
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Discard photo', exact: true }).click();
  await page.getByRole('dialog', { name: 'Discard saved draft?' }).getByRole('button', { name: 'Discard draft' }).click();
  await expect(resume).toHaveCount(0);
  expect(state.posts).toBe(0);
  expect(sends).toBe(1);
});

test('an unavailable pending-photo list is not mistaken for an empty one and can be retried', async ({ page }) => {
  const state = await fixtures(page);
  let sends = 0;
  await page.route('**/api/receipt?*', route => {
    sends++;
    return route.abort('failed');
  });
  await page.addInitScript(() => {
    const open = IDBObjectStore.prototype.openCursor;
    IDBObjectStore.prototype.openCursor = function (query, direction) {
      if (query instanceof IDBKeyRange && String(query.lower).includes('"receipt-upload"')
        && sessionStorage.getItem('synthetic-photo-list-failure') === '1') {
        throw new DOMException('Synthetic pending photo listing failure', 'InvalidStateError');
      }
      return open.call(this, query, direction);
    };
  });
  await page.goto('/expenses');
  await page.locator('.expense-open', { hasText: 'Pizza Express' }).click();
  await page.locator('.editor .receipt-capture-inputs input[type=file]').last().setInputFiles('tests/fixtures/receipts/v1/images/long-receipt.png');
  await expect(page.getByRole('button', { name: 'Resume receipt upload', exact: true })).toBeEnabled();
  expect(sends).toBe(1);
  await page.evaluate(() => sessionStorage.setItem('synthetic-photo-list-failure', '1'));
  await page.reload();
  const pending = page.getByRole('region', { name: 'Pending editor receipt photos' });
  await expect(pending).toContainText('Could not check for pending receipt photos on this device.');
  await expect(pending.getByRole('button', { name: 'Open receipt form' })).toHaveCount(0);
  await expect(pending.getByRole('button', { name: 'Discard', exact: true })).toHaveCount(0);
  await page.evaluate(() => sessionStorage.removeItem('synthetic-photo-list-failure'));
  await pending.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(pending).toContainText('A pending editor receipt photo is saved on this device.');
  await pending.getByRole('button', { name: 'Open receipt form', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Resume receipt upload', exact: true })).toBeEnabled();
  expect(state.posts).toBe(0);
  expect(sends).toBe(1);
});

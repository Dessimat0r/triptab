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

async function fixtures(page: Page, trip: Trip = baseTrip, saveGate?: Promise<void>) {
  const posted: Posted[] & { server?: { trip: Trip } } = [];
  let revision = 1;
  let account = owner;
  const server = { trip: structuredClone(trip) };
  posted.server = server;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/ledger' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Posted;
      posted.push(body);
      await saveGate;
      server.trip = body.data.trips[0];
      return route.fulfill({ json: { data: body.data, revision: ++revision }, headers: { 'X-TripTab-Account': account } });
    }
    if (path === '/api/receipt' && route.request().method() === 'POST') return route.fulfill({ json: { receiptId: 'receipt-1' } });
    const json = path === '/api/ledger' ? { data: { trips: [server.trip] }, revision }
      : path === '/api/profile' ? { id: account, displayName: 'Ana', email: 'ana@example.invalid', authMethod: 'password' }
      : path === '/api/trip-language' ? { accountId: owner, tripId: baseTrip.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : path === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: path === '/api/ledger' ? { 'X-TripTab-Account': account } : {} });
  });
  // The ledger changes under the editor: a revision bump is what the editor's refresh notices.
  return Object.assign(posted, {
    server,
    change(edit: (value: Trip) => void) { edit(server.trip); revision++; },
    changeAccount(id: string) { account = id; revision++; },
  });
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

async function storedNewExpense(page: Page, posted = fixtures(page)) {
  await posted;
  await page.addInitScript(({ key, entry }) => {
    if (sessionStorage.getItem('seeded-recovery')) return;
    sessionStorage.setItem('seeded-recovery', 'yes');
    localStorage.setItem(key, JSON.stringify({ savedAt: '2026-11-06T10:00:00.000Z', entry }));
  }, { key: `triptab:unsaved-entry:v1:${owner}:${baseTrip.id}`,
    entry: { ...saved, id: 'recoverable', title: 'Recoverable lunch',
      items: [{ ...saved.items[0], name: 'Recoverable lunch' }] } });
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

const recoveryKey = `triptab:unsaved-entry:v2:${owner}:${baseTrip.id}`;
const recoveryRecord = (page: Page, key = recoveryKey) => page.evaluate(key => localStorage.getItem(key), key);
const resumeRecovery = (page: Page) => page.locator('.unsaved-entry').getByRole('button', { name: 'Resume' });
const discardRecovery = (page: Page) => page.getByRole('dialog', { name: 'Discard unsaved changes?' });

async function twoRecoveryTabs(page: Page, posted?: ReturnType<typeof fixtures>) {
  await storedNewExpense(page, posted);
  const other = await page.context().newPage();
  await fixtures(other);
  await other.goto('/expenses');
  await expect(resumeRecovery(other)).toBeVisible();
  return other;
}

test('a stale resumed discard leaves the other tab’s newer recovery intact', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await resumeRecovery(other).click();
  await page.keyboard.press('Escape');
  await expect(discardRecovery(page)).toBeVisible();
  await name(other).fill('Newer title from tab B');
  await expect.poll(() => recoveryRecord(other)).toContain('Newer title from tab B');
  const newer = await recoveryRecord(other);
  await discardRecovery(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect(name(page)).toHaveCount(0);
  await expect(page.locator('.unsaved-entry')).toContainText('Newer title from tab B');
  expect(await recoveryRecord(other)).toBe(newer);
});

test('activating a stale Resume cannot overwrite the latest recovery', async ({ page }) => {
  // Hold the banner at the revision the person actually saw. Storage events
  // are asynchronous and the click must read through a delayed notification.
  await page.addInitScript(() => window.addEventListener('storage', event => event.stopImmediatePropagation(), true));
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(other).click();
  await name(other).fill('Latest title from tab B');
  await expect.poll(() => recoveryRecord(other)).toContain('Latest title from tab B');
  const newer = await recoveryRecord(other);
  await expect(page.locator('.unsaved-entry')).toContainText('Recoverable lunch');
  await page.clock.install();
  await resumeRecovery(page).click();
  await expect(name(page)).toBeVisible();
  await page.clock.fastForward(1000);
  expect(await recoveryRecord(other)).toBe(newer);
  await expect(name(page)).toHaveValue('Latest title from tab B');
});

async function holdRecoveryLock(page: Page) {
  await page.evaluate(key => new Promise<void>(acquired => {
    void navigator.locks.request(key, () => new Promise<void>(release => {
      Object.assign(window, { releaseRecoveryLock: release });
      acquired();
    }));
  }), recoveryKey);
  return () => page.evaluate(() => (window as Window & { releaseRecoveryLock?: () => void }).releaseRecoveryLock!());
}

const pendingRecoveryWrites = (page: Page) => page.evaluate(async key =>
  (await navigator.locks.query()).pending?.filter(lock => lock.name === key).length, recoveryKey);
const recoveryUnavailable = (page: Page) => page.getByRole('status').filter({ hasText: 'Your edits are still in this form.' });

test('competing debounced writes serialize, repeated timestamps get unique generations, and only the current owner can discard', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await resumeRecovery(other).click();
  await other.clock.setFixedTime(new Date('2026-11-06T10:00:00.000Z'));
  const legacy = await recoveryRecord(other);
  const release = await holdRecoveryLock(other);
  await name(other).fill('First queued write');
  await expect.poll(() => pendingRecoveryWrites(other)).toBe(1);
  await name(page).fill('Second queued write from stale tab');
  await expect.poll(() => pendingRecoveryWrites(other)).toBe(2);
  expect(await recoveryRecord(other)).toBe(legacy);
  await release();
  await expect.poll(() => recoveryRecord(other)).toContain('First queued write');
  await expect(recoveryUnavailable(page)).toBeVisible();
  const first = JSON.parse((await recoveryRecord(other))!);
  expect(first.entry.title).toBe('First queued write');
  expect(first.generation).toBeTruthy();
  await expect(name(page)).toHaveValue('Second queued write from stale tab');

  await name(other).fill('Next write at the same timestamp');
  await expect.poll(() => recoveryRecord(other)).toContain('Next write at the same timestamp');
  const newer = (await recoveryRecord(other))!;
  expect(JSON.parse(newer).savedAt).toBe(first.savedAt);
  expect(JSON.parse(newer).generation).not.toBe(first.generation);

  await page.keyboard.press('Escape');
  await discardRecovery(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(name(page)).toHaveValue('Second queued write from stale tab');
  expect(await recoveryRecord(other)).toBe(newer);

  await other.keyboard.press('Escape');
  await discardRecovery(other).getByRole('button', { name: 'Discard changes' }).click();
  await expect.poll(() => recoveryRecord(other)).toBeNull();

  // Even after the slot becomes vacant, the losing editor cannot reclaim it.
  const releaseEmpty = await holdRecoveryLock(other);
  await name(page).fill('Still stale after the current owner cleared');
  await expect.poll(() => pendingRecoveryWrites(other)).toBe(1);
  await releaseEmpty();
  await other.evaluate(key => navigator.locks.request(key, () => undefined), recoveryKey);
  expect(await recoveryRecord(other)).toBeNull();
  await expect(name(page)).toHaveValue('Still stale after the current owner cleared');
});

async function failRecoveryWrites(page: Page) {
  await page.evaluate(key => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (slot, value) {
      if (slot === key) throw new DOMException('Test quota refusal', 'QuotaExceededError');
      set.call(this, slot, value);
    };
    Object.assign(window, { restoreRecoveryWrites: () => { Storage.prototype.setItem = set; } });
  }, recoveryKey);
}

test('a failed unresolved-amount write can clear only the revision the editor owns', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await resumeRecovery(other).click();
  await name(other).fill('Newer recovery with a valid amount');
  await expect.poll(() => recoveryRecord(other)).toContain('Newer recovery with a valid amount');
  const newer = await recoveryRecord(other);

  await failRecoveryWrites(page);
  await quickAmount(page).fill(OVER);
  await expect(recoveryUnavailable(page)).toBeVisible();
  await invalidAndBlocked(page, quickAmount(page));
  expect(await recoveryRecord(other)).toBe(newer);

  await failRecoveryWrites(other);
  await quickAmount(other).fill(OVER);
  await expect(recoveryUnavailable(other)).toBeVisible();
  await invalidAndBlocked(other, quickAmount(other));
  await expect.poll(() => recoveryRecord(other)).toBeNull();

  await other.evaluate(() => (window as Window & { restoreRecoveryWrites?: () => void }).restoreRecoveryWrites!());
  await quickAmount(other).fill('250000');
  await expect.poll(() => recoveryRecord(other)).toContain('Newer recovery with a valid amount');
  expect(JSON.parse((await recoveryRecord(other))!).amountDrafts).toBeUndefined();
});

test('a successful save in a stale tab preserves the newer recovery record', async ({ page }) => {
  let respond!: () => void;
  const posted = await fixtures(page, baseTrip, new Promise<void>(resolve => { respond = resolve; }));
  const other = await twoRecoveryTabs(page, Promise.resolve(posted));
  await resumeRecovery(page).click();
  await resumeRecovery(other).click();
  await save(page).click();
  let newer: string | null;
  try {
    await expect.poll(() => posted.length).toBe(1);
    await name(other).fill('Newer draft while tab A saves');
    await expect.poll(() => recoveryRecord(other)).toContain('Newer draft while tab A saves');
    newer = await recoveryRecord(other);
  } finally { respond(); }
  await expect(name(page)).toHaveCount(0);
  expect(posted).toHaveLength(1);
  await page.evaluate(key => navigator.locks.request(key, () => undefined), recoveryKey);
  expect(await recoveryRecord(other)).toBe(newer);

  await page.reload();
  const surviving = page.locator('.unsaved-entry').filter({ hasText: 'Newer draft while tab A saves' });
  await expect(surviving).toContainText('The original expense is already recorded');
  await surviving.getByRole('button', { name: 'Resume as new expense' }).click();
  await expect(name(page)).toHaveValue('Newer draft while tab A saves');
  await name(page).fill('A separate expense from recovery');
  await expect.poll(() => recoveryRecord(page)).toContain('A separate expense from recovery');
  await save(page).click();
  await expect(name(page)).toHaveCount(0);
  expect(posted).toHaveLength(2);
  expect(posted.server.trip.expenses.find(entry => entry.title === 'A separate expense from recovery')?.id)
    .not.toBe('recoverable');
  await expect.poll(() => recoveryRecord(page)).toBeNull();
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await name(page).fill('Another draft after resolving the competing record');
  await expect.poll(() => recoveryRecord(page)).toContain('Another draft after resolving the competing record');
});

for (const scope of ['account', 'trip'] as const) {
  test(`queued draft work stops when the editor's ${scope} changes`, async ({ page }) => {
    const posted = await fixtures(page);
    const other = await twoRecoveryTabs(page, Promise.resolve(posted));
    await resumeRecovery(page).click();
    await expect(name(page)).toBeVisible();
    const initial = await recoveryRecord(other);
    const accountId = scope === 'account' ? 'other-owner' : owner;
    const tripId = scope === 'trip' ? 'other-holiday' : baseTrip.id;
    const otherKey = `triptab:unsaved-entry:v2:${accountId}:${tripId}`;
    const otherDraft = JSON.stringify({ ...JSON.parse(initial!), accountId, tripId, entry: { ...saved, id: 'recoverable', title: 'Other scope draft' } });
    await other.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: otherKey, value: otherDraft });
    const release = await holdRecoveryLock(other);
    await quickAmount(page).fill(OVER);
    await expect.poll(() => pendingRecoveryWrites(other)).toBe(1);

    if (scope === 'account') {
      posted.changeAccount(accountId);
      await refreshNow(page);
      await expect(page.locator('.unsaved-entry')).toContainText('Other scope draft');
    } else {
      posted.change(trip => { trip.id = tripId; trip.name = 'Another holiday'; });
      await refreshNow(page);
      await expect(page.getByRole('button', { name: 'Close unavailable form' })).toBeVisible();
    }
    await release();
    await other.evaluate(key => navigator.locks.request(key, () => undefined), recoveryKey);
    expect(await recoveryRecord(other)).toBe(initial);
    expect(await recoveryRecord(other, otherKey)).toBe(otherDraft);
  });
}

test('when the browser cannot lock recovery, a legacy record remains readable and intact', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  const banner = await storedNewExpense(page);
  const legacy = `triptab:unsaved-entry:v1:${owner}:${baseTrip.id}`;
  const original = await recoveryRecord(page, legacy);
  await expect(banner).toContainText('requires Web Locks');
  await expect(banner.getByRole('button', { name: 'Discard' })).toBeDisabled();
  await banner.getByRole('button', { name: 'Resume' }).click();
  await quickAmount(page).fill(OVER);
  await expect(recoveryUnavailable(page)).toBeVisible();
  await invalidAndBlocked(page, quickAmount(page));
  await page.reload();
  await resumeRecovery(page).click();
  await invalidAndBlocked(page, quickAmount(page));
  await page.keyboard.press('Escape');
  await discardRecovery(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect(banner).toBeVisible();
  expect(await recoveryRecord(page, legacy)).toBe(original);
  expect(await recoveryRecord(page)).toBeNull();
});

test('confirming a stale banner discard leaves the current generation available', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(other).click();
  await expect(name(other)).toBeVisible();
  await expect.poll(() => recoveryRecord(other)).toContain('Recoverable lunch');
  const banner = page.locator('.unsaved-entry');
  await banner.getByRole('button', { name: 'Discard', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Discard saved draft?' });
  await expect(dialog).toBeVisible();
  await name(other).fill('Updated after the banner confirmation opened');
  await expect.poll(() => recoveryRecord(other)).toContain('Updated after the banner confirmation opened');
  const newer = await recoveryRecord(other);

  await dialog.getByRole('button', { name: 'Discard draft' }).click();
  await expect(banner).toContainText('Updated after the banner confirmation opened');
  await page.evaluate(key => navigator.locks.request(key, () => undefined), recoveryKey);
  expect(await recoveryRecord(other)).toBe(newer);
});

test('a write finishing during a delayed save does not obstruct the next draft after reload', async ({ page }) => {
  let respond!: () => void;
  const posted = await fixtures(page, baseTrip, new Promise<void>(resolve => { respond = resolve; }));
  try {
    await newExpense(page);
    await quickAmount(page).fill('250000');
    await expect.poll(() => recoveryRecord(page)).toContain('Beach hotel');
    const observer = await page.context().newPage();
    await fixtures(observer);
    await observer.goto('/expenses');
    const release = await holdRecoveryLock(observer);
    await name(page).fill('Booked during pending recovery');
    await expect.poll(() => pendingRecoveryWrites(observer)).toBe(1);
    await save(page).click();
    await expect.poll(() => posted.length).toBe(1);
    await release();
    await expect.poll(() => recoveryRecord(page)).toContain('Booked during pending recovery');
  } finally { respond(); }
  await expect(name(page)).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await name(page).fill('Next expense after reload');
  await quickAmount(page).fill('300000');
  await expect.poll(() => recoveryRecord(page)).toContain('Next expense after reload');
});

test('a queued recovery write cannot recreate the draft after a successful save', async ({ page }) => {
  const posted = await fixtures(page);
  const other = await twoRecoveryTabs(page, Promise.resolve(posted));
  await resumeRecovery(page).click();
  await expect(name(page)).toBeVisible();
  const release = await holdRecoveryLock(other);
  try {
    await name(page).fill('Saved before the waiter obtains the lock');
    await expect.poll(() => pendingRecoveryWrites(other)).toBe(1);
    await save(page).click();
    await expect(name(page)).toHaveCount(0);
    expect(posted).toHaveLength(1);
  } finally { await release(); }
  await expect.poll(() => recoveryRecord(other)).toBeNull();
  await page.reload();
  await expect(page.locator('.unsaved-entry')).toHaveCount(0);
});

test('a real lock holder cannot make a pending ₫1,500,000 amount recover as ₫250,000 after refresh', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await expect(quickAmount(page)).toHaveValue('250000.00');
  const release = await holdRecoveryLock(other);
  try {
    await quickAmount(page).fill(OVER);
    await invalidAndBlocked(page, quickAmount(page));
    await expect.poll(() => pendingRecoveryWrites(other)).toBe(1);
    await page.reload();
    await resumeRecovery(page).click();
    await expect(quickAmount(page)).toHaveValue(OVER);
    await invalidAndBlocked(page, quickAmount(page));
    await page.goto('/balances');
    await resumeRecovery(page).click();
    await invalidAndBlocked(page, quickAmount(page));
  } finally { await release(); }
});

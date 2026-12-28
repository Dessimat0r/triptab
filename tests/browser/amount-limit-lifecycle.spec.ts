import { expect, test, type Page } from '@playwright/test';
import { sharedRecoveryRecord } from './manual-recovery-storage';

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
  let failNextSave = false;
  const server = { trip: structuredClone(trip) };
  posted.server = server;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/ledger' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Posted;
      posted.push(body);
      if (failNextSave) {
        failNextSave = false;
        return route.fulfill({ status: 503, json: { error: 'Test save refusal' } });
      }
      await saveGate;
      server.trip = body.data.trips[0];
      return route.fulfill({ json: { data: body.data, revision: ++revision }, headers: { 'X-TripTab-Account': account } });
    }
    if (path === '/api/receipt' && route.request().method() === 'PUT') return route.fulfill({ json: { receiptId: '11111111-1111-4111-8111-111111111111' } });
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
    refuseNextSave() { failNextSave = true; },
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
  await expect(page.locator('.editor input[type=file]').first()).toBeDisabled();
  await expect(page.locator('.editor').getByText('Finish incomplete amounts or apply or cancel the adjustment before attaching a receipt photo.',{exact:true}).first()).toBeVisible();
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
const recoveryRecord = (page: Page) => sharedRecoveryRecord(page, recoveryKey);
const legacyRecord = (page: Page, key: string) => page.evaluate(key => localStorage.getItem(key), key);
const verifyRecovery = async (page: Page) => {
  await page.getByLabel('Enter the total from your records', { exact: false }).fill(await quickAmount(page).inputValue());
};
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

test('an exact legacy adoption keeps another tab’s Resume control and focus intact', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  const banner = other.locator('.unsaved-entry');
  await expect(banner).toHaveAttribute('data-recovery-source', 'legacy');
  const resume = resumeRecovery(other);
  await resume.focus();
  const original = await resume.elementHandle();
  expect(original).not.toBeNull();
  const before = await resume.boundingBox();
  await resumeRecovery(page).click();
  await expect(quickAmount(page)).toHaveValue('250000');
  await expect(banner).toHaveAttribute('data-recovery-source', 'shared');
  expect(await original!.evaluate(element => element.isConnected && element === document.activeElement)).toBe(true);
  await expect(resume).toBeFocused();
  const after = await resume.boundingBox();
  expect(after).toEqual(before);
  await resume.press('Enter');
  await expect(quickAmount(other)).toHaveValue('250000');
  await expect(save(other)).toBeDisabled();
});

test('a stale resumed discard leaves the other tab’s newer recovery intact', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await resumeRecovery(other).click();
  await name(page).press('Escape');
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
  await page.addInitScript(() => {
    window.addEventListener('storage', event => event.stopImmediatePropagation(), true);
    const listen = EventTarget.prototype.addEventListener;
    Object.defineProperty(BroadcastChannel.prototype, 'addEventListener', {
      value(this: BroadcastChannel, ...args: Parameters<EventTarget['addEventListener']>) {
        if (this.name !== 'triptab-manual-recovery') listen.apply(this, args);
      },
    });
  });
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(other).click();
  await name(other).fill('Latest title from tab B');
  await expect.poll(() => recoveryRecord(other)).toContain('Latest title from tab B');
  const newer = await recoveryRecord(other);
  await expect(page.locator('.unsaved-entry')).toContainText('Recoverable lunch');
  await resumeRecovery(page).click();
  await expect(name(page)).toBeVisible();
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
  test.slow();
  await page.context().addInitScript(key => {
    const get = IDBObjectStore.prototype.get, put = IDBObjectStore.prototype.put;
    const operations: [string, string | null, string | null][] = [];
    Object.assign(window, { recoveryOperations: operations });
    IDBObjectStore.prototype.get = function (slot) {
      const request = get.call(this, slot);
      if (this.transaction.db.name === 'triptab-manual-recovery' && slot === key && this.transaction.mode === 'readwrite') {
        request.addEventListener('success', () => {
          operations.push(['read', request.result?.record?.generation ?? null, request.result?.record?.entry.title ?? null]);
        });
      }
      return request;
    };
    IDBObjectStore.prototype.put = function (value, slot) {
      const request = put.call(this, value, slot);
      if (this.transaction.db.name === 'triptab-manual-recovery' && slot === key) {
        this.transaction.addEventListener('complete', () => {
          operations.push(['commit', value.record?.generation ?? null, value.record?.entry.title ?? null]);
        });
      }
      return request;
    };
  }, recoveryKey);
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await resumeRecovery(other).click();
  await expect(name(page)).toBeVisible();
  await expect(name(other)).toBeVisible();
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
  await other.evaluate(key => navigator.locks.request(key, () => undefined), recoveryKey);
  const operations = (tab: Page) => tab.evaluate(() => (window as Window & {
    recoveryOperations?: [string, string | null, string | null][];
  }).recoveryOperations ?? []);
  const winnerTrace = await operations(other);
  const loserTrace = await operations(page);
  await test.info().attach('native recovery transaction operations', {
    body: JSON.stringify({ browser: test.info().project.name, winner: winnerTrace, loser: loserTrace }, null, 2),
    contentType: 'application/json',
  });
  if (process.env.TRIPTAB_TRACE_RECOVERY) console.log(JSON.stringify({ winner: winnerTrace, loser: loserTrace }));
  expect(winnerTrace.slice(-2)).toEqual([
    ['read', JSON.parse(legacy!).generation, 'Recoverable lunch'],
    ['commit', expect.any(String), 'First queued write'],
  ]);
  expect(loserTrace.at(-1)).toEqual(['read', winnerTrace.at(-1)?.[1], 'First queued write']);
  expect(loserTrace).not.toContainEqual(['commit', expect.any(String), 'Second queued write from stale tab']);
  await expect(recoveryUnavailable(page)).toBeVisible();
  const first = JSON.parse((await recoveryRecord(other))!);
  expect(first.entry.title).toBe('First queued write');
  expect(first.generation).toBeTruthy();
  await expect(name(page)).toHaveValue('Second queued write from stale tab');

  const observer = await page.context().newPage();
  await fixtures(observer);
  await observer.goto('/expenses');
  await observer.reload();
  await expect(observer.locator('.unsaved-entry')).toContainText('First queued write');
  expect(JSON.parse((await recoveryRecord(observer))!).generation).toBe(first.generation);
  await observer.close();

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

async function failRecoveryTransaction(page: Page, mutation: 'publish' | 'discard' | 'fingerprint') {
  await page.evaluate(({ key, mutation }) => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, slot) {
      const request = put.call(this, value, slot);
      if (this.transaction.db.name === 'triptab-manual-recovery' && slot === key
        && (mutation === 'publish' ? value.record?.publication : mutation === 'discard' ? !value.record : value.dismissed.length)) {
        // Abort a real native transaction after its write request succeeds.
        request.addEventListener('success', () => this.transaction.abort(), { once: true });
      }
      return request;
    };
    Object.assign(window, { restoreRecoveryWrites: () => { IDBObjectStore.prototype.put = put; } });
  }, { key: recoveryKey, mutation });
}

test('failed unresolved publication leaves the earlier committed copy requiring verification in other tabs', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await expect(name(page)).toBeVisible();
  const original = await recoveryRecord(page);
  await failRecoveryTransaction(page, 'publish');
  await quickAmount(page).fill(OVER);
  await expect(recoveryUnavailable(page)).toContainText('This tab kept a recovery copy');
  await invalidAndBlocked(page, quickAmount(page));
  expect(await recoveryRecord(other)).toBe(original);
  await resumeRecovery(other).click();
  await expect(quickAmount(other)).toHaveValue('250000');
  await expect(save(other)).toBeDisabled();

  await page.evaluate(() => (window as Window & { restoreRecoveryWrites?: () => void }).restoreRecoveryWrites!());
  await quickAmount(page).fill('260000');
  await expect.poll(() => recoveryRecord(page)).toContain('26000000');
  await page.reload();
  await resumeRecovery(page).click();
  await expect(quickAmount(page)).toHaveValue('260000');
  await expect(save(page)).toBeDisabled();
});

test('a successful save in a stale tab preserves the newer recovery record', async ({ page }) => {
  let respond!: () => void;
  const posted = await fixtures(page, baseTrip, new Promise<void>(resolve => { respond = resolve; }));
  const other = await twoRecoveryTabs(page, Promise.resolve(posted));
  await resumeRecovery(page).click();
  await resumeRecovery(other).click();
  await verifyRecovery(page);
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
  await verifyRecovery(page);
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
    expect(await legacyRecord(other, otherKey)).toBe(otherDraft);
  });
}

test('when the browser cannot lock recovery, a legacy record remains readable and intact', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  const banner = await storedNewExpense(page);
  const legacy = `triptab:unsaved-entry:v1:${owner}:${baseTrip.id}`;
  const original = await legacyRecord(page, legacy);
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
  expect(await legacyRecord(page, legacy)).toBe(original);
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
  expect(await recoveryRecord(page)).toBeNull();
  await page.reload();
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await name(page).fill('Next expense after reload');
  await quickAmount(page).fill('300000');
  await expect.poll(() => recoveryRecord(page)).toContain('Next expense after reload');
});

test('an interrupted confirmed cleanup releases its exact saved generation for the next draft after reload',async({page})=>{
  const posted=await fixtures(page);
  await newExpense(page);await quickAmount(page).fill('250000');
  // Wait for the corrected, fully parsed checkpoint to reach IndexedDB.
  // A surviving earlier unresolved amount must not be treated as an
  // acknowledgement of the later, different server expense.
  await expect.poll(async()=>{
    const raw=await recoveryRecord(page);
    if(!raw)return null;
    const record=JSON.parse(raw);
    return [record.entry.title,record.entry.items[0].amount,record.amountDrafts];
  }).toEqual(['Beach hotel',25000000,{}]);
  await failRecoveryTransaction(page,'discard');
  await save(page).click();await expect(name(page)).toHaveCount(0);
  expect(posted).toHaveLength(1);expect(await recoveryRecord(page)).toContain('Beach hotel');
  // The native storage failure is gone after reopening. The next draft
  // can claim the slot only after rereading the exact saved expense.
  await page.reload();
  await page.getByRole('button',{name:'Add expense',exact:true}).click();
  let freshReads=0;page.on('request',request=>{if(request.method()==='GET'&&new URL(request.url()).pathname==='/api/ledger')freshReads++;});
  await name(page).fill('Next expense after failed cleanup');await quickAmount(page).fill('300000');
  await expect.poll(()=>recoveryRecord(page)).toContain('Next expense after failed cleanup');
  expect(freshReads).toBeGreaterThan(0);expect(posted).toHaveLength(1);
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
    await verifyRecovery(page);
    await save(page).click();
    await expect(name(page)).toHaveCount(0);
    expect(posted).toHaveLength(1);
  } finally { await release(); }
  await expect.poll(() => recoveryRecord(other)).toBeNull();
  await page.reload();
  await expect(page.locator('.unsaved-entry')).toHaveCount(0);
});

test('a real lock holder cannot make a pending ₫1,500,000 amount recover as ₫250,000 after refresh', async ({ page }) => {
  test.slow();
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await expect(quickAmount(page)).toHaveValue('250000');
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

const tabCheckpointKey = `triptab:unsaved-entry:checkpoint:${owner}:${baseTrip.id}`;
const checkpoint = (page: Page) => page.evaluate(key => sessionStorage.getItem(key), tabCheckpointKey);
const tabDraft = (page: Page) => page.locator('.unsaved-entry').filter({ hasText: 'Recovery from this tab' });
const confirmDiscard = (page: Page) => page.getByRole('dialog', { name: 'Discard saved draft?' })
  .getByRole('button', { name: 'Discard draft' }).click();

for (const refusal of ['genuine quota', 'injected write', 'injected write and removal'] as const) {
  test(`${refusal}: refused checkpoint cannot silently restore ₫300,000 as current`, async ({ page }) => {
    if (refusal === 'genuine quota') test.slow();
    const other = await twoRecoveryTabs(page);
    await resumeRecovery(page).click();
    await expect(quickAmount(page)).toHaveValue('250000');
    const release = await holdRecoveryLock(other);
    try {
      await quickAmount(page).fill(OVER);
      await expect.poll(() => pendingRecoveryWrites(other)).toBe(1);
      await quickAmount(page).fill('300000');
      expect(JSON.parse((await checkpoint(page))!).entry.items[0].amount).toBe(30000000);
      const exhausted = await page.evaluate(({ refusal, key }) => {
        if (refusal !== 'genuine quota') {
          const set = Storage.prototype.setItem, remove = Storage.prototype.removeItem;
          Storage.prototype.setItem = function (slot, value) {
            if (this === sessionStorage && slot === key) throw new DOMException('Checkpoint refused', 'QuotaExceededError');
            set.call(this, slot, value);
          };
          Storage.prototype.removeItem = function (slot) {
            if (this === sessionStorage && slot === key && refusal === 'injected write and removal') throw new Error('Removal refused');
            remove.call(this, slot);
          };
          return false;
        }
        let nativeRefusal = false;
        for (let size = 524288; size >= 1; size /= 2) {
          const key = `quota-${size}`;
          let fill = '';
          for (;;) {
            try { sessionStorage.setItem(key, fill + 'x'.repeat(size)); fill += 'x'.repeat(size); }
            catch (error) {
              if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error;
              nativeRefusal = true;
              break;
            }
          }
        }
        return nativeRefusal;
      }, { refusal, key: tabCheckpointKey });
      if (refusal === 'genuine quota') expect(exhausted).toBe(true);
      await quickAmount(page).fill('1600000');
      await expect(recoveryUnavailable(page)).toContainText('This tab could not store your latest changes');
      await expect(quickAmount(page)).toHaveValue('1600000');
      await expect(save(page)).toBeDisabled();
      // Earlier recovery is deliberate, not silent data loss on quota refusal.
      expect(await checkpoint(page)).toContain('30000000');
      await page.reload();
    } finally { await release(); }
    await resumeRecovery(page).click();
    await expect(quickAmount(page)).toHaveValue('300000');
    await expect(save(page)).toBeDisabled();
    await expect(page.getByText('Recovery may contain earlier amounts.', { exact: false })).toBeVisible();
    const total = page.getByLabel('Enter the total from your records', { exact: false });
    await total.fill('1600000');
    await total.press('Enter');
    await expect(page.getByText('The totals differ.', { exact: false })).toBeVisible();
    await expect(save(page)).toBeDisabled();
    await verifyRecovery(page);
    await expect(save(page)).toBeEnabled();
  });
}

test('discard of a tab checkpoint removes its matching shared predecessor', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await expect(quickAmount(page)).toHaveValue('250000');
  const release = await holdRecoveryLock(other);
  try {
    await quickAmount(page).fill(OVER);
    await expect.poll(() => pendingRecoveryWrites(other)).toBe(1);
    await page.reload();
    await expect(tabDraft(page)).toBeVisible();
    await expect(page.locator('.unsaved-entry')).toHaveCount(1);
  } finally { await release(); }
  await tabDraft(page).getByRole('button', { name: 'Discard', exact: true }).click();
  await confirmDiscard(page);
  await expect.poll(() => recoveryRecord(other)).toBeNull();
  await expect.poll(() => checkpoint(page)).toBeNull();
  await page.reload();
  await expect(page.locator('.unsaved-entry')).toHaveCount(0);
  await expect(other.locator('.unsaved-entry')).toHaveCount(0);
});

for (const discard of ['tab', 'shared'] as const) {
  test(`₫310,000 tab checkpoint and ₫450,000 shared competitor remain separate when discarding the ${discard} copy`, async ({ page }) => {
    const other = await twoRecoveryTabs(page);
    await resumeRecovery(page).click();
    await resumeRecovery(other).click();
    await expect(quickAmount(page)).toHaveValue('250000');
    await expect(quickAmount(other)).toHaveValue('250000');
    const release = await holdRecoveryLock(other);
    try {
      await quickAmount(page).fill(OVER);
      await quickAmount(page).fill('310000');
      await page.reload();
      await expect(tabDraft(page)).toBeVisible();
    } finally { await release(); }
    await name(other).fill('Separate lunch edits');
    await quickAmount(other).fill('450000');
    await expect.poll(() => recoveryRecord(other)).toContain('45000000');
    const otherCopy = await recoveryRecord(other);
    const separate = page.locator('.unsaved-entry').filter({ hasText: 'Separate lunch edits' });
    await expect(separate).toContainText('Separate recovery from another editor');
    await expect(tabDraft(page)).toBeVisible();
    if (discard === 'tab') {
      await tabDraft(page).getByRole('button', { name: 'Discard', exact: true }).click();
      await confirmDiscard(page);
      await expect(page.getByText('Any shared draft from another editor is kept separately.', { exact: false })).toBeVisible();
      expect(await recoveryRecord(other)).toBe(otherCopy);
      await expect(tabDraft(page)).toHaveCount(0);
      await separate.getByRole('button', { name: 'Resume' }).click();
      await expect(quickAmount(page)).toHaveValue('450000');
    } else {
      await other.keyboard.press('Escape');
      await discardRecovery(other).getByRole('button', { name: 'Discard changes' }).click();
      await expect(separate).toHaveCount(0);
      await page.reload();
      await tabDraft(page).getByRole('button', { name: 'Resume' }).click();
      await expect(quickAmount(page)).toHaveValue('310000');
      await quickAmount(page).fill('320000');
      await expect(recoveryUnavailable(page)).toContainText('The shared recovery changed');
      expect(await recoveryRecord(other)).toBeNull();
    }
    await expect(save(page)).toBeDisabled();
  });
}

test('failed transactional discard reports the surviving record and blocks unverified recovery in another tab', async ({ page }) => {
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await expect(name(page)).toBeVisible();
  await failRecoveryTransaction(page, 'discard');
  await page.keyboard.press('Escape');
  await discardRecovery(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByText('Recovery could not remove this draft.', { exact: false })).toBeVisible();
  await other.reload();
  await resumeRecovery(other).click();
  await expect(quickAmount(other)).toHaveValue('250000');
  await expect(save(other)).toBeDisabled();
});

test('legacy fingerprint refusal leaves the source readable and reports the failed dismissal', async ({ page }) => {
  const banner = await storedNewExpense(page);
  await failRecoveryTransaction(page, 'fingerprint');
  const original = await legacyRecord(page, `triptab:unsaved-entry:v1:${owner}:${baseTrip.id}`);
  await banner.getByRole('button', { name: 'Discard', exact: true }).click();
  await confirmDiscard(page);
  await expect(page.getByText('Recovery could not remove this draft.', { exact: false })).toBeVisible();
  await page.reload();
  await expect(banner).toBeVisible();
  expect(await legacyRecord(page, `triptab:unsaved-entry:v1:${owner}:${baseTrip.id}`)).toBe(original);
});

test('resuming a draft never redirects an already focused amount field to its title', async ({ page }) => {
  const posted = await fixtures(page);
  const banner = await storedNewExpense(page, Promise.resolve(posted));
  // A mutation observer focuses the newly mounted amount immediately, modelling
  // a quick user click while the modal's passive initialization is pending.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const amount = document.querySelector<HTMLInputElement>('.editor input[aria-label="Amount"]');
      if (!amount) return;
      observer.disconnect();
      amount.focus();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await banner.getByRole('button', { name: 'Resume' }).click();
  await expect(quickAmount(page)).toBeFocused();
  // Wait for the actual next paint, then type using keyboard focus rather than
  // refocusing the locator. Initialization must not have moved the focus.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(quickAmount(page)).toBeFocused();
  await expect(name(page)).toHaveValue('Recoverable lunch');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('420000');
  await expect(quickAmount(page)).toHaveValue('420000');
  await expect(name(page)).toHaveValue('Recoverable lunch');
  await expect.poll(() => recoveryRecord(page)).toContain('42000000');
  expect(posted).toHaveLength(0);
});

test('an unconfirmed expense save keeps the editor and recovery before a successful retry', async ({ page }) => {
  const posted = await fixtures(page);
  const banner = await storedNewExpense(page, Promise.resolve(posted));
  await banner.getByRole('button', { name: 'Resume' }).click();
  await quickAmount(page).fill('420000');
  await expect.poll(() => recoveryRecord(page)).toContain('42000000');
  const record = await recoveryRecord(page);
  await verifyRecovery(page);
  posted.refuseNextSave();
  await save(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t confirm whether this saved. Your edits are still here.' })).toBeVisible();
  expect(posted).toHaveLength(1);
  expect(await recoveryRecord(page)).toBe(record);
  await expect(quickAmount(page)).toHaveValue('420000');
  await save(page).click();
  await expect(name(page)).toHaveCount(0);
  await expect.poll(() => recoveryRecord(page)).toBeNull();
  await page.reload();
  await expect(banner).toHaveCount(0);
  expect(posted).toHaveLength(2);
});

test('discard reports a tab copy that session storage refuses to remove', async ({ page }) => {
  test.slow();
  const other = await twoRecoveryTabs(page);
  await resumeRecovery(page).click();
  await expect(quickAmount(page)).toHaveValue('250000');
  const release = await holdRecoveryLock(other);
  try {
    await quickAmount(page).fill(OVER);
    await expect.poll(() => pendingRecoveryWrites(other)).toBe(1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(tabDraft(page)).toBeVisible();
  } finally { await release(); }
  await page.evaluate(key => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (slot) {
      if (this === sessionStorage && slot === key) throw new Error('Tab checkpoint removal refused');
      remove.call(this, slot);
    };
  }, tabCheckpointKey);
  await tabDraft(page).getByRole('button', { name: 'Discard', exact: true }).click();
  await confirmDiscard(page);
  await expect(page.getByText('Recovery could not remove this tab’s copy.', { exact: false })).toBeVisible();
  await expect.poll(() => recoveryRecord(other)).toBeNull();
  await expect(tabDraft(page)).toBeVisible();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await resumeRecovery(page).click();
  await invalidAndBlocked(page, quickAmount(page));
});

test('review requires the exact receipt total and each recovered line, including collapsed items', async ({ page }) => {
  const posted = await fixtures(page);
  const entry = { ...saved, id: 'multiple', title: 'Dinner', tax: 500000,
    items: Array.from({ length: 14 }, (_, i) => ({ ...saved.items[0], id: 'course-' + i, name: 'Course ' + (i + 1), amount: 1300000 })) };
  await page.addInitScript(({ key, entry }) => {
    localStorage.setItem(key, JSON.stringify({ savedAt: new Date().toISOString(), entry }));
  }, { key: recoveryKey.replace(':v2:', ':v1:'), entry });
  await page.goto('/expenses');
  await resumeRecovery(page).click();
  const total = page.getByLabel('Enter the total from your records', { exact: false });
  const checks = page.locator('.recovery-review').getByRole('checkbox');
  await expect(checks).toHaveCount(15);
  await expect(checks.nth(7)).toHaveAccessibleName(/Course 8.*13,000/);
  await total.fill('187000');
  await expect(save(page)).toBeDisabled();
  for (const box of await checks.all()) await box.check();
  await expect(save(page)).toBeEnabled();
  await total.fill('187001');
  await total.press('Enter');
  await expect(save(page)).toBeDisabled();
  expect(posted).toHaveLength(0);
  await total.fill('187000');
  await page.getByRole('textbox', { name: 'tax', exact: true }).fill('6000');
  await expect(total).toHaveValue('');
  await expect(checks.nth(7)).not.toBeChecked();
  await expect(save(page)).toBeDisabled();
});

test('editing and saving the shared choice preserves a separate unpublished tab draft', async ({ page }) => {
  const posted = await fixtures(page);
  const other = await twoRecoveryTabs(page, Promise.resolve(posted));
  await resumeRecovery(page).click();
  await expect(quickAmount(page)).toHaveValue('250000');
  const release = await holdRecoveryLock(other);
  try {
    await quickAmount(page).fill(OVER);
    await expect.poll(() => pendingRecoveryWrites(other)).toBe(1);
    await page.reload();
  } finally { await release(); }
  const original = await checkpoint(page);
  expect(original).toContain(OVER);
  await resumeRecovery(other).click();
  await name(other).fill('Separate lunch');
  await quickAmount(other).fill('450000');
  await expect.poll(() => recoveryRecord(page)).toContain('45000000');
  await page.reload();
  const separate = page.locator('.unsaved-entry').filter({ hasText: 'Separate recovery from another editor' });
  await separate.getByRole('button', { name: 'Resume' }).click();
  await name(page).fill('Updated lunch');
  await expect.poll(() => recoveryRecord(page)).toContain('Updated lunch');
  expect(await checkpoint(page)).toBe(original);
  await page.reload();
  await expect(tabDraft(page)).toBeVisible();
  await separate.getByRole('button', { name: 'Resume' }).click();
  await verifyRecovery(page);
  await save(page).click();
  await expect.poll(() => posted.length).toBe(1);
  await expect.poll(() => recoveryRecord(page)).toBeNull();
  expect(await checkpoint(page)).toBe(original);
  await tabDraft(page).getByRole('button', { name: 'Resume as new expense' }).click();
  await invalidAndBlocked(page, quickAmount(page));
});

test('v2 migration commits before an untouched Resume and resists older writes and removal', async ({ page }) => {
  await fixtures(page);
  await page.addInitScript(({ key, value }) => {
    if (sessionStorage.getItem('seed-v2')) return;
    sessionStorage.setItem('seed-v2', '1');
    localStorage.setItem(key, JSON.stringify(value));
  }, { key: recoveryKey, value: { generation: 'start', accountId: owner, tripId: baseTrip.id,
    entry: { ...saved, id: 'recovered', title: 'V2 lunch' }, savedAt: new Date().toISOString() } });
  await page.goto('/expenses');
  await resumeRecovery(page).click();
  await expect(name(page)).toHaveValue('V2 lunch');
  const copy = await recoveryRecord(page);
  expect(copy).toContain('V2 lunch');
  await page.evaluate(key => {
    const old = JSON.parse(localStorage.getItem(key)!);
    old.entry.title = 'Replaced';
    localStorage.setItem(key, JSON.stringify({ ...old, generation: 'later' }));
  }, recoveryKey);
  await page.reload();
  await expect(page.locator('.unsaved-entry')).toContainText('V2 lunch');
  await page.evaluate(key => localStorage.removeItem(key), recoveryKey);
  await page.reload();
  await expect(page.locator('.unsaved-entry')).toContainText('V2 lunch');
  expect(await recoveryRecord(page)).toBe(copy);
});

async function attachReceipt(page: Page) {
  await page.locator('input[type=file]').first().setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') });
}

test('failed receipt attachment cannot bypass recovered amount review', async ({ page }) => {
  const banner = await storedNewExpense(page);
  await banner.getByRole('button', { name: 'Resume' }).click();
  await page.route('**/api/receipt?*', route => route.fulfill({ status: 503, json: { error: 'Receipt upload unavailable' } }));
  await attachReceipt(page);
  await expect(page.locator('.editor').getByRole('alert').filter({ hasText: 'Receipt upload unavailable' })).toBeVisible();
  await expect(save(page)).toBeDisabled();
  // The failed photo remains recoverable, so discard it explicitly before
  // re-verifying the original financial form.
  await page.getByRole('button',{name:'Discard photo',exact:true}).click();
  await page.getByRole('dialog',{name:'Discard saved draft?'}).getByRole('button',{name:'Discard draft',exact:true}).click();
  await expect(page.getByRole('button',{name:'Discard photo',exact:true})).toHaveCount(0);
  await verifyRecovery(page);
  await expect(save(page)).toBeEnabled();
});

test('saved-expense storage failure preserves the earlier owned draft and warns that current input is not durable', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.locator('.expense-open').first().click();
  await name(page).fill('Villa (earlier durable edit)');
  const key = 'triptab:expense-edit:v1:lifecycle-owner:lifecycle-trip:saved';
  const read = () => page.evaluate(key => localStorage.getItem(key), key);
  await expect.poll(read).toContain('Villa (earlier durable edit)');
  const earlier = await read();
  await page.evaluate(key => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (slot, value) {
      if (this === localStorage && slot === key) throw new DOMException('Saved edit refused', 'QuotaExceededError');
      set.call(this, slot, value);
    };
  }, key);
  await quickAmount(page).fill(OVER);
  await expect(page.getByText('Local recovery could not store your latest changes.', { exact: false })).toBeVisible();
  await invalidAndBlocked(page, quickAmount(page));
  expect(await read()).toBe(earlier);
  expect([...posted]).toEqual([]);
  page.once('dialog', dialog => void dialog.accept());
  await page.reload();
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume' }).click();
  await expect(name(page)).toHaveValue('Villa (earlier durable edit)');
  await expect(page.locator('.recovery-review')).toBeVisible();
  await expect(save(page)).toBeDisabled();
  expect([...posted]).toEqual([]);
});

for (const origin of ['new', 'existing'] as const) {
  test(`unfinished FX text survives interruption in a ${origin} manual expense`, async ({ page }) => {
    const posted = await fixtures(page);
    await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
    if (origin === 'new') await page.getByRole('button', { name: 'Add expense', exact: true }).click();
    else await page.locator('.expense-open').first().click();
    await name(page).fill('Foreign manual expense');
    await quickAmount(page).fill('20');
    await page.getByRole('combobox', { name: 'Currency', exact: true }).selectOption('EUR');
    const manual = page.getByRole('textbox', { name: /1 EUR in VND/ });
    if (!await manual.isVisible()) await page.locator('.manual-rate summary').click();
    await manual.fill('0,');
    await expect(manual).toHaveValue('0,');
    await expect(manual).toHaveAttribute('aria-invalid', 'true');
    await expect(save(page)).toBeDisabled();
    const read = origin === 'new' ? () => recoveryRecord(page) : () => page.evaluate(() => localStorage.getItem('triptab:expense-edit:v1:lifecycle-owner:lifecycle-trip:saved'));
    await expect.poll(read).toContain('"fx":"0,"');
    page.once('dialog', dialog => void dialog.accept());
    await page.reload();
    await (origin === 'new' ? resumeRecovery(page) : page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume' })).click();
    await expect(manual).toHaveValue('0,');
    await expect(manual).toHaveAttribute('aria-invalid', 'true');
    await expect(save(page)).toBeDisabled();
    await manual.fill('24500');
    await expect(manual).toHaveAttribute('aria-invalid', 'false');
    await expect(page.locator('.rate-result')).toContainText('Manual rate');
    await expect(page.locator('.recovery-review')).toBeVisible();
    await expect(save(page)).toBeDisabled();
    expect([...posted]).toEqual([]);
  });
}

for (const origin of ['new', 'existing'] as const) {
  test(`unsubmitted adjustment form survives interruption in a ${origin} manual expense`, async ({ page }) => {
    const posted = await fixtures(page);
    await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
    if (origin === 'new') {
      await page.getByRole('button', { name: 'Add expense', exact: true }).click();
      await name(page).fill('Manual lunch');
      await quickAmount(page).fill('250000');
    } else await page.locator('.expense-open').first().click();
    const section = page.locator('.adjustment-list');
    if (!await section.isVisible()) await page.getByRole('button', { name: 'Tip, tax or discount' }).click();
    await section.getByRole('button', { name: 'Add charge', exact: true }).click();
    const form = section.locator('.adjustment-form');
    const label = form.getByRole('textbox', { name: 'Label (optional)' });
    const amount = form.getByRole('textbox', { name: 'Charge amount' });
    await label.fill('Unfinished service charge');
    await form.getByRole('radio', { name: 'Whole receipt' }).check();
    await amount.fill('1000001');
    await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    const read = origin === 'new' ? () => recoveryRecord(page) : () => page.evaluate(() => localStorage.getItem('triptab:expense-edit:v1:lifecycle-owner:lifecycle-trip:saved'));
    await expect.poll(read).toContain('"adjustmentForm"');
    await expect.poll(read).toContain('"amountText":"1000001"');
    page.once('dialog', dialog => void dialog.accept());
    await page.reload();
    await (origin === 'new' ? resumeRecovery(page) : page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume' })).click();
    await expect(label).toHaveValue('Unfinished service charge');
    await expect(amount).toHaveValue('1000001');
    await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    await expect(section.locator('[data-adjustment-id]')).toHaveCount(0);
    await expect(save(page)).toBeDisabled();
    await expect(page.locator('.recovery-review')).toBeVisible();
    await form.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(form).toHaveCount(0);
    if (origin === 'new') {
      await expect.poll(async () => (await read()) ?? '').not.toContain('"adjustmentForm"');
      await expect(name(page)).toHaveValue('Manual lunch');
      await expect(quickAmount(page)).toHaveValue('250000');
    } else await expect.poll(read).toBeNull();
    expect([...posted]).toEqual([]);
  });
}

test('a successful sign-out in another tab fences queued and new manual recovery publications', async ({ page }) => {
  const posted = await fixtures(page);
  await newExpense(page);
  await quickAmount(page).fill('250000');
  await expect.poll(async()=>{
    const raw=await recoveryRecord(page);
    if(!raw)return null;
    const record=JSON.parse(raw);
    return [record.entry.title,record.entry.items[0].amount,record.amountDrafts];
  }).toEqual(['Beach hotel',25000000,{}]);
  expect(await recoveryRecord(page)).not.toBeNull();
  const holder=await page.context().newPage();
  await fixtures(holder);await holder.goto('/expenses');
  const release=await holdRecoveryLock(holder);
  await name(page).fill('Queued while another tab signs out');
  await expect.poll(()=>pendingRecoveryWrites(holder)).toBe(1);
  const logoutTab=await page.context().newPage();
  await fixtures(logoutTab);
  await logoutTab.route('**/api/auth',route=>route.fulfill({json:{authenticated:false},headers:{'X-TripTab-Account':owner}}));
  await logoutTab.goto('/expenses');
  await logoutTab.getByRole('button',{name:'Profile and app settings',exact:true}).click();
  logoutTab.once('dialog',dialog=>dialog.accept());
  await logoutTab.getByRole('dialog',{name:'Profile & app settings'}).getByRole('button',{name:'Sign out',exact:true}).click();
  await expect(logoutTab).toHaveURL(/\/$/);
  await expect.poll(()=>page.evaluate(account=>localStorage.getItem('triptab:expense-edit-logout:v1:'+encodeURIComponent(account)),owner)).toBeTruthy();
  await release();
  await holder.evaluate(key=>navigator.locks.request(key,()=>undefined),recoveryKey);
  expect(await recoveryRecord(holder)).toBeNull();
  const tabCopies=()=>page.evaluate(()=>Object.entries(sessionStorage).filter(([key])=>key.startsWith('triptab:unsaved-entry:checkpoint:')));
  const beforeStaleEdit=await tabCopies();
  await name(page).fill('New stale editor text after logout');
  await quickAmount(page).fill(OVER);
  await page.waitForTimeout(650);
  expect(await recoveryRecord(holder)).toBeNull();
  expect(await tabCopies()).toEqual(beforeStaleEdit);
  expect(posted).toHaveLength(0);
});

test('refusing saved expense reads through one reload preserves the exact recoverable edit', async ({ page }) => {
  const posted = await fixtures(page);
  await page.goto('/expenses', { waitUntil: 'domcontentloaded' });
  await page.locator('.expense-open').first().click();
  await name(page).fill('Unfinished villa edit');
  await quickAmount(page).fill('2500000');
  const checkpoint = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith('triptab:expense-edit:v1:'));
    return key && localStorage[key];
  });
  await expect.poll(checkpoint).toContain('2500000');
  const prior = await checkpoint();
  await page.addInitScript(() => {
    if (sessionStorage.getItem('refused-once')) return;
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (this === localStorage && key.startsWith('triptab:expense-edit:v1:')) {
        sessionStorage.setItem('refused-once', 'yes');
        throw new DOMException('Read refused', 'SecurityError');
      }
      return get.call(this, key);
    };
  });
  await page.reload();
  await expect(page.locator('.expense-open').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('refused-once'))).toBe('yes');
  await expect(page.locator('.saved-expense-recovery')).toHaveCount(0);
  expect(await checkpoint()).toEqual(prior);
  await page.reload();
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume' }).click();
  await expect(name(page)).toHaveValue('Unfinished villa edit');
  await expect(quickAmount(page)).toHaveValue('2500000');
  await expect(save(page)).toBeDisabled();
  expect([...posted]).toEqual([]);
});

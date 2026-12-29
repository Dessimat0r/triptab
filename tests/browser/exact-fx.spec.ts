import { expect, test, type Page } from '@playwright/test';
import { expenseShares, expenseTotal, validateLedger, type Expense, type Trip } from '../../lib/model';

const members = [{ id: 'alice', name: 'Alice', userId: 'owner' }, { id: 'bob', name: 'Bob' }];
const entry: Expense = {
  id: 'foreign-lunch', title: 'Foreign lunch', date: '2026-12-01', time: '12:00', timezone: 'Europe/London',
  currency: 'EUR', fx: { rate: 2, asOf: '2026-12-01', source: 'manual' }, payer: 'alice',
  items: [{ id: 'lunch', name: 'Lunch', amount: 1000, members: ['alice'] }],
  tax: 0, tip: 0, discount: 0, adjustmentAllocation: 'receipt-offers',
  adjustments: [{ id: 'fee', kind: 'charge', amount: 1, scope: { type: 'receipt' }, memberSplit: { mode: 'equal', memberIds: ['alice', 'bob'] } }],
};
const local: Expense = { ...entry, id: 'local-lunch', title: 'Local lunch', currency: 'GBP', fx: undefined };
const foreignBill: Trip = { id: 'foreign-bill', name: 'Dining', ownerId: 'owner', kind: 'bill', currency: 'GBP',
  members, expenses: [entry], payments: [], drafts: [] };
const unrelated: Trip = { ...foreignBill, id: 'unrelated-bill', name: 'Unrelated', expenses: [local] };

type Save = { data: { trips: Trip[] }; revision: number; tripRevisions?: Record<string, number> };

async function fixtures(page: Page, bill: Trip = foreignBill) {
  let trips = [structuredClone(bill), structuredClone(unrelated)];
  let revision = 10;
  const revisions: Record<string, number> = { [foreignBill.id]: 7, [unrelated.id]: 3 };
  const posts: Save[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const headers: Record<string, string> = path === '/api/ledger' ? { 'X-TripTab-Account': 'owner' } : {};
    if (path === '/api/ledger' && request.method() === 'POST') {
      const body: Save = request.postDataJSON();
      posts.push(body);
      if (body.data.trips.some(trip => body.tripRevisions?.[trip.id] !== revisions[trip.id])) {
        return route.fulfill({ status: 409, json: { error: 'Your ledger changed. Refresh and try again.' }, headers });
      }
      const merged = trips.map(trip => body.data.trips.find(posted => posted.id === trip.id) ?? trip);
      trips = validateLedger({ trips: merged }, { source: 'web', previous: { trips } }).trips;
      for (const posted of body.data.trips) revisions[posted.id]++;
      return route.fulfill({ json: { data: { trips }, revision: ++revision, revisions }, headers });
    }
    const json = path === '/api/ledger' ? { data: { trips }, revision, revisions }
      : path === '/api/profile' ? { id: 'owner', displayName: 'Alice', email: 'alice@example.invalid', authMethod: 'password' }
      : path === '/api/receipt/ai-status' ? { configured: false, eligible: false }
      : path === '/api/trip-language' ? { accountId: 'owner', tripId: foreignBill.id, revision: 1,
        preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [], invitations: [] };
    return route.fulfill({ json, headers });
  });
  return { get trips() { return trips; }, posts,
    otherDeviceRecordsPayment() {
      trips[0] = { ...trips[0], payments: [{ id: 'paid', from: 'bob', to: 'alice', amount: 1, date: '2026-12-01' }] };
      revisions[foreignBill.id]++;
      revision++;
    },
  };
}

async function review(page: Page, settled = false) {
  await page.locator('[data-entry-id="foreign-lunch"]').getByRole('button', { name: 'Actions for Foreign lunch' }).click();
  await page.getByRole('menuitem', { name: 'Review FX rounding' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review FX rounding' });
  await expect(dialog).toBeVisible();
  if (!settled) await expect(dialog).toContainText('Each person whose balance changes');
  return dialog;
}

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('editing FX on an existing bill is opt-in and changes only that bill', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  const original = expenseShares(entry, members, 'GBP');
  expect(original).not.toEqual([2001, 1]);
  let dialog = await review(page);
  await expect(dialog).toContainText('Alice');
  await expect(dialog).toContainText('Bob');
  await dialog.getByRole('button', { name: 'Keep as is' }).click();
  await expect(dialog).not.toBeVisible();
  expect(state.posts).toHaveLength(0);
  expect(expenseShares(state.trips[0].expenses[0], members, 'GBP')).toEqual(original);

  dialog = await review(page);
  await dialog.getByRole('button', { name: 'Approve FX correction' }).click();
  await expect.poll(() => state.posts.length).toBe(1);
  await expect(dialog).not.toBeVisible();
  const updated = state.trips[0].expenses[0];
  expect(expenseShares(updated, members, 'GBP')).toEqual([2001, 1]);
  expect(expenseTotal(updated, 'GBP')).toBe(expenseTotal(entry, 'GBP'));
  expect(updated.fx).toEqual(entry.fx);
  expect(state.posts[0].data.trips.map(trip => trip.id)).toEqual([foreignBill.id]);
  expect(state.trips[1]).toEqual(unrelated);
});

test('an intervening payment stops a stale FX proposal without a silent retry', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/expenses');
  const dialog = await review(page);
  state.otherDeviceRecordsPayment();
  await dialog.getByRole('button', { name: 'Approve FX correction' }).click();
  await expect.poll(() => state.posts.length).toBe(1);
  await expect(page.getByRole('alert')).toContainText('The trip changed. Review the calculation again before applying it.');
  expect(state.posts).toHaveLength(1);
  expect(state.trips[0].expenses[0]).toEqual(entry);
  expect(state.trips[0].payments.map(payment => payment.id)).toEqual(['paid']);
});

test('a historical half-unit FX correction previews but refuses reopening a settled bill', async ({ page }) => {
  const original: Expense = { ...entry, currency: 'GBP',
    fx: { rate: 140.04, asOf: '2026-12-01', source: 'manual' },
    adjustmentAllocation: 'native-minor-units', adjustments: undefined,
    items: [{ ...entry.items[0], amount: 1250, members: ['bob'] }],
  };
  const payment: Trip['payments'][number] = { id: 'paid', from: 'bob', to: 'alice', amount: 175000, date: '2026-12-01' };
  const state = await fixtures(page, { ...foreignBill, currency: 'JPY', expenses: [original], payments: [payment] });
  await page.goto('/expenses');
  const dialog = await review(page, true);
  await expect(dialog).toContainText(/reopen a settled balance/i);
  await expect(dialog).toContainText(/Before:\s*Settled/);
  await expect(dialog).toContainText(/After:\s*Bob pays Alice/);
  expect(expenseTotal(state.trips[0].expenses[0], 'JPY')).toBe(175000);
  await expect(dialog.getByRole('button', { name: 'Approve FX correction' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Keep as is' }).first().click();
  await expect(dialog).not.toBeVisible();
  expect(state.posts).toHaveLength(0);
  expect(expenseTotal(state.trips[0].expenses[0], 'JPY')).toBe(175000);
  expect(state.trips[0].payments).toEqual([payment]);
});

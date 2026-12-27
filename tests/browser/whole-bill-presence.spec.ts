import { expect, test, type Page } from '@playwright/test';
import { expenseShares, validateLedger, type Draft, type Trip } from '../../lib/model';

// Package 1.3 (F6): "Whole bill" selects travellers present on the purchase date.
const members = (extra: Record<string, object> = {}) => [
  { id: 'alice', name: 'Alice', userId: 'owner', ...extra.alice }, { id: 'bob', name: 'Bob', ...extra.bob },
  { id: 'cara', name: 'Cara', leftOn: '2026-08-02', ...extra.cara },
];
const draft = (date = '2026-08-05'): Draft => ({ id: 'wb-draft', receiptId: 'photo', title: 'Dinner', date, time: '20:00', timezone: 'Europe/London',
  currency: 'GBP', payer: 'alice', source: 'ai', status: 'review', tax: 0, tip: 0, discount: 0,
  fieldSources: { title: 'receipt', currency: 'receipt', date: 'receipt', time: 'receipt' },
  items: [{ id: 'starters', name: 'Starters', amount: 3000, members: ['alice', 'bob'] }, { id: 'mains', name: 'Mains', amount: 6000, members: ['alice', 'bob'] }],
  receiptScan: { version: 1, printedCurrency: 'GBP', printedTotal: 9000, status: 'matched', warnings: [] } });
const trip = (people: object[], drafts: Draft[] = [draft()], expenses: Trip['expenses'] = []): Trip =>
  ({ id: 'wb-trip', ownerId: 'owner', name: 'Lisbon', currency: 'GBP', members: people, expenses, drafts, payments: [] } as Trip);

async function fixtures(page: Page, start: Trip) {
  let current = start, revision = 1;
  await page.route('**/api/**', async route => {
    const request = route.request(), pathname = new URL(request.url()).pathname;
    if (pathname === '/api/ledger' && request.method() === 'POST') {
      try { current = validateLedger(request.postDataJSON().data, { source: 'web', previous: { trips: [current] } }).trips[0]; }
      catch (error) { return route.fulfill({ status: 400, json: { error: String(error) } }); }
      return route.fulfill({ json: { data: { trips: [current] }, revision: ++revision }, headers: { 'X-TripTab-Account': 'owner' } });
    }
    if (pathname === '/api/receipt') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="900"><rect width="400" height="900" fill="white"/></svg>' });
    const json = pathname === '/api/ledger' ? { data: { trips: [current] }, revision }
      : pathname === '/api/profile' ? { id: 'owner', displayName: 'Alice', email: 'alice@example.invalid', authMethod: 'password' }
      : pathname === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : pathname === '/api/trip-language' ? { accountId: 'owner', tripId: 'wb-trip', revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: pathname === '/api/ledger' ? { 'X-TripTab-Account': 'owner' } : {} });
  });
  return { get trip() { return current; } };
}
// TRIPTAB_EVIDENCE_DIR keeps the review screenshots; otherwise they are discarded with the test output.
const shot = (page: Page, testInfo: { outputPath: (name: string) => string }, name: string) =>
  page.screenshot({ path: process.env.TRIPTAB_EVIDENCE_DIR ? `${process.env.TRIPTAB_EVIDENCE_DIR}/${name}` : testInfo.outputPath(name) });
const save = (page: Page) => page.locator('.editor-footer').getByRole('button', { name: /^(Confirm & save expense|Save expense)$/ });
async function open(page: Page, query = 'receiptDraft=wb-draft&receiptTrip=wb-trip') {
  await page.goto(`/expenses?${query}`);
  await expect(page.locator('.editor')).toBeVisible();
}
async function wholeBill(page: Page) {
  await page.locator('.bill-split-options > summary').click();
  await page.getByRole('button', { name: 'Whole bill', exact: true }).click();
}
const scope = (page: Page) => page.locator('.split-scope');
const chip = (page: Page, name: string) => scope(page).getByRole('button', { name: new RegExp(`^${name}`) });
const shares = (t: Trip) => Object.fromEntries(expenseShares(t.expenses[0], t.members, t.currency).map((v, i) => [t.members[i].id, v]));

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
test.slow(({ browserName }) => browserName === 'webkit', 'Cold WebKit start in CI');

test('a traveller who left before the purchase is excluded, marked, and can be included deliberately', async ({ page }, testInfo) => {
  const state = await fixtures(page, trip(members()));
  await open(page);
  await wholeBill(page);
  await expect(chip(page, 'Alice')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Bob')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Cara')).toHaveAttribute('aria-pressed', 'false');
  await expect(chip(page, 'Cara')).toContainText('left 2 Aug');
  await scope(page).scrollIntoViewIfNeeded();
  await shot(page, testInfo, 'departed-default.png');
  // Deliberate override: the marker stays visible.
  await chip(page, 'Cara').click();
  await expect(chip(page, 'Cara')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Cara')).toContainText('left 2 Aug');
  await shot(page, testInfo, 'departed-included.png');
  await expect(page.locator('[data-absent-shares]')).toContainText('Cara');
  await chip(page, 'Cara').click();
  await expect(page.locator('[data-absent-shares]')).toHaveCount(0);
  await save(page).click();
  await expect.poll(() => state.trip.expenses.length).toBe(1);
  expect(state.trip.expenses[0].percentages).toEqual({ alice: 50, bob: 50 });
  expect(shares(state.trip)).toEqual({ alice: 4500, bob: 4500, cara: 0 });
});

test('deliberately including the absent traveller saves £30 each', async ({ page }) => {
  const state = await fixtures(page, trip(members()));
  await open(page);
  await wholeBill(page);
  await chip(page, 'Cara').click();
  await save(page).click();
  await expect.poll(() => state.trip.expenses.length).toBe(1);
  expect(shares(state.trip)).toEqual({ alice: 3000, bob: 3000, cara: 3000 });
});

test('a traveller who has not joined yet is excluded and marked; the boundary day counts as present', async ({ page }) => {
  await fixtures(page, trip(members({ cara: { leftOn: undefined }, bob: { joinedOn: '2026-08-09' } })));
  await open(page);
  await wholeBill(page);
  await expect(chip(page, 'Bob')).toHaveAttribute('aria-pressed', 'false');
  await expect(chip(page, 'Bob')).toContainText('joins 9 Aug');
  await expect(chip(page, 'Cara')).toHaveAttribute('aria-pressed', 'true');
});

test('the departure day itself is present', async ({ page }) => {
  await fixtures(page, trip(members(), [draft('2026-08-02')]));
  await open(page);
  await wholeBill(page);
  await expect(chip(page, 'Cara')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Cara')).not.toContainText('left');
});

test('retired travellers are not preselected but stay available', async ({ page }) => {
  await fixtures(page, trip(members({ cara: { leftOn: undefined, retired: true } })));
  await open(page);
  await wholeBill(page);
  await expect(chip(page, 'Cara')).toHaveAttribute('aria-pressed', 'false');
  await expect(chip(page, 'Cara')).toContainText('retired');
  await chip(page, 'Cara').click();
  await expect(chip(page, 'Cara')).toHaveAttribute('aria-pressed', 'true');
});

test('when nobody was present nobody is preselected and the editor asks who shared the bill', async ({ page }, testInfo) => {
  const state = await fixtures(page, trip(members({ alice: { leftOn: '2026-08-01' }, bob: { joinedOn: '2026-09-01' } })));
  await open(page);
  await wholeBill(page);
  for (const name of ['Alice', 'Bob', 'Cara']) await expect(chip(page, name)).toHaveAttribute('aria-pressed', 'false');
  await expect(scope(page)).toContainText('Nobody was on the trip on 5 Aug 2026. Choose who shared this bill.');
  await chip(page, 'Alice').scrollIntoViewIfNeeded();
  await shot(page, testInfo, 'nobody-present.png');
  // Nothing can be saved until someone is chosen; the checklist names the problem.
  await expect(page.locator('.save-checklist')).toContainText('Choose between 1 and 50 people');
  await save(page).click();
  expect(state.trip.expenses).toHaveLength(0);
  await chip(page, 'Alice').click();
  await expect(chip(page, 'Alice')).toHaveAttribute('aria-pressed', 'true');
});

test('the date at the moment Whole bill is pressed decides; a later date change keeps the explicit choice', async ({ page }) => {
  const state = await fixtures(page, trip(members()));
  await open(page);
  await wholeBill(page);
  await expect(chip(page, 'Cara')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('.purchase-details-summary').getByRole('button', { name: 'Change' }).click();
  await page.getByLabel('Date', { exact: true }).fill('2026-08-01');
  await expect(chip(page, 'Cara')).toHaveAttribute('aria-pressed', 'false');
  await expect(chip(page, 'Cara')).not.toContainText('left');
  await save(page).click();
  await expect.poll(() => state.trip.expenses.length).toBe(1);
  expect(state.trip.expenses[0].percentages).toEqual({ alice: 50, bob: 50 });
});

test('reopening and editing a saved whole-bill expense never recalculates its stored split', async ({ page }) => {
  const stored = validateLedger({ trips: [trip(members(), [], [{
    id: 'old', title: 'Dinner', date: '2026-08-05', payer: 'alice', currency: 'GBP', tax: 0, tip: 0, discount: 0,
    percentages: { alice: 33.34, bob: 33.33, cara: 33.33 },
    items: [{ id: 'i1', name: 'Dinner', amount: 9000, members: ['alice', 'bob', 'cara'] }, { id: 'i2', name: 'Wine', amount: 0, members: ['alice', 'bob', 'cara'] }],
  } as never])] }, { source: 'web', previous: { trips: [] } } as never).trips[0];
  const state = await fixtures(page, stored);
  const before = JSON.stringify(stored.expenses[0].percentages);
  await page.goto('/expenses');
  await page.getByRole('button', { name: 'Actions for Dinner' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.locator('.editor')).toBeVisible();
  await expect(chip(page, 'Cara')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Cara')).toContainText('left 2 Aug');
  await page.getByPlaceholder('What was it?').fill('Dinner at the harbour');
  await save(page).click();
  await expect.poll(() => state.trip.expenses[0].title).toBe('Dinner at the harbour');
  expect(JSON.stringify(state.trip.expenses[0].percentages)).toBe(before);
  expect(shares(state.trip)).toEqual({ alice: 3000, bob: 3000, cara: 3000 });
});

import { expect, test, type Page } from '@playwright/test';
import type { Ledger, Trip } from '../../lib/model';

const ownerId = 'payment-guard-owner';
const trip: Trip = {
  id: 'payment-guard-trip', ownerId, name: 'Payment guard holiday', currency: 'GBP',
  members: [{ id: 'alex', name: 'Alex', userId: ownerId }, { id: 'sam', name: 'Sam' }],
  expenses: [], drafts: [],
  payments: [{ id: 'existing', from: 'alex', to: 'sam', amount: 1250, date: '2026-11-20', note: 'Original note' }],
};

test.use({ viewport: { width: 390, height: 844 }, timezoneId: 'UTC' });

async function setup(page: Page, reply?: (count: number) => Promise<boolean>,
  outcome?: 'old-record' | 'foreign-account' | 'lost-response' | 'already-recorded') {
  let data: Ledger = { trips: [structuredClone(trip)] };
  let revision = 1;
  const posts: Ledger[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/ledger') {
      const headers = { 'X-TripTab-Account': outcome === 'foreign-account' && posts.length > 0 ? 'another-account' : ownerId };
      if (request.method() === 'POST') {
        expect(request.headers()['x-triptab-account']).toBe(ownerId);
        const proposal = request.postDataJSON() as { data: Ledger };
        posts.push(proposal.data);
        if (reply && !await reply(posts.length)) return route.fulfill({ status: 500, json: { error: 'Synthetic save failure' }, headers });
        if (outcome !== 'old-record') data = proposal.data;
        revision++;
        if (outcome === 'lost-response') return route.abort('failed');
        if (outcome === 'already-recorded') return route.fulfill({ status: 409, json: { error: 'Revision changed' }, headers });
        if (outcome === 'foreign-account') return route.fulfill({ json: { data, revision }, headers: { 'X-TripTab-Account': 'another-account' } });
      }
      return route.fulfill({ json: { data, revision }, headers });
    }
    const json = path === '/api/profile' ? { id: ownerId, displayName: 'Alex', email: 'alex@example.invalid', authMethod: 'password' }
      : path === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : path === '/api/trip-language' ? { accountId: ownerId, tripId: trip.id, revision: 1,
        preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json });
  });
  await page.goto('/balances');
  await expect(page.getByRole('button', { name: 'Record payment', exact: true })).toBeEnabled();
  return posts;
}

const editor = (page: Page) => page.getByRole('dialog', { name: /^(Record a payment|Edit payment|Review payment)$/ });
const discard = (page: Page) => page.getByRole('dialog', { name: 'Discard unsaved changes?' });
const close = (page: Page) => editor(page).getByRole('button', { name: 'Close payment editor' });
const amount = (page: Page) => editor(page).getByRole('textbox', { name: 'Amount (GBP)', exact: true });
const note = (page: Page) => editor(page).getByRole('textbox', { name: 'Note (optional)', exact: true });
const recordPayment = (page: Page) => page.getByRole('button', { name: 'Record payment', exact: true });
const openNew = (page: Page) => recordPayment(page).click();
const editPayment = (page: Page) => page.locator('.payment[data-entry-id="existing"]').getByRole('button', { name: 'Edit', exact: true });
const openExisting = (page: Page) => editPayment(page).click();

test('untouched or exactly reverted payment details close without a discard prompt', async ({ page }) => {
  const posts = await setup(page);
  await openNew(page);
  await close(page).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(discard(page)).toHaveCount(0);
  await expect(recordPayment(page)).toBeFocused();

  await openExisting(page);
  await note(page).fill('Temporary edit');
  await note(page).fill('Original note');
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);
  await expect(discard(page)).toHaveCount(0);
  await expect(editPayment(page)).toBeFocused();
  expect(posts).toHaveLength(0);
});

test('X and Escape protect edits before Review, and only Discard abandons those edits', async ({ page }) => {
  const posts = await setup(page);
  await openExisting(page);
  await note(page).fill('Keep this unsaved payment note');
  await amount(page).fill('12.345');
  await close(page).click();
  await expect(discard(page)).toBeVisible();
  await expect(discard(page).getByRole('button', { name: 'Keep editing', exact: true })).toBeFocused();
  await discard(page).getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(note(page)).toHaveValue('Keep this unsaved payment note');
  await expect(amount(page)).toHaveValue('12.345');

  await page.keyboard.press('Escape');
  await expect(discard(page)).toBeVisible();
  // Escape dismisses the confirmation rather than dismissing the editor underneath.
  await page.keyboard.press('Escape');
  await expect(discard(page)).toHaveCount(0);
  await expect(note(page)).toHaveValue('Keep this unsaved payment note');
  await page.keyboard.press('Escape');
  await discard(page).getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(editPayment(page)).toBeFocused();
  await openExisting(page);
  await expect(note(page)).toHaveValue('Original note');
  await expect(amount(page)).toHaveValue('12.50');
  expect(posts).toHaveLength(0);
});

test('Review and a failed save retain edits; a confirmed successful save closes directly', async ({ page }) => {
  let finishSave!: () => void;
  const saving = new Promise<void>(resolve => { finishSave = resolve; });
  const posts = await setup(page, async count => {
    if (count === 1) return false;
    await saving;
    return true;
  });
  await openExisting(page);
  await amount(page).fill('24.99');
  await note(page).fill('Edited note for settlement');
  await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
  await expect(editor(page).getByRole('heading', { name: 'Review payment', exact: true })).toBeVisible();
  await close(page).click();
  await expect(discard(page)).toBeVisible();
  await discard(page).getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(editor(page)).toContainText('£24.99');
  await expect(editor(page)).toContainText('Edited note for settlement');
  expect(posts).toHaveLength(0);

  const confirmPayment = editor(page).getByRole('button', { name: 'Confirm payment', exact: true });
  await confirmPayment.click();
  await expect(editor(page).getByRole('alert')).toContainText('Synthetic save failure');
  await page.keyboard.press('Escape');
  await expect(discard(page)).toBeVisible();
  await discard(page).getByRole('button', { name: 'Keep editing', exact: true }).click();

  await confirmPayment.click();
  try {
    await expect.poll(() => posts.length).toBe(2);
    await expect(close(page)).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(discard(page)).toHaveCount(0);
    await expect(editor(page).getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();
  } finally {
    finishSave();
  }
  await expect(editor(page)).toHaveCount(0);
  await expect(discard(page)).toHaveCount(0);
  await expect(page.locator('.payment[data-entry-id="existing"]')).toContainText('£24.99');
  await expect(editPayment(page)).toBeFocused();
  expect(posts).toHaveLength(2);
  expect(posts[1].trips[0].payments).toEqual([expect.objectContaining({ id: 'existing', amount: 2499, note: 'Edited note for settlement' })]);
});

test('dirty payment protects page exit through failure and releases after save or discard', async ({ page }) => {
  await setup(page, async count => count > 1);
  // Dispatch a cancelable event to test the registered guard identically across
  // engines, without asking automation to interact with browser chrome.
  const exitIsBlocked = () => page.evaluate(() =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await openExisting(page);
  expect(await exitIsBlocked()).toBe(false);
  await note(page).fill('Changed payment note');
  await expect.poll(exitIsBlocked).toBe(true);
  await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
  const confirmPayment = editor(page).getByRole('button', { name: 'Confirm payment' });
  await confirmPayment.click();
  await expect(editor(page).getByRole('alert')).toContainText('Synthetic save failure');
  expect(await exitIsBlocked()).toBe(true);
  await confirmPayment.click();
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(exitIsBlocked).toBe(false);

  await openExisting(page);
  await note(page).fill('Unsaved payment note');
  await expect.poll(exitIsBlocked).toBe(true);
  await page.keyboard.press('Escape');
  await discard(page).getByRole('button', { name: 'Keep editing' }).click();
  expect(await exitIsBlocked()).toBe(true);
  await page.keyboard.press('Escape');
  await discard(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect.poll(exitIsBlocked).toBe(false);
});


for (const scenario of ['old-record', 'foreign-account', 'lost-response', 'already-recorded'] as const) {
  test(`payment proof: ${scenario} never closes the editor or resends without exact account-bound proof`, async ({ page }) => {
    const posts = await setup(page, undefined, scenario);
    await openExisting(page);
    await amount(page).fill('24.99');
    await note(page).fill('Synthetic proof check');
    await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
    await editor(page).getByRole('button', { name: 'Confirm payment', exact: true }).click();
    if (scenario === 'lost-response' || scenario === 'already-recorded') {
      await expect(editor(page)).toHaveCount(0);
      await expect(page.locator('.payment[data-entry-id="existing"]')).toContainText('£24.99');
    } else {
      await expect(editor(page).getByRole('alert')).toContainText('could not confirm that this payment was recorded');
      await expect(editor(page)).toContainText('Synthetic proof check');
      await expect(editor(page)).toContainText('£24.99');
      await expect(page.locator('.payment[data-entry-id="existing"]')).toContainText('£12.50');
    }
    expect(posts).toHaveLength(1);
  });
}

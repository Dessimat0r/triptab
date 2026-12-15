import { expect, test, type Page } from '@playwright/test';
import type { Trip } from '../../lib/model';

/**
 * Package 1.8 (OPUS-06, C01, OPUS-07) and its independent review corrections
 * (findings 3, 5, 6 and 7) in the browser. API responses are fixtures; the
 * server-side rules are covered by tests/payment-destinations.test.ts.
 * Set TRIPTAB_SCREENSHOTS to a directory to save the screens used in the PR.
 */
const at = '2026-12-14T18:05:00.000Z';
// Screens for people to read are captured at 2× scale.
if (process.env.TRIPTAB_SCREENSHOTS) test.use({ deviceScaleFactor: 2 });
function holiday(): Trip {
  return {
    id: 'pay-trip', ownerId: 'alice', name: 'Lisbon', currency: 'GBP',
    members: [
      { id: 'a', name: 'Alice', userId: 'alice' },
      { id: 'b', name: 'Bob', userId: 'bob' },
      { id: 'm', name: 'Mallory', userId: 'mallory' },
      { id: 'c', name: 'Carol', payTo: { monzo: 'carolm', bank: 'Carol Example GB00 TEST 0000' }, payToSource: { by: 'm', name: 'Mallory', at, role: 'member' } },
      { id: 'r', name: 'Rae' },
    ],
    expenses: [{ id: 'dinner', title: 'Dinner', date: '2026-12-14', time: '20:00', timezone: 'Europe/Lisbon', currency: 'GBP', payer: 'c',
      items: [{ id: 'food', name: 'Dinner', amount: 3000, members: ['b', 'c'] }], tax: 0, tip: 0, discount: 0 }],
    payments: [], drafts: [],
  };
}

async function fixtures(page: Page, viewer: { id: string; name: string }, trip: Trip = holiday(), ledgerRefusal = 'Payment details for Carol are already saved. Only the organiser can replace or remove them.') {
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      posts.push({ path, body });
      if (path === '/api/trip') return route.fulfill({ json: { confirmed: true } });
      if (path === '/api/ledger') return route.fulfill({ status: 403, json: { error: ledgerRefusal } });
      return route.fulfill({ json: {} });
    }
    if (path === '/api/ledger') return route.fulfill({ headers: { 'X-TripTab-Account': viewer.id }, json: { data: { trips: [trip] }, revision: 1 } });
    if (path === '/api/profile') return route.fulfill({ json: { id: viewer.id, displayName: viewer.name, email: `${viewer.id}@example.test`, authMethod: 'chatgpt', uiLanguage: 'en' } });
    if (path === '/api/invite') return route.fulfill({ json: { invitations: [], hasMore: false } });
    if (path === '/api/trip') return route.fulfill({ json: { trips: [] } });
    if (path === '/api/notification-preferences') return route.fulfill({ json: { scope: 'all', delivery: 'immediate', reminders: true } });
    return route.fulfill({ json: { events: [], nextCursor: null, notifications: [], items: [], sessions: [] } });
  });
  return posts;
}
const shot = async (page: Page, name: string) => {
  if (process.env.TRIPTAB_SCREENSHOTS) await page.screenshot({ path: `${process.env.TRIPTAB_SCREENSHOTS}/${name}-${test.info().project.name}.png`, fullPage: false });
};

test('Settle up shows the handle each link opens and who entered the details', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtures(page, { id: 'bob', name: 'Bob' });
  await page.goto('/balances');
  const pay = page.getByRole('group', { name: 'Ways to pay Carol' });
  await expect(pay.getByRole('link', { name: /Monzo/ })).toHaveAttribute('href', /^https:\/\/monzo\.me\/carolm\//);
  await expect(pay.getByRole('link', { name: /Monzo/ })).toContainText('carolm');
  await expect(pay).toContainText(/Added for Carol by Mallory on/);
  await pay.scrollIntoViewIfNeeded();
  await shot(page, 'settle-up-provenance');
});

test('a non-owner sees who added an unlinked traveller’s details and cannot replace them', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtures(page, { id: 'bob', name: 'Bob' });
  await page.goto('/travellers');
  const panel = page.locator('#payment-details');
  const carol = panel.locator('[data-entry-id="c"]');
  await expect(carol).toContainText('Monzo carolm');
  await expect(carol).toContainText(/Added for Carol by Mallory on/);
  await expect(carol).toContainText('Only the organiser can replace or remove saved payment details.');
  await expect(carol.getByRole('button', { name: /payment details for Carol/ })).toHaveCount(0);
  // A traveller without an account and without details can still be filled in by anyone.
  await expect(panel.locator('[data-entry-id="r"]').getByRole('button', { name: 'Add payment details for Rae' })).toBeVisible();
  await carol.scrollIntoViewIfNeeded();
  await shot(page, 'payment-details-locked');
});

test('the organiser can replace them, and a pasted link for another provider is refused before saving', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const posts = await fixtures(page, { id: 'alice', name: 'Alice' });
  await page.goto('/travellers');
  const carol = page.locator('#payment-details [data-entry-id="c"]');
  await carol.getByRole('button', { name: 'Edit payment details for Carol' }).click();
  await carol.getByLabel('Monzo username').fill('https://revolut.me/carol');
  await carol.getByRole('button', { name: 'Save payment details' }).click();
  await expect(carol).toContainText(/Links for other services or websites can’t be used/);
  expect(posts.filter(post => post.path === '/api/ledger')).toHaveLength(0);
  await shot(page, 'cross-provider-refused');
});

test('review finding 3: a linked traveller sees every destination in full beside Keep as mine, and confirms exactly those', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const trip = holiday();
  // Carol has joined; the details Mallory entered for her are not yet her own choice.
  const payTo = { monzo: 'carolm', revolut: 'carol.example.com', bank: 'Carol Example\nIBAN GB00 TEST 0000 1111 22\nSort code 00-00-00' };
  trip.members[3] = { ...trip.members[3], userId: 'carol', payTo };
  const posts = await fixtures(page, { id: 'carol', name: 'Carol' }, trip);
  await page.goto('/travellers');
  const own = page.locator('#payment-details [data-entry-id="c"]');
  const review = own.getByRole('group', { name: 'Review payment details entered for you' });
  await expect(review).toContainText(/You haven’t confirmed these payment details/);
  // Every destination, with the address each link opens and the complete bank text, inside the same group as the buttons.
  const list = review.locator('.payment-destination-list');
  await expect(list).toContainText('Monzo'); await expect(list).toContainText('monzo.me/carolm');
  await expect(list).toContainText('Revolut'); await expect(list).toContainText('revolut.me/carol.example.com');
  await expect(list.locator('.payment-destination-bank')).toHaveText(payTo.bank);
  await expect(own).toContainText(/Added for Carol by Mallory on .* · Not yet confirmed by Carol/);
  await expect(review.getByRole('button', { name: 'Keep as mine' })).toBeVisible();
  await review.scrollIntoViewIfNeeded();
  await shot(page, 'unconfirmed-own-details');
  await review.getByRole('button', { name: 'Keep as mine' }).click();
  await expect.poll(() => posts.find(post => post.path === '/api/trip')?.body).toEqual({ action: 'confirm-payment-details', tripId: 'pay-trip', payTo });
});

test('review finding 6: unsafe legacy bank text is shown with its hidden characters visible and cannot be copied or kept', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const unsafe = 'Sort code 12\u202e34 Account 5678';
  const trip = holiday();
  trip.members[3] = { ...trip.members[3], payTo: { bank: unsafe } };
  await fixtures(page, { id: 'bob', name: 'Bob' }, trip);
  await page.goto('/balances');
  const pay = page.getByRole('group', { name: 'Ways to pay Carol' });
  await expect(pay).toContainText(/hidden or direction-changing characters/);
  await expect(pay.getByRole('button', { name: 'Copy bank details' })).toHaveCount(0);
  await expect(pay).not.toContainText('Sort code');
  await pay.scrollIntoViewIfNeeded();
  await shot(page, 'unsafe-bank-settle-up');
  // The same stored details on Carol's own unconfirmed row: visible code points, Remove only.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  trip.members[3] = { ...trip.members[3], userId: 'carol' };
  await fixtures(page, { id: 'carol', name: 'Carol' }, trip);
  await page.goto('/travellers');
  const review = page.locator('#payment-details [data-entry-id="c"]').getByRole('group', { name: 'Review payment details entered for you' });
  await expect(review.locator('.payment-destination-bank')).toHaveText('Sort code 12[U+202E]34 Account 5678');
  await expect(review.getByRole('button', { name: 'Keep as mine' })).toHaveCount(0);
  await expect(review.getByRole('button', { name: 'Remove them' })).toBeVisible();
  await review.scrollIntoViewIfNeeded();
  await shot(page, 'unsafe-bank-review');
});

test('review finding 5: attribution keeps the supplier’s recorded name after they are renamed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const trip = holiday();
  trip.members[2] = { ...trip.members[2], name: 'Mallory Renamed' };
  await fixtures(page, { id: 'bob', name: 'Bob' }, trip);
  await page.goto('/travellers');
  const carol = page.locator('#payment-details [data-entry-id="c"]');
  await expect(carol).toContainText(/Added for Carol by Mallory on/);
  await expect(carol).not.toContainText('Mallory Renamed');
});

test('review finding 7: when the server refuses the organiser, its reason appears beside the details', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const trip = holiday();
  // Rae has details from before provenance; only the server knows she was once linked.
  trip.members[4] = { ...trip.members[4], payTo: { monzo: 'raem' } };
  const reason = 'Rae saved these payment details with their own account before leaving, so they stay as Rae left them. Rae can change them after joining again.';
  await fixtures(page, { id: 'alice', name: 'Alice' }, trip, reason);
  await page.goto('/travellers');
  const rae = page.locator('#payment-details [data-entry-id="r"]');
  await rae.getByRole('button', { name: 'Edit payment details for Rae' }).click();
  await rae.getByLabel('Monzo username').fill('aliceswap');
  await rae.getByRole('button', { name: 'Save payment details' }).click();
  await expect(rae.getByRole('alert')).toHaveText(reason);
  await rae.scrollIntoViewIfNeeded();
  await shot(page, 'server-refusal-shown');
});

test('joining as a traveller with saved details requires keeping or removing them', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const token = 'synthetic-invitation';
  let accepted: Record<string, unknown> | undefined;
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === '/api/invite' && request.method() === 'POST') { accepted = request.postDataJSON(); return route.fulfill({ json: { tripId: 'pay-trip', memberId: 'c' } }); }
    if (path === '/api/invite') return route.fulfill({ json: {
      tripId: 'pay-trip', tripName: 'Lisbon', memberName: 'Carol', expiresAt: '2026-12-21T00:00:00.000Z', historySnapshot: 'snapshot-1',
      history: { available: true, currency: 'GBP', expenseCount: 1, paymentCount: 0, costShare: 1500, paidUpfront: 3000, paymentsSent: 0, paymentsReceived: 0, netBalance: 1500 },
      paymentDetails: { payTo: { monzo: 'mallorym', bank: 'Mallory M\nGB00 TEST 9999' }, source: { by: 'm', name: 'Mallory', at, role: 'member' }, problem: null },
    } });
    if (path === '/api/profile') return route.fulfill({ json: { id: 'carol', displayName: 'Carol', email: 'carol@example.test', authMethod: 'chatgpt' } });
    if (path === '/api/ledger') return route.fulfill({ headers: { 'X-TripTab-Account': 'carol' }, json: { data: { trips: [] }, revision: 1 } });
    return route.fulfill({ json: { events: [], notifications: [], items: [], trips: [] } });
  });
  await page.goto('/?invite=' + token);
  const details = page.getByRole('group', { name: 'Payment details already saved for Carol' });
  // Review finding 3: the same full disclosure as Keep as mine.
  await expect(details.locator('.payment-destination-list')).toContainText('monzo.me/mallorym');
  await expect(details.locator('.payment-destination-bank')).toHaveText('Mallory M\nGB00 TEST 9999');
  await expect(details).toContainText(/Added for Carol by Mallory on/);
  await page.getByRole('checkbox', { name: /reviewed this history/ }).check();
  const join = page.getByRole('button', { name: 'Confirm history & join holiday' });
  await expect(join).toBeDisabled();
  await details.scrollIntoViewIfNeeded();
  await shot(page, 'join-inherited-details');
  await details.getByRole('radio', { name: 'These aren’t mine. Remove them.' }).check();
  await expect(join).toBeEnabled();
  await join.click();
  await expect.poll(() => accepted).toEqual({ mode: 'accept', token, acceptHistory: true, historySnapshot: 'snapshot-1', paymentDetails: 'clear' });
});

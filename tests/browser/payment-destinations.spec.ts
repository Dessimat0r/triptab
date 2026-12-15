import { expect, test, type Page } from '@playwright/test';
import type { Trip } from '../../lib/model';

/**
 * Package 1.8 (OPUS-06, C01, OPUS-07) in the browser. API responses are
 * fixtures; the server-side rules are covered by tests/payment-destinations.test.ts.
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

async function fixtures(page: Page, viewer: { id: string; name: string }, trip: Trip = holiday()) {
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      posts.push({ path, body });
      if (path === '/api/trip') return route.fulfill({ json: { confirmed: true } });
      if (path === '/api/ledger') return route.fulfill({ status: 403, json: { error: 'Payment details for Carol are already saved. Only the organiser can replace or remove them.' } });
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

test('a linked traveller keeps details someone else entered only by choosing to', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const trip = holiday();
  // Carol has joined; the details Mallory entered for her are not yet her own choice.
  trip.members[3] = { ...trip.members[3], userId: 'carol' };
  const posts = await fixtures(page, { id: 'carol', name: 'Carol' }, trip);
  await page.goto('/travellers');
  const own = page.locator('#payment-details [data-entry-id="c"]');
  await expect(own.getByRole('group', { name: 'Review payment details entered for you' })).toContainText(/Someone else entered these payment details for you/);
  await own.scrollIntoViewIfNeeded();
  await shot(page, 'unconfirmed-own-details');
  await own.getByRole('button', { name: 'Keep as mine' }).click();
  await expect.poll(() => posts.find(post => post.path === '/api/trip')?.body).toEqual({ action: 'confirm-payment-details', tripId: 'pay-trip', payTo: { monzo: 'carolm', bank: 'Carol Example GB00 TEST 0000' } });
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
      paymentDetails: { payTo: { monzo: 'mallorym' }, source: { by: 'm', name: 'Mallory', at, role: 'member' } },
    } });
    if (path === '/api/profile') return route.fulfill({ json: { id: 'carol', displayName: 'Carol', email: 'carol@example.test', authMethod: 'chatgpt' } });
    if (path === '/api/ledger') return route.fulfill({ headers: { 'X-TripTab-Account': 'carol' }, json: { data: { trips: [] }, revision: 1 } });
    return route.fulfill({ json: { events: [], notifications: [], items: [], trips: [] } });
  });
  await page.goto('/?invite=' + token);
  const details = page.getByRole('group', { name: 'Payment details already saved for Carol' });
  await expect(details).toContainText('Monzo: mallorym');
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

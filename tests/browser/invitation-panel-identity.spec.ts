import { expect, test, type Page } from '@playwright/test';

/**
 * U1 (package 1.2): the invitation panel belongs to exactly one trip and one
 * account, unmounts with its section, and can only ever show or create links for
 * the trip on screen. Every API response is a fixture, so the fake server also
 * records which trip each created token really belongs to.
 */
const owner = 'invite-owner';
const headers = { 'X-TripTab-Account': owner };
const makeTrip = (id: string, name: string, people: [string, string]) => ({
  id, name, ownerId: owner, currency: 'GBP', expenses: [], payments: [], drafts: [],
  members: [{ id: `${id}-owner`, name: 'Organiser', userId: owner }, ...people.map(person => ({ id: `${id}-${person.toLowerCase()}`, name: person }))],
});
const trips = [makeTrip('trip-one', 'Lisbon holiday', ['Bob', 'Carol']), makeTrip('trip-two', 'Porto weekend', ['Dana', 'Erin'])];
const names = new Map(trips.map(trip => [trip.id, trip.name]));
const storedInvitation = (tripId: string) => tripId === 'trip-one'
  ? { id: 'stored-one', memberId: 'trip-one-bob', memberName: 'Bob', email: 'bob-lisbon-private@example.invalid' }
  : { id: 'stored-two', memberId: 'trip-two-dana', memberName: 'Dana', email: 'dana-porto-private@example.invalid' };

type Held = { tripId: string; release: () => void; reached: Promise<void> };
async function fixtures(page: Page) {
  const state = {
    lists: [] as string[],
    creates: [] as { tripId: string; memberId: string }[],
    /** token -> trip the fake server created it for */
    tokens: new Map<string, string>(),
    created: [] as { tripId: string; memberId: string; invitationId: string; token: string }[],
    heldLists: [] as Held[],
    heldCreates: [] as Held[],
    holdList(tripId: string) { return hold(state.heldLists, tripId); },
    holdCreate(tripId: string) { return hold(state.heldCreates, tripId); },
  };
  function hold(list: Held[], tripId: string) {
    let release!: () => void, reach!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const reached = new Promise<void>(resolve => { reach = resolve; });
    const entry = Object.assign({ tripId, release, reached }, { gate, reach });
    list.push(entry);
    return entry;
  }
  const take = (list: Held[], tripId: string) => {
    const at = list.findIndex(entry => entry.tripId === tripId);
    return at < 0 ? null : list.splice(at, 1)[0] as Held & { gate: Promise<void>; reach: () => void };
  };
  const live = (tripId: string) => [
    storedInvitation(tripId),
    ...state.created.filter(entry => entry.tripId === tripId).slice(-1).map(entry => ({
      id: entry.invitationId, memberId: entry.memberId, memberName: 'Created', email: null,
    })),
  ].map(invitation => ({ ...invitation, expiresAt: '2026-12-31T12:00:00.000Z' }));
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (path === '/api/invite') {
      if (request.method() === 'POST') {
        const body = request.postDataJSON() as { mode: string; tripId: string; memberId: string };
        if (body.mode !== 'create') return route.fulfill({ json: {} });
        state.creates.push({ tripId: body.tripId, memberId: body.memberId });
        const held = take(state.heldCreates, body.tripId);
        if (held) { held.reach(); await held.gate; }
        const token = `token-${body.tripId}-${state.created.length + 1}`;
        const invitationId = `created-${body.tripId}-${state.created.length + 1}`;
        state.tokens.set(token, body.tripId);
        state.created.push({ tripId: body.tripId, memberId: body.memberId, invitationId, token });
        return route.fulfill({ json: { url: `https://triptab.test/?invite=${token}`, invitationId, expiresAt: '2026-12-31T12:00:00.000Z', revision: 1 } });
      }
      const tripId = url.searchParams.get('tripId') || '';
      state.lists.push(tripId);
      const held = take(state.heldLists, tripId);
      if (held) { held.reach(); await held.gate; }
      return route.fulfill({ json: { invitations: live(tripId), hasMore: false } });
    }
    const json = path === '/api/ledger' ? { data: { trips }, revision: 1 }
      : path === '/api/profile' ? { id: owner, displayName: 'Organiser', email: 'organiser@example.invalid', authMethod: 'password' }
      : path === '/api/receipt/ai-status' ? { accountId: owner, configured: false, connected: false, provider: 'api', eligible: false }
      : path === '/api/trip-language' ? { accountId: owner, tripId: url.searchParams.get('tripId'), revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [], nextCursor: null };
    return route.fulfill({ json, headers: path === '/api/ledger' ? headers : {} });
  });
  return state;
}

const panels = (page: Page) => page.locator('.sharing-panel');
const link = (page: Page) => page.getByLabel('Invitation link');
const tab = (page: Page, name: string) => page.locator('nav.tabs').getByRole('link', { name: new RegExp(`^\\s*${name}`) });
async function openDrawer(page: Page) {
  const sidebar = page.locator('#holiday-sidebar');
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Open holidays', exact: true }).click();
  return sidebar;
}
/** Choosing a holiday in the sidebar returns to its Expenses section. */
async function switchTrip(page: Page, name: string) {
  await (await openDrawer(page)).locator('.tripnav-row > button').filter({ hasText: name }).click();
  await expect(page.locator('.breadcrumb b')).toHaveText(name);
}
/** The row menu's "Holiday settings" moves straight from one Travellers section to another. */
async function switchTripStayingOnTravellers(page: Page, name: string) {
  await (await openDrawer(page)).getByRole('button', { name: `Actions for ${name.split(' ')[0]}` }).click();
  await page.getByRole('menuitem', { name: 'Holiday settings' }).click();
  await expect(page.locator('.breadcrumb b')).toHaveText(name);
  await expect(page).toHaveURL(/\/travellers$/);
}
const ways = [
  { way: 'sidebar (returns to Expenses)', go: async (page: Page, name: string) => { await switchTrip(page, name); await expect(panels(page)).toHaveCount(0); await tab(page, 'Travellers').click(); } },
  { way: 'Holiday settings (stays on Travellers)', go: switchTripStayingOnTravellers },
];
/** The same wake-up the app's scheduler sends to every mounted private panel. */
async function liveRefresh(page: Page) {
  await page.evaluate(id => window.dispatchEvent(new CustomEvent('triptab:live-refresh', { detail: { accountId: id } })), owner);
}
/**
 * Thirty seconds of the real five-second ledger scheduler, on a fake clock so
 * nothing depends on wall time. Each step waits for the check it triggered.
 */
async function idleThirtySeconds(page: Page) {
  for (let step = 0; step < 6; step++) {
    const checked = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ledger');
    await page.clock.runFor(5_000);
    await checked;
    await liveRefresh(page);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(null))));
  }
  await page.waitForTimeout(100);
}
async function settle(page: Page) { await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50))); }

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`three Travellers visits leave no sharing panel and no invitation polling at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const state = await fixtures(page);
    await page.clock.install();
    await page.goto('/expenses');
    await expect(page.locator('.breadcrumb b')).toHaveText('Lisbon holiday');

    for (let visit = 1; visit <= 3; visit++) {
      await tab(page, 'Travellers').click();
      await expect(panels(page)).toHaveCount(1);
      await expect(page.getByRole('heading', { name: 'Invite a traveller' })).toHaveCount(1);
      await page.getByLabel('Invitee email').fill(`unsent-${visit}@example.invalid`);
      await tab(page, 'Expenses').click();
      await expect(panels(page)).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Active invitations' })).toHaveCount(0);
    }
    await expect(panels(page)).toHaveCount(0);

    // Another section of the same trip.
    state.lists.length = 0;
    await idleThirtySeconds(page);
    expect(state.lists, 'invitation list reads on Expenses').toEqual([]);

    // A different trip, still not on Travellers.
    await switchTrip(page, 'Porto weekend');
    await expect(panels(page)).toHaveCount(0);
    state.lists.length = 0;
    await idleThirtySeconds(page);
    expect(state.lists, 'invitation list reads on another trip').toEqual([]);

    // Positive control: the same scheduler does reach a panel that is mounted,
    // and only for the trip shown.
    await tab(page, 'Travellers').click();
    await expect(panels(page)).toHaveCount(1);
    await expect(page.getByText('dana-porto-private@example.invalid')).toBeVisible();
    state.lists.length = 0;
    await idleThirtySeconds(page);
    expect(state.lists.length).toBeGreaterThan(0);
    expect(new Set(state.lists)).toEqual(new Set(['trip-two']));
    await expect(page.getByText('bob-lisbon-private@example.invalid')).toHaveCount(0);
  });
}

for (const { way, go } of ways) {
  test(`a list response that arrives after switching trips shows nothing from the previous trip: ${way}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const state = await fixtures(page);
    await page.goto('/expenses');
    await expect(page.locator('.breadcrumb b')).toHaveText('Lisbon holiday');
    const pending = state.holdList('trip-one');
    await tab(page, 'Travellers').click();
    await pending.reached;
    await expect(panels(page)).toHaveCount(1);

    await go(page, 'Porto weekend');
    await expect(panels(page)).toHaveCount(1);
    await expect(page.getByText('dana-porto-private@example.invalid')).toBeVisible();
    pending.release();
    await settle(page);
    await liveRefresh(page);
    await settle(page);

    await expect(panels(page)).toHaveCount(1);
    await expect(page.locator('body')).not.toContainText('bob-lisbon-private@example.invalid');
    await expect(page.locator('.sharing-panel')).not.toContainText('Bob');
    await expect(page.getByText('dana-porto-private@example.invalid')).toBeVisible();
    await expect(page.getByLabel('Invite as').locator('option')).toHaveText(['Dana', 'Erin']);
  });

  test(`creating an invitation while switching trips never shows or attaches the link under the other trip: ${way}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const state = await fixtures(page);
    await page.goto('/expenses');
    await tab(page, 'Travellers').click();
    await expect(page.getByLabel('Invite as').locator('option')).toHaveText(['Bob', 'Carol']);

    const pending = state.holdCreate('trip-one');
    await page.getByRole('button', { name: 'Create invite link' }).click();
    await pending.reached;
    await go(page, 'Porto weekend');
    await expect(page.getByLabel('Invite as').locator('option')).toHaveText(['Dana', 'Erin']);
    pending.release();
    await expect.poll(() => state.created.length).toBe(1);
    await settle(page);
    await liveRefresh(page);
    await settle(page);

    // The invitation really exists, for Lisbon only, and was never displayed under Porto.
    expect(state.creates).toEqual([{ tripId: 'trip-one', memberId: 'trip-one-bob' }]);
    expect(state.created.map(entry => entry.tripId)).toEqual(['trip-one']);
    await expect(link(page)).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('token-trip-one');
    await expect(page.locator('.sharing-panel')).not.toContainText('Created');

    // Back on Lisbon the stored invitation is listed and its one-use link stays unrepeatable.
    await switchTripStayingOnTravellers(page, 'Lisbon holiday');
    await expect(panels(page)).toHaveCount(1);
    await expect(link(page)).toHaveCount(0);
    await expect(page.locator('.invite-management-entry')).toHaveCount(2);
    await expect(page.locator('.invite-management-entry').filter({ hasText: 'Created' })).toHaveCount(0);
  });
}

test('the link on screen is created for, and resolves to, the trip that is displayed', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = await fixtures(page);
  await page.goto('/expenses');
  await tab(page, 'Travellers').click();
  for (const [name, tripId] of [['Lisbon holiday', 'trip-one'], ['Porto weekend', 'trip-two']] as const) {
    if (name !== 'Lisbon holiday') await switchTripStayingOnTravellers(page, name);
    await expect(page.locator('.breadcrumb b')).toHaveText(name);
    await expect(panels(page)).toHaveCount(1);
    const before = state.created.length;
    await page.getByRole('button', { name: 'Create invite link' }).click();
    await expect(link(page)).toHaveCount(1);
    const shown = await link(page).inputValue();
    const token = new URL(shown).searchParams.get('invite')!;
    expect(state.created).toHaveLength(before + 1);
    expect(state.creates.at(-1)!.tripId, `${names.get(tripId)} request body`).toBe(tripId);
    expect(state.tokens.get(token), `${names.get(tripId)} displayed link target`).toBe(tripId);
    await expect(page.locator('.sharing-panel')).toHaveCount(1);
  }
  // Leaving and returning never resurrects an earlier trip's link.
  await switchTrip(page, 'Lisbon holiday');
  await expect(link(page)).toHaveCount(0);
});

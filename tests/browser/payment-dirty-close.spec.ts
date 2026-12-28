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
  outcome?: 'old-record' | 'foreign-account' | 'lost-response' | 'already-recorded', holdProfile?: Promise<void>) {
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
    if (path === '/api/profile' && holdProfile) await holdProfile;
    const json = path === '/api/profile' ? { id: ownerId, displayName: 'Alex', email: 'alex@example.invalid', authMethod: 'password' }
      : path === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : path === '/api/trip-language' ? { accountId: ownerId, tripId: trip.id, revision: 1,
        preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json });
  });
  await page.goto('/balances');
  if (holdProfile) await expect(page.getByRole('button', { name: 'Record payment', exact: true })).toBeVisible();
  else await expect(page.getByRole('button', { name: 'Record payment', exact: true })).toBeEnabled();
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

test('Review and an unconfirmed save retain edits; a confirmed successful save closes directly', async ({ page }) => {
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
  await expect(editor(page).getByRole('alert')).toContainText('could not confirm that this payment was recorded');
  expect(posts).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(discard(page)).toBeVisible();
  await discard(page).getByRole('button', { name: 'Keep editing', exact: true }).click();

  await confirmPayment.click();
  try {
    await expect.poll(() => posts.length).toBe(2);
    await expect(close(page)).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(discard(page)).toHaveCount(0);
    await page.evaluate(() => history.back());
    await expect.poll(() => page.evaluate(() => !!history.state?.__triptabEditorBack)).toBe(true);
    await expect(page).toHaveURL(/\/balances$/);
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

test('dirty payment protects page exit through an unconfirmed save and releases after save or discard', async ({ page }) => {
  const posts = await setup(page, async count => count > 1);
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
  await expect(editor(page).getByRole('alert')).toContainText('could not confirm that this payment was recorded');
  expect(posts).toHaveLength(1);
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

async function localPaymentSlot(page: Page, entryId: string | null = 'existing') {
  return page.evaluate(async ({ ownerId, tripId, entryId }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('triptab-manual-recovery', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('drafts');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const store = db.transaction('drafts').objectStore('drafts');
        const prefix = 'triptab:unsaved-entry:typed:v1:' + JSON.stringify([ownerId, tripId, 'payment']).slice(0, -1) + ',';
        // Only this synthetic account, trip and draft kind are in scope.
        const request = entryId === null
          ? store.getAll(IDBKeyRange.bound(prefix, prefix + '\uffff'))
          : store.get(prefix + JSON.stringify(entryId) + ']');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }, { ownerId, tripId: trip.id, entryId });
}

test('mounted editor checkpoints raw fields, keeps them after a failed save, and clears only on exact confirmation', async ({ page }) => {
  const posts = await setup(page, async count => count > 1);
  await openExisting(page);
  await amount(page).fill('03,75');
  await note(page).fill('Synthetic recovery marker');
  const fields = { amountText: '03,75', note: 'Synthetic recovery marker' };
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: { kind: 'edit', fields } } });
  const checkpoint = await localPaymentSlot(page);
  await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
  expect(await localPaymentSlot(page)).toEqual(checkpoint);
  expect(posts).toHaveLength(0);
  const confirmPayment = editor(page).getByRole('button', { name: 'Confirm payment', exact: true });
  await confirmPayment.click();
  await expect(editor(page).getByRole('alert')).toContainText('could not confirm that this payment was recorded');
  expect(posts).toHaveLength(1);
  expect(await localPaymentSlot(page)).toEqual(checkpoint);
  await confirmPayment.click();
  await expect(editor(page)).toHaveCount(0);
  expect(await localPaymentSlot(page)).toMatchObject({ revision: expect.stringMatching(/^vacant:/), draft: null });
  expect(posts).toHaveLength(2);
  expect(posts[1].trips[0].payments).toEqual([expect.objectContaining({ id: 'existing', amount: 375, note: fields.note })]);
});

test('a second editor for the same payment cannot overwrite or discard the first checkpoint', async ({ page, context }) => {
  const posts = await setup(page);
  await openExisting(page);
  await note(page).fill('First editor copy');
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: { fields: { note: 'First editor copy' } } } });
  const checkpoint = await localPaymentSlot(page);
  const other = await context.newPage();
  const otherPosts = await setup(other);
  await openExisting(other);
  await note(other).fill('Other editor copy');
  await expect(editor(other).getByRole('status')).toContainText('This payment draft could not be backed up');
  await close(other).click();
  await discard(other).getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(editor(other)).toHaveCount(0);
  expect(await localPaymentSlot(other)).toEqual(checkpoint);
  expect([...posts, ...otherPosts]).toHaveLength(0);
});

test('a page reload retains a typed payment draft without opening Review or posting it', async ({ page }) => {
  const posts = await setup(page);
  await openExisting(page);
  await amount(page).fill('1.234');
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: { fields: { amountText: '1.234' } } } });
  const checkpoint = await localPaymentSlot(page);
  page.once('dialog', dialog => void dialog.accept());
  await page.reload();
  await expect(recordPayment(page)).toBeEnabled();
  await expect(editor(page)).toHaveCount(0);
  expect(await localPaymentSlot(page)).toEqual(checkpoint);
  expect(posts).toHaveLength(0);
});

test('reload and choose an existing payment draft, then review and record it exactly once', async ({ page }) => {
  const posts = await setup(page);
  await openExisting(page);
  await amount(page).fill('03,75');
  await note(page).fill('Synthetic draft note');
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: { fields: { amountText: '03,75', note: 'Synthetic draft note' } } } });
  page.once('dialog', dialog => void dialog.accept());
  await page.reload();

  const launcher = page.getByRole('button', { name: 'Recover a payment draft', exact: true });
  await launcher.click();
  const picker = page.getByRole('dialog', { name: 'Payment drafts on this device' });
  await expect(picker.getByRole('button', { name: /^Reopen draft/ })).toBeVisible();
  await expect(picker).not.toContainText('Synthetic draft note');
  await picker.getByRole('button', { name: /^Reopen draft/ }).click();
  await expect(picker).toHaveCount(0);
  await expect(amount(page)).toHaveValue('03,75');
  await expect(note(page)).toHaveValue('Synthetic draft note');
  await expect(editor(page).getByRole('button', { name: 'Confirm payment' })).toHaveCount(0);
  expect(posts).toHaveLength(0);
  await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
  await expect(editor(page)).toContainText('£3.75');
  expect(posts).toHaveLength(0);
  await editor(page).getByRole('button', { name: 'Confirm payment', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(launcher).toBeFocused();
  expect(posts).toHaveLength(1);
  expect(posts[0].trips[0].payments).toEqual([expect.objectContaining({ id: 'existing', amount: 375, note: 'Synthetic draft note' })]);
  expect(await localPaymentSlot(page)).toMatchObject({ revision: expect.stringMatching(/^vacant:/), draft: null });
});

test('resume with a failed or newer authorisation read leaves the draft untouched', async ({ page }) => {
  const posts = await setup(page);
  await openExisting(page);
  await amount(page).fill('03,75');
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: { fields: { amountText: '03,75' } } } });
  const checkpoint = await localPaymentSlot(page);
  page.once('dialog', dialog => void dialog.accept());
  await page.reload();
  await page.getByRole('button', { name: 'Recover a payment draft', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Payment drafts on this device' });
  const reopen = picker.getByRole('button', { name: /^Reopen draft/ });
  await expect(reopen).toBeVisible();
  let reads = 0;
  await page.route('**/api/ledger', async route => {
    if (route.request().method() !== 'GET' || ++reads % 2 === 1) return route.fallback();
    if (reads === 2) return route.abort('internetdisconnected');
    return route.fulfill({ headers: { 'X-TripTab-Account': ownerId }, json: { data: { trips: [trip] }, revision: 2 } });
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    await reopen.click();
    await expect(picker.getByRole('alert')).toContainText('It is still on this device.');
    await expect(editor(page)).toHaveCount(0);
    expect(await localPaymentSlot(page)).toEqual(checkpoint);
    expect(posts).toHaveLength(0);
  }
});

test('a recovered new payment retains its draft ID and does not replace an existing payment', async ({ page }) => {
  const posts = await setup(page);
  await openNew(page);
  await amount(page).fill('4.25');
  await note(page).fill('Synthetic new payment draft');
  const fields = { amountText: '4.25', note: 'Synthetic new payment draft' };
  await expect.poll(() => localPaymentSlot(page, null)).toEqual([
    expect.objectContaining({ draft: expect.objectContaining({ entry: expect.objectContaining({ kind: 'new', fields: expect.objectContaining(fields) }) }) }),
  ]);
  const [savedDraft] = await localPaymentSlot(page, null) as { draft: { entry: { id: string } } }[];
  const id = savedDraft.draft.entry.id;
  expect(id).not.toBe('existing');
  expect(posts).toHaveLength(0);
  page.once('dialog', dialog => void dialog.accept());
  await page.reload();
  await page.getByRole('button', { name: 'Recover a payment draft', exact: true }).click();
  await page.getByRole('dialog', { name: 'Payment drafts on this device' })
    .getByRole('button', { name: /^Reopen draft/ }).click();
  await expect(amount(page)).toHaveValue('4.25');
  await expect(note(page)).toHaveValue(fields.note);
  await expect(editor(page).getByRole('button', { name: 'Confirm payment' })).toHaveCount(0);
  await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
  await expect(editor(page)).toContainText('£4.25');
  expect(posts).toHaveLength(0);
  await editor(page).getByRole('button', { name: 'Confirm payment', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(posts[0].trips[0].payments).toEqual([
    trip.payments[0],
    expect.objectContaining({ id, from: 'alex', to: 'sam', amount: 425, note: fields.note }),
  ]);
  await expect.poll(() => localPaymentSlot(page, id)).toMatchObject({ revision: expect.stringMatching(/^vacant:/), draft: null });
});

test('same-task payment inputs preserve both values in the editor and checkpoint without submitting', async ({ page }) => {
  const posts = await setup(page);
  await openNew(page);
  await amount(page).evaluate(input => {
    const note = input.closest('form')!.querySelector('textarea')!;
    for (const [field, value] of [[input, '4.25'], [note, 'Rapid edit']] as const) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!;
      setter.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await expect(amount(page)).toHaveValue('4.25');
  await expect(note(page)).toHaveValue('Rapid edit');
  await expect.poll(() => localPaymentSlot(page, null)).toMatchObject([
    { draft: { entry: { kind: 'new', fields: { amountText: '4.25', note: 'Rapid edit' } } } },
  ]);
  expect(posts).toHaveLength(0);
});

test('History payment retains provenance through interruption and requires a new Review', async ({ page }) => {
  const posts = await setup(page);
  const before = { ...trip.payments[0], id: 'deleted' };
  await page.route('**/api/activity**', route => route.fulfill({ json: { events: [{
    id: 'deletion', sequence: 7, tripId: trip.id, entityType: 'payment', entityId: before.id,
    action: 'delete', before, after: null, actorId: ownerId, actorName: 'Alex',
    createdAt: '2026-11-21T13:05:00Z', revision: 6, source: 'web',
  }], nextCursor: null } }));
  await page.goto('/history');
  await page.getByRole('button', { name: 'Review payment to restore' }).click();
  await amount(page).fill('03,75');
  await expect.poll(() => localPaymentSlot(page, before.id)).toMatchObject({
    draft: { entry: { kind: 'restore', fields: { amountText: '03,75' } } },
  });
  await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
  page.once('dialog', dialog => void dialog.accept());
  await page.goto('/balances');
  await page.getByRole('button', { name: 'Recover a payment draft' }).click();
  await page.getByRole('button', { name: /^Reopen draft/ }).click();
  await expect(amount(page)).toHaveValue('03,75');
  await expect(editor(page).getByLabel('Restoration source')).toContainText('removed by Alex');
  await expect(editor(page).getByRole('button', { name: 'Confirm payment' })).toHaveCount(0);
  await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
  expect(posts).toHaveLength(0);
  await editor(page).getByRole('button', { name: 'Confirm payment', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(posts[0].trips[0].payments.filter(value => value.id === before.id)).toEqual([expect.objectContaining({ amount: 375 })]);
  await expect.poll(() => localPaymentSlot(page, before.id)).toMatchObject({ draft: null });
});

test('ledger loaded before the profile cannot open a payment without authorised checkpoint ownership', async ({ page }) => {
  let releaseProfile!: () => void;
  const pendingProfile = new Promise<void>(resolve => { releaseProfile = resolve; });
  const posts = await setup(page, undefined, undefined, pendingProfile);
  try {
    await expect(editPayment(page)).toBeVisible();
    await expect(editPayment(page)).toBeDisabled();
    await expect(recordPayment(page)).toBeDisabled();
    await expect(editor(page)).toHaveCount(0);
    expect(posts).toHaveLength(0);
  } finally { releaseProfile(); }
  await expect(editPayment(page)).toBeEnabled();
  await expect(recordPayment(page)).toBeEnabled();
  await openExisting(page);
  await amount(page).fill('03,75');
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: { fields: { amountText: '03,75' } } } });
  expect(posts).toHaveLength(0);
});

test('browser Back uses the payment dirty guard without leaving Balances or submitting', async ({ page }) => {
  const posts = await setup(page);
  await page.locator('.tabs').getByRole('link', { name: 'Expenses', exact: true }).click();
  await page.locator('.tabs').getByRole('link', { name: 'Balances', exact: true }).click();
  await openExisting(page);
  await note(page).fill('Unsaved back navigation note');
  await page.evaluate(() => history.back());
  await expect(discard(page)).toBeVisible();
  await expect(page).toHaveURL(/\/balances$/);
  await discard(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(note(page)).toHaveValue('Unsaved back navigation note');
  await page.evaluate(() => history.back());
  await discard(page).getByRole('button', { name: 'Discard changes' }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(editPayment(page)).toBeFocused();
  await expect.poll(() => page.evaluate(() => history.state?.__triptabEditorBack?.closed === true)).toBe(true);
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/expenses$/);
  expect(posts).toHaveLength(0);
});

test('session expiry and same existing ChatGPT account reauthentication keep raw payment recovery without posting', async ({ page }) => {
  const posts = await setup(page);
  await openExisting(page);
  await amount(page).fill('03,75');
  await note(page).fill('Synthetic reauthentication draft');
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: {
    fields: { amountText: '03,75', note: 'Synthetic reauthentication draft' },
  } } });
  const checkpoint = await localPaymentSlot(page);
  let expired = true, signIns = 0;
  const profile = { id: ownerId, displayName: 'Alex', email: 'alex@example.invalid', authMethod: 'chatgpt' };
  await page.route('**/api/ledger', async route => {
    if (expired && route.request().method() === 'GET') return route.fulfill({ status: 401, json: { error: 'Synthetic expired session' } });
    return route.fallback();
  });
  await page.route('**/api/profile', async route => {
    return expired ? route.fulfill({ status: 401, json: { error: 'Synthetic expired session' } }) : route.fulfill({ json: profile });
  });
  await page.route('**/api/auth', async route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ action: 'chatgpt_login' });
    signIns++;
    expired = false;
    // Synthetic gateway response: continuity of the existing profile, not
    // an actual hosted ChatGPT authentication or a new account.
    return route.fulfill({ json: { authenticated: true, profile, chatgptLinked: true, chatgptAvailable: true } });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const signIn = page.getByRole('button', { name: 'Sign in with ChatGPT', exact: true });
  await expect(signIn).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  expect(await localPaymentSlot(page)).toEqual(checkpoint);
  expect(posts).toHaveLength(0);
  await signIn.click();
  const launcher = page.getByRole('button', { name: 'Recover a payment draft', exact: true });
  await expect(launcher).toBeVisible();
  expect(signIns).toBe(1);
  await expect(editor(page)).toHaveCount(0);
  await launcher.click();
  const picker = page.getByRole('dialog', { name: 'Payment drafts on this device' });
  await expect(picker).not.toContainText('Synthetic reauthentication draft');
  await picker.getByRole('button', { name: /^Reopen draft/ }).click();
  await expect(amount(page)).toHaveValue('03,75');
  await expect(note(page)).toHaveValue('Synthetic reauthentication draft');
  await expect(editor(page).getByRole('button', { name: 'Confirm payment' })).toHaveCount(0);
  expect(posts).toHaveLength(0);
  await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
  await expect(editor(page)).toContainText('£3.75');
  expect(posts).toHaveLength(0);
  await editor(page).getByRole('button', { name: 'Confirm payment', exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
  expect(posts).toHaveLength(1);
  expect(posts[0].trips[0].payments).toEqual([expect.objectContaining({ id: 'existing', amount: 375, note: 'Synthetic reauthentication draft' })]);
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ revision: expect.stringMatching(/^vacant:/), draft: null });
});

test('reauthentication as a different permitted account does not expose the first payment draft', async ({ page }) => {
  const posts = await setup(page);
  await openExisting(page);
  await note(page).fill('Synthetic private payment text');
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: { fields: { note: 'Synthetic private payment text' } } } });
  const checkpoint = await localPaymentSlot(page);
  let expired = true;
  const otherId = 'synthetic-other-permitted-profile';
  const profile = { id: otherId, displayName: 'Sam', email: 'sam@example.invalid', authMethod: 'chatgpt' };
  const otherTrip = { ...trip, ownerId: otherId,
    members: [{ id: 'alex', name: 'Alex' }, { id: 'sam', name: 'Sam', userId: otherId }] };
  await page.route('**/api/ledger', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    return expired
      ? route.fulfill({ status: 401, json: { error: 'Synthetic expired session' } })
      : route.fulfill({ json: { data: { trips: [otherTrip] }, revision: 2 }, headers: { 'X-TripTab-Account': otherId } });
  });
  await page.route('**/api/profile', route => expired
    ? route.fulfill({ status: 401, json: { error: 'Synthetic expired session' } })
    : route.fulfill({ json: profile }));
  await page.route('**/api/auth', route => {
    expect(route.request().postDataJSON()).toEqual({ action: 'chatgpt_login' });
    expired = false;
    return route.fulfill({ json: { authenticated: true, profile, chatgptLinked: true, chatgptAvailable: true } });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const signIn = page.getByRole('button', { name: 'Sign in with ChatGPT', exact: true });
  await expect(signIn).toBeVisible();
  await signIn.click();
  await expect(recordPayment(page)).toBeEnabled();
  await expect(editor(page)).toHaveCount(0);
  // The launcher is intentionally available for every authenticated account
  // (including an empty recovery store). Verify the actual scoped chooser.
  await page.getByRole('button', { name: 'Recover a payment draft', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Payment drafts on this device' });
  await expect(picker).toContainText('No payment drafts found.');
  await expect(picker.getByRole('button', { name: /^Reopen draft/ })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Synthetic private payment text');
  // The synthetic original account's checkpoint was neither shown nor purged.
  expect(await localPaymentSlot(page)).toEqual(checkpoint);
  expect(posts).toHaveLength(0);
});

test('sign-out warns about a payment checkpoint even when the offline capture queue is empty', async ({ page }) => {
  const posts = await setup(page);
  await openExisting(page);
  await note(page).fill('Synthetic unsaved sign-out draft');
  await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: { fields: { note: 'Synthetic unsaved sign-out draft' } } } });
  const checkpoint = await localPaymentSlot(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Recover a payment draft', exact: true })).toBeVisible();
  let logouts = 0;
  await page.route('**/api/auth', async route => {
    expect(route.request().postDataJSON()).toEqual({ action: 'logout' });
    expect(route.request().headers()['x-triptab-account']).toBe(ownerId);
    logouts++;
    return route.fulfill({ json: { authenticated: false }, headers: { 'X-TripTab-Account': ownerId } });
  });
  // A second synthetic account's slot must survive the explicit sign-out.
  const other = await page.evaluate(async ({ checkpoint, ownerId, tripId }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('triptab-manual-recovery', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const key = 'triptab:unsaved-entry:typed:v1:' + JSON.stringify([ownerId + '-other', tripId, 'payment', 'existing']);
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('drafts','readwrite');
        const value = structuredClone(checkpoint) as { draft: { ownership: { accountId: string } } };
        value.draft.ownership.accountId = ownerId + '-other';
        tx.objectStore('drafts').put(value,key);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
    return key;
  }, { checkpoint, ownerId, tripId: trip.id });
  // The original v1 recovery record has only its raw account/trip key.
  // Sign-out can verify that exact unambiguous scope from the current ledger.
  const legacyKeys = await page.evaluate(({ ownerId, tripId }) => {
    const prefix = 'triptab:unsaved-entry:v1:';
    const keys = [prefix + ownerId + ':' + tripId, prefix + ownerId + ':unknown-trip', prefix + ownerId + '-other:' + tripId];
    const raw = JSON.stringify({ savedAt: new Date().toISOString(), entry: { id: 'legacy', title: 'Synthetic legacy draft' } });
    for (const key of keys) localStorage.setItem(key, raw);
    return keys;
  }, { ownerId, tripId: trip.id });
  const localLegacy = () => page.evaluate(keys => keys.map(key => localStorage.getItem(key) !== null), legacyKeys);
  await page.getByRole('button', { name: 'Profile and app settings', exact: true }).click();
  const signOut = page.getByRole('dialog',{name:'Profile & app settings'}).getByRole('button',{name:'Sign out',exact:true});
  const warnings: string[] = [];
  page.once('dialog', async dialog => { warnings.push(dialog.message()); await dialog.dismiss(); });
  await signOut.click();
  await expect(signOut).toBeEnabled();
  expect(warnings[0]).toContain('local payment and receipt drafts');
  expect(warnings[0]).toContain('pending receipt uploads');
  expect(warnings[0]).toContain('edits to saved expenses');
  expect(warnings[0]).toContain('including copies in other tabs');
  expect(logouts).toBe(0);
  expect(await localPaymentSlot(page)).toEqual(checkpoint);
  expect(await localLegacy()).toEqual([true, true, true]);
  page.once('dialog', async dialog => { warnings.push(dialog.message()); await dialog.accept(); });
  await signOut.click();
  await expect.poll(() => logouts).toBe(1);
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(() => localPaymentSlot(page)).toBeUndefined();
  await expect.poll(localLegacy).toEqual([false, true, true]);
  const otherExists = await page.evaluate(async key => {
    const db = await new Promise<IDBDatabase>((resolve,reject)=>{
      const request=indexedDB.open('triptab-manual-recovery',1);
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    try {
      return await new Promise<boolean>((resolve,reject)=>{
        const request=db.transaction('drafts').objectStore('drafts').get(key);
        request.onsuccess=()=>resolve(!!request.result?.draft);request.onerror=()=>reject(request.error);
      });
    } finally {db.close();}
  }, other);
  expect(otherExists).toBe(true);
  expect(posts).toHaveLength(0);
});

for (const stage of ['write', 'confirmation read'] as const) {
  test('a format refusal during payment ' + stage + ' keeps raw input and requires fresh Review after reload', async ({ page }) => {
    const posts = await setup(page);
    await openExisting(page);
    await amount(page).fill('03,75');
    await note(page).fill('Before the format change');
    await expect.poll(() => localPaymentSlot(page)).toMatchObject({ draft: { entry: { fields: { amountText: '03,75' } } } });
    await editor(page).getByRole('button', { name: 'Review payment', exact: true }).click();
    const prior = await localPaymentSlot(page);
    let writes = 0, refusals = 0;
    await page.route('**/api/ledger', async route => {
      if (route.request().method() === 'POST') {
        writes++;
        if (stage === 'confirmation read') return route.abort('failed');
      } else if (!writes || refusals) return route.fallback();
      refusals++;
      return route.fulfill({ status: 426, headers: { 'X-TripTab-Financial-Format-Required': '6' }, body: '' });
    });
    await editor(page).getByRole('button', { name: 'Confirm payment', exact: true }).click();
    const reload = page.getByRole('button', { name: 'Reload TripTab' });
    await expect(reload).toBeVisible();
    await expect(editor(page)).toHaveCount(0);
    await expect(page.locator('.payment[data-entry-id="existing"]')).toHaveCount(0);
    if (stage === 'confirmation read') {
      await expect(page.getByRole('alert').filter({ has: reload })).toContainText('could not confirm');
      await expect(page.locator('body')).not.toContainText('Nothing was saved');
    }
    expect(await localPaymentSlot(page)).toEqual(prior);
    page.once('dialog', dialog => void dialog.accept());
    await reload.click();
    await page.getByRole('button', { name: 'Recover a payment draft' }).click();
    await page.getByRole('button', { name: /^Reopen draft/ }).click();
    await expect(amount(page)).toHaveValue('03,75');
    await expect(note(page)).toHaveValue('Before the format change');
    await expect(editor(page).getByRole('button', { name: 'Confirm payment' })).toHaveCount(0);
    expect(writes).toBe(1);
    expect(refusals).toBe(1);
    expect(posts).toHaveLength(0);
  });
}

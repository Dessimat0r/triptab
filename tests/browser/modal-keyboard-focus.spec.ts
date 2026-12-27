import { expect, test, type Locator, type Page } from '@playwright/test';

const owner = 'modal-owner';
const trip = {
  id: 'modal-holiday', ownerId: owner, name: 'Synthetic weekend', currency: 'GBP',
  members: [{ id: 'alex', name: 'Alex', userId: owner }, { id: 'sam', name: 'Sam' }],
  expenses: [{
    id: 'modal-expense', title: 'Dinner', date: '2026-11-01', time: '18:00', timezone: 'Europe/London', currency: 'GBP', payer: 'alex',
    tax: 0, tip: 0, discount: 0, items: [{ id: 'dinner', name: 'Dinner', amount: 2500, members: ['alex', 'sam'] }],
  }],
  payments: [], drafts: [],
};

async function mockAccount(page: Page, conversation = false) {
  const ledgerTrip = conversation ? {
    ...trip,
    expenses: [{
      ...trip.expenses[0],
      conversation: Array.from({ length: 2 }, (_, index) => ({
        id: `question-${index}`, role: 'user',
        text: 'Which traveller should share the meal on this sample receipt? '.repeat(24),
        createdAt: '2026-11-01T14:00:00Z',
      })),
    }],
  } : trip;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const json = path === '/api/ledger' ? { data: { trips: [ledgerTrip] }, revision: 1 }
      : path === '/api/profile' ? { id: owner, displayName: 'Alex', email: 'alex@example.invalid', authMethod: 'password' }
      : path === '/api/receipt/ai-status' ? { configured: conversation, connected: conversation, provider: 'api', eligible: conversation, manageable: false, siwcAvailable: false }
      : path === '/api/account' ? { sessions: [] }
      : path === '/api/trip-language' ? { accountId: owner, tripId: trip.id, revision: 1,
        preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: path === '/api/ledger' ? { 'X-TripTab-Account': owner } : {} });
  });
}

function focusState(dialog: Locator) {
  return dialog.evaluate(element => {
    const target = document.activeElement;
    if (!(target instanceof HTMLElement) || !element.contains(target)) {
      return { index: -1, label: 'outside modal', visible: false };
    }
    const bounds = target.getBoundingClientRect();
    const viewport = element.getBoundingClientRect();
    const top = Math.max(0, viewport.top + element.clientTop);
    let bottom = Math.min(innerHeight, viewport.top + element.clientTop + element.clientHeight);
    for (const footer of element.querySelectorAll('.editor-footer, .payment-actions')) {
      const rect = footer.getBoundingClientRect();
      if (!footer.contains(target) && getComputedStyle(footer).position === 'sticky' &&
          rect.top > top && rect.top < bottom) bottom = rect.top;
    }
    return {
      index: [...element.querySelectorAll('*')].indexOf(target),
      label: target.getAttribute('aria-label') || target.getAttribute('name') || target.textContent?.trim() || target.tagName,
      visible: bounds.height > 0 && bounds.top >= top - 1 && bounds.bottom <= bottom + 1,
    };
  });
}

async function walkFocusCycle(page: Page, dialog: Locator, key: 'Tab' | 'Shift+Tab') {
  const start = await focusState(dialog);
  expect(start.index).toBeGreaterThanOrEqual(0);
  const seen = new Set([start.index]);
  let wrapped = false;
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press(key);
    const current = await focusState(dialog);
    expect(current.index, `${key} must stay inside this modal`).toBeGreaterThanOrEqual(0);
    await expect.poll(async () => (await focusState(dialog)).visible, {
      message: `${key} focus on "${current.label}" must be visible at step ${i + 1}`,
      timeout: 1200,
    }).toBe(true);
    if (current.index === start.index) {
      wrapped = true;
      break;
    }
    expect(seen.has(current.index), 'Focus should not enter a shorter cycle').toBe(false);
    seen.add(current.index);
  }
  expect(wrapped, `${key} has to wrap to its starting control`).toBe(true);
  expect(seen.size).toBeGreaterThan(4);
}

for (const { screen, textSize, surface } of [
  { screen: { width: 1280, height: 520 }, textSize: 16, surface: 'settings' },
  { screen: { width: 390, height: 580 }, textSize: 24, surface: 'settings' },
  { screen: { width: 844, height: 390 }, textSize: 16, surface: 'expense' },
  { screen: { width: 844, height: 390 }, textSize: 20, surface: 'payment' },
] as const) {
  test(`${surface} modal keeps Tab and Shift+Tab visible at ${screen.width}×${screen.height} (${textSize}px text)`, async ({ page }) => {
    await page.setViewportSize(screen);
    await mockAccount(page);
    await page.goto(surface === 'payment' ? '/balances' : '/expenses');
    await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, textSize);
    if (surface === 'settings' && screen.width <= 900) {
      await page.getByRole('button', { name: 'Open holidays', exact: true }).click();
    }
    const opener = surface === 'settings' ? page.locator('#holiday-sidebar .personal')
      : surface === 'payment' ? page.getByRole('button', { name: 'Record payment', exact: true })
      : page.getByRole('button', { name: 'Add expense', exact: true });
    // Focus this explicit opener first so Escape restoration is verifiable
    // where opening does not temporarily disable that control.
    await opener.focus();
    await opener.click();

    const dialog = surface === 'settings' ? page.getByRole('dialog', { name: 'Profile & app settings' })
      : surface === 'payment' ? page.locator('.payment-editor')
      : page.locator('.editor');
    await expect(dialog).toBeVisible();
    await expect.poll(async () => (await focusState(dialog)).index).toBeGreaterThanOrEqual(0);
    expect(await dialog.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
    const priorScroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    for (const key of ['Tab', 'Shift+Tab'] as const) await walkFocusCycle(page, dialog, key);
    expect(await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(priorScroll);

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // Payments refresh the ledger before mounting, disabling and blurring
    // the trigger. The shared modal can restore only a captured opener.
    if (surface !== 'payment') await expect(opener).toBeFocused();
  });
}

test('keyboard focus reveals a nested receipt reply in both scrolling areas', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 300 });
  await mockAccount(page, true);
  await page.goto('/expenses');
  await page.evaluate(() => { document.documentElement.style.fontSize = '20px'; });
  await page.locator('.expense-open').first().click();

  const dialog = page.locator('.editor');
  const tools = dialog.locator('.expense-more-options');
  if (!(await tools.evaluate(element => element.hasAttribute('open')))) {
    await tools.locator('summary').first().click();
  }
  await expect(tools).toHaveAttribute('open', '');
  const thread = dialog.locator('.receipt-chat-scroll');
  const retry = thread.getByRole('button', { name: 'Retry reply', exact: true }).first();
  await expect(retry).toBeVisible();
  expect(await thread.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);

  await thread.evaluate(async element => {
    element.focus({ preventScroll: true });
    // Let the initial focus reveal settle before positioning the two
    // scrollers. Otherwise the scheduled reveal can move the starting
    // position between our scroll assignment and measurement.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await expect(thread).toBeFocused();
  // Simulate somebody scrolling down to later editor controls and then
  // tabbing from the conversation itself, without Playwright scrolling.
  await dialog.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await thread.evaluate(element => { element.scrollTop = 0; });
  const editorStart = await dialog.evaluate(element => {
    const max = element.scrollHeight - element.clientHeight;
    if (Math.abs(element.scrollTop - max) > 1) throw new Error('Editor not at requested starting scroll position');
    return element.scrollTop;
  });
  const pageStart = await page.evaluate(() => window.scrollY);
  await expect(retry).not.toBeInViewport({ ratio: .99 });

  await page.keyboard.press('Tab');
  await expect(retry).toBeFocused();
  await expect.poll(async () => (await focusState(dialog)).visible).toBe(true);
  await expect(retry).toBeInViewport({ ratio: .99 });
  expect(await thread.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await dialog.evaluate(element => element.scrollTop)).toBeLessThan(editorStart);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageStart);
});

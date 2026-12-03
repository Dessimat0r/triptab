import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const ownerId = 'layout-owner';
const trips = [
  { id: 'layout-holiday', ownerId, name: 'Summer holiday', currency: 'GBP',
    members: [{ id: 'alex', name: 'Alex', userId: ownerId }, { id: 'sam', name: 'Sam' }],
    expenses: [], payments: [], drafts: [] },
];

async function mockSidebar(page: Page, additionalHolidays = 0) {
  const drawerTrips = [...trips, ...Array.from({ length: additionalHolidays }, (_, index) => ({
    ...trips[0], id: `extra-holiday-${index}`, name: `Other holiday ${index + 1}`,
  }))];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const json = path === '/api/ledger' ? { data: { trips: drawerTrips }, revision: 1 }
      : path === '/api/profile' ? { id: ownerId, displayName: 'Alex', email: 'alex@example.invalid', authMethod: 'password' }
      : path === '/api/receipt/ai-status' ? { configured: false, connected: false, provider: 'api', eligible: false, manageable: false, siwcAvailable: false }
      : path === '/api/trip-language' ? { accountId: ownerId, tripId: trips[0].id, revision: 1,
        preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: path === '/api/ledger' ? { 'X-TripTab-Account': ownerId } : {} });
  });
}

for (const { width, height, rootFontSize } of [
  { width: 320, height: 568, rootFontSize: 16 },
  { width: 390, height: 844, rootFontSize: 16 },
  { width: 844, height: 390, rootFontSize: 16 },
  { width: 1024, height: 768, rootFontSize: 16 },
  { width: 1280, height: 800, rootFontSize: 16 },
  { width: 390, height: 844, rootFontSize: 32 },
  { width: 844, height: 390, rootFontSize: 32 },
  { width: 1024, height: 768, rootFontSize: 32 },
]) {
  test(`sidebar actions stay readable and reachable at ${width}×${height} with ${rootFontSize}px root text`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await mockSidebar(page);
    await page.goto('/expenses');
    await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, rootFontSize);
    expect(await page.locator('html').evaluate(el => getComputedStyle(el).fontSize)).toBe(`${rootFontSize}px`);
    if (width <= 900) await page.getByRole('button', { name: 'Open holidays', exact: true }).click();

    const sidebar = page.locator('#holiday-sidebar');
    const actions = sidebar.locator('.holiday-actions');
    const labels = ['New holiday', 'Split a bill', 'Activity and people', 'More holiday options'];
    for (const label of labels) await expect(actions.getByRole('button', { name: label, exact: true })).toBeVisible();
    await actions.scrollIntoViewIfNeeded();
    const evidence = process.env.TRIPTAB_SIDEBAR_SCREENSHOTS_DIR;
    if (evidence) await actions.screenshot({ path: join(evidence, `sidebar-${width}x${height}-text-${rootFontSize}.png`) });

    const layout = await actions.evaluate(group => {
      const { left, right, width } = group.getBoundingClientRect();
      return {
        left, right, width,
        rows: [...group.querySelectorAll(':scope > button')].map(button => {
          const box = button.getBoundingClientRect();
          const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
          const rects: DOMRect[] = [];
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.textContent?.trim()) continue;
            const range = new Range();
            range.selectNodeContents(node);
            rects.push(...range.getClientRects());
          }
          return {
            left: box.left, right: box.right, width: box.width,
            top: box.top, bottom: box.bottom, height: box.height,
            font: Number.parseFloat(getComputedStyle(button).fontSize),
            lines: new Set(rects.map(rect => Math.round(rect.top))).size,
            labelsContained: rects.every(rect => rect.left >= box.left - 1 && rect.right <= box.right + 1),
          };
        }),
      };
    });
    expect(layout.rows).toHaveLength(labels.length);
    for (const [index, row] of layout.rows.entries()) {
      expect(row.left).toBeGreaterThanOrEqual(layout.left - 1);
      expect(row.right).toBeLessThanOrEqual(layout.right + 1);
      expect(row.width).toBeGreaterThanOrEqual(layout.width - 1);
      expect(row.height).toBeGreaterThanOrEqual(44);
      expect(row.font).toBeGreaterThanOrEqual(rootFontSize * .85);
      expect(row.labelsContained).toBe(true);
      expect(row.lines).toBeGreaterThan(0);
      // Normal-size English fits on one line; localised or enlarged text may
      // wrap naturally without clipping or shrinking.
      if (rootFontSize === 16) expect(row.lines).toBe(1);
      if (index) expect(row.top).toBeGreaterThanOrEqual(layout.rows[index - 1].bottom - 1);
      const action = actions.getByRole('button', { name: labels[index], exact: true });
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeInViewport({ ratio: .99 });
    }
  });
}

for (const rootFontSize of [16, 32]) {
  test(`forward and reverse Tab reveal focused controls in a short drawer at ${rootFontSize}px`, async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await mockSidebar(page, 3);
    await page.goto('/expenses');
    await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, rootFontSize);
    await page.getByRole('button', { name: 'Open holidays', exact: true }).click();

    const sidebar = page.locator('#holiday-sidebar');
    const activity = sidebar.getByRole('button', { name: 'Activity and people', exact: true });
    const more = sidebar.getByRole('button', { name: 'More holiday options', exact: true });
    const brand = sidebar.locator('.brand');
    const account = sidebar.locator('.personal');
    const pageScroll = await page.evaluate(() => window.scrollY);

    await activity.evaluate(button => button.focus({ preventScroll: true }));
    await sidebar.evaluate(drawer => { drawer.scrollTop = 0; });
    await expect(activity).toBeFocused();
    await expect(more).not.toBeInViewport({ ratio: .99 });
    await page.keyboard.press('Tab');
    await expect(more).toBeFocused();
    await expect(more).toBeInViewport({ ratio: .99 });
    expect(await sidebar.evaluate(drawer => drawer.scrollTop)).toBeGreaterThan(0);

    // Wrap forward to the top, and backward to the bottom, without moving
    // the underlying page or relying on Playwright auto-scroll.
    await account.evaluate(button => button.focus({ preventScroll: true }));
    await expect(account).toBeInViewport({ ratio: .99 });
    await expect(brand).not.toBeInViewport({ ratio: .99 });
    await page.keyboard.press('Tab');
    await expect(brand).toBeFocused();
    await expect(brand).toBeInViewport({ ratio: .99 });
    await expect(account).not.toBeInViewport({ ratio: .99 });
    await page.keyboard.press('Shift+Tab');
    await expect(account).toBeFocused();
    await expect(account).toBeInViewport({ ratio: .99 });
    expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
  });
}
